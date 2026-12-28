package app.linkpoint.core.scene

import java.util.UUID

/** Appearance of one prim face, from the TextureEntry block. */
data class FaceAppearance(
    val textureId: UUID,
    /** RGBA, each 0..1. */
    val color: FloatArray,
    val repeatU: Float, val repeatV: Float,
    val glow: Float,
    val offsetU: Float = 0f, val offsetV: Float = 0f, val rotation: Float = 0f,
    /** The face is drawn without lighting. */
    val fullbright: Boolean = false,
    /** Legacy bump type (low 5 bits of material byte, 0 = none). */
    val bump: Int = 0,
    /** Legacy shininess (top 2 bits of material byte: 0 = none, 1 = low, 2 = med, 3 = high). */
    val shiny: Int = 0,
    /** Optional legacy/PBR material UUID from TextureEntry material section. */
    val materialId: UUID? = null,
    /** PRIM_ALPHA_MODE: 0 = NONE, 1 = BLEND, 2 = MASK, 3 = EMISSIVE. */
    val alphaMode: Int = ALPHA_MODE_BLEND,
    /** Alpha cutoff for PRIM_ALPHA_MODE_MASK (0..1). */
    val alphaCutoff: Float = 0.5f,
) {
    override fun equals(other: Any?) = other is FaceAppearance && textureId == other.textureId && color.contentEquals(other.color) &&
        repeatU == other.repeatU && repeatV == other.repeatV && glow == other.glow &&
        offsetU == other.offsetU && offsetV == other.offsetV && rotation == other.rotation && fullbright == other.fullbright &&
        bump == other.bump && shiny == other.shiny && materialId == other.materialId &&
        alphaMode == other.alphaMode && alphaCutoff == other.alphaCutoff
    override fun hashCode() = (((textureId.hashCode() * 31 + color.contentHashCode()) * 31 + repeatU.hashCode()) * 31 + offsetU.hashCode()) * 31 +
        (if (fullbright) 1 else 0) + bump * 7 + shiny * 13 + (materialId?.hashCode() ?: 0) + alphaMode * 17

    /** True when the face has a texture that must be fetched (not the null id and not the viewer's blank white texture). */
    val hasTexture: Boolean get() = textureId != NULL_ID && textureId != BLANK_ID

    companion object {
        val NULL_ID = UUID(0, 0)
        /** The grid's built-in plain white texture. */
        val BLANK_ID: UUID = UUID.fromString("5748decc-f629-461c-9a36-a35a221fe21f")
        const val ALPHA_MODE_NONE = 0
        const val ALPHA_MODE_BLEND = 1
        const val ALPHA_MODE_MASK = 2
        const val ALPHA_MODE_EMISSIVE = 3
    }
}

/** The per-face colours and texture ids of an object. Faces without an exception use [default]. */
class TextureEntry(val default: FaceAppearance, private val faces: Map<Int, FaceAppearance>) {
    fun face(i: Int): FaceAppearance = faces[i] ?: default
    val explicitFaces: Set<Int> get() = faces.keys

    companion object {
        /** Returns null when the block is too short to hold a texture entry (some updates send none). */
        fun parse(data: ByteArray, start: Int = 0, length: Int = data.size - start): TextureEntry? {
            if (length < 16) return null
            val end = start + length
            var pos = start
            fun more() = pos < end

            // Each section: a default value, then (face bitfield, value) pairs until a zero bitfield.
            fun <T> section(size: Int, read: (Int) -> T): Pair<T, Map<Int, T>> {
                if (pos + size > end) throw IllegalArgumentException("Truncated texture entry")
                val default = read(pos); pos += size
                val map = HashMap<Int, T>()
                while (more()) {
                    var bits = 0L; var count = 0
                    var b: Int
                    do {
                        if (pos >= end) return default to map
                        b = data[pos++].toInt() and 0xFF
                        bits = (bits shl 7) or (b and 0x7F).toLong(); count += 7
                    } while (b and 0x80 != 0)
                    if (bits == 0L) break
                    if (pos + size > end) throw IllegalArgumentException("Truncated texture entry")
                    val v = read(pos); pos += size
                    for (face in 0 until count) if (bits and (1L shl face) != 0L) map[face] = v
                }
                return default to map
            }

            fun uuidAt(p: Int): UUID {
                var msb = 0L; var lsb = 0L
                for (i in 0 until 8) msb = (msb shl 8) or (data[p + i].toLong() and 0xFF)
                for (i in 8 until 16) lsb = (lsb shl 8) or (data[p + i].toLong() and 0xFF)
                return UUID(msb, lsb)
            }
            fun floatAt(p: Int) = java.lang.Float.intBitsToFloat(
                (data[p].toInt() and 0xFF) or ((data[p + 1].toInt() and 0xFF) shl 8) or ((data[p + 2].toInt() and 0xFF) shl 16) or ((data[p + 3].toInt() and 0xFF) shl 24),
            )

            val textures = section(16, ::uuidAt)
            // Colours are stored inverted: 255 means 0.
            val colors = section(4) { p -> FloatArray(4) { i -> (255 - (data[p + i].toInt() and 0xFF)) / 255f } }
            val repU = section(4, ::floatAt)
            val repV = section(4, ::floatAt)
            fun s16(p: Int) = ((data[p].toInt() and 0xFF) or (data[p + 1].toInt() shl 8)).toShort().toInt()
            val offU = section(2) { p -> s16(p) / 32767f }
            val offV = section(2) { p -> s16(p) / 32767f }
            val rot = section(2) { p -> ((data[p].toInt() and 0xFF) or ((data[p + 1].toInt() and 0xFF) shl 8)) / 32768f * (2f * Math.PI.toFloat()) }
            val mat = section(1) { p -> data[p].toInt() and 0xFF } // bits 0..4: bump, bit 0x20: fullbright, bits 6..7: shiny
            section(1) { 0 }                                       // media flags
            val glow = if (more()) section(1) { p -> (data[p].toInt() and 0xFF) / 255f } else 0f to emptyMap()
            val matIds: Pair<UUID?, Map<Int, UUID?>> = if (pos + 16 <= end) {
                try {
                    val m = section(16, ::uuidAt)
                    (m.first.takeIf { it != FaceAppearance.NULL_ID }) to m.second.mapValues { (_, v) -> v.takeIf { it != FaceAppearance.NULL_ID } }
                } catch (_: IllegalArgumentException) {
                    null to emptyMap()
                }
            } else null to emptyMap()

            fun toFace(
                tex: UUID, col: FloatArray, ru: Float, rv: Float, g: Float, ou: Float, ov: Float, rt: Float, matByte: Int, mid: UUID?,
            ) = FaceAppearance(
                textureId = tex,
                color = col,
                repeatU = ru,
                repeatV = rv,
                glow = g,
                offsetU = ou,
                offsetV = ov,
                rotation = rt,
                fullbright = (matByte and 0x20) != 0,
                bump = matByte and 0x1F,
                shiny = (matByte shr 6) and 0x03,
                materialId = mid,
            )

            val default = toFace(textures.first, colors.first, repU.first, repV.first, glow.first, offU.first, offV.first, rot.first, mat.first, matIds.first)
            val all = HashSet<Int>().apply {
                addAll(textures.second.keys); addAll(colors.second.keys); addAll(repU.second.keys); addAll(repV.second.keys); addAll(glow.second.keys)
                addAll(offU.second.keys); addAll(offV.second.keys); addAll(rot.second.keys); addAll(mat.second.keys); addAll(matIds.second.keys)
            }
            val faces = all.associateWith { f ->
                toFace(
                    textures.second[f] ?: textures.first, colors.second[f] ?: colors.first,
                    repU.second[f] ?: repU.first, repV.second[f] ?: repV.first, glow.second[f] ?: glow.first,
                    offU.second[f] ?: offU.first, offV.second[f] ?: offV.first, rot.second[f] ?: rot.first,
                    mat.second[f] ?: mat.first,
                    if (matIds.second.containsKey(f)) matIds.second[f] else matIds.first,
                )
            }
            return TextureEntry(default, faces)
        }
    }
}
