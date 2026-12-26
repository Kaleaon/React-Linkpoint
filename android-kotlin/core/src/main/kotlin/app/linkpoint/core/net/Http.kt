package app.linkpoint.core.net

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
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

/** [Http] over java.net, which is available on every Android version without extra dependencies. */
class UrlConnectionHttp : Http {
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
        val uri = URI(url)
        val scheme = uri.scheme?.lowercase()
        require(scheme == "https" || scheme == "http") { "Only http(s) URLs are supported" }
        if (verb !in STANDARD_URL_CONNECTION_METHODS) {
            return@withContext rawHttpRequest(uri, verb, body, contentType, headers, timeoutMs)
        }
        val conn = uri.toURL().openConnection() as HttpURLConnection
        try {
            conn.requestMethod = verb
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            conn.instanceFollowRedirects = true
            for ((k, v) in headers) conn.setRequestProperty(k, v)
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", contentType ?: "application/octet-stream")
                conn.outputStream.use { it.write(body) }
            }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            val out = ByteArrayOutputStream()
            stream?.use { it.copyTo(out) }
            HttpResponse(status, out.toByteArray())
        } finally {
            conn.disconnect()
        }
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
        val STANDARD_URL_CONNECTION_METHODS = setOf("GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS")
    }
}
