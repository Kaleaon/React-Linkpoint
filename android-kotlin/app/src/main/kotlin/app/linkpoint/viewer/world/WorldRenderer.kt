package app.linkpoint.viewer.world

import android.content.Context
import android.view.Choreographer
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import app.linkpoint.core.ViewerSession
import app.linkpoint.core.scene.*
import com.google.android.filament.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/** What the 3D view reports about itself, for the overlay and diagnostics. */
data class WorldStats(
    val objectsInRegion: Int = 0,
    val drawn: Int = 0,
    val meshesPending: Int = 0,
    val meshesFailed: Int = 0,
    val sculptsSkipped: Int = 0,
    val texturesPending: Int = 0,
    val avatars: Int = 0,
    val particles: Int = 0,
    val fps: Int = 0,
)

/**
 * Draws the region with Filament: prims and meshes from the scene store, avatar placeholders,
 * particles and a water plane. Everything runs on the main thread (Choreographer).
 *
 * NOT YET RUN ON A DEVICE. It compiles and follows Filament's documented API, but nothing here has
 * been seen on a screen; the unit-tested parts are the geometry and decoding in :core.
 */
class WorldRenderer(
    private val context: Context,
    private val session: ViewerSession,
    private val meshes: MeshFetcher,
    textureFetcher: app.linkpoint.core.image.TextureFetcher,
    private val sculpts: SculptFetcher,
    private val renderMaterials: RenderMaterialFetcher? = null,
) :
    SurfaceHolder.Callback, Choreographer.FrameCallback {

    private val engine: Engine = Engine.create(Engine.Backend.OPENGL)
    private val renderer: Renderer = engine.createRenderer()
    private val scene: Scene = engine.createScene()
    private val view: View = engine.createView()
    private val cameraEntity = EntityManager.get().create()
    private val camera: Camera = engine.createCamera(cameraEntity)
    private val sunEntity = EntityManager.get().create()
    private var indirectLight: IndirectLight? = null
    private var swapChain: SwapChain? = null
    private val materials = Materials(engine, context)
    private val gpuTextures = GpuTextures(engine, textureFetcher)
    private val textureFetcherRef = textureFetcher
    val lighting = Lighting()
    private val skybox: Skybox = Skybox.Builder().color(lighting.sky[0], lighting.sky[1], lighting.sky[2], 1f).build(engine)

    private class Drawn(
        val entity: Int,
        val signature: Int,
        val faces: List<GpuFace>,
        val apps: List<FaceAppearance?>,
        val lodName: String? = null,
        val isRigged: Boolean = false,
        val skin: LlMesh.MeshSkin? = null,
        val anim: TextureAnim? = null,
    ) {
        var tx = FloatArray(16)
        val applied = arrayOfNulls<UUID>(faces.size)
        val appliedPbr = arrayOfNulls<String>(faces.size)
        val ownedInstances = ArrayList<MaterialInstance>()
    }

    private val drawn = HashMap<Long, Drawn>()
    private val primCache = HashMap<PrimParams, List<GpuFace>>()
    private val meshCache = HashMap<Pair<UUID, String>, List<GpuFace>>()
    private val sculptCache = HashMap<String, List<GpuFace>>()
    private val emitters = HashMap<Long, Pair<Int, ParticleEmitter>>()
    private val tm get() = engine.transformManager
    private val rm get() = engine.renderableManager

    private val environmentRenderer = EnvironmentRenderer(engine, scene, materials)
    private var viewportHeight = 1
    private val terrain = TerrainRenderer(engine, scene, materials, gpuTextures)
    private val particleBatches = HashMap<Pair<UUID, Boolean>, Pair<ParticleBatch, MaterialInstance>>()
    private val particleTextureApplied = HashSet<Pair<UUID, Boolean>>()

    // Orbit camera around our avatar.
    @Volatile var yaw = 0f          // direction the camera looks, radians, 0 = +X
    @Volatile var pitch = 0.35f     // radians above the horizon the camera sits
    @Volatile var distance = 8f
    private var lastVersion = -1L
    private var lastSync = 0L
    private var lastFrame = 0L
    private var frames = 0
    private var fpsClock = 0L
    @Volatile var stats = WorldStats(); private set
    private var started = false
    private var aspect = 1.0

    init {
        view.scene = scene
        view.camera = camera
        view.isPostProcessingEnabled = false // materials already output display-ready colour
        scene.skybox = skybox
        LightManager.Builder(LightManager.Type.DIRECTIONAL)
            .color(lighting.lightColor[0], lighting.lightColor[1], lighting.lightColor[2])
            .intensity(80_000f)
            .direction(-lighting.lightDir[0], -lighting.lightDir[1], -lighting.lightDir[2])
            .build(engine, sunEntity)
        scene.addEntity(sunEntity)
        updateIndirectLight(lighting)
    }

    private fun updateIndirectLight(l: Lighting) {
        val sh = FloatArray(12)
        // Band 0 (DC): average of sky and ambient ground light.
        sh[0] = (l.sky[0] + l.ambient[0]) * 0.5f
        sh[1] = (l.sky[1] + l.ambient[1]) * 0.5f
        sh[2] = (l.sky[2] + l.ambient[2]) * 0.5f
        // Band 1 (+Z up in SL world space): sky above, ambient below.
        sh[6] = (l.sky[0] - l.ambient[0]) * 0.35f
        sh[7] = (l.sky[1] - l.ambient[1]) * 0.35f
        sh[8] = (l.sky[2] - l.ambient[2]) * 0.35f
        val next = IndirectLight.Builder().irradiance(2, sh).intensity(25_000f).build(engine)
        scene.indirectLight = next
        indirectLight?.let { engine.destroyIndirectLight(it) }
        indirectLight = next
    }

    // ---- surface and frame loop ---------------------------------------------------------------

    fun attach(sv: SurfaceView) {
        sv.holder.addCallback(this)
        sv.setOnTouchListener(Touch())
    }

    fun start() { if (!started) { started = true; Choreographer.getInstance().postFrameCallback(this) } }
    fun stop() { started = false; Choreographer.getInstance().removeFrameCallback(this) }

    @Volatile private var destroyed = false

    override fun surfaceCreated(holder: SurfaceHolder) { if (!destroyed) swapChain = engine.createSwapChain(holder.surface) }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        if (destroyed) return
        view.viewport = Viewport(0, 0, width, height)
        viewportHeight = height
        aspect = width.toDouble() / height.coerceAtLeast(1)
        camera.setProjection(60.0, aspect, 0.1, 1100.0, Camera.Fov.VERTICAL)
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        if (destroyed) return
        swapChain?.let { engine.destroySwapChain(it) }
        swapChain = null
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!started) return
        Choreographer.getInstance().postFrameCallback(this)
        val sc = swapChain ?: return
        val dt = if (lastFrame == 0L) 0.016f else ((frameTimeNanos - lastFrame) / 1e9f).coerceIn(0f, 0.1f)
        lastFrame = frameTimeNanos
        update(dt, frameTimeNanos)
        if (renderer.beginFrame(sc, frameTimeNanos)) {
            renderer.render(view)
            renderer.endFrame()
        }
        frames++
        if (frameTimeNanos - fpsClock > 1_000_000_000L) { stats = stats.copy(fps = frames); frames = 0; fpsClock = frameTimeNanos }
    }

    // ---- per-frame update ---------------------------------------------------------------------

    private var targetX = 128f; private var targetY = 128f; private var targetZ = 30f
    private val camPos = FloatArray(3)

    private fun update(dt: Float, now: Long) {
        // Follow our own avatar object when the simulator is streaming it, else the handshake position.
        val own = ownLocalId?.let { session.scene.get(it) }
        val ownPos = own?.let { session.scene.worldTransform(it)?.first }
        val rp = session.region.value?.position
        if (ownPos != null) { targetX = ownPos.x; targetY = ownPos.y; targetZ = ownPos.z }
        else if (rp != null) { targetX = rp[0]; targetY = rp[1]; targetZ = rp[2] }

        val cp = cos(pitch); val sp = sin(pitch)
        val cy = cos(yaw); val sy = sin(yaw)
        val tz = targetZ + 1f
        camPos[0] = targetX - distance * cp * cy; camPos[1] = targetY - distance * cp * sy; camPos[2] = tz + distance * sp
        camera.lookAt(camPos[0].toDouble(), camPos[1].toDouble(), camPos[2].toDouble(), targetX.toDouble(), targetY.toDouble(), tz.toDouble(), 0.0, 0.0, 1.0)

        gpuTextures.beginFrame()
        val v = session.scene.version
        if (v != lastVersion || now - lastSync > 500_000_000L) {
            lastVersion = v; lastSync = now
            syncObjects()
        }
        val region = session.region.value
        if (region != null && region.handle != 0L) {
            terrain.setLight(lighting, targetX, targetY, targetZ)
            terrain.update(session.heightmap, region.terrain, region.gridX, region.gridY, now)
            terrain.updateDetail(region.terrain)
        }
        syncEnvironment(now)
        stepTextureAnims(((now - envStart) / 1e9).toFloat())
        stepParticles(dt)
    }

    private fun stepTextureAnims(timeSec: Float) {
        for (d in drawn.values) {
            val anim = d.anim ?: continue
            if (!anim.enabled || d.ownedInstances.isEmpty()) continue
            for ((i, mi) in d.ownedInstances.withIndex()) {
                val f = d.faces.getOrNull(i) ?: continue
                if (anim.face >= 0 && anim.face != f.faceIndex) continue
                val app = d.apps.getOrNull(i) ?: WHITE_APPEARANCE
                val uv = anim.applyTo(timeSec, app.repeatU, app.repeatV, app.offsetU, app.offsetV, app.rotation)
                mi.setParameter("uUvXform", uv[0], uv[1], uv[2], uv[3])
                mi.setParameter("uRotation", uv[4])
            }
        }
    }

    private var ownLocalId: Long? = null
    private var particleObjects: List<Long> = emptyList()

    private fun syncObjects() {
        val all = session.scene.snapshot()
        val me = session.selfId
        ownLocalId = if (me == null) null else all.firstOrNull { it.isAvatar && it.fullId == me }?.localId
        particleObjects = all.filter { it.particles != null }.map { it.localId }
        val keep = HashSet<Long>()
        var avatars = 0; var pending = 0; var failed = 0; var skippedSculpts = 0
        val candidates = ArrayList<Pair<SimObject, Triple<Vec3, Quat, Float>>>()
        for (o in all) {
            if (o.isAvatar) avatars++
            val root = session.scene.root(o) ?: continue
            val isAttachment = root.isAvatar && root.localId != o.localId
            if (isAttachment) {
                // Only rigged mesh attachments are drawn with GPU skinning on the avatar's root transform.
                val sc = o.sculpt
                if (sc == null || sc.kind != SculptKind.MESH) continue
                meshes.request(sc.assetId)
                val dec = meshes.peek(sc.assetId)
                if (dec == null || dec.skin == null) continue
            }
            val wt = if (isAttachment) session.scene.worldTransform(root) else session.scene.worldTransform(o)
            if (wt == null) continue
            val dx = wt.first.x - camPos[0]; val dy = wt.first.y - camPos[1]; val dz = wt.first.z - camPos[2]
            val d2 = dx * dx + dy * dy + dz * dz
            if (d2 > MAX_DISTANCE * MAX_DISTANCE) continue
            candidates += o to Triple(wt.first, wt.second, d2)
        }
        candidates.sortBy { it.second.third }
        var created = 0
        var drawnCount = 0
        for ((o, t) in candidates) {
            if (drawnCount >= MAX_OBJECTS) break
            var d = drawn[o.localId]
            val desiredLod = selectLodFor(o, sqrt(t.third), d?.lodName)
            val sig = signature(o, desiredLod)
            if (d != null && d.signature != sig) { destroyDrawn(d); drawn.remove(o.localId); d = null }
            if (d == null) {
                if (created >= MAX_CREATE_PER_SYNC) { keep += o.localId; continue }
                val geom = facesFor(o, desiredLod)
                if (geom == null) {
                    when {
                        o.sculpt?.kind == SculptKind.MESH -> if (meshes.failure(o.sculpt!!.assetId) != null) failed++ else pending++
                        o.sculpt != null -> if (sculpts.failure(o.sculpt!!.assetId) != null) skippedSculpts++ else pending++
                    }
                    continue
                }
                d = buildDrawn(o, sig, geom.first, desiredLod, geom.second) ?: continue
                drawn[o.localId] = d
                created++
            }
            keep += o.localId
            drawnCount++
            refreshTextures(d, o)
            val scale = if (o.isAvatar || d.isRigged) {
                if (o.isAvatar) Vec3(AVATAR_WIDTH, AVATAR_WIDTH, AVATAR_HEIGHT) else Vec3(1f, 1f, 1f)
            } else o.scale
            val m = Geometry.transform(t.first.x, t.first.y, t.first.z, t.second.x, t.second.y, t.second.z, t.second.w, scale.x, scale.y, scale.z)
            if (!m.contentEquals(d.tx)) { tm.setTransform(tm.getInstance(d.entity), m); d.tx = m }
        }
        val it = drawn.entries.iterator()
        while (it.hasNext()) {
            val e = it.next()
            if (e.key !in keep) { destroyDrawn(e.value); it.remove() }
        }
        stats = stats.copy(objectsInRegion = all.size, drawn = drawn.size, meshesPending = pending, meshesFailed = failed, sculptsSkipped = skippedSculpts, avatars = avatars, texturesPending = textureFetcherRef.pending)
    }

    private fun selectLodFor(o: SimObject, distance: Float, currentLod: String?): String? {
        val sc = o.sculpt ?: return null
        if (sc.kind != SculptKind.MESH) return null
        val decoded = meshes.peek(sc.assetId) ?: return currentLod
        val radius = max(0.25f, max(o.scale.x, max(o.scale.y, o.scale.z)) * 0.5f)
        return MeshLodSelector.select(decoded.lods.keys, radius, distance, currentLod)
    }

    private fun signature(o: SimObject, lodName: String?): Int {
        var h = if (o.isAvatar) 1 else o.params.hashCode()
        h = h * 31 + (o.sculpt?.assetId?.hashCode() ?: 0)
        h = h * 31 + (lodName?.hashCode() ?: 0)
        h = h * 31 + (o.textureAnim?.hashCode() ?: 0)
        h = h * 31 + o.renderMaterials.hashCode()
        val te = o.textures
        if (te != null) {
            h = h * 31 + te.default.hashCode()
            for (f in te.explicitFaces.sorted()) h = h * 31 + f * 7 + te.face(f).hashCode()
        }
        return h
    }

    /** Geometry (and optional skin) for an object, or null if it cannot be drawn (yet). */
    private fun facesFor(o: SimObject, desiredLod: String?): Pair<List<GpuFace>, LlMesh.MeshSkin?>? {
        if (o.isAvatar) return primCache.getOrPut(AVATAR_SHAPE) { PrimVolume.build(AVATAR_SHAPE).faces.map { Geometry.upload(engine, it) } } to null
        if (o.pcode != PCode.PRIM) return null
        val s = o.sculpt
        if (s != null) {
            if (s.kind != SculptKind.MESH) {
                val key = "${s.assetId}:${s.type}"
                sculptCache[key]?.let { return it to null }
                if (!sculpts.request(s.assetId)) return null
                val image = sculpts.peek(s.assetId) ?: return null
                val up = listOf(Geometry.upload(engine, Sculpt.build(image, s.type)))
                sculptCache[key] = up
                return up to null
            }
            meshes.request(s.assetId)
            val decoded = meshes.peek(s.assetId) ?: return null
            val lodKey = desiredLod ?: decoded.lods.keys.firstOrNull() ?: "high_lod"
            val cacheKey = s.assetId to lodKey
            val cached = meshCache[cacheKey]
            if (cached != null) return cached to decoded.skin
            val lodFaces = decoded.lods[lodKey] ?: decoded.faces
            val up = lodFaces.map { Geometry.upload(engine, it) }
            meshCache[cacheKey] = up
            return up to decoded.skin
        }
        return primCache.getOrPut(o.params) { PrimVolume.build(o.params).faces.map { Geometry.upload(engine, it) } } to null
    }

    private fun faceApp(o: SimObject, f: GpuFace): FaceAppearance? = if (o.isAvatar) null else o.textures?.face(f.faceIndex)

    private fun instanceFor(o: SimObject, f: GpuFace, tex: GpuTexture?, owned: MutableList<MaterialInstance>? = null): MaterialInstance {
        val app = faceApp(o, f) ?: (if (o.isAvatar) AVATAR_APPEARANCE else WHITE_APPEARANCE)
        val pbrId = o.renderMaterials[f.faceIndex] ?: app.materialId
        val animAffectsFace = o.textureAnim?.let { it.enabled && (it.face < 0 || it.face == f.faceIndex) } == true
        if (pbrId != null && renderMaterials != null) {
            renderMaterials.request(pbrId)
            val pbr = renderMaterials.peek(pbrId)
            if (pbr != null) {
                val baseTex = pbr.baseColorTexture?.let { gpuTextures.get(it)?.texture }
                val ormTex = pbr.metallicRoughnessTexture?.let { gpuTextures.get(it)?.texture }
                val emTex = pbr.emissiveTexture?.let { gpuTextures.get(it)?.texture }
                val mi = materials.pbrFace(app, pbr, baseTex, ormTex, emTex)
                return if (owned != null && animAffectsFace) {
                    createOwnedPbrInstance(app, pbr, baseTex, ormTex, emTex).also { owned += it }
                } else mi
            }
        }
        val blend = app.color[3] < 0.99f || (tex?.hasAlpha == true)
        if (owned != null && animAffectsFace) {
            return createOwnedFaceInstance(app, tex?.texture, blend).also { owned += it }
        }
        return materials.face(app, tex?.texture, blend, lighting)
    }

    private fun createOwnedFaceInstance(app: FaceAppearance, texture: Texture?, blend: Boolean): MaterialInstance {
        val isMask = app.alphaMode == FaceAppearance.ALPHA_MODE_MASK
        val mat = when {
            isMask -> materials.primMask
            app.alphaMode == FaceAppearance.ALPHA_MODE_NONE -> materials.prim
            blend -> materials.primBlend
            else -> materials.prim
        }
        return mat.createInstance().also { mi ->
            mi.setParameter("uColor", app.color[0], app.color[1], app.color[2], app.color[3])
            mi.setParameter("uGlow", app.glow)
            mi.setParameter("uFullbright", if (app.fullbright) 1f else 0f)
            if (isMask) mi.setParameter("uAlphaCutoff", app.alphaCutoff)
            mi.setParameter("uUseTexture", if (texture != null) 1f else 0f)
            mi.setParameter("uUvXform", app.repeatU, app.repeatV, app.offsetU, app.offsetV)
            mi.setParameter("uRotation", app.rotation)
            mi.setParameter("uTexture", texture ?: materials.white, materials.sampler)
            materials.applyLight(mi, lighting)
        }
    }

    private fun createOwnedPbrInstance(
        app: FaceAppearance,
        pbr: RenderMaterial,
        baseColorTex: Texture?,
        ormTex: Texture?,
        emissiveTex: Texture?,
    ): MaterialInstance = materials.primPbr.createInstance().also { mi ->
        mi.setParameter("uColor", pbr.baseColor[0], pbr.baseColor[1], pbr.baseColor[2], pbr.baseColor[3])
        mi.setParameter("uMetallic", pbr.metallic)
        mi.setParameter("uRoughness", pbr.roughness)
        mi.setParameter("uEmissive", pbr.emissive[0], pbr.emissive[1], pbr.emissive[2])
        mi.setParameter("uUseBaseColor", if (baseColorTex != null) 1f else 0f)
        mi.setParameter("uUseOrm", if (ormTex != null) 1f else 0f)
        mi.setParameter("uUseEmissive", if (emissiveTex != null) 1f else 0f)
        mi.setParameter("uAlphaMask", if (pbr.isMask) 1f else 0f)
        mi.setParameter("uAlphaCutoff", pbr.alphaCutoff)
        mi.setParameter("uUvXform", app.repeatU, app.repeatV, app.offsetU, app.offsetV)
        mi.setParameter("uRotation", app.rotation)
        mi.setParameter("uBaseColorTex", baseColorTex ?: materials.white, materials.sampler)
        mi.setParameter("uOrmTex", ormTex ?: materials.white, materials.sampler)
        mi.setParameter("uEmissiveTex", emissiveTex ?: materials.white, materials.sampler)
    }

    private fun buildDrawn(o: SimObject, sig: Int, faces: List<GpuFace>, lodName: String?, skin: LlMesh.MeshSkin?): Drawn? {
        if (faces.isEmpty()) return null
        val entity = EntityManager.get().create()
        tm.create(entity) // object transforms are set per frame
        val b = RenderableManager.Builder(faces.size)
        var minX = Float.MAX_VALUE; var minY = Float.MAX_VALUE; var minZ = Float.MAX_VALUE
        var maxX = -Float.MAX_VALUE; var maxY = -Float.MAX_VALUE; var maxZ = -Float.MAX_VALUE
        val apps = ArrayList<FaceAppearance?>()
        val owned = ArrayList<MaterialInstance>()
        val isRigged = skin != null && skin.jointNames.isNotEmpty() && faces.any { it.isRigged }
        for ((i, f) in faces.withIndex()) {
            apps += faceApp(o, f)
            b.geometry(i, RenderableManager.PrimitiveType.TRIANGLES, f.vb, f.ib, 0, f.indexCount)
            b.material(i, instanceFor(o, f, null, owned))
            val bx = f.bounds
            val ctr = bx.center; val h = bx.halfExtent
            minX = minOf(minX, ctr[0] - h[0]); minY = minOf(minY, ctr[1] - h[1]); minZ = minOf(minZ, ctr[2] - h[2])
            maxX = maxOf(maxX, ctr[0] + h[0]); maxY = maxOf(maxY, ctr[1] + h[1]); maxZ = maxOf(maxZ, ctr[2] + h[2])
        }
        b.boundingBox(Box((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2, (maxX - minX) / 2, (maxY - minY) / 2, (maxZ - minZ) / 2))
        if (isRigged && skin != null) {
            b.skinning(skin.jointNames.size)
        }
        b.culling(true).castShadows(false).receiveShadows(false)
        b.build(engine, entity)
        if (isRigged && skin != null) {
            val matrices = AvatarSkeleton.computeSkinningMatrices(skin)
            val buf = ByteBuffer.allocateDirect(matrices.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
            buf.put(matrices).flip()
            rm.setBonesAsMatrices(rm.getInstance(entity), buf, skin.jointNames.size, 0)
        }
        scene.addEntity(entity)
        return Drawn(entity, sig, faces, apps, lodName, isRigged, skin, o.textureAnim).also { it.ownedInstances.addAll(owned) }
    }

    /** Swap in textured or PBR material instances as textures and glTF materials finish downloading. */
    private fun refreshTextures(d: Drawn, o: SimObject) {
        val inst = rm.getInstance(d.entity)
        for ((i, app) in d.apps.withIndex()) {
            val f = d.faces[i]
            val pbrId = o.renderMaterials[f.faceIndex] ?: app?.materialId
            if (pbrId != null && renderMaterials != null) {
                renderMaterials.request(pbrId)
                val pbr = renderMaterials.peek(pbrId)
                if (pbr != null) {
                    val baseTex = pbr.baseColorTexture?.let { gpuTextures.get(it) }
                    val ormTex = pbr.metallicRoughnessTexture?.let { gpuTextures.get(it) }
                    val emTex = pbr.emissiveTexture?.let { gpuTextures.get(it) }
                    val pbrKey = "$pbrId:${baseTex != null}:${ormTex != null}:${emTex != null}"
                    if (d.appliedPbr[i] != pbrKey) {
                        val mi = instanceFor(o, f, null)
                        rm.setMaterialInstanceAt(inst, i, mi)
                        d.appliedPbr[i] = pbrKey
                    }
                    continue
                }
            }
            if (app == null || !app.hasTexture || d.applied[i] == app.textureId) continue
            val tex = gpuTextures.get(app.textureId) ?: continue
            val animAffectsFace = d.anim?.let { it.enabled && (it.face < 0 || it.face == f.faceIndex) } == true
            val ownedTarget = if (animAffectsFace) d.ownedInstances else null
            rm.setMaterialInstanceAt(inst, i, instanceFor(o, f, tex, ownedTarget))
            d.applied[i] = app.textureId
        }
    }

    private fun destroyDrawn(d: Drawn) {
        scene.removeEntity(d.entity)
        for (mi in d.ownedInstances) engine.destroyMaterialInstance(mi)
        d.ownedInstances.clear()
        engine.destroyEntity(d.entity)
        EntityManager.get().destroy(d.entity)
    }

    // ---- environment (sky, water, light) ------------------------------------------------------

    private var lastEnv = 0L
    private val envStart = System.nanoTime()

    private fun syncEnvironment(now: Long) {
        if (now - lastEnv < 1_000_000_000L && lastEnv != 0L) return
        lastEnv = now
        val sample = session.environment.value.sample(System.currentTimeMillis() / 1000.0)
        val water = session.region.value?.waterHeight ?: 20f
        val pixelAngle = (Math.toRadians(60.0) / viewportHeight.coerceAtLeast(1)).toFloat()
        environmentRenderer.update(sample, water, camPos, ((now - envStart) / 1e9).toFloat(), pixelAngle, lighting)
        materials.relight(lighting)
        val lm = engine.lightManager
        val sunInst = lm.getInstance(sunEntity)
        if (sunInst != 0) {
            lm.setColor(sunInst, lighting.lightColor[0], lighting.lightColor[1], lighting.lightColor[2])
            lm.setDirection(sunInst, -lighting.lightDir[0], -lighting.lightDir[1], -lighting.lightDir[2])
        }
        updateIndirectLight(lighting)
        skybox.setColor(lighting.sky[0], lighting.sky[1], lighting.sky[2], 1f)
    }

    // ---- particles -----------------------------------------------------------------------------

    private fun stepParticles(dt: Float) {
        val seen = HashSet<Long>()
        val groups = HashMap<Pair<UUID, Boolean>, ArrayList<ParticleSprite>>()
        for (id in particleObjects) {
            val o = session.scene.get(id) ?: continue
            val p = o.particles ?: continue
            val wt = session.scene.worldTransform(o) ?: continue
            val dx = wt.first.x - camPos[0]; val dy = wt.first.y - camPos[1]
            if (dx * dx + dy * dy > PARTICLE_DISTANCE * PARTICLE_DISTANCE) continue
            seen += o.localId
            val key = p.hashCode() * 31 + p.startColor.contentHashCode() + p.endColor.contentHashCode()
            var e = emitters[o.localId]
            if (e == null || e.first != key) { e = key to ParticleEmitter(p); emitters[o.localId] = e }
            e.second.step(dt, wt.first, wt.second)
            val sprites = e.second.sprites()
            if (sprites.isNotEmpty()) groups.getOrPut(p.textureId to p.emissive) { ArrayList() } += sprites
        }
        emitters.keys.retainAll(seen)
        val l = FloatArray(3); val u = FloatArray(3)
        camera.getLeftVector(l); camera.getUpVector(u)
        var total = 0
        // One batch per (texture, additive) pair; a batch with no live particles is emptied, not destroyed.
        for (key in groups.keys) if (key !in particleBatches && particleBatches.size < MAX_PARTICLE_BATCHES) {
            val mi = (if (key.second) materials.particleAdd else materials.particle).createInstance()
            mi.setParameter("uUseTexture", 0f); mi.setParameter("uTexture", materials.white, materials.sampler)
            particleBatches[key] = ParticleBatch(engine, scene, mi) to mi
        }
        for ((key, pair) in particleBatches) {
            val sprites = groups[key].orEmpty()
            // Use the particle's texture once it is available.
            if (key !in particleTextureApplied && key.first != FaceAppearance.NULL_ID && key.first != FaceAppearance.BLANK_ID) {
                val tex = gpuTextures.get(key.first)
                if (tex != null) { pair.second.setParameter("uUseTexture", 1f); pair.second.setParameter("uTexture", tex.texture, materials.sampler); particleTextureApplied += key }
            }
            pair.first.update(sprites, -l[0], -l[1], -l[2], u[0], u[1], u[2])
            total += sprites.size
        }
        stats = stats.copy(particles = total)
    }

    // ---- input ---------------------------------------------------------------------------------

    private inner class Touch : android.view.View.OnTouchListener {
        private var lastX = 0f; private var lastY = 0f; private var lastDist = 0f
        override fun onTouch(v: android.view.View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { lastX = e.x; lastY = e.y }
                MotionEvent.ACTION_POINTER_DOWN -> lastDist = spread(e)
                MotionEvent.ACTION_MOVE -> if (e.pointerCount >= 2) {
                    val d = spread(e)
                    if (lastDist > 0f) distance = (distance * lastDist / d).coerceIn(1.5f, 80f)
                    lastDist = d
                } else {
                    yaw -= (e.x - lastX) * 0.006f
                    pitch = (pitch + (e.y - lastY) * 0.004f).coerceIn(-0.2f, 1.45f)
                    lastX = e.x; lastY = e.y
                }
                MotionEvent.ACTION_POINTER_UP -> { lastX = e.x; lastY = e.y }
            }
            return true
        }
        private fun spread(e: MotionEvent): Float { val dx = e.getX(0) - e.getX(1); val dy = e.getY(0) - e.getY(1); return sqrt(dx * dx + dy * dy).coerceAtLeast(1f) }
    }

    // ---- teardown ------------------------------------------------------------------------------

    fun destroy() {
        if (destroyed) return
        stop()
        engine.flushAndWait() // let in-flight frames finish before resources go away
        for (d in drawn.values) destroyDrawn(d)
        drawn.clear()
        for (f in primCache.values.flatten() + meshCache.values.flatten() + sculptCache.values.flatten()) f.destroy(engine)
        primCache.clear(); meshCache.clear(); sculptCache.clear()
        for ((batch, mi) in particleBatches.values) { batch.destroy(); engine.destroyMaterialInstance(mi) }
        particleBatches.clear()
        gpuTextures.destroy()
        terrain.destroy()
        environmentRenderer.destroy()
        materials.destroy()
        indirectLight?.let { engine.destroyIndirectLight(it) }
        indirectLight = null
        scene.removeEntity(sunEntity)
        engine.destroyEntity(sunEntity)
        EntityManager.get().destroy(sunEntity)
        engine.destroySkybox(skybox)
        swapChain?.let { engine.destroySwapChain(it) }
        swapChain = null
        destroyed = true
        engine.destroyView(view); engine.destroyScene(scene); engine.destroyRenderer(renderer)
        engine.destroyCameraComponent(cameraEntity); EntityManager.get().destroy(cameraEntity)
        engine.destroy()
    }

    private companion object {
        const val MAX_DISTANCE = 192f
        const val PARTICLE_DISTANCE = 96f
        const val MAX_OBJECTS = 1500
        const val MAX_CREATE_PER_SYNC = 40
        const val MAX_PARTICLE_BATCHES = 12
        const val AVATAR_WIDTH = 0.55f
        const val AVATAR_HEIGHT = 1.8f
        val AVATAR_SHAPE = PrimParams(profileCurve = 0)
        val WHITE_APPEARANCE = FaceAppearance(FaceAppearance.NULL_ID, floatArrayOf(1f, 1f, 1f, 1f), 1f, 1f, 0f)
        val AVATAR_APPEARANCE = FaceAppearance(FaceAppearance.NULL_ID, floatArrayOf(0.85f, 0.65f, 0.45f, 1f), 1f, 1f, 0f)
    }
}
