package app.linkpoint.viewer.world

import android.content.Context
import app.linkpoint.core.scene.FaceAppearance
import app.linkpoint.core.scene.RenderMaterial
import com.google.android.filament.Engine
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.Texture
import com.google.android.filament.TextureSampler
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** How the world is lit. Replaced by the region's environment when one is known. */
class Lighting(
    /** Direction towards the light, world space (Z up). */
    var lightDir: FloatArray = floatArrayOf(0.4f, 0.3f, 0.85f),
    var lightColor: FloatArray = floatArrayOf(0.8f, 0.78f, 0.72f),
    var ambient: FloatArray = floatArrayOf(0.35f, 0.38f, 0.45f),
    var sky: FloatArray = floatArrayOf(0.36f, 0.56f, 0.86f),
)

/** Loads the precompiled materials from assets (built from the .mat files in android-kotlin/materials with matc). */
class Materials(private val engine: Engine, private val context: Context) {
    private fun load(name: String): Material {
        val bytes = context.assets.open("materials/$name.filamat").use { it.readBytes() }
        val buf = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder()).put(bytes).also { it.flip() }
        return Material.Builder().payload(buf, buf.remaining()).build(engine)
    }

    val prim = load("prim")
    val primBlend = load("prim_blend")
    val primMask = load("prim_mask")
    val primPbr = load("prim_pbr")
    val particle = load("particle")
    val particleAdd = load("particle_add")
    val flat = load("flat")
    /** Compiled from android-kotlin/materials/terrain.mat. */
    val terrain = load("terrain")
    /** Atmospheric sky dome and animated water, compiled from android-kotlin/materials/sky.mat and water.mat. */
    val sky = load("sky")
    val water = load("water")

    /** A 1x1 white texture bound to every sampler that has no real texture, so shaders can always sample. */
    val white: Texture = Texture.Builder().width(1).height(1).levels(1).sampler(Texture.Sampler.SAMPLER_2D)
        .format(Texture.InternalFormat.RGBA8).build(engine).also {
            val px = ByteBuffer.allocateDirect(4).order(ByteOrder.nativeOrder()).put(byteArrayOf(-1, -1, -1, -1)).also { b -> b.flip() }
            it.setImage(engine, 0, Texture.PixelBufferDescriptor(px, Texture.Format.RGBA, Texture.Type.UBYTE))
        }
    val sampler = TextureSampler(TextureSampler.MinFilter.LINEAR_MIPMAP_LINEAR, TextureSampler.MagFilter.LINEAR, TextureSampler.WrapMode.REPEAT)

    private val instances = HashMap<String, MaterialInstance>()
    private val pbrInstances = HashMap<String, MaterialInstance>()

    /** A shared material instance for one face appearance (colour, glow, alpha mode, texture and its transform). */
    fun face(app: FaceAppearance, texture: Texture?, blend: Boolean, light: Lighting): MaterialInstance {
        val isMask = app.alphaMode == FaceAppearance.ALPHA_MODE_MASK
        val mode = when {
            isMask -> "mask"
            app.alphaMode == FaceAppearance.ALPHA_MODE_NONE -> "opaque"
            blend -> "blend"
            else -> "opaque"
        }
        val key = "$mode|${app.color.joinToString(",")}|${app.glow}|${app.fullbright}|${app.alphaCutoff}|${texture?.nativeObject}|${app.repeatU}|${app.repeatV}|${app.offsetU}|${app.offsetV}|${app.rotation}"
        return instances.getOrPut(key) {
            val mat = when (mode) {
                "mask" -> primMask
                "blend" -> primBlend
                else -> prim
            }
            mat.createInstance().also { mi ->
                mi.setParameter("uColor", app.color[0], app.color[1], app.color[2], app.color[3])
                mi.setParameter("uGlow", app.glow)
                mi.setParameter("uFullbright", if (app.fullbright) 1f else 0f)
                if (isMask) mi.setParameter("uAlphaCutoff", app.alphaCutoff)
                mi.setParameter("uUseTexture", if (texture != null) 1f else 0f)
                mi.setParameter("uUvXform", app.repeatU, app.repeatV, app.offsetU, app.offsetV)
                mi.setParameter("uRotation", app.rotation)
                mi.setParameter("uTexture", texture ?: white, sampler)
                applyLight(mi, light)
            }
        }
    }

    /** A shared lit PBR material instance for a glTF RenderMaterial (ExtraParams 0x80). */
    fun pbrFace(
        app: FaceAppearance,
        pbr: RenderMaterial,
        baseColorTex: Texture?,
        ormTex: Texture?,
        emissiveTex: Texture?,
    ): MaterialInstance {
        val key = "pbr|${pbr.baseColor.joinToString(",")}|${pbr.metallic}|${pbr.roughness}|${pbr.emissive.joinToString(",")}|${pbr.alphaMode}|${pbr.alphaCutoff}|${baseColorTex?.nativeObject}|${ormTex?.nativeObject}|${emissiveTex?.nativeObject}|${app.repeatU}|${app.repeatV}|${app.offsetU}|${app.offsetV}|${app.rotation}"
        return pbrInstances.getOrPut(key) {
            primPbr.createInstance().also { mi ->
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
                mi.setParameter("uBaseColorTex", baseColorTex ?: white, sampler)
                mi.setParameter("uOrmTex", ormTex ?: white, sampler)
                mi.setParameter("uEmissiveTex", emissiveTex ?: white, sampler)
            }
        }
    }

    fun applyLight(mi: MaterialInstance, l: Lighting) {
        mi.setParameter("uLightDir", l.lightDir[0], l.lightDir[1], l.lightDir[2])
        mi.setParameter("uLightColor", l.lightColor[0], l.lightColor[1], l.lightColor[2])
        mi.setParameter("uAmbientColor", l.ambient[0], l.ambient[1], l.ambient[2])
    }

    /** Re-apply the lighting to every cached face instance (when the environment changes). */
    fun relight(l: Lighting) { for (mi in instances.values) applyLight(mi, l) }

    fun destroy() {
        for (mi in instances.values) engine.destroyMaterialInstance(mi)
        instances.clear()
        for (mi in pbrInstances.values) engine.destroyMaterialInstance(mi)
        pbrInstances.clear()
        engine.destroyTexture(white)
        for (m in listOf(prim, primBlend, primMask, primPbr, particle, particleAdd, flat, terrain, sky, water)) engine.destroyMaterial(m)
    }
}
