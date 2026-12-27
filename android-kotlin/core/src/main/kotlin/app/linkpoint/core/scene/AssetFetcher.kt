package app.linkpoint.core.scene

import app.linkpoint.core.net.Http
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/**
 * Downloads mesh assets from the region's GetMesh2/GetMesh capability and decodes them. Successful
 * results are cached; failed downloads are evicted so transient failures can be retried.
 */
class MeshFetcher(
    private val http: Http,
    private val scope: CoroutineScope,
    private val capability: () -> String?,
    maxConcurrent: Int = 4,
) {
    private val gate = Semaphore(maxConcurrent)
    private val cache = ConcurrentHashMap<UUID, Deferred<Result<LlMesh.Decoded>>>()
    private val lastFailure = ConcurrentHashMap<UUID, Throwable>()

    /** The decoded mesh if it has arrived, null while pending, failed or unavailable. */
    fun peek(id: UUID): LlMesh.Decoded? {
        val d = cache[id] ?: return null
        if (!d.isCompleted) return null
        return d.getCompleted().getOrNull()
    }

    /** Start (or join) the download. Call every frame for visible meshes; it is cheap once started. */
    fun request(id: UUID): Deferred<Result<LlMesh.Decoded>>? {
        cache[id]?.let { return it }
        val cap = capability() ?: return null
        lateinit var job: Deferred<Result<LlMesh.Decoded>>
        job = scope.async(start = CoroutineStart.LAZY) {
            gate.withPermit {
                runCatching {
                    val sep = if (cap.contains('?')) '&' else '?'
                    val r = http.get("$cap${sep}mesh_id=$id", mapOf("Accept" to "application/vnd.ll.mesh"), 60_000)
                    if (!r.ok) throw java.io.IOException("Mesh $id: HTTP ${r.status}")
                    LlMesh.decode(r.body)
                }.also { res ->
                    res.onSuccess { lastFailure.remove(id) }
                    res.onFailure { ex ->
                        lastFailure[id] = ex
                        cache.remove(id, job)
                    }
                }
            }
        }
        val prior = cache.putIfAbsent(id, job)
        if (prior != null) { job.cancel(); return prior }
        job.start()
        return job
    }

    fun failure(id: UUID): Throwable? = lastFailure[id]

    fun clear() { cache.clear(); lastFailure.clear() }
}

/**
 * Downloads sculpt maps (JPEG 2000 textures) and decodes them at the small size sculpt geometry
 * needs. Successful decoded images are kept; failed downloads are evicted so transient failures
 * can be retried.
 */
class SculptFetcher(
    private val http: Http,
    private val scope: CoroutineScope,
    private val capability: () -> String?,
    private val maxDimension: Int = 64,
) {
    private val gate = Semaphore(2)
    private val cache = ConcurrentHashMap<UUID, Deferred<Result<app.linkpoint.core.image.J2kImage>>>()
    private val lastFailure = ConcurrentHashMap<UUID, Throwable>()

    fun peek(id: UUID): app.linkpoint.core.image.J2kImage? {
        val d = cache[id] ?: return null
        return if (d.isCompleted) d.getCompleted().getOrNull() else null
    }

    fun failure(id: UUID): Throwable? = lastFailure[id]

    fun request(id: UUID): Boolean {
        if (cache.containsKey(id)) return true
        val cap = capability() ?: return false
        lateinit var job: Deferred<Result<app.linkpoint.core.image.J2kImage>>
        job = scope.async(kotlinx.coroutines.Dispatchers.Default, start = CoroutineStart.LAZY) {
            gate.withPermit {
                runCatching {
                    val sep = if (cap.contains('?')) '&' else '?'
                    val r = http.get("$cap${sep}texture_id=$id", mapOf("Accept" to "image/x-j2c"), 60_000)
                    if (!r.ok) throw java.io.IOException("Sculpt map $id: HTTP ${r.status}")
                    var d = 0
                    var m = app.linkpoint.core.image.J2kHeader.size(r.body)?.let { maxOf(it.first, it.second) } ?: 0
                    while (m > maxDimension) { m = (m + 1) / 2; d++ }
                    app.linkpoint.core.image.J2kDecoder.decode(r.body, d)
                }.also { res ->
                    res.onSuccess { lastFailure.remove(id) }
                    res.onFailure { ex ->
                        lastFailure[id] = ex
                        cache.remove(id, job)
                    }
                }
            }
        }
        val prior = cache.putIfAbsent(id, job)
        if (prior != null) { job.cancel(); return true }
        job.start()
        return true
    }

    fun clear() { cache.clear(); lastFailure.clear() }
}
