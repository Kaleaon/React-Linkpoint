package app.linkpoint.core.scene

import app.linkpoint.core.net.Http
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.intOrNull

/** Parsed glTF 2.0 metallic-roughness PBR material fetched from Second Life's RenderMaterials / ViewerAsset cap. */
data class RenderMaterial(
    val baseColor: FloatArray = floatArrayOf(1f, 1f, 1f, 1f),
    val metallic: Float = 0f,
    val roughness: Float = 1f,
    val emissive: FloatArray = floatArrayOf(0f, 0f, 0f),
    /** "OPAQUE", "MASK", or "BLEND". */
    val alphaMode: String = "OPAQUE",
    val alphaCutoff: Float = 0.5f,
    val doubleSided: Boolean = false,
    val baseColorTexture: UUID? = null,
    val metallicRoughnessTexture: UUID? = null,
    val normalTexture: UUID? = null,
    val emissiveTexture: UUID? = null,
) {
    val isMask: Boolean get() = alphaMode.equals("MASK", ignoreCase = true)
    val isBlend: Boolean get() = alphaMode.equals("BLEND", ignoreCase = true)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; isLenient = true }

        /** Parse a Second Life glTF 2.0 material JSON document (from RenderMaterials or ViewerAsset). */
        fun parseGltf(raw: ByteArray): RenderMaterial? = try {
            val root = json.parseToJsonElement(String(raw, Charsets.UTF_8)) as? JsonObject ?: return null
            val materials = root["materials"] as? JsonArray
            val mat = (materials?.firstOrNull() as? JsonObject) ?: root
            val pbr = mat["pbrMetallicRoughness"] as? JsonObject
            val textures = root["textures"] as? JsonArray
            val images = root["images"] as? JsonArray

            fun resolveTex(info: JsonObject?): UUID? {
                val idx = (info?.get("index") as? JsonPrimitive)?.intOrNull ?: return null
                val texObj = textures?.getOrNull(idx) as? JsonObject ?: return null
                val srcIdx = (texObj["source"] as? JsonPrimitive)?.intOrNull ?: return null
                val imgObj = images?.getOrNull(srcIdx) as? JsonObject ?: return null
                val uri = (imgObj["uri"] as? JsonPrimitive)?.contentOrNull ?: return null
                val cleaned = uri.replace(Regex("^(?:asset|sl|uuid):(?://)?", RegexOption.IGNORE_CASE), "")
                return runCatching { UUID.fromString(cleaned) }.getOrNull()
            }

            fun floats(arr: JsonArray?, fallback: FloatArray): FloatArray {
                if (arr == null || arr.size < fallback.size) return fallback
                return FloatArray(fallback.size) { i -> (arr[i] as? JsonPrimitive)?.floatOrNull ?: fallback[i] }
            }

            val baseColor = floats(pbr?.get("baseColorFactor") as? JsonArray, floatArrayOf(1f, 1f, 1f, 1f))
            val metallic = (pbr?.get("metallicFactor") as? JsonPrimitive)?.floatOrNull ?: 1f
            val roughness = (pbr?.get("roughnessFactor") as? JsonPrimitive)?.floatOrNull ?: 1f
            val emissive = floats(mat["emissiveFactor"] as? JsonArray, floatArrayOf(0f, 0f, 0f))
            val alphaMode = (mat["alphaMode"] as? JsonPrimitive)?.contentOrNull ?: "OPAQUE"
            val alphaCutoff = (mat["alphaCutoff"] as? JsonPrimitive)?.floatOrNull ?: 0.5f
            val doubleSided = (mat["doubleSided"] as? JsonPrimitive)?.booleanOrNull ?: false

            RenderMaterial(
                baseColor = baseColor,
                metallic = metallic.coerceIn(0f, 1f),
                roughness = roughness.coerceIn(0.04f, 1f),
                emissive = emissive,
                alphaMode = alphaMode,
                alphaCutoff = alphaCutoff.coerceIn(0f, 1f),
                doubleSided = doubleSided,
                baseColorTexture = resolveTex(pbr?.get("baseColorTexture") as? JsonObject),
                metallicRoughnessTexture = resolveTex(pbr?.get("metallicRoughnessTexture") as? JsonObject),
                normalTexture = resolveTex(mat["normalTexture"] as? JsonObject),
                emissiveTexture = resolveTex(mat["emissiveTexture"] as? JsonObject),
            )
        } catch (_: Exception) {
            null
        }
    }
}

/**
 * Fetches glTF 2.0 PBR materials via the simulator's `RenderMaterials` or `ViewerAsset` capability.
 */
class RenderMaterialFetcher(
    private val http: Http,
    private val scope: CoroutineScope,
    private val capability: () -> String?,
    maxConcurrent: Int = 4,
) {
    private val gate = Semaphore(maxConcurrent)
    private val cache = ConcurrentHashMap<UUID, Deferred<Result<RenderMaterial>>>()

    fun peek(id: UUID): RenderMaterial? {
        val d = cache[id] ?: return null
        if (!d.isCompleted) return null
        return d.getCompleted().getOrNull()
    }

    fun request(id: UUID): Deferred<Result<RenderMaterial>>? {
        cache[id]?.let { return it }
        val cap = capability() ?: return null
        val job = scope.async {
            gate.withPermit {
                runCatching {
                    val sep = if (cap.contains('?')) '&' else '?'
                    val r = http.get("$cap${sep}material_id=$id", mapOf("Accept" to "application/json, application/llsd+binary"), 30_000)
                    if (!r.ok) throw java.io.IOException("Material $id: HTTP ${r.status}")
                    RenderMaterial.parseGltf(r.body) ?: throw IllegalArgumentException("Unparseable material $id")
                }
            }
        }
        val prior = cache.putIfAbsent(id, job)
        if (prior != null) { job.cancel(); return prior }
        return job
    }

    fun clear() { cache.clear() }
}
