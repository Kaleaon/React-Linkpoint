package app.linkpoint.core.inventory

class InventoryRepository(
    private val aisClientProvider: () -> AisOperations?,
    private val udpDataSource: UdpInventoryDataSource,
) {
    constructor(
        aisClient: AisOperations?,
        udpDataSource: UdpInventoryDataSource,
    ) : this({ aisClient }, udpDataSource)

    private inline fun <T> fallbackOnUnavailable(
        aisBlock: (AisOperations) -> T,
        udpBlock: () -> T,
    ): T {
        val ais = aisClientProvider() ?: return udpBlock()
        return try {
            aisBlock(ais)
        } catch (e: AisCapabilityUnavailableException) {
            udpBlock()
        } catch (e: AisHttpException) {
            if (e.statusCode == 405 || e.statusCode == 501) {
                udpBlock()
            } else {
                throw e
            }
        }
    }

    suspend fun copyCategory(folderId: String, targetFolderId: String): String =
        fallbackOnUnavailable(
            aisBlock = { it.copyCategory(folderId, targetFolderId) },
            udpBlock = { udpDataSource.copyFolder(folderId, targetFolderId) },
        )

    suspend fun moveCategory(folderId: String, targetFolderId: String): String =
        fallbackOnUnavailable(
            aisBlock = { it.moveCategory(folderId, targetFolderId) },
            udpBlock = { udpDataSource.moveFolder(folderId, targetFolderId) },
        )

    suspend fun moveItem(itemId: String, targetFolderId: String, newName: String = ""): String =
        fallbackOnUnavailable(
            aisBlock = { it.moveItem(itemId, targetFolderId) },
            udpBlock = { udpDataSource.moveItem(itemId, targetFolderId, newName) },
        )

    suspend fun createFolder(parentId: String, name: String, folderType: Int = -1): String =
        fallbackOnUnavailable(
            aisBlock = { it.createFolder(parentId, name, folderType) },
            udpBlock = { udpDataSource.createFolder(parentId, name, folderType) },
        )

    suspend fun patchCategory(folderId: String, updates: Map<String, Any?>): Boolean {
        val ais = aisClientProvider()
            ?: throw AisCapabilityUnavailableException(501, "InventoryAPIv3 capability is unavailable for PATCH")
        return ais.patchCategory(folderId, updates)
    }

    suspend fun deleteFolder(folderId: String): Boolean =
        fallbackOnUnavailable(
            aisBlock = { it.deleteFolder(folderId) },
            udpBlock = { udpDataSource.deleteFolder(folderId) },
        )

    suspend fun deleteItem(itemId: String): Boolean =
        fallbackOnUnavailable(
            aisBlock = { it.deleteItem(itemId) },
            udpBlock = { udpDataSource.deleteItem(itemId) },
        )

    suspend fun purgeCategory(folderId: String): Boolean =
        fallbackOnUnavailable(
            aisBlock = { it.purgeCategory(folderId) },
            udpBlock = { udpDataSource.purgeFolder(folderId) },
        )

    suspend fun incrementCofVersion(): Int? {
        val ais = aisClientProvider()
            ?: throw AisCapabilityUnavailableException(501, "IncrementCOFVersion capability is unavailable")
        return ais.incrementCofVersion()
    }
}
