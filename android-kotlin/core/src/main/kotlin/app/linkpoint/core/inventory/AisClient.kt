package app.linkpoint.core.inventory

import app.linkpoint.core.llsd.Llsd
import app.linkpoint.core.llsd.asLlsdList
import app.linkpoint.core.llsd.asLlsdMap
import app.linkpoint.core.net.Http
import java.util.UUID

open class AisHttpException(
    val statusCode: Int,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

class AisCapabilityUnavailableException(
    statusCode: Int,
    message: String,
    cause: Throwable? = null,
) : AisHttpException(statusCode, message, cause)

data class AisEmbeddedItem(
    val item_id: String? = null,
    val id: String? = null,
    val category_id: String? = null,
    val asset_id: String? = null,
    val name: String? = null,
)

data class AisEmbeddedLink(
    val item_id: String? = null,
    val id: String? = null,
    val target_id: String? = null,
)

data class AisEmbeddedPayload(
    val items: List<AisEmbeddedItem>? = null,
    val links: List<AisEmbeddedLink>? = null,
    val categories: List<AisEmbeddedItem>? = null,
)

data class AisEmbeddedResponse(
    val _embedded: AisEmbeddedPayload? = null,
    val category_id: String? = null,
    val item_id: String? = null,
    val id: String? = null,
)

interface AisOperations {
    suspend fun copyCategory(folderId: String, targetFolderId: String): String
    suspend fun moveCategory(folderId: String, targetFolderId: String): String
    suspend fun moveItem(itemId: String, targetFolderId: String): String
    suspend fun createFolder(parentId: String, name: String, folderType: Int = -1): String
    suspend fun patchCategory(folderId: String, updates: Map<String, Any?>): Boolean = false
    suspend fun deleteFolder(folderId: String): Boolean
    suspend fun deleteItem(itemId: String): Boolean
    suspend fun purgeCategory(folderId: String): Boolean
    suspend fun postInventory(folderId: String, llsdXmlPayload: String): String
    suspend fun incrementCofVersion(): Int? = null
}

interface AisTransport {
    suspend fun execute(
        method: String,
        url: String,
        body: String? = null,
        headers: Map<String, String> = emptyMap(),
    ): AisHttpResponse
}

data class AisHttpResponse(
    val statusCode: Int,
    val body: String,
)

class HttpAisTransport(private val http: Http) : AisTransport {
    override suspend fun execute(
        method: String,
        url: String,
        body: String?,
        headers: Map<String, String>,
    ): AisHttpResponse {
        val contentType = headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value
            ?: if (body != null) LLSD_XML_CONTENT_TYPE else null
        val resp = http.request(
            method = method,
            url = url,
            body = body?.toByteArray(Charsets.UTF_8),
            contentType = contentType,
            headers = headers,
        )
        return checkStatus(method, AisHttpResponse(resp.status, resp.text))
    }
}

class OkHttpAisTransport(
    private val httpClient: (method: String, url: String, body: String?, headers: Map<String, String>) -> AisHttpResponse,
) : AisTransport {
    override suspend fun execute(
        method: String,
        url: String,
        body: String?,
        headers: Map<String, String>,
    ): AisHttpResponse = checkStatus(method, httpClient(method, url, body, headers))
}

private fun checkStatus(method: String, response: AisHttpResponse): AisHttpResponse {
    if (response.statusCode == 405 || response.statusCode == 501) {
        throw AisCapabilityUnavailableException(
            response.statusCode,
            "WebDAV verb $method unavailable or blocked by grid endpoint: HTTP ${response.statusCode}",
        )
    }
    if (response.statusCode !in 200..299) {
        throw AisHttpException(
            response.statusCode,
            "AIS HTTP $method request failed with status code ${response.statusCode}",
        )
    }
    return response
}

const val LLSD_XML_CONTENT_TYPE = "application/llsd+xml"

class AisClient(
    private val transport: AisTransport,
    private val capabilityUrl: String,
    private val incrementCofCapabilityUrl: String? = null,
) : AisOperations {

    private val baseUrl = capabilityUrl.trimEnd('/')

    override suspend fun copyCategory(folderId: String, targetFolderId: String): String {
        val response = transport.execute(
            method = "COPY",
            url = "$baseUrl/category/$folderId",
            headers = mapOf(
                "Destination" to "$baseUrl/category/$targetFolderId",
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        return extractIdFromResponse(response.body, folderId)
    }

    override suspend fun moveCategory(folderId: String, targetFolderId: String): String {
        val response = transport.execute(
            method = "MOVE",
            url = "$baseUrl/category/$folderId",
            headers = mapOf(
                "Destination" to "$baseUrl/category/$targetFolderId",
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        return extractIdFromResponse(response.body, folderId)
    }

    override suspend fun moveItem(itemId: String, targetFolderId: String): String {
        val bodyPayload = Llsd.toXml(mapOf("parent_id" to parseUuidOrString(targetFolderId)))
        val response = transport.execute(
            method = "PATCH",
            url = "$baseUrl/item/$itemId",
            body = bodyPayload,
            headers = mapOf(
                "Content-Type" to LLSD_XML_CONTENT_TYPE,
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        return extractIdFromResponse(response.body, itemId)
    }

    override suspend fun purgeCategory(folderId: String): Boolean {
        val response = transport.execute(
            method = "DELETE",
            url = "$baseUrl/category/$folderId/children",
            headers = mapOf("Accept" to LLSD_XML_CONTENT_TYPE),
        )
        return response.statusCode in 200..299
    }

    override suspend fun createFolder(parentId: String, name: String, folderType: Int): String {
        val payload = mapOf(
            "categories" to listOf(
                mapOf(
                    "name" to name,
                    "type_default" to folderType,
                    "parent_id" to parseUuidOrString(parentId),
                ),
            ),
        )
        val bodyXml = Llsd.toXml(payload)
        val response = transport.execute(
            method = "POST",
            url = "$baseUrl/category/$parentId",
            body = bodyXml,
            headers = mapOf(
                "Content-Type" to LLSD_XML_CONTENT_TYPE,
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        return extractIdFromResponse(response.body, parentId)
    }

    override suspend fun patchCategory(folderId: String, updates: Map<String, Any?>): Boolean {
        val bodyXml = Llsd.toXml(updates)
        val response = transport.execute(
            method = "PATCH",
            url = "$baseUrl/category/$folderId",
            body = bodyXml,
            headers = mapOf(
                "Content-Type" to LLSD_XML_CONTENT_TYPE,
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        return response.statusCode in 200..299
    }

    override suspend fun deleteFolder(folderId: String): Boolean {
        val response = transport.execute(
            method = "DELETE",
            url = "$baseUrl/category/$folderId",
            headers = mapOf("Accept" to LLSD_XML_CONTENT_TYPE),
        )
        return response.statusCode in 200..299
    }

    override suspend fun deleteItem(itemId: String): Boolean {
        val response = transport.execute(
            method = "DELETE",
            url = "$baseUrl/item/$itemId",
            headers = mapOf("Accept" to LLSD_XML_CONTENT_TYPE),
        )
        return response.statusCode in 200..299
    }

    override suspend fun postInventory(folderId: String, llsdXmlPayload: String): String {
        val response = transport.execute(
            method = "POST",
            url = "$baseUrl/category/$folderId",
            body = llsdXmlPayload,
            headers = mapOf(
                "Content-Type" to LLSD_XML_CONTENT_TYPE,
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        return extractIdFromResponse(response.body, folderId)
    }

    suspend fun postInventoryMap(folderId: String, payload: Map<String, Any?>): String =
        postInventory(folderId, Llsd.toXml(payload))

    /**
     * Calls the `IncrementCOFVersion` capability with an LLSD map so other sessions and the
     * bake service observe outfit updates consistently.
     */
    override suspend fun incrementCofVersion(): Int? {
        val url = incrementCofCapabilityUrl?.takeIf { it.isNotBlank() }
            ?: throw AisCapabilityUnavailableException(501, "IncrementCOFVersion capability is not available on this region")
        val response = transport.execute(
            method = "POST",
            url = url,
            body = Llsd.toXml(emptyMap<String, Any?>()),
            headers = mapOf(
                "Content-Type" to LLSD_XML_CONTENT_TYPE,
                "Accept" to LLSD_XML_CONTENT_TYPE,
            ),
        )
        if (response.body.isBlank()) return null
        val root = runCatching { Llsd.parseXml(response.body).asLlsdMap() }.getOrNull() ?: return null
        return (root["cof_version"] as? Number)?.toInt()
            ?: (root["version"] as? Number)?.toInt()
    }

    fun parseEmbeddedPayload(responseBody: String): AisEmbeddedResponse {
        if (responseBody.isBlank()) return AisEmbeddedResponse()
        val root = runCatching { Llsd.parseXml(responseBody).asLlsdMap() }.getOrNull()
            ?: return AisEmbeddedResponse()
        val embeddedMap = root["_embedded"].asLlsdMap()
        val items = extractEntries(embeddedMap?.get("items") ?: root["items"]).map(::toEmbeddedItem)
        val links = extractEntries(embeddedMap?.get("links") ?: root["links"]).map(::toEmbeddedLink)
        val categories = extractEntries(embeddedMap?.get("categories") ?: root["categories"]).map(::toEmbeddedItem)
        val embedded = if (items.isNotEmpty() || links.isNotEmpty() || categories.isNotEmpty()) {
            AisEmbeddedPayload(
                items = items.takeIf { it.isNotEmpty() },
                links = links.takeIf { it.isNotEmpty() },
                categories = categories.takeIf { it.isNotEmpty() },
            )
        } else null
        return AisEmbeddedResponse(
            _embedded = embedded,
            category_id = llsdId(root["category_id"]),
            item_id = llsdId(root["item_id"]),
            id = llsdId(root["id"]),
        )
    }

    private fun extractIdFromResponse(responseBody: String, fallbackId: String): String {
        if (responseBody.isBlank()) return fallbackId
        val root = runCatching { Llsd.parseXml(responseBody).asLlsdMap() }.getOrNull() ?: return fallbackId

        llsdId(root["category_id"])?.let { return it }
        llsdId(root["item_id"])?.let { return it }
        llsdId(root["id"])?.let { return it }

        val decoded = parseEmbeddedPayload(responseBody)
        decoded._embedded?.let { embedded ->
            embedded.categories?.firstOrNull()?.let { cat ->
                cat.category_id?.let { return it }
                cat.id?.let { return it }
                cat.item_id?.let { return it }
            }
            embedded.items?.firstOrNull()?.let { item ->
                item.item_id?.let { return it }
                item.id?.let { return it }
            }
            embedded.links?.firstOrNull()?.let { link ->
                link.item_id?.let { return it }
                link.id?.let { return it }
            }
        }

        // Custom vendor keys under _embedded (either LLSD array of maps or map of maps)
        root["_embedded"].asLlsdMap()?.let { embeddedMap ->
            for ((_, value) in embeddedMap) {
                for (entry in extractEntries(value)) {
                    val found = llsdId(entry["category_id"])
                        ?: llsdId(entry["item_id"])
                        ?: llsdId(entry["id"])
                        ?: llsdId(entry["asset_id"])
                    if (found != null) return found
                }
            }
        }
        return fallbackId
    }

    private fun extractEntries(node: Any?): List<Map<String, Any?>> = when (node) {
        is List<*> -> node.mapNotNull { it.asLlsdMap() }
        is Map<*, *> -> node.entries.mapNotNull { (k, v) ->
            val m = v.asLlsdMap() ?: return@mapNotNull null
            if (m.containsKey("id") || m.containsKey("item_id") || m.containsKey("category_id")) m
            else m + ("id" to k?.toString())
        }
        else -> emptyList()
    }

    private fun toEmbeddedItem(m: Map<String, Any?>) = AisEmbeddedItem(
        item_id = llsdId(m["item_id"]),
        id = llsdId(m["id"]),
        category_id = llsdId(m["category_id"]),
        asset_id = llsdId(m["asset_id"]),
        name = m["name"]?.toString(),
    )

    private fun toEmbeddedLink(m: Map<String, Any?>) = AisEmbeddedLink(
        item_id = llsdId(m["item_id"]),
        id = llsdId(m["id"]),
        target_id = llsdId(m["target_id"]),
    )

    private fun llsdId(v: Any?): String? = when (v) {
        is UUID -> v.toString()
        is String -> v.takeIf { it.isNotBlank() }
        else -> null
    }

    private fun parseUuidOrString(value: String): Any =
        runCatching { UUID.fromString(value) }.getOrDefault(value)
}
