'use strict';

/**
 * Canonical Second Life permission bitmasks (LSL PERM_* constants) and
 * fail-closed permission evaluators shared across desktop/server modules.
 *
 * Per TPV_COMPLIANCE.md Section 3, missing or unhydrated permission fields
 * MUST evaluate to 0x00000000 (false).
 */

const PERM_NONE = 0x00000000;
const PERM_TRANSFER = 0x00002000; // 8192
const PERM_MODIFY = 0x00004000; // 16384
const PERM_COPY = 0x00008000; // 32768
const PERM_EXPORT = 0x00010000; // 65536
const PERM_MOVE = 0x00080000; // 524288
const PERM_DAMAGE = 0x00100000; // 1048576
const PERM_ALL = 0x7fffffff;
const PERM_FULL_OWNER = 0x0008e000; // TRANSFER | MODIFY | COPY | MOVE

const PERMISSION_BITS = Object.freeze({
  NONE: PERM_NONE,
  TRANSFER: PERM_TRANSFER,
  MODIFY: PERM_MODIFY,
  COPY: PERM_COPY,
  EXPORT: PERM_EXPORT,
  MOVE: PERM_MOVE,
  DAMAGE: PERM_DAMAGE,
  ALL: PERM_ALL,
  FULL_OWNER: PERM_FULL_OWNER,
});

function toUint32Mask(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value >>> 0;
  }
  return null;
}

/**
 * Builds a bitmask from explicit boolean permission flags.
 * Fail-closed: only flags explicitly equal to `true` set their bit.
 */
function buildMaskFromExplicitBooleans(perms) {
  if (!perms || typeof perms !== 'object') return null;
  const hasExplicitBooleans =
    typeof perms.copy === 'boolean' ||
    typeof perms.modify === 'boolean' ||
    typeof perms.canModify === 'boolean' ||
    typeof perms.transfer === 'boolean' ||
    typeof perms.move === 'boolean';
  if (!hasExplicitBooleans) return null;

  let mask = PERM_NONE;
  if (perms.copy === true) mask |= PERM_COPY;
  if (perms.modify === true || perms.canModify === true) mask |= PERM_MODIFY;
  if (perms.transfer === true) mask |= PERM_TRANSFER;
  if (perms.move === true) mask |= PERM_MOVE;
  return mask >>> 0;
}

/**
 * Normalizes raw permission fields into full 32-bit unsigned Second Life masks.
 * Fail-closed: absent masks default to 0x00000000 (false).
 */
function normalizePermissions(rawPerms, groupOwnedFallback = false) {
  const raw = rawPerms && typeof rawPerms === 'object' ? rawPerms : null;
  const boolMask = buildMaskFromExplicitBooleans(raw);

  const rawBase = toUint32Mask(raw?.baseMask ?? raw?.base_mask);
  const rawOwner = toUint32Mask(raw?.ownerMask ?? raw?.owner_mask);
  const rawGroup = toUint32Mask(raw?.groupMask ?? raw?.group_mask);
  const rawEveryone = toUint32Mask(raw?.everyoneMask ?? raw?.everyone_mask);
  const rawNextOwner = toUint32Mask(raw?.nextOwnerMask ?? raw?.next_owner_mask);

  const ownerMask =
    rawOwner !== null
      ? rawOwner
      : rawBase !== null
        ? rawBase
        : boolMask !== null
          ? boolMask
          : PERM_NONE;
  const baseMask = rawBase !== null ? rawBase : ownerMask;
  const groupMask = rawGroup !== null ? rawGroup : PERM_NONE;
  const everyoneMask = rawEveryone !== null ? rawEveryone : PERM_NONE;
  const nextOwnerMask = rawNextOwner !== null ? rawNextOwner : PERM_NONE;
  const groupOwned = Boolean(raw?.groupOwned ?? raw?.is_owner_group ?? groupOwnedFallback ?? false);

  return {
    baseMask,
    ownerMask,
    groupMask,
    everyoneMask,
    nextOwnerMask,
    groupOwned,
    copy: (ownerMask & PERM_COPY) !== 0,
    modify: (ownerMask & PERM_MODIFY) !== 0,
    transfer: (ownerMask & PERM_TRANSFER) !== 0,
    move: (ownerMask & PERM_MOVE) !== 0,
  };
}

function hasPermissionMask(entity, bit) {
  if (!entity || typeof entity !== 'object') return false;
  const rawPerms =
    entity.permissions && typeof entity.permissions === 'object' ? entity.permissions : entity;
  const normalized = normalizePermissions(rawPerms, entity.groupOwned);
  return (normalized.ownerMask & (bit >>> 0)) !== 0;
}

function canModifyObject(object) {
  if (!object || typeof object !== 'object') return false;
  if (object.avatar || object.isAvatar) return false;
  if (typeof object.canModify === 'boolean') return object.canModify;
  if (object.permissions && typeof object.permissions === 'object') {
    if (object.permissions.modify === false || object.permissions.canModify === false) return false;
    const ownerMask = toUint32Mask(object.permissions.ownerMask ?? object.permissions.owner_mask);
    if (ownerMask !== null) return (ownerMask & PERM_MODIFY) !== 0;
    if (typeof object.permissions.modify === 'boolean') return object.permissions.modify;
    if (typeof object.permissions.canModify === 'boolean') return object.permissions.canModify;
  }
  const directOwnerMask = toUint32Mask(object.ownerMask ?? object.owner_mask);
  if (directOwnerMask !== null) return (directOwnerMask & PERM_MODIFY) !== 0;
  return false;
}

module.exports = {
  PERM_NONE,
  PERM_TRANSFER,
  PERM_MODIFY,
  PERM_COPY,
  PERM_EXPORT,
  PERM_MOVE,
  PERM_DAMAGE,
  PERM_ALL,
  PERM_FULL_OWNER,
  PERMISSION_BITS,
  normalizePermissions,
  hasPermissionMask,
  canModifyObject,
};
