package app.linkpoint.core

import app.linkpoint.core.inventory.UdpInventoryDataSource
import app.linkpoint.core.login.LoginResult
import app.linkpoint.core.model.AssetPermissions
import app.linkpoint.core.model.InventoryItem
import app.linkpoint.core.model.PermissionMasks
import app.linkpoint.core.net.HttpResponse
import app.linkpoint.core.net.Messages
import app.linkpoint.core.net.Msg
import app.linkpoint.core.net.Received
import app.linkpoint.core.net.WireWriter
import app.linkpoint.core.scene.ObjectChange
import app.linkpoint.core.scene.ObjectDecoder
import app.linkpoint.core.scene.SceneStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class PermissionsAndHydrationTest {

    @Test
    fun testFailClosedInventoryItemPermissions() {
        val zeroUuid = UUID(0L, 0L)
        val item = InventoryItem(
            id = zeroUuid,
            parentId = zeroUuid,
            name = "Restricted Notecard",
            assetType = 7,
            invType = 7,
            description = "",
            assetId = zeroUuid
        )
        assertEquals(0, item.permissions.ownerMask)
        assertFalse(item.permissions.canModify)
        assertFalse(item.permissions.canCopy)
        assertFalse(item.permissions.canTransfer)

        val editableItem = item.copy(
            permissions = PermissionMasks(ownerMask = AssetPermissions.PERM_MODIFY or AssetPermissions.PERM_COPY)
        )
        assertTrue(editableItem.permissions.canModify)
        assertTrue(editableItem.permissions.canCopy)
        assertFalse(editableItem.permissions.canTransfer)
    }

    @Test
    fun testObjectPropertiesDecodingAndSceneStoreHydration() {
        val fullId = UUID.randomUUID()
        val creatorId = UUID.randomUUID()
        val ownerId = UUID.randomUUID()
        val groupId = UUID.randomUUID()
        val lastOwnerId = UUID.randomUUID()
        val zeroUuid = UUID(0L, 0L)

        // Build binary ObjectProperties payload (1 block)
        val w = WireWriter()
        w.u8(1) // count
        w.uuid(fullId)
        w.uuid(creatorId)
        w.uuid(ownerId)
        w.uuid(groupId)
        w.u64(1700000000L) // CreationDate
        w.u32(AssetPermissions.PERM_ALL.toLong()) // BaseMask
        w.u32((AssetPermissions.PERM_MODIFY or AssetPermissions.PERM_COPY).toLong()) // OwnerMask
        w.u32(0L) // GroupMask
        w.u32(0L) // EveryoneMask
        w.u32(AssetPermissions.PERM_COPY.toLong()) // NextOwnerMask
        w.s32(0) // OwnershipCost
        w.u8(0) // SaleType
        w.s32(0) // SalePrice
        w.u8(0) // AggregatePerms
        w.u8(0) // AggregatePermTextures
        w.u8(0) // AggregatePermTexturesOwner
        w.u32(0L) // Category
        w.u16(1) // InventorySerial
        w.uuid(zeroUuid) // ItemID
        w.uuid(zeroUuid) // FolderID
        w.uuid(zeroUuid) // FromTaskID
        w.uuid(lastOwnerId) // LastOwnerID
        w.str1("Editable Crate")
        w.str1("Test description")
        w.str1("")
        w.str1("")
        w.bin1(ByteArray(0)) // TextureID

        val changes = ObjectDecoder.decode(Msg.ObjectProperties, w.toByteArray())
        assertEquals(1, changes.size)
        val props = changes[0] as ObjectChange.Properties
        assertEquals(fullId, props.fullId)
        assertEquals(creatorId, props.creatorId)
        assertEquals(ownerId, props.ownerId)
        assertEquals("Editable Crate", props.name)
        assertTrue(props.permissions.canModify)
        assertTrue(props.permissions.canCopy)
        assertFalse(props.permissions.canTransfer)

        // Verify SceneStore processes ObjectProperties cleanly without throwing
        val store = SceneStore()
        store.process(Received(id = Msg.ObjectProperties, body = w.toByteArray()))
    }

    @Test
    fun testUdpInventoryDataSourceDispatchesRealPacketsWhenWired() = runBlocking {
        FakeSim().use { sim ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val session = ViewerSession(FakeHttp { _, _ -> HttpResponse(404, ByteArray(0)) }, scope)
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
                ),
            )

            val itemId = UUID.randomUUID().toString()
            val folderId = UUID.randomUUID().toString()
            val trashId = UUID.randomUUID().toString()

            val udp = UdpInventoryDataSource(
                circuitProvider = { session.currentCircuit },
                agentIdProvider = { session.selfId },
                sessionIdProvider = { session.currentSessionId },
            )

            udp.moveItem(itemId, trashId)
            udp.moveFolder(folderId, trashId)
            udp.purgeFolder(trashId)

            val deadline = System.currentTimeMillis() + 5000
            while (sim.inventoryPackets.size < 3 && System.currentTimeMillis() < deadline) {
                delay(25)
            }

            assertEquals(3, sim.inventoryPackets.size)
            assertEquals(Msg.MoveInventoryItem, sim.inventoryPackets[0].first)
            assertEquals(Msg.MoveInventoryFolder, sim.inventoryPackets[1].first)
            assertEquals(Msg.PurgeInventoryDescendents, sim.inventoryPackets[2].first)

            session.logout()
            scope.cancel()
        }
    }

    @Test
    fun testObjectSelectMessageUsesCanonicalId() {
        val msg = Messages.objectSelect(UUID.randomUUID(), UUID.randomUUID(), listOf(101L, 202L))
        assertEquals(Msg.ObjectSelect, msg.id)
        assertTrue(msg.reliable)
    }
}
