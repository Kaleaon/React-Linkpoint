package app.linkpoint.core.scene

import app.linkpoint.core.model.PermissionMasks
import java.util.UUID

/** Shape parameters of a prim, already scaled to their natural units. */
data class PrimParams(
    /** 0x10 line, 0x20 circle, 0x30 circle2 (sphere-like), other values are treated as a line. */
    val pathCurve: Int = 0x10,
    /** Low nibble: 0 circle, 1 square, 2 isosceles triangle, 3 equilateral, 4 right triangle, 5 half circle. High nibble: hole shape. */
    val profileCurve: Int = 1,
    val pathBegin: Float = 0f, val pathEnd: Float = 1f,
    val pathScaleX: Float = 1f, val pathScaleY: Float = 1f,
    val shearX: Float = 0f, val shearY: Float = 0f,
    val twist: Float = 0f, val twistBegin: Float = 0f,
    val radiusOffset: Float = 0f,
    val taperX: Float = 0f, val taperY: Float = 0f,
    val revolutions: Float = 1f, val skew: Float = 0f,
    val profileBegin: Float = 0f, val profileEnd: Float = 1f, val profileHollow: Float = 0f,
)

enum class SculptKind { NONE, SCULPT, MESH }

data class SculptInfo(val assetId: UUID, val type: Int) {
    /** Sculpt type 5 marks a mesh asset; 1-4 are sculpt maps. */
    val kind: SculptKind get() = if ((type and 7) == 5) SculptKind.MESH else SculptKind.SCULPT
}

object PCode {
    const val PRIM = 9
    const val AVATAR = 47
    const val GRASS = 95
    const val NEW_TREE = 111
    const val PARTICLE_SYSTEM = 143
    const val TREE = 255
}

/** Bits of the sound flags the simulator sends with an object's sound. */
object SoundFlags {
    const val LOOP = 0x01
    const val SYNC_MASTER = 0x02
    const val SYNC_SLAVE = 0x04
    const val SYNC_PENDING = 0x08
    const val QUEUE = 0x10
    const val STOP = 0x20
}

/** The sound an object plays ([radius] is the half-width of the cube, in metres, outside which it is silent; 0 means no limit). */
data class ObjectSound(val soundId: UUID, val gain: Float, val flags: Int, val radius: Float, val ownerId: UUID? = null) {
    val loops get() = flags and SoundFlags.LOOP != 0
    val stopped get() = flags and SoundFlags.STOP != 0
}

/** Per-object texture animation (SL LLTextureAnim 16-byte block). */
data class TextureAnim(
    val mode: Int,
    /** Face index, or -1 for all faces. */
    val face: Int,
    val sizeX: Int,
    val sizeY: Int,
    val start: Float,
    val length: Float,
    val rate: Float,
) {
    val enabled: Boolean get() = (mode and ANIM_ON) != 0

    fun appliesTo(faceIndex: Int): Boolean = enabled && (face < 0 || face == faceIndex)

    /**
     * Evaluate animated UV transform `[repeatU, repeatV, offsetU, offsetV, rotation]` at [timeSeconds],
     * starting from the face's base transform.
     */
    fun applyTo(
        timeSeconds: Float,
        repeatU: Float,
        repeatV: Float,
        offsetU: Float,
        offsetV: Float,
        rotation: Float,
    ): FloatArray {
        if (!enabled) return floatArrayOf(repeatU, repeatV, offsetU, offsetV, rotation)
        val isSmooth = (mode and SMOOTH) != 0
        val isRotate = (mode and ROTATE) != 0
        val isScale = (mode and SCALE) != 0
        val isLoop = (mode and LOOP) != 0
        val isReverse = (mode and REVERSE) != 0
        val isPingPong = (mode and PING_PONG) != 0

        val sx = if (sizeX > 0) sizeX else 1
        val sy = if (sizeY > 0) sizeY else 1
        val numFrames = if (length > 0f) length else (sx * sy).toFloat().coerceAtLeast(1f)
        var frame = timeSeconds * rate
        if (isPingPong && numFrames > 0f) {
            val cycle = 2f * numFrames
            var pos = if (isLoop) ((frame % cycle) + cycle) % cycle else frame.coerceIn(0f, cycle)
            if (pos > numFrames) pos = cycle - pos
            frame = pos
        } else if (isLoop && numFrames > 0f) {
            frame = ((frame % numFrames) + numFrames) % numFrames
        } else if (numFrames > 0f) {
            frame = frame.coerceIn(0f, numFrames)
        }
        if (isReverse) frame = numFrames - frame
        val t = start + frame

        if (isRotate) {
            return floatArrayOf(repeatU, repeatV, offsetU, offsetV, rotation + t)
        }
        if (isScale) {
            val scale = if (kotlin.math.abs(t) > 1e-4f) t else 1f
            return floatArrayOf(repeatU * scale, repeatV * scale, offsetU, offsetV, rotation)
        }
        if (isSmooth) {
            return floatArrayOf(repeatU, repeatV, offsetU + t, offsetV, rotation)
        }
        val frameIdx = kotlin.math.floor(t.toDouble()).toInt().let {
            val total = (sx * sy).coerceAtLeast(1)
            ((it % total) + total) % total
        }
        val col = frameIdx % sx
        val row = frameIdx / sx
        val cellU = 1f / sx
        val cellV = 1f / sy
        return floatArrayOf(cellU, cellV, col * cellU, row * cellV, rotation)
    }

    companion object {
        const val ANIM_ON = 0x01
        const val LOOP = 0x02
        const val REVERSE = 0x04
        const val PING_PONG = 0x08
        const val SMOOTH = 0x10
        const val ROTATE = 0x20
        const val SCALE = 0x40
        const val BLOCK_SIZE = 16

        fun parse(data: ByteArray, offset: Int = 0, length: Int = data.size - offset): TextureAnim? {
            if (length < BLOCK_SIZE || offset < 0 || offset + BLOCK_SIZE > data.size) return null
            val mode = data[offset].toInt() and 0xFF
            if ((mode and ANIM_ON) == 0) return null
            val face = data[offset + 1].toInt() // signed: -1 = all faces
            val sizeX = data[offset + 2].toInt() and 0xFF
            val sizeY = data[offset + 3].toInt() and 0xFF
            fun f32(p: Int): Float = java.lang.Float.intBitsToFloat(
                (data[p].toInt() and 0xFF) or
                    ((data[p + 1].toInt() and 0xFF) shl 8) or
                    ((data[p + 2].toInt() and 0xFF) shl 16) or
                    ((data[p + 3].toInt() and 0xFF) shl 24),
            )
            return TextureAnim(mode, face, sizeX, sizeY, f32(offset + 4), f32(offset + 8), f32(offset + 12))
        }
    }
}

/** An object in the region as last described by the simulator. Fields the grid has not sent stay null. */
data class SimObject(
    val localId: Long,
    val fullId: UUID? = null,
    val parentId: Long = 0,
    val pcode: Int = PCode.PRIM,
    val scale: Vec3 = Vec3(0.5f, 0.5f, 0.5f),
    /** Relative to the parent when [parentId] is non-zero, otherwise region-relative. */
    val position: Vec3 = Vec3.ZERO,
    val rotation: Quat = Quat.IDENTITY,
    val params: PrimParams = PrimParams(),
    val textures: TextureEntry? = null,
    val sculpt: SculptInfo? = null,
    val hasFlexible: Boolean = false,
    val text: String? = null,
    val particles: ParticleParams? = null,
    val updateFlags: Long = 0,
    val sound: ObjectSound? = null,
    val creatorId: UUID? = null,
    val ownerId: UUID? = null,
    val groupId: UUID? = null,
    val name: String? = null,
    val description: String? = null,
    val permissions: PermissionMasks? = null,
    /** Per-face glTF RenderMaterial asset UUIDs decoded from ExtraParams type 0x80. */
    val renderMaterials: Map<Int, UUID> = emptyMap(),
    /** Optional per-object texture animation (SL LLTextureAnim). */
    val textureAnim: TextureAnim? = null,
) {
    val isAvatar get() = pcode == PCode.AVATAR
    /** Fail-closed: returns true only when non-avatar and ObjectProperties confirmed PERM_MODIFY. */
    val canModify: Boolean get() = !isAvatar && (permissions?.canModify == true)
}

/** A change reported by a decoded update message. */
sealed class ObjectChange {
    data class Full(val obj: SimObject) : ObjectChange()
    /** Motion only (terse update); [textures] is set when the update carried a new texture entry. */
    data class Motion(val localId: Long, val position: Vec3, val rotation: Quat, val isAvatar: Boolean, val textures: TextureEntry?) : ObjectChange()
    data class Properties(
        val fullId: UUID,
        val creatorId: UUID?,
        val ownerId: UUID?,
        val groupId: UUID?,
        val permissions: PermissionMasks,
        val name: String?,
        val description: String?,
    ) : ObjectChange()
    data class Killed(val localId: Long) : ObjectChange()
    /** Objects the simulator says exist but expects the viewer to request: we keep no cache. */
    data class NeedsFull(val localIds: List<Long>) : ObjectChange()
}
