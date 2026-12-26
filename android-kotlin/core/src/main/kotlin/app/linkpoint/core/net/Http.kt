package app.linkpoint.core.net

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.net.URL
import javax.net.ssl.SSLSocketFactory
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
    suspend fun request(
        method: String,
        url: String,
        body: ByteArray? = null,
        contentType: String? = null,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 30_000,
    ): HttpResponse = when (method.uppercase()) {
        "GET" -> get(url, headers, timeoutMs)
        "POST" -> post(url, body ?: ByteArray(0), contentType ?: "application/octet-stream", headers, timeoutMs)
        else -> throw UnsupportedOperationException("HTTP method $method is not supported by ${this::class.simpleName}")
    }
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
        request("GET", url, null, null, headers, timeoutMs)

    override suspend fun post(url: String, body: ByteArray, contentType: String, headers: Map<String, String>, timeoutMs: Int) =
        request("POST", url, body, contentType, headers, timeoutMs)

    override suspend fun request(
        method: String,
        url: String,
        body: ByteArray?,
        contentType: String?,
        headers: Map<String, String>,
        timeoutMs: Int,
    ): HttpResponse = withContext(Dispatchers.IO) {
        val verb = method.uppercase()
        var currentUrl = URI(url).toURL()
        validateUrl(currentUrl)
        if (verb !in STANDARD_URL_CONNECTION_METHODS) {
            return@withContext rawHttpRequest(currentUrl.toURI(), verb, body, contentType, headers, timeoutMs)
        }
        var currentMethod = verb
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

    /**
     * Pure JVM / Android-compatible HTTP/1.1 fallback for WebDAV and extension methods
     * (COPY, MOVE, PATCH) rejected by [HttpURLConnection.setRequestMethod].
     */
    private fun rawHttpRequest(
        uri: URI,
        method: String,
        body: ByteArray?,
        contentType: String?,
        headers: Map<String, String>,
        timeoutMs: Int,
    ): HttpResponse {
        val isHttps = uri.scheme.equals("https", ignoreCase = true)
        val host = uri.host ?: throw IllegalArgumentException("Missing host in URL: $uri")
        val port = if (uri.port > 0) uri.port else if (isHttps) 443 else 80
        val rawPath = buildString {
            append(uri.rawPath?.takeIf { it.isNotEmpty() } ?: "/")
            uri.rawQuery?.let { append('?').append(it) }
        }
        val hostHeader = if ((isHttps && port == 443) || (!isHttps && port == 80)) host else "$host:$port"

        val socket = if (isHttps) {
            val s = SSLSocketFactory.getDefault().createSocket()
            s.connect(InetSocketAddress(host, port), timeoutMs)
            s
        } else {
            Socket().apply { connect(InetSocketAddress(host, port), timeoutMs) }
        }
        socket.soTimeout = timeoutMs
        socket.use { s ->
            val out = s.getOutputStream()
            val req = StringBuilder()
            req.append(method).append(' ').append(rawPath).append(" HTTP/1.1\r\n")
            req.append("Host: ").append(hostHeader).append("\r\n")
            req.append("Connection: close\r\n")
            val hasContentType = headers.keys.any { it.equals("Content-Type", ignoreCase = true) }
            for ((k, v) in headers) {
                req.append(k).append(": ").append(v).append("\r\n")
            }
            if (body != null) {
                if (!hasContentType) {
                    req.append("Content-Type: ").append(contentType ?: "application/octet-stream").append("\r\n")
                }
                req.append("Content-Length: ").append(body.size).append("\r\n")
            } else {
                req.append("Content-Length: 0\r\n")
            }
            req.append("\r\n")
            out.write(req.toString().toByteArray(Charsets.ISO_8859_1))
            if (body != null && body.isNotEmpty()) out.write(body)
            out.flush()

            val input = BufferedInputStream(s.getInputStream())
            val statusLine = readLine(input) ?: throw java.io.IOException("Empty HTTP response from $host:$port")
            val statusParts = statusLine.split(' ', limit = 3)
            val status = statusParts.getOrNull(1)?.toIntOrNull()
                ?: throw java.io.IOException("Malformed HTTP status line: $statusLine")
            var chunked = false
            var contentLength = -1
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val key = line.substring(0, colon).trim()
                    val value = line.substring(colon + 1).trim()
                    if (key.equals("Transfer-Encoding", ignoreCase = true) && value.contains("chunked", ignoreCase = true)) {
                        chunked = true
                    } else if (key.equals("Content-Length", ignoreCase = true)) {
                        contentLength = value.toIntOrNull() ?: -1
                    }
                }
            }
            val respBody = when {
                chunked -> readChunkedBody(input)
                contentLength >= 0 -> readExactBytes(input, contentLength)
                else -> input.readBytes()
            }
            return HttpResponse(status, respBody)
        }
    }

    private fun readLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        var sawAny = false
        while (true) {
            val b = input.read()
            if (b == -1) return if (sawAny) buf.toString(Charsets.ISO_8859_1.name()) else null
            sawAny = true
            if (b == '\n'.code) break
            if (b != '\r'.code) buf.write(b)
        }
        return buf.toString(Charsets.ISO_8859_1.name())
    }

    private fun readExactBytes(input: InputStream, count: Int): ByteArray {
        val out = ByteArray(count)
        var offset = 0
        while (offset < count) {
            val read = input.read(out, offset, count - offset)
            if (read == -1) break
            offset += read
        }
        return if (offset == count) out else out.copyOf(offset)
    }

    private fun readChunkedBody(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        while (true) {
            val sizeLine = readLine(input) ?: break
            val size = sizeLine.substringBefore(';').trim().toIntOrNull(16) ?: break
            if (size == 0) break
            out.write(readExactBytes(input, size))
            readLine(input) // trailing CRLF
        }
        return out.toByteArray()
    }

    private companion object {
        val REDIRECT_STATUSES = setOf(301, 302, 303, 307, 308)
        val STANDARD_URL_CONNECTION_METHODS = setOf("GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS")
    }
}
