package app.linkpoint.core.inventory

import app.linkpoint.core.FakeHttp
import app.linkpoint.core.FakeSim
import app.linkpoint.core.ViewerSession
import app.linkpoint.core.login.LoginResult
import app.linkpoint.core.net.HttpResponse
import app.linkpoint.core.net.Msg
import app.linkpoint.core.net.WireReader
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class InventoryRepositoryTest {

    private fun login(sim: FakeSim, sessionId: UUID = UUID.randomUUID()) = LoginResult(
        agentId = sim.agent.toString(),
        sessionId = sessionId.toString(),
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

    private suspend fun <T> eventually(timeoutMs: Long = 5000, f: () -> T?): T {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            f()?.let { return it }
            delay(25)
        }
        throw AssertionError("condition not met in ${timeoutMs}ms")
    }

    @Test
    fun testPrimaryAisPathUsedWhenAvailable() = runBlocking {
        FakeSim().use { sim ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val session = ViewerSession(FakeHttp { _, _ -> HttpResponse(404, ByteArray(0)) }, scope)
            session.connect(login(sim))

            val udpDataSource = UdpInventoryDataSource(
                circuitProvider = { session.currentCircuit },
                agentIdProvider = { session.selfId },
                sessionIdProvider = { session.currentSessionId },
            )
            val folder1 = UUID.randomUUID().toString()
            val folder2 = UUID.randomUUID().toString()
            val item1 = UUID.randomUUID().toString()
            val mockAis = object : AisOperations {
                override suspend fun copyCategory(folderId: String, targetFolderId: String): String = "ais-copied-$folderId"
                override suspend fun moveCategory(folderId: String, targetFolderId: String): String = "ais-moved-$folderId"
                override suspend fun moveItem(itemId: String, targetFolderId: String): String = "ais-moved-item-$itemId"
                override suspend fun createFolder(parentId: String, name: String, folderType: Int): String = "ais-created-$name"
                override suspend fun deleteFolder(folderId: String): Boolean = true
                override suspend fun deleteItem(itemId: String): Boolean = true
                override suspend fun purgeCategory(folderId: String): Boolean = true
                override suspend fun postInventory(folderId: String, llsdXmlPayload: String): String = "ais-posted"
            }

            val repository = InventoryRepository(mockAis, udpDataSource)

            assertEquals("ais-copied-$folder1", repository.copyCategory(folder1, folder2))
            assertEquals("ais-moved-$folder1", repository.moveCategory(folder1, folder2))
            assertEquals("ais-moved-item-$item1", repository.moveItem(item1, folder2))
            assertEquals("ais-created-Subfolder", repository.createFolder(folder1, "Subfolder", 0))
            assertTrue(repository.deleteFolder(folder1))
            assertTrue(repository.purgeCategory(folder1))
            assertTrue(repository.deleteItem(item1))
            delay(150)
            assertTrue("No UDP inventory packets should be sent when AIS succeeds", sim.inventoryPackets.isEmpty())

            session.logout()
            scope.cancel()
        }
    }

    @Test
    fun testFallbackToRealUdpPacketsWhenAisClientIsNull() = runBlocking {
        FakeSim().use { sim ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val sessionId = UUID.randomUUID()
            val session = ViewerSession(FakeHttp { _, _ -> HttpResponse(404, ByteArray(0)) }, scope)
            session.connect(login(sim, sessionId))

            val folder1 = UUID.randomUUID()
            val folder2 = UUID.randomUUID()
            val item1 = UUID.randomUUID()

            // ViewerSession.inventoryRepository falls back to UDP when no InventoryAPIv3 cap is advertised.
            val repository = session.inventoryRepository

            try {
                repository.copyCategory(folder1.toString(), folder2.toString())
                fail("UDP must raise UnsupportedOperationException for copyCategory instead of fabricating IDs")
            } catch (_: UnsupportedOperationException) {
                // expected
            }

            assertEquals(folder1.toString(), repository.moveCategory(folder1.toString(), folder2.toString()))
            val createdIdStr = repository.createFolder(folder1.toString(), "NewDir", 0)
            val createdUuid = UUID.fromString(createdIdStr) // must be a valid UUID, never "udp-folder-..."
            assertEquals(item1.toString(), repository.moveItem(item1.toString(), folder2.toString(), "Renamed"))
            assertTrue(repository.deleteFolder(folder1.toString()))
            assertTrue(repository.purgeCategory(folder2.toString()))
            assertTrue(repository.deleteItem(item1.toString()))

            eventually { sim.inventoryPackets.takeIf { it.size >= 6 } }
            val packets = sim.inventoryPackets.toList()
            assertEquals(
                listOf(
                    Msg.MoveInventoryFolder,
                    Msg.CreateInventoryFolder,
                    Msg.MoveInventoryItem,
                    Msg.RemoveInventoryFolder,
                    Msg.PurgeInventoryDescendents,
                    Msg.RemoveInventoryItem,
                ),
                packets.map { it.first },
            )

            // Verify CreateInventoryFolder wire payload
            val createReader = WireReader(packets[1].second)
            assertEquals(sim.agent, createReader.uuid())
            assertEquals(sessionId, createReader.uuid())
            assertEquals(createdUuid, createReader.uuid())
            assertEquals(folder1, createReader.uuid())
            assertEquals(0, createReader.u8())
            assertEquals("NewDir", createReader.str1())

            // Verify RemoveInventoryItem wire payload
            val removeItemReader = WireReader(packets[5].second)
            assertEquals(sim.agent, removeItemReader.uuid())
            assertEquals(sessionId, removeItemReader.uuid())
            assertEquals(1, removeItemReader.u8())
            assertEquals(item1, removeItemReader.uuid())

            session.logout()
            scope.cancel()
        }
    }

    @Test
    fun testFallbackToRealUdpPacketsWhenAisCapabilityUnavailableExceptionOccurs() = runBlocking {
        FakeSim().use { sim ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val session = ViewerSession(FakeHttp { _, _ -> HttpResponse(404, ByteArray(0)) }, scope)
            session.connect(login(sim))

            val udpDataSource = UdpInventoryDataSource(
                circuitProvider = { session.currentCircuit },
                agentIdProvider = { session.selfId },
                sessionIdProvider = { session.currentSessionId },
            )
            val mockAis = object : AisOperations {
                override suspend fun copyCategory(folderId: String, targetFolderId: String): String =
                    throw AisCapabilityUnavailableException(405, "Method Not Allowed")
                override suspend fun moveCategory(folderId: String, targetFolderId: String): String =
                    throw AisCapabilityUnavailableException(501, "Not Implemented")
                override suspend fun moveItem(itemId: String, targetFolderId: String): String =
                    throw AisCapabilityUnavailableException(405, "Method Not Allowed")
                override suspend fun createFolder(parentId: String, name: String, folderType: Int): String =
                    throw AisCapabilityUnavailableException(405, "Method Not Allowed")
                override suspend fun deleteFolder(folderId: String): Boolean =
                    throw AisCapabilityUnavailableException(405, "Method Not Allowed")
                override suspend fun deleteItem(itemId: String): Boolean =
                    throw AisCapabilityUnavailableException(405, "Method Not Allowed")
                override suspend fun purgeCategory(folderId: String): Boolean =
                    throw AisCapabilityUnavailableException(501, "Not Implemented")
                override suspend fun postInventory(folderId: String, llsdXmlPayload: String): String = "ais-posted"
            }

            val repository = InventoryRepository(mockAis, udpDataSource)
            val folder1 = UUID.randomUUID()
            val folder2 = UUID.randomUUID()
            val item1 = UUID.randomUUID()

            assertEquals(folder1.toString(), repository.moveCategory(folder1.toString(), folder2.toString()))
            assertEquals(item1.toString(), repository.moveItem(item1.toString(), folder2.toString()))
            val createdId = UUID.fromString(repository.createFolder(folder1.toString(), "FallbackDir", -1))
            assertNotNull(createdId)
            assertTrue(repository.deleteFolder(folder1.toString()))
            assertTrue(repository.purgeCategory(folder2.toString()))
            assertTrue(repository.deleteItem(item1.toString()))

            eventually { sim.inventoryPackets.takeIf { it.size >= 6 } }
            assertEquals(
                listOf(
                    Msg.MoveInventoryFolder,
                    Msg.MoveInventoryItem,
                    Msg.CreateInventoryFolder,
                    Msg.RemoveInventoryFolder,
                    Msg.PurgeInventoryDescendents,
                    Msg.RemoveInventoryItem,
                ),
                sim.inventoryPackets.map { it.first },
            )

            session.logout()
            scope.cancel()
        }
    }

    @Test
    fun testDisconnectedSessionRaisesExplicitErrorWhenNoAisOrCircuit() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val session = ViewerSession(FakeHttp { _, _ -> HttpResponse(404, ByteArray(0)) }, scope)
        val id = UUID.randomUUID().toString()
        try {
            session.inventoryRepository.createFolder(id, "FailDir")
            fail("Expected IllegalStateException when disconnected with no AIS capability")
        } catch (e: IllegalStateException) {
            assertTrue(e.message!!.contains("no active UDP circuit"))
        }
        scope.cancel()
    }
}
