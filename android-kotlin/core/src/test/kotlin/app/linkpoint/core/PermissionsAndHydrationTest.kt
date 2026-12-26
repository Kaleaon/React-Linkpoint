package app.linkpoint.core

import app.linkpoint.core.inventory.UdpInventoryDataSource
import app.linkpoint.core.model.AssetPermissions
import app.linkpoint.core.model.InventoryItem
import app.linkpoint.core.model.PermissionMasks
import app.linkpoint.core.net.Messages
import app.linkpoint.core.net.Msg
import app.linkpoint.core.net.Outgoing
import app.linkpoint.core.net.Received
import app.linkpoint.core.net.WireWriter
import app.linkpoint.core.scene.ObjectChange
import app.linkpoint.core.scene.ObjectDecoder
import app.linkpoint.core.scene.SceneStore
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
        val dispatched = mutableListOf<Outgoing>()
        val agentId = UUID.randomUUID()
        val sessionId = UUID.randomUUID()
        val itemId = UUID.randomUUID().toString()
        val folderId = UUID.randomUUID().toString()
        val trashId = UUID.randomUUID().toString()

        val udp = UdpInventoryDataSource(
            agentIdProvider = { agentId },
            sessionIdProvider = { sessionId },
            sendPacket = { packet -> dispatched.add(packet) }
        )

        udp.moveItem(itemId, trashId)
        udp.moveFolder(folderId, trashId)
        udp.purgeFolder(trashId)

        assertEquals(3, dispatched.size)
        assertEquals(Msg.MoveInventoryItem, dispatched[0].id)
        assertEquals(Msg.MoveInventoryFolder, dispatched[1].id)
        assertEquals(Msg.PurgeInventoryDescendents, dispatched[2].id)
    }

    @Test
    fun testObjectSelectMessageUsesCanonicalId() {
        val msg = Messages.objectSelect(UUID.randomUUID(), UUID.randomUUID(), listOf(101L, 202L))
        assertEquals(Msg.ObjectSelect, msg.id)
        assertTrue(msg.reliable)
    }
}
