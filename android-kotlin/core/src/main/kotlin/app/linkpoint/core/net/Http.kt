package app.linkpoint.core.net

import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class HttpResponse(val status: Int, val body: ByteArray) {
    val text: String get() = body.toString(Charsets.UTF_8)
    val ok: Boolean get() = status in 200..299
}

/** Minimal HTTP surface the viewer needs; a fake is used in tests. */
interface Http {
    suspend fun get(url: String, headers: Map<String, String> = emptyMap(), timeoutMs: Int = 30_000): HttpResponse
    suspend fun post(url: String, body: ByteArray, contentType: String, headers: Map<String, String> = emptyMap(), timeoutMs: Int = 30_000): HttpResponse
}

/**
 * Per-grid HTTP transport policy. Cleartext HTTP is allowed by default so OpenSim grids and
 * opaque `http://` capability URLs work verbatim; strict-TLS grids may opt in by setting
 * [allowCleartext] to false.
 */
data class HttpSecurityPolicy(
    val allowCleartext: Boolean = true,
    val maxRedirects: Int = 5,
)

/** [Http] over java.net, which is available on every Android version without extra dependencies. */
class UrlConnectionHttp(
    private val policy: HttpSecurityPolicy = HttpSecurityPolicy(),
) : Http {
    override suspend fun get(url: String, headers: Map<String, String>, timeoutMs: Int) =
        request(url, "GET", null, null, headers, timeoutMs)

    override suspend fun post(url: String, body: ByteArray, contentType: String, headers: Map<String, String>, timeoutMs: Int) =
        request(url, "POST", body, contentType, headers, timeoutMs)

    private suspend fun request(
        url: String, method: String, body: ByteArray?, contentType: String?, headers: Map<String, String>, timeoutMs: Int,
    ): HttpResponse = withContext(Dispatchers.IO) {
        var currentUrl = URL(url)
        var currentMethod = method
        var currentBody = body
        var currentContentType = contentType
        var currentHeaders = headers
        var redirects = 0

        while (true) {
            validateUrl(currentUrl)
            val conn = currentUrl.openConnection() as HttpURLConnection
            try {
                conn.requestMethod = currentMethod
                conn.connectTimeout = timeoutMs
                conn.readTimeout = timeoutMs
                conn.instanceFollowRedirects = false
                for ((k, v) in currentHeaders) conn.setRequestProperty(k, v)
                if (currentBody != null && currentMethod != "GET" && currentMethod != "HEAD") {
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", currentContentType ?: "application/octet-stream")
                    conn.outputStream.use { it.write(currentBody) }
                }
                val status = conn.responseCode
                if (status in REDIRECT_STATUSES) {
                    val location = conn.getHeaderField("Location")
                    if (!location.isNullOrBlank()) {
                        if (redirects >= policy.maxRedirects) {
                            throw java.io.IOException("Too many redirects (>${policy.maxRedirects}) for $url")
                        }
                        val nextUrl = URL(currentUrl, location)
                        validateUrl(nextUrl)
                        currentHeaders = headersForRedirect(currentUrl, nextUrl, currentHeaders)
                        if (status == 303 || ((status == 301 || status == 302) && currentMethod == "POST")) {
                            currentMethod = "GET"
                            currentBody = null
                            currentContentType = null
                        }
                        // Drain/close response stream before following the redirect.
                        (if (status >= 400) conn.errorStream else runCatching { conn.inputStream }.getOrNull())?.close()
                        currentUrl = nextUrl
                        redirects++
                        continue
                    }
                }
                val stream = if (status >= 400) conn.errorStream else conn.inputStream
                val out = ByteArrayOutputStream()
                stream?.use { it.copyTo(out) }
                return@withContext HttpResponse(status, out.toByteArray())
            } finally {
                conn.disconnect()
            }
        }
        @Suppress("UNREACHABLE_CODE")
        error("Unreachable")
    }

    private fun validateUrl(u: URL) {
        require(u.protocol == "https" || u.protocol == "http") { "Only http(s) URLs are supported" }
        if (!policy.allowCleartext && u.protocol == "http") {
            throw java.io.IOException("Cleartext HTTP is disallowed by grid security policy: $u")
        }
    }

    private fun headersForRedirect(from: URL, to: URL, headers: Map<String, String>): Map<String, String> {
        val sameOrigin = from.protocol.equals(to.protocol, ignoreCase = true) &&
            from.host.equals(to.host, ignoreCase = true) &&
            effectivePort(from) == effectivePort(to)
        val preserved = LinkedHashMap<String, String>(headers.size)
        for ((k, v) in headers) {
            // Always preserve Range, Accept, and non-credential headers across redirects.
            // Strip sensitive credentials only on cross-origin hops.
            if (!sameOrigin && (k.equals("Authorization", ignoreCase = true) || k.equals("Cookie", ignoreCase = true))) {
                continue
            }
            preserved[k] = v
        }
        return preserved
    }

    private fun effectivePort(u: URL): Int = when {
        u.port != -1 -> u.port
        u.protocol.equals("https", ignoreCase = true) -> 443
        else -> 80
    }

    private companion object {
        val REDIRECT_STATUSES = setOf(301, 302, 303, 307, 308)
    }
}
