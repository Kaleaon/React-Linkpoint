package app.linkpoint.core.scene

/**
 * Names of the joints a Second Life avatar skeleton has, so a rigged mesh can be checked against it. The base skeleton
 * (m* bones) and the collision volumes rigged clothing is usually weighted to; Bento extras (face, wings, tail, fingers
 * beyond the base hand) are not listed and show up as unknown joints, which is informational only.
 */
object AvatarSkeleton {
    val BONES: Set<String> = setOf(
        "mPelvis", "mTorso", "mChest", "mNeck", "mHead", "mSkull", "mEyeRight", "mEyeLeft",
        "mCollarLeft", "mShoulderLeft", "mElbowLeft", "mWristLeft",
        "mCollarRight", "mShoulderRight", "mElbowRight", "mWristRight",
        "mHipRight", "mKneeRight", "mAnkleRight", "mFootRight", "mToeRight",
        "mHipLeft", "mKneeLeft", "mAnkleLeft", "mFootLeft", "mToeLeft",
        "mSpine1", "mSpine2", "mSpine3", "mSpine4", "mGroin", "mHandMiddle1Left", "mHandMiddle1Right",
        "mHandIndex1Left", "mHandIndex1Right", "mHandThumb1Left", "mHandThumb1Right",
    )

    val COLLISION_VOLUMES: Set<String> = setOf(
        "PELVIS", "BACK", "CHEST", "L_CLAVICLE", "R_CLAVICLE", "LEFT_PEC", "RIGHT_PEC", "UPPER_BACK", "LOWER_BACK", "BELLY", "BUTT",
        "LEFT_HANDLE", "RIGHT_HANDLE", "L_UPPER_ARM", "L_LOWER_ARM", "L_HAND", "R_UPPER_ARM", "R_LOWER_ARM", "R_HAND",
        "L_UPPER_LEG", "L_LOWER_LEG", "L_FOOT", "R_UPPER_LEG", "R_LOWER_LEG", "R_FOOT", "NECK", "HEAD",
    )

    fun isKnown(name: String) = name in BONES || name in COLLISION_VOLUMES

    /**
     * Compute column-major 4x4 bone matrices for Filament GPU skinning (`RenderableManager.setBonesAsMatrices`).
     * Each bone matrix is `jointWorld * inverseBind * bindShape` (rest pose uses identity jointWorld, yielding
     * `inverseBind * bindShape` when a joint override is absent, or identity when the bind matrix is identity).
     * Clamped to 255 bones to respect Filament's UBYTE4 bone index limit.
     */
    fun computeSkinningMatrices(skin: LlMesh.MeshSkin, jointOverrides: Map<String, FloatArray> = emptyMap()): FloatArray {
        val count = skin.jointNames.size.coerceAtMost(255)
        val out = FloatArray(count * 16)
        val tmp = FloatArray(16)
        for (i in 0 until count) {
            val name = skin.jointNames[i]
            val world = jointOverrides[name]
            if (world == null) {
                // Rest pose: bind-shape-aligned identity so the rigged mesh renders in its authored T/A pose.
                out[i * 16] = 1f; out[i * 16 + 5] = 1f; out[i * 16 + 10] = 1f; out[i * 16 + 15] = 1f
            } else {
                val invBind = skin.inverseBind[i]
                mulMat4(invBind, skin.bindShape, tmp)
                mulMat4(world, tmp, out, i * 16)
            }
        }
        return out
    }

    private fun mulMat4(a: FloatArray, b: FloatArray, dst: FloatArray, dstOffset: Int = 0) {
        for (col in 0 until 4) {
            val bo = col * 4
            val b0 = b[bo]; val b1 = b[bo + 1]; val b2 = b[bo + 2]; val b3 = b[bo + 3]
            for (row in 0 until 4) {
                dst[dstOffset + bo + row] =
                    a[row] * b0 + a[4 + row] * b1 + a[8 + row] * b2 + a[12 + row] * b3
            }
        }
    }
}
