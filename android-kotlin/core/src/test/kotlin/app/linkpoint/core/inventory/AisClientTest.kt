package app.linkpoint.core.inventory

import app.linkpoint.core.llsd.Llsd
import app.linkpoint.core.llsd.asLlsdList
import app.linkpoint.core.llsd.asLlsdMap
import app.linkpoint.core.net.UrlConnectionHttp
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AisClientTest {

    @Test
    fun testTransportThrowsCapabilityUnavailableOn405And501() = runBlocking {
        val transport405 = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(405, "Method Not Allowed")
        }
        val transport501 = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(501, "Not Implemented")
        }

        try {
            transport405.execute("MOVE", "http://grid.example/ais/category/123")
            fail("Expected AisCapabilityUnavailableException for HTTP 405")
        } catch (e: AisCapabilityUnavailableException) {
            assertEquals(405, e.statusCode)
            assertTrue(e.message!!.contains("MOVE"))
        }

        try {
            transport501.execute("COPY", "http://grid.example/ais/category/123")
            fail("Expected AisCapabilityUnavailableException for HTTP 501")
        } catch (e: AisCapabilityUnavailableException) {
            assertEquals(501, e.statusCode)
            assertTrue(e.message!!.contains("COPY"))
        }
    }

    @Test
    fun testAisClientThrowsCapabilityUnavailableExceptionOnWebDavVerbError() = runBlocking {
        val transport = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(405, "Method Not Allowed")
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        try {
            aisClient.copyCategory("folder-1", "folder-2")
            fail("Expected AisCapabilityUnavailableException")
        } catch (e: AisCapabilityUnavailableException) {
            assertEquals(405, e.statusCode)
        }

        try {
            aisClient.moveCategory("folder-1", "folder-2")
            fail("Expected AisCapabilityUnavailableException")
        } catch (e: AisCapabilityUnavailableException) {
            assertEquals(405, e.statusCode)
        }
    }

    @Test
    fun testCreateFolderSendsLlsdXmlAndParsesCategoryId() = runBlocking {
        val parentUuid = UUID.randomUUID()
        val createdUuid = UUID.randomUUID()
        var capturedContentType: String? = null
        var capturedAccept: String? = null
        var capturedBody: String? = null

        val llsdResponse = Llsd.toXml(
            mapOf(
                "_embedded" to mapOf(
                    "categories" to mapOf(
                        createdUuid.toString() to mapOf(
                            "category_id" to createdUuid,
                            "name" to "Outfits",
                        ),
                    ),
                ),
            ),
        )
        val transport = OkHttpAisTransport { method, _, body, headers ->
            assertEquals("POST", method)
            capturedContentType = headers["Content-Type"]
            capturedAccept = headers["Accept"]
            capturedBody = body
            AisHttpResponse(200, llsdResponse)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.createFolder(parentUuid.toString(), "Outfits", 46)
        assertEquals(createdUuid.toString(), resultId)
        assertEquals("application/llsd+xml", capturedContentType)
        assertEquals("application/llsd+xml", capturedAccept)

        val parsedReq = Llsd.parseXml(capturedBody!!).asLlsdMap()!!
        val cat = parsedReq["categories"].asLlsdList()!!.single().asLlsdMap()!!
        assertEquals("Outfits", cat["name"])
        assertEquals(46, cat["type_default"])
        assertEquals(parentUuid, cat["parent_id"])
    }

    @Test
    fun testPostInventoryDeserializesEmbeddedLlsdItemPayload() = runBlocking {
        val itemUuid = UUID.randomUUID()
        val assetUuid = UUID.randomUUID()
        val llsdResponseBody = Llsd.toXml(
            mapOf(
                "_embedded" to mapOf(
                    "items" to listOf(
                        mapOf(
                            "item_id" to itemUuid,
                            "name" to "New Item",
                            "asset_id" to assetUuid,
                        ),
                    ),
                ),
            ),
        )

        val transport = OkHttpAisTransport { _, _, _, headers ->
            assertEquals("application/llsd+xml", headers["Content-Type"])
            assertEquals("application/llsd+xml", headers["Accept"])
            AisHttpResponse(200, llsdResponseBody)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val reqXml = Llsd.toXml(mapOf("name" to "New Item"))
        val resultId = aisClient.postInventory("folder-1", reqXml)
        assertEquals(itemUuid.toString(), resultId)
    }

    @Test
    fun testPostInventoryDeserializesEmbeddedLlsdLinkPayload() = runBlocking {
        val linkUuid = UUID.randomUUID()
        val targetUuid = UUID.randomUUID()
        val llsdResponseBody = Llsd.toXml(
            mapOf(
                "_embedded" to mapOf(
                    "links" to listOf(
                        mapOf(
                            "item_id" to linkUuid,
                            "target_id" to targetUuid,
                        ),
                    ),
                ),
            ),
        )

        val transport = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(200, llsdResponseBody)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", Llsd.toXml(mapOf("target" to targetUuid)))
        assertEquals(linkUuid.toString(), resultId)
    }

    @Test
    fun testPostInventoryHandlesCustomVendorLlsdEmbeddedMap() = runBlocking {
        val customId = UUID.randomUUID()
        val llsdResponseBody = Llsd.toXml(
            mapOf(
                "_embedded" to mapOf(
                    "custom_item_key" to listOf(
                        mapOf("item_id" to customId),
                    ),
                ),
            ),
        )

        val transport = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(200, llsdResponseBody)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", Llsd.toXml(mapOf("name" to "Custom")))
        assertEquals(customId.toString(), resultId)
    }

    @Test
    fun testIncrementCofVersionPostsLlsdXmlAndParsesVersion() = runBlocking {
        var capturedUrl: String? = null
        var capturedContentType: String? = null
        val transport = OkHttpAisTransport { method, url, body, headers ->
            assertEquals("POST", method)
            capturedUrl = url
            capturedContentType = headers["Content-Type"]
            assertTrue(Llsd.parseXml(body!!).asLlsdMap()!!.isEmpty())
            AisHttpResponse(200, Llsd.toXml(mapOf("cof_version" to 17)))
        }
        val aisClient = AisClient(
            transport = transport,
            capabilityUrl = "http://grid.example/ais",
            incrementCofCapabilityUrl = "http://grid.example/cap/increment-cof",
        )

        assertEquals(17, aisClient.incrementCofVersion())
        assertEquals("http://grid.example/cap/increment-cof", capturedUrl)
        assertEquals("application/llsd+xml", capturedContentType)

        val noCofClient = AisClient(transport, "http://grid.example/ais")
        try {
            noCofClient.incrementCofVersion()
            fail("Expected AisCapabilityUnavailableException when IncrementCOFVersion URL is absent")
        } catch (e: AisCapabilityUnavailableException) {
            assertEquals(501, e.statusCode)
        }
    }

    @Test
    fun testUrlConnectionHttpExecutesWebDavCopyMovePatchAndDelete() = runBlocking {
        val seenMethods = CopyOnWriteArrayList<String>()
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val serverThread = Thread {
            repeat(4) {
                server.accept().use { sock ->
                    val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.ISO_8859_1))
                    val requestLine = reader.readLine() ?: return@use
                    seenMethods += requestLine.substringBefore(' ')
                    var contentLength = 0
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("Content-Length:", ignoreCase = true)) {
                            contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                        }
                    }
                    if (contentLength > 0) {
                        val chars = CharArray(contentLength)
                        var read = 0
                        while (read < contentLength) {
                            val n = reader.read(chars, read, contentLength - read)
                            if (n < 0) break
                            read += n
                        }
                    }
                    val respXml = Llsd.toXml(mapOf("id" to "ok-id")).toByteArray(Charsets.UTF_8)
                    val out = sock.getOutputStream()
                    out.write(
                        ("HTTP/1.1 200 OK\r\nContent-Type: application/llsd+xml\r\nContent-Length: ${respXml.size}\r\nConnection: close\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    out.write(respXml)
                    out.flush()
                }
            }
        }.apply { isDaemon = true; start() }

        try {
            val base = "http://127.0.0.1:${server.localPort}/ais"
            val client = AisClient(HttpAisTransport(UrlConnectionHttp()), base)
            assertEquals("ok-id", client.copyCategory("cat-1", "cat-2"))
            assertEquals("ok-id", client.moveCategory("cat-1", "cat-2"))
            assertTrue(client.patchCategory("cat-1", mapOf("name" to "Renamed")))
            assertTrue(client.deleteFolder("cat-1"))
            serverThread.join(5_000)
            assertEquals(listOf("COPY", "MOVE", "PATCH", "DELETE"), seenMethods.toList())
        } finally {
            server.close()
        }
    }

    @Test
    fun testCreateFolderSendsLlsdXmlPayloadAndContentType() = runBlocking {
        var capturedContentType: String? = null
        var capturedAccept: String? = null
        var capturedBody: String? = null
        val parentUuid = "11111111-2222-3333-4444-555555555555"
        val createdUuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        val llsdResponse = app.linkpoint.core.llsd.Llsd.toXml(
            mapOf("category_id" to java.util.UUID.fromString(createdUuid))
        )

        val transport = OkHttpAisTransport { method, url, body, headers ->
            assertEquals("POST", method)
            assertEquals("http://grid.example/ais/category/$parentUuid", url)
            capturedContentType = headers["Content-Type"]
            capturedAccept = headers["Accept"]
            capturedBody = body
            AisHttpResponse(200, llsdResponse)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.createFolder(parentUuid, "Outfits", 46)
        assertEquals(createdUuid, resultId)
        assertEquals("application/llsd+xml", capturedContentType)
        assertEquals("application/llsd+xml", capturedAccept)
        val parsed = app.linkpoint.core.llsd.Llsd.parseXml(capturedBody!!) as Map<*, *>
        val categories = parsed["categories"] as List<*>
        val cat = categories.single() as Map<*, *>
        assertEquals("Outfits", cat["name"])
        assertEquals(46, cat["type_default"])
        assertEquals(java.util.UUID.fromString(parentUuid), cat["parent_id"])
    }

    @Test
    fun testPostInventoryUsesLlsdXmlContentType() = runBlocking {
        var capturedContentType: String? = null
        var capturedAccept: String? = null
        val transport = OkHttpAisTransport { _, _, _, headers ->
            capturedContentType = headers["Content-Type"]
            capturedAccept = headers["Accept"]
            AisHttpResponse(200, Llsd.toXml(mapOf("item_id" to "item-123")))
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", "<llsd><map /></llsd>")
        assertEquals("item-123", resultId)
        assertEquals("application/llsd+xml", capturedContentType)
        assertEquals("application/llsd+xml", capturedAccept)
    }
}
