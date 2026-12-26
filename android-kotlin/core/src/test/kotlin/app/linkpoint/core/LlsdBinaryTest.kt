package app.linkpoint.core

import app.linkpoint.core.llsd.Llsd
import app.linkpoint.core.llsd.LlsdBinary
import app.linkpoint.core.llsd.LlsdDate
import app.linkpoint.core.llsd.asLlsdMap
import java.io.File
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.*
import org.junit.Test

class LlsdBinaryTest {
    private fun hexToBytes(hex: String): ByteArray {
        val clean = hex.trim()
        return ByteArray(clean.length / 2) { i -> clean.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
    }

    @Test fun parses17ByteBinaryHeaderVectors() {
        // <?llsd/binary?>\n! (17 bytes total)
        val undef = hexToBytes("3c3f6c6c73642f62696e6172793f3e0a21")
        assertEquals(17, undef.size)
        val parsedUndef = LlsdBinary.parse(undef)
        assertNull(parsedUndef.value)
        assertEquals(17, parsedUndef.end)

        // <?llsd/binary?>\n1 (17 bytes total)
        val boolTrue = hexToBytes("3c3f6c6c73642f62696e6172793f3e0a31")
        assertEquals(17, boolTrue.size)
        val parsedTrue = LlsdBinary.parse(boolTrue)
        assertEquals(true, parsedTrue.value)
        assertEquals(17, parsedTrue.end)
    }

    @Test fun formatsBinaryDateAsIso8601UtcAndRoundTripsXml() {
        // 2024-06-15T18:30:45.250Z -> 1718476245.25s -> 0x41d99b7775500000
        val vec = hexToBytes("3c3f6c6c73642f62696e6172793f3e0a6441d99b7775500000")
        val date = LlsdBinary.parse(vec).value as LlsdDate
        assertEquals("2024-06-15T18:30:45.250Z", date.iso)
        assertEquals(1718476245250L, Instant.parse(date.iso).toEpochMilli())

        val xml = Llsd.toXml(date)
        assertTrue(xml.contains("<date>2024-06-15T18:30:45.250Z</date>"))
        assertEquals(date, Llsd.parseXml(xml))

        val epoch = LlsdBinary.parse(hexToBytes("3c3f6c6c73642f62696e6172793f3e0a640000000000000000")).value as LlsdDate
        assertEquals("1970-01-01T00:00:00Z", epoch.iso)
        assertEquals(0L, Instant.parse(epoch.iso).toEpochMilli())
    }

    @Test fun decodesMultiByteUtf8NotationStringsWithoutCorruption() {
        val mapNotation = "{'greeting':'Hippos λ Second Life 🌐', \"jp\": \"日本語テスト\", 'escaped': 'a\\nb\\tc\\x21'}"
            .toByteArray(Charsets.UTF_8)
        val parsed = LlsdBinary.parse(mapNotation).value.asLlsdMap()!!
        assertEquals("Hippos λ Second Life 🌐", parsed["greeting"])
        assertEquals("日本語テスト", parsed["jp"])
        assertEquals("a\nb\tc!", parsed["escaped"])

        val sizedNotation = "s(26)\"Hippos λ Second Life 🌐\"".toByteArray(Charsets.UTF_8)
        assertEquals("Hippos λ Second Life 🌐", LlsdBinary.parse(sizedNotation).value)

        val headerNotation = "<?llsd/notation?>\n!".toByteArray(Charsets.UTF_8)
        assertNull(LlsdBinary.parse(headerNotation).value)
    }

    @Test fun passesCanonicalPythonLlsdBinaryDateAndStringVectors() {
        val candidates = listOf(
            File("../../test-vectors/llsd/python_llsd_conformance_vectors.json"),
            File("../test-vectors/llsd/python_llsd_conformance_vectors.json"),
            File("test-vectors/llsd/python_llsd_conformance_vectors.json"),
        )
        val file = candidates.first { it.isFile }
        val vectors = Json.parseToJsonElement(file.readText(Charsets.UTF_8))
            .jsonObject.getValue("conformance_vectors").jsonArray

        var checked = 0
        for (elem in vectors) {
            val obj = elem.jsonObject
            val id = obj.getValue("id").jsonPrimitive.content
            val binHex = obj["binary_hex"]?.jsonPrimitive?.content ?: continue
            val expected = obj.getValue("expected").jsonObject
            val llsdType = expected.getValue("llsd_type").jsonPrimitive.content
            val parsed = LlsdBinary.parse(hexToBytes(binHex)).value
            when (llsdType) {
                "undef" -> assertNull("Vector $id", parsed)
                "boolean" -> assertEquals("Vector $id", expected.getValue("value").jsonPrimitive.content.toBooleanStrict(), parsed)
                "integer" -> assertEquals("Vector $id", expected.getValue("value").jsonPrimitive.content.toInt(), parsed)
                "string", "uri" -> assertEquals("Vector $id", expected.getValue("value").jsonPrimitive.content, parsed)
                "date" -> {
                    val d = parsed as LlsdDate
                    assertEquals("Vector $id", expected.getValue("epoch_ms").jsonPrimitive.long, Instant.parse(d.iso).toEpochMilli())
                }
            }
            checked++
        }
        assertTrue("Expected to check at least 10 canonical LLSD binary vectors", checked >= 10)
    }
}
