package app.linkpoint.core.inventory

import app.linkpoint.core.net.Messages
import app.linkpoint.core.net.Outgoing
import java.util.UUID

/**
 * UDP fallback data source for inventory mutations (OpenSim or regions lacking InventoryAPIv3).
 * When wired with a circuit packet sender, dispatches canonical UDP messages
 * (MoveInventoryItem, MoveInventoryFolder, CreateInventoryFolder, RemoveInventoryFolder,
 * RemoveInventoryItem, PurgeInventoryDescendents).
 */
class UdpInventoryDataSource(
    private val sendPacket: ((Outgoing) -> Unit)? = null,
    private val agentIdProvider: (() -> UUID)? = null,
    private val sessionIdProvider: (() -> UUID)? = null,
) {
    val operationLog = mutableListOf<String>()

    private fun parseUuidOrNull(raw: String): UUID? = try {
        UUID.fromString(raw)
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun dispatchIfConnected(build: (agentId: UUID, sessionId: UUID) -> Outgoing) {
        val sender = sendPacket ?: return
        val agentId = agentIdProvider?.invoke() ?: return
        val sessionId = sessionIdProvider?.invoke() ?: return
        sender(build(agentId, sessionId))
    }

    fun copyFolder(folderId: String, targetFolderId: String): String {
        val resultId = "udp-copy-$folderId"
        operationLog.add("UDP:MoveInventoryFolder(folderId=$folderId, targetFolderId=$targetFolderId, copy=true)")
        return resultId
    }

    fun moveFolder(folderId: String, targetFolderId: String): String {
        operationLog.add("UDP:MoveInventoryFolder(folderId=$folderId, targetFolderId=$targetFolderId, copy=false)")
        val fUuid = parseUuidOrNull(folderId)
        val tUuid = parseUuidOrNull(targetFolderId)
        if (fUuid != null && tUuid != null) {
            dispatchIfConnected { agentId, sessionId ->
                Messages.moveInventoryFolder(agentId, sessionId, fUuid, tUuid)
            }
        }
        return folderId
    }

    fun moveItem(itemId: String, targetFolderId: String, newName: String = ""): String {
        operationLog.add("UDP:MoveInventoryItem(itemId=$itemId, targetFolderId=$targetFolderId)")
        val iUuid = parseUuidOrNull(itemId)
        val tUuid = parseUuidOrNull(targetFolderId)
        if (iUuid != null && tUuid != null) {
            dispatchIfConnected { agentId, sessionId ->
                Messages.moveInventoryItem(agentId, sessionId, iUuid, tUuid, newName)
            }
        }
        return itemId
    }

    fun createFolder(parentId: String, name: String, folderType: Int = -1): String {
        val generatedUuid = UUID.randomUUID()
        val pUuid = parseUuidOrNull(parentId)
        val newFolderId = if (sendPacket != null && pUuid != null) generatedUuid.toString() else "udp-folder-$name-$parentId"
        operationLog.add("UDP:CreateInventoryFolder(parentId=$parentId, name=$name, type=$folderType)")
        if (pUuid != null) {
            dispatchIfConnected { agentId, sessionId ->
                Messages.createInventoryFolder(agentId, sessionId, generatedUuid, pUuid, folderType, name)
            }
        }
        return newFolderId
    }

    fun deleteFolder(folderId: String): Boolean {
        operationLog.add("UDP:RemoveInventoryFolder(folderId=$folderId)")
        val fUuid = parseUuidOrNull(folderId)
        if (fUuid != null) {
            dispatchIfConnected { agentId, sessionId ->
                Messages.removeInventoryFolder(agentId, sessionId, fUuid)
            }
        }
        return true
    }

    fun deleteItem(itemId: String): Boolean {
        operationLog.add("UDP:RemoveInventoryItem(itemId=$itemId)")
        val iUuid = parseUuidOrNull(itemId)
        if (iUuid != null) {
            dispatchIfConnected { agentId, sessionId ->
                Messages.removeInventoryItem(agentId, sessionId, iUuid)
            }
        }
        return true
    }

    fun purgeFolder(folderId: String): Boolean {
        operationLog.add("UDP:PurgeInventoryDescendents(folderId=$folderId)")
        val fUuid = parseUuidOrNull(folderId)
        if (fUuid != null) {
            dispatchIfConnected { agentId, sessionId ->
                Messages.purgeInventoryDescendents(agentId, sessionId, fUuid)
            }
        }
        return true
    }
}
