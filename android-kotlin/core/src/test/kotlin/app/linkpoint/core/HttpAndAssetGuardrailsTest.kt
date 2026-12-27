package app.linkpoint.core

import app.linkpoint.core.image.TextureFetcher
import app.linkpoint.core.net.HttpResponse
import app.linkpoint.core.net.HttpSecurityPolicy
import app.linkpoint.core.net.UrlConnectionHttp
import app.linkpoint.core.scene.MeshFetcher
import app.linkpoint.core.scene.SculptFetcher
import com.sun.net.httpserver.HttpServer
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.Deflater
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class HttpAndAssetGuardrailsTest {

    private fun j2kFixture(): ByteArray =
        File(javaClass.getResource("/j2k/rev5.j2k")!!.toURI()).readBytes()

    private fun minimalMeshAsset(): ByteArray {
        val out = ByteArrayOutputStream()
        fun raw(vararg b: Int) = b.forEach { out.write(it) }
        fun i32(v: Int) = out.write(ByteBuffer.allocate(4).putInt(v).array())
        fun key(k: String) { raw('k'.code); i32(k.length); out.write(k.toByteArray()) }
        fun intVal(v: Int) { raw('i'.code); i32(v) }
        fun real(v: Double) { raw('r'.code); out.write(ByteBuffer.allocate(8).putDouble(v).array()) }
        fun bin(b: ByteArray) { raw('b'.code); i32(b.size); out.write(b) }
        fun u16s(vararg v: Int): ByteArray {
            val o = ByteArrayOutputStream()
            for (x in v) { o.write(x and 0xFF); o.write(x ushr 8) }
            return o.toByteArray()
        }

        raw('['.code); i32(1); raw('{'.code); i32(3)
        key("Position"); bin(u16s(0, 0, 0, 65535, 0, 0, 0, 65535, 0))
        key("TriangleList"); bin(u16s(0, 1, 2))
        key("PositionDomain"); raw('{'.code); i32(2)
        key("Min"); raw('['.code); i32(3); real(-0.5); real(-0.5); real(-0.5); raw(']'.code)
        key("Max"); raw('['.code); i32(3); real(0.5); real(0.5); real(0.5); raw(']'.code)
        raw('}'.code); raw('}'.code); raw(']'.code)

        val sub = out.toByteArray()
        val deflater = Deflater().apply { setInput(sub); finish() }
        val compOut = ByteArrayOutputStream()
        val buf = ByteArray(1024)
        while (!deflater.finished()) compOut.write(buf, 0, deflater.deflate(buf))
        deflater.end()
        val block = compOut.toByteArray()

        out.reset()
        raw('{'.code); i32(1)
        key("high_lod"); raw('{'.code); i32(2)
        key("offset"); intVal(0)
        key("size"); intVal(block.size)
        raw('}'.code); raw('}'.code)
        return out.toByteArray() + block
    }

    @Test
    fun redirectPreservesRangeAndAcceptHeaders() = runBlocking {
        var redirectedRange: String? = null
        var redirectedAccept: String? = null
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        try {
            server.createContext("/start") { ex ->
                ex.responseHeaders.add("Location", "/final")
                ex.sendResponseHeaders(302, -1)
                ex.close()
            }
            server.createContext("/final") { ex ->
                redirectedRange = ex.requestHeaders.getFirst("Range")
                redirectedAccept = ex.requestHeaders.getFirst("Accept")
                val payload = "partial-asset-bytes".toByteArray()
                ex.sendResponseHeaders(206, payload.size.toLong())
                ex.responseBody.use { it.write(payload) }
            }
            server.start()

            val port = server.address.port
            val http = UrlConnectionHttp()
            val resp = http.get(
                "http://127.0.0.1:$port/start",
                headers = mapOf("Range" to "bytes=0-1023", "Accept" to "image/x-j2c"),
            )
            assertEquals(206, resp.status)
            assertEquals("partial-asset-bytes", resp.text)
            assertEquals("bytes=0-1023", redirectedRange)
            assertEquals("image/x-j2c", redirectedAccept)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun redirect307PreservesPostMethodBodyAndHeaders() = runBlocking {
        var finalMethod: String? = null
        var finalBody: String? = null
        var finalAccept: String? = null
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        try {
            server.createContext("/post-start") { ex ->
                ex.requestBody.readBytes()
                ex.responseHeaders.add("Location", "/post-final")
                ex.sendResponseHeaders(307, -1)
                ex.close()
            }
            server.createContext("/post-final") { ex ->
                finalMethod = ex.requestMethod
                finalBody = ex.requestBody.readBytes().toString(Charsets.UTF_8)
                finalAccept = ex.requestHeaders.getFirst("Accept")
                val payload = "ok".toByteArray()
                ex.sendResponseHeaders(200, payload.size.toLong())
                ex.responseBody.use { it.write(payload) }
            }
            server.start()

            val port = server.address.port
            val http = UrlConnectionHttp()
            val resp = http.post(
                "http://127.0.0.1:$port/post-start",
                body = "<llsd><undef /></llsd>".toByteArray(),
                contentType = "application/llsd+xml",
                headers = mapOf("Accept" to "application/llsd+xml"),
            )
            assertEquals(200, resp.status)
            assertEquals("POST", finalMethod)
            assertEquals("<llsd><undef /></llsd>", finalBody)
            assertEquals("application/llsd+xml", finalAccept)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun redirectLoopIsBoundedByMaxRedirects() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        try {
            server.createContext("/loop") { ex ->
                ex.responseHeaders.add("Location", "/loop")
                ex.sendResponseHeaders(302, -1)
                ex.close()
            }
            server.start()

            val http = UrlConnectionHttp(HttpSecurityPolicy(allowCleartext = true, maxRedirects = 3))
            try {
                http.get("http://127.0.0.1:${server.address.port}/loop")
                fail("Expected IOException when redirect limit is exceeded")
            } catch (e: IOException) {
                assertTrue(e.message!!.contains("Too many redirects"))
            }
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun cleartextPolicyIsPerGridNotGlobal() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        try {
            server.createContext("/cap") { ex ->
                val payload = "cap-ok".toByteArray()
                ex.sendResponseHeaders(200, payload.size.toLong())
                ex.responseBody.use { it.write(payload) }
            }
            server.start()
            val url = "http://127.0.0.1:${server.address.port}/cap"

            // Default policy allows http:// capability URLs verbatim.
            val permissive = UrlConnectionHttp()
            assertEquals("cap-ok", permissive.get(url).text)

            // Strict-TLS per-grid policy rejects cleartext http:// without rewriting.
            val strict = UrlConnectionHttp(HttpSecurityPolicy(allowCleartext = false))
            try {
                strict.get(url)
                fail("Expected IOException for cleartext URL under strict per-grid policy")
            } catch (e: IOException) {
                assertTrue(e.message!!.contains("Cleartext HTTP"))
            }
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun meshFetcherDoesNotPersistentlyCacheFailures() = runBlocking {
        val id = UUID.randomUUID()
        val meshBytes = minimalMeshAsset()
        val calls = AtomicInteger(0)
        val http = FakeHttp { _, _ ->
            if (calls.incrementAndGet() == 1) HttpResponse(503, ByteArray(0))
            else HttpResponse(200, meshBytes)
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val fetcher = MeshFetcher(http, scope, { "http://sim.test/GetMesh2" })
            val first = fetcher.request(id)!!.await()
            assertTrue(first.isFailure)
            assertNotNull(fetcher.failure(id))
            assertNull(fetcher.peek(id))

            // Second request must retry instead of returning cached failure.
            val second = fetcher.request(id)!!.await()
            assertTrue(second.isSuccess)
            assertEquals(2, calls.get())
            assertNotNull(fetcher.peek(id))
            assertNull(fetcher.failure(id))
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun sculptFetcherDoesNotPersistentlyCacheFailures() = runBlocking {
        val id = UUID.randomUUID()
        val j2kBytes = j2kFixture()
        val calls = AtomicInteger(0)
        val http = FakeHttp { _, _ ->
            if (calls.incrementAndGet() == 1) HttpResponse(503, ByteArray(0))
            else HttpResponse(200, j2kBytes)
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val fetcher = SculptFetcher(http, scope, { "http://sim.test/GetTexture" })
            assertTrue(fetcher.request(id))
            val deadline1 = System.currentTimeMillis() + 5_000
            while (fetcher.failure(id) == null && System.currentTimeMillis() < deadline1) delay(10)
            assertNotNull(fetcher.failure(id))
            assertNull(fetcher.peek(id))

            // Retry must succeed after transient failure is evicted.
            assertTrue(fetcher.request(id))
            val deadline2 = System.currentTimeMillis() + 5_000
            while (fetcher.peek(id) == null && System.currentTimeMillis() < deadline2) delay(10)
            assertNotNull(fetcher.peek(id))
            assertEquals(2, calls.get())
            assertNull(fetcher.failure(id))
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun textureFetcherDoesNotPersistentlyCacheFailures() = runBlocking {
        val id = UUID.randomUUID()
        val j2kBytes = j2kFixture()
        val calls = AtomicInteger(0)
        val http = FakeHttp { _, _ ->
            if (calls.incrementAndGet() == 1) HttpResponse(503, ByteArray(0))
            else HttpResponse(200, j2kBytes)
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val fetcher = TextureFetcher(http, scope, { "http://sim.test/GetTexture" })
            assertTrue(fetcher.request(id))
            val deadline1 = System.currentTimeMillis() + 5_000
            while (fetcher.failure(id) == null && System.currentTimeMillis() < deadline1) delay(10)
            assertNotNull(fetcher.failure(id))
            assertNull(fetcher.peek(id))

            // Retry must succeed after transient failure is evicted.
            assertTrue(fetcher.request(id))
            val deadline2 = System.currentTimeMillis() + 5_000
            while (fetcher.peek(id) == null && System.currentTimeMillis() < deadline2) delay(10)
            val tex = fetcher.peek(id)
            assertNotNull(tex)
            assertEquals(61, tex!!.width)
            assertEquals(2, calls.get())
            assertNull(fetcher.failure(id))
        } finally {
            scope.cancel()
        }
    }
}
