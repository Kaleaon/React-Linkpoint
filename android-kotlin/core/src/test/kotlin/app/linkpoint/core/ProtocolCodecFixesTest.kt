package app.linkpoint.core

import app.linkpoint.core.llsd.LlsdBinary
import app.linkpoint.core.llsd.LlsdDate
import app.linkpoint.core.login.LoginResult
import app.linkpoint.core.model.PendingOffer
import app.linkpoint.core.net.HttpResponse
import app.linkpoint.core.net.Msg
import app.linkpoint.core.net.Outgoing
import app.linkpoint.core.net.WireWriter
import app.linkpoint.core.scene.ObjectChange
import app.linkpoint.core.scene.ObjectDecoder
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ProtocolCodecFixesTest {

    private fun quantizeUnit(v: Float): Int = Math.round(((v + 1f) / 2f) * 65535f).coerceIn(0, 65535)

    @Test
    fun terseObjectUpdateSkips12BytesForVelocityAndAccelerationBeforeRotation() {
        // Distinct velocity & acceleration values that would corrupt rotation if only 6 bytes were skipped.
        val expectedX = 0.25f
        val expectedY = -0.5f
        val expectedZ = 0.5f
        val expectedW = 0.6614378f
        val d = WireWriter()
            .u32(42L)
            .u8(0) // state
            .u8(0) // not avatar
            .vec3(10f, 20f, 30f) // position
            .u16(1000).u16(2000).u16(3000) // velocity (6 bytes)
            .u16(4000).u16(5000).u16(6000) // acceleration (6 bytes)
            .u16(quantizeUnit(expectedX))
            .u16(quantizeUnit(expectedY))
            .u16(quantizeUnit(expectedZ))
            .u16(quantizeUnit(expectedW)) // rotation (8 bytes)
            .u16(32768).u16(32768).u16(32768) // angular velocity (6 bytes)
            .toByteArray()
        val body = WireWriter().u64(0).u16(0).u8(1).bin1(d).bin2(ByteArray(0)).toByteArray()

        val change = ObjectDecoder.decode(Msg.ImprovedTerseObjectUpdate, body).single() as ObjectChange.Motion
        assertEquals(42L, change.localId)
        assertEquals(10f, change.position.x, 1e-4f)
        assertEquals(expectedX, change.rotation.x, 1e-3f)
        assertEquals(expectedY, change.rotation.y, 1e-3f)
        assertEquals(expectedZ, change.rotation.z, 1e-3f)
        assertEquals(expectedW, change.rotation.w, 1e-3f)
    }

    @Test
    fun imTypingStartDialog41IsNotRoutedAsFriendshipOfferAndLogoutSendsCloseCircuit() = runBlocking {
        FakeSim().use { sim ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val http = FakeHttp { _, _ -> HttpResponse(404, ByteArray(0)) }
            val session = ViewerSession(http, scope)
            session.connect(
                LoginResult(
                    agentId = sim.agent.toString(),
                    sessionId = UUID.randomUUID().toString(),
                    secureSessionId = "",
                    circuitCode = 99,
                    simIp = "127.0.0.1",
                    simPort = sim.socket.localPort,
                    seedCapability = "",
                    firstName = "Test",
                    lastName = "Resident",
                    regionX = 256000,
                    regionY = 256256,
                    message = "",
                    buddies = emptyList(),
                    inventoryRootId = null,
                    mfaHash = null,
                    raw = emptyMap(),
                )
            )

            fun injectIm(from: UUID, name: String, dialog: Int, text: String) {
                sim.inject(
                    Outgoing(
                        Msg.ImprovedInstantMessage,
                        WireWriter()
                            .uuid(from).uuid(UUID(0, 0)).bool(false).uuid(sim.agent).u32(0).uuid(UUID(0, 0))
                            .vec3(0f, 0f, 0f).u8(0).u8(dialog).uuid(UUID.randomUUID()).u32(0)
                            .str1(name).str2(text).bin2(ByteArray(0)).u32(0)
                            .toByteArray(),
                        true,
                    )
                )
            }

            // Dialog 41 is IM_TYPING_START: must NOT create a friendship offer or chat notice.
            injectIm(UUID.randomUUID(), "Typing Avatar", 41, "")
            delay(200)
            assertTrue("Dialog 41 must not create a PendingOffer", session.offers.value.isEmpty())
            assertFalse(session.chat.value.any { it.text.contains("friendship offer") })

            // Dialog 38 is IM_FRIENDSHIP_OFFERED: MUST still create a PendingOffer.Friend.
            injectIm(UUID.randomUUID(), "Friendly Avatar", 38, "Let's be friends!")
            val deadline = System.currentTimeMillis() + 5_000
            while (session.offers.value.isEmpty() && System.currentTimeMillis() < deadline) delay(20)
            val offer = session.offers.value.single()
            assertTrue(offer is PendingOffer.Friend)
            assertEquals("Friendly Avatar", offer.fromName)

            session.logout()
            val closeDeadline = System.currentTimeMillis() + 5_000
            while (!sim.received.contains(Msg.CloseCircuit) && System.currentTimeMillis() < closeDeadline) delay(20)
            assertTrue("Expected CloseCircuit to be sent on logout", sim.received.contains(Msg.CloseCircuit))
            scope.cancel()
        }
    }

    @Test
    fun llsdBinaryAcceptsStandardSentinelHeadersWithOrWithoutSpaces() {
        val intPayload = ByteArrayOutputStream().apply {
            write('i'.code)
            write(ByteBuffer.allocate(4).putInt(42).array())
        }.toByteArray()

        for (header in listOf(
            "<?llsd/binary?>\n",
            "<?llsd/binary?>\r\n",
            "<? llsd/binary ?>\n",
            "<? LLSD/Binary ?>\n",
            "<?llsd/binary?>",
        )) {
            val parsed = LlsdBinary.parse(header.toByteArray(Charsets.US_ASCII) + intPayload)
            assertEquals("Failed for header: $header", 42, parsed.value)
        }

        // Minimal 1-byte undef payload immediately following 16-byte header (total 17 bytes).
        val shortUndef = "<?llsd/binary?>\n!".toByteArray(Charsets.US_ASCII)
        assertNull(LlsdBinary.parse(shortUndef).value)
    }

    @Test
    fun llsdBinaryFormatsDatesAsIso8601UtcStrings() {
        fun encodeDate(epochSeconds: Double): ByteArray = ByteArrayOutputStream().apply {
            write('d'.code)
            write(ByteBuffer.allocate(8).putDouble(epochSeconds).array())
        }.toByteArray()

        assertEquals(LlsdDate("1970-01-01T00:00:00Z"), LlsdBinary.parse(encodeDate(0.0)).value)
        assertEquals(LlsdDate("2023-11-14T22:13:20Z"), LlsdBinary.parse(encodeDate(1700000000.0)).value)
        assertEquals(LlsdDate("2023-11-14T22:13:20.500Z"), LlsdBinary.parse(encodeDate(1700000000.5)).value)
    }

    @Test
    fun llsdNotationDecodesUtf8ScalarStringsProperly() {
        val utf8Value = "Café — 日本語"
        val notation = "{'label':'$utf8Value','escaped':'a\\nb\\t\\''}"
        val parsed = LlsdBinary.parse(notation.toByteArray(Charsets.UTF_8)).value as Map<*, *>
        assertEquals(utf8Value, parsed["label"])
        assertEquals("a\nb\t'", parsed["escaped"])
    }
}
