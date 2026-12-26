package app.linkpoint.core.inventory

import app.linkpoint.core.net.Circuit
import app.linkpoint.core.net.Messages
import java.util.UUID

/**
 * Dispatches real Second Life UDP inventory messages over an active [Circuit].
 * Raises explicit errors when no active circuit/session is available or when an operation
 * (such as folder copy) is not supported by the legacy UDP protocol.
 */
class UdpInventoryDataSource(
    private val circuitProvider: () -> Circuit?,
    private val agentIdProvider: () -> UUID?,
    private val sessionIdProvider: () -> UUID?,
    private val uuidGenerator: () -> UUID = { UUID.randomUUID() },
) {
    private fun requireActiveSession(): Triple<Circuit, UUID, UUID> {
        val circuit = circuitProvider()
            ?: throw IllegalStateException("Cannot execute UDP inventory operation: no active UDP circuit")
        val agentId = agentIdProvider()
            ?: throw IllegalStateException("Cannot execute UDP inventory operation: agent ID is unavailable")
        val sessionId = sessionIdProvider()
            ?: throw IllegalStateException("Cannot execute UDP inventory operation: session ID is unavailable")
        return Triple(circuit, agentId, sessionId)
    }

    private fun parseUuid(value: String, label: String): UUID =
        try {
            UUID.fromString(value)
        } catch (e: IllegalArgumentException) {
            throw IllegalArgumentException("Invalid UUID for $label: $value", e)
        }

    fun copyFolder(folderId: String, targetFolderId: String): String {
        throw UnsupportedOperationException(
            "Copying inventory folders requires the InventoryAPIv3 capability; UDP does not support CopyInventoryFolder ($folderId -> $targetFolderId)",
        )
    }

    fun moveFolder(folderId: String, targetFolderId: String): String {
        val (circuit, agentId, sessionId) = requireActiveSession()
        val folderUuid = parseUuid(folderId, "folderId")
        val targetUuid = parseUuid(targetFolderId, "targetFolderId")
        circuit.send(Messages.moveInventoryFolder(agentId, sessionId, folderUuid, targetUuid))
        return folderUuid.toString()
    }

    fun moveItem(itemId: String, targetFolderId: String, newName: String = ""): String {
        val (circuit, agentId, sessionId) = requireActiveSession()
        val itemUuid = parseUuid(itemId, "itemId")
        val targetUuid = parseUuid(targetFolderId, "targetFolderId")
        circuit.send(Messages.moveInventoryItem(agentId, sessionId, itemUuid, targetUuid, newName))
        return itemUuid.toString()
    }

    fun createFolder(parentId: String, name: String, folderType: Int = -1): String {
        val (circuit, agentId, sessionId) = requireActiveSession()
        val parentUuid = parseUuid(parentId, "parentId")
        val newFolderId = uuidGenerator()
        circuit.send(Messages.createInventoryFolder(agentId, sessionId, newFolderId, parentUuid, folderType, name))
        return newFolderId.toString()
    }

    fun deleteFolder(folderId: String): Boolean {
        val (circuit, agentId, sessionId) = requireActiveSession()
        val folderUuid = parseUuid(folderId, "folderId")
        circuit.send(Messages.removeInventoryFolder(agentId, sessionId, folderUuid))
        return true
    }

    fun deleteItem(itemId: String): Boolean {
        val (circuit, agentId, sessionId) = requireActiveSession()
        val itemUuid = parseUuid(itemId, "itemId")
        circuit.send(Messages.removeInventoryItem(agentId, sessionId, itemUuid))
        return true
    }

    fun purgeFolder(folderId: String): Boolean {
        val (circuit, agentId, sessionId) = requireActiveSession()
        val folderUuid = parseUuid(folderId, "folderId")
        circuit.send(Messages.purgeInventoryDescendents(agentId, sessionId, folderUuid))
        return true
    }
}
