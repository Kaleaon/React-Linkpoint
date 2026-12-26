package app.linkpoint.core.llsd

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.time.Instant
import java.util.UUID

/**
 * LLSD in its binary and notation encodings. Mesh assets carry their header in one of these and
 * their geometry in zlib-compressed binary LLSD. Binary maps/arrays/strings/binaries map to the
 * same Kotlin types as [Llsd].
 */
object LlsdBinary {
    class Parsed(val value: Any?, val end: Int)

    private const val BINARY_SENTINEL_MIN_LEN = 15 // "<?llsd/binary?>"

    /** Parse one value starting at [start]. Detects optional `<?llsd/binary?>` or `<?llsd/notation?>` headers (with or without spaces/newline). */
    fun parse(data: ByteArray, start: Int = 0): Parsed {
        var pos = start
        var forceBinary = false
        var forceNotation = false
        // Skip an optional sentinel header (e.g. "<?llsd/binary?>\n", "<? llsd/binary ?>\n", "<?llsd/binary?>", or "<?llsd/notation?>\n").
        if (data.size - pos >= BINARY_SENTINEL_MIN_LEN && data[pos].toInt() == '<'.code && data[pos + 1].toInt() == '?'.code) {
            val scanLen = minOf(40, data.size - pos)
            val head = String(data, pos, scanLen, Charsets.US_ASCII)
            val closeIdx = head.indexOf("?>")
            if (closeIdx >= 2) {
                val tag = head.substring(2, closeIdx).trim()
                val isBinaryHeader = tag.equals("llsd/binary", ignoreCase = true)
                val isNotationHeader = tag.equals("llsd/notation", ignoreCase = true)
                if (isBinaryHeader || isNotationHeader) {
                    pos += closeIdx + 2
                    if (pos < data.size && data[pos].toInt() == '\r'.code) pos++
                    if (pos < data.size && data[pos].toInt() == '\n'.code) pos++
                    forceBinary = isBinaryHeader
                    forceNotation = isNotationHeader
                }
            } else {
                val lower = head.lowercase()
                if (lower.contains("llsd/binary") || lower.contains("llsd/notation")) {
                    throw IllegalArgumentException("Unterminated LLSD header")
                }
            }
        }
        require(pos < data.size) { "Empty LLSD" }
        val notation = when {
            forceBinary -> false
            forceNotation -> true
            else -> looksLikeNotation(data, pos)
        }
        return if (notation) LlsdNotation(data, pos).parseTop() else {
            val buf = ByteBuffer.wrap(data) // big-endian by default
            buf.position(pos)
            val v = try { read(buf) } catch (e: java.nio.BufferUnderflowException) { throw IllegalArgumentException("Truncated LLSD", e) }
            Parsed(v, buf.position())
        }
    }

    private fun looksLikeNotation(data: ByteArray, pos: Int): Boolean {
        val b0 = (data[pos].toInt() and 0xFF).toChar()
        if (b0 == '{' && pos + 1 < data.size) {
            return (data[pos + 1].toInt() and 0xFF).toChar() in "'\" \n\r\t}"
        }
        if (b0 == '\'' || b0 == '"') return true
        if (b0 == 's' && pos + 1 < data.size && (data[pos + 1].toInt() and 0xFF).toChar() == '(') return true
        return false
    }

    private fun formatEpochSecondsUtc(seconds: Double): String {
        if (!seconds.isFinite()) return Instant.EPOCH.toString()
        val millis = Math.round(seconds * 1000.0)
        return Instant.ofEpochMilli(millis).toString()
    }

    private fun read(b: ByteBuffer): Any? {
        require(b.hasRemaining()) { "Truncated LLSD" }
        return when (val t = (b.get().toInt() and 0xFF).toChar()) {
            '!' -> null
            '1' -> true
            '0' -> false
            'i' -> b.int
            'r' -> b.double
            'u' -> { val msb = b.long; val lsb = b.long; UUID(msb, lsb) }
            'b' -> bytes(b, b.int)
            's', 'l' -> String(bytes(b, b.int), Charsets.UTF_8)
            'd' -> LlsdDate(formatEpochSecondsUtc(b.double))
            '[' -> {
                val n = b.int
                require(n in 0..1_000_000) { "Bad array length" }
                val list = ArrayList<Any?>(minOf(n, 1024))
                repeat(n) { list += read(b) }
                require((b.get().toInt() and 0xFF).toChar() == ']') { "Missing ]" }
                list
            }
            '{' -> {
                val n = b.int
                require(n in 0..1_000_000) { "Bad map length" }
                val map = LinkedHashMap<String, Any?>()
                repeat(n) {
                    require((b.get().toInt() and 0xFF).toChar() == 'k') { "Expected map key" }
                    val key = String(bytes(b, b.int), Charsets.UTF_8)
                    map[key] = read(b)
                }
                require((b.get().toInt() and 0xFF).toChar() == '}') { "Missing }" }
                map
            }
            else -> throw IllegalArgumentException("Unknown LLSD type '$t'")
        }
    }

    private fun bytes(b: ByteBuffer, n: Int): ByteArray {
        require(n >= 0 && n <= b.remaining()) { "Truncated LLSD data" }
        return ByteArray(n).also { b.get(it) }
    }
}

/** A small recursive-descent parser for LLSD notation (maps, arrays, scalars). */
internal class LlsdNotation(private val d: ByteArray, private var p: Int) {
    fun parseTop(): LlsdBinary.Parsed { val v = value(); return LlsdBinary.Parsed(v, p) }

    private fun ws() { while (p < d.size && peek().isWhitespace()) p++ }
    private fun peek(): Char { require(p < d.size) { "Truncated LLSD notation" }; return (d[p].toInt() and 0xFF).toChar() }

    private fun value(): Any? {
        ws()
        return when (val c = peek()) {
            '!' -> { p++; null }
            '{' -> {
                p++
                val m = LinkedHashMap<String, Any?>()
                ws()
                while (peek() != '}') {
                    val k = if (peek() == 's') sizedString() else scalarString()
                    ws()
                    require(peek() == ':') { "Expected ':' in notation map" }; p++
                    m[k] = value(); ws()
                    if (peek() == ',') { p++; ws() }
                }
                p++
                m
            }
            '[' -> {
                p++
                val l = ArrayList<Any?>()
                ws()
                while (peek() != ']') { l += value(); ws(); if (peek() == ',') { p++; ws() } }
                p++
                l
            }
            '\'', '"' -> scalarString()
            's' -> sizedString()
            'l' -> { p++; scalarString() }
            'd' -> { p++; LlsdDate(scalarString()) }
            'i' -> { p++; number().toLong().toInt() }
            'r' -> { p++; number().toDouble() }
            't', 'T' -> { word(); true }
            'f', 'F' -> { word(); false }
            '1' -> { p++; true }
            '0' -> { p++; false }
            'u' -> {
                p++
                require(p + 36 <= d.size) { "Truncated UUID in LLSD notation" }
                UUID.fromString(String(d, p, 36, Charsets.US_ASCII)).also { p += 36 }
            }
            'b' -> {
                p++
                if (peek() == '(') {
                    p++
                    val n = number().toInt()
                    require(peek() == ')') { "Expected ')'" }; p++
                    require(peek() == '"') { "Expected '\"'" }; p++
                    require(p + n <= d.size) { "Truncated binary" }
                    val out = d.copyOfRange(p, p + n); p += n
                    require(peek() == '"') { "Expected closing '\"'" }; p++
                    out
                } else throw IllegalArgumentException("Unsupported base-encoded binary in notation")
            }
            else -> throw IllegalArgumentException("Unexpected '$c' in LLSD notation")
        }
    }

    private fun word() { while (p < d.size && peek().isLetter()) p++ }

    private fun number(): String {
        val s = p
        while (p < d.size && peek().let { it.isDigit() || it in "+-.eE" }) p++
        return String(d, s, p - s, Charsets.US_ASCII)
    }

    private fun sizedString(): String {
        require(peek() == 's') { "Expected 's'" }; p++
        require(peek() == '(') { "Expected '(' after 's'" }; p++
        val n = number().toInt()
        require(n >= 0) { "Negative string length in LLSD notation" }
        require(peek() == ')') { "Expected ')'" }; p++
        val quote = peek()
        require(quote == '"' || quote == '\'') { "Expected quote for sized string" }; p++
        require(p + n <= d.size) { "Truncated sized string in LLSD notation" }
        val s = String(d, p, n, Charsets.UTF_8)
        p += n
        require(peek() == quote) { "Expected closing quote for sized string" }; p++
        return s
    }

    private fun scalarString(): String {
        val q = peek()
        require(q == '\'' || q == '"') { "Expected quote in LLSD notation" }
        p++
        val out = ByteArrayOutputStream()
        while (true) {
            val c = peek()
            if (c == q) { p++; break }
            if (c == '\\') {
                p++
                val esc = peek()
                p++
                when (esc) {
                    'a' -> out.write(0x07)
                    'b' -> out.write(0x08)
                    'f' -> out.write(0x0C)
                    'n' -> out.write('\n'.code)
                    'r' -> out.write('\r'.code)
                    't' -> out.write('\t'.code)
                    'v' -> out.write(0x0B)
                    '\\', '\'', '"' -> out.write(esc.code)
                    'x' -> {
                        require(p + 2 <= d.size) { "Truncated \\x escape in LLSD notation" }
                        val hex = String(d, p, 2, Charsets.US_ASCII)
                        out.write(hex.toInt(16))
                        p += 2
                    }
                    else -> out.write(esc.code)
                }
            } else {
                out.write(d[p].toInt() and 0xFF)
                p++
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }
}
