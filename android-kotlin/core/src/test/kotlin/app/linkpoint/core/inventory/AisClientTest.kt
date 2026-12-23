package app.linkpoint.core.inventory

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AisClientTest {

    @Test
    fun testTransportThrowsCapabilityUnavailableOn405And501() = runBlocking {
        val transport405 = OkHttpAisTransport { method, _, _, _ ->
            AisHttpResponse(405, "Method Not Allowed")
        }
        val transport501 = OkHttpAisTransport { method, _, _, _ ->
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
    fun testPostInventoryDeserializesEmbeddedPayloadUsingTypedModels() = runBlocking {
        val jsonResponseBody = """
            {
              "_embedded": {
                "items": [
                  {
                    "item_id": "item-uuid-9999",
                    "name": "New Item",
                    "asset_id": "asset-uuid-8888"
                  }
                ]
              }
            }
        """.trimIndent()

        val transport = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(200, jsonResponseBody)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", """{"name":"New Item"}""")
        assertEquals("item-uuid-9999", resultId)
    }

    @Test
    fun testPostInventoryDeserializesEmbeddedLinkUsingTypedModels() = runBlocking {
        val jsonResponseBody = """
            {
              "_embedded": {
                "links": [
                  {
                    "item_id": "link-item-uuid-7777",
                    "target_id": "target-uuid-6666"
                  }
                ]
              }
            }
        """.trimIndent()

        val transport = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(200, jsonResponseBody)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", """{"target":"6666"}""")
        assertEquals("link-item-uuid-7777", resultId)
    }

    @Test
    fun testPostInventoryHandlesCustomVendorMapFormatFallback() = runBlocking {
        val jsonResponseBody = """
            {
              "_embedded": {
                "custom_item_key": [
                  {
                    "item_id": "custom-vendor-id-1234"
                  }
                ]
              }
            }
        """.trimIndent()

        val transport = OkHttpAisTransport { _, _, _, _ ->
            AisHttpResponse(200, jsonResponseBody)
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", """{"name":"Custom"}""")
        assertEquals("custom-vendor-id-1234", resultId)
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
            AisHttpResponse(200, """{"item_id":"item-123"}""")
        }
        val aisClient = AisClient(transport, "http://grid.example/ais")

        val resultId = aisClient.postInventory("folder-1", "<llsd><map /></llsd>")
        assertEquals("item-123", resultId)
        assertEquals("application/llsd+xml", capturedContentType)
        assertEquals("application/llsd+xml", capturedAccept)
    }
}
