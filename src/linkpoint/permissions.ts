/**
 * Canonical Second Life permission bitmasks (LSL PERM_* constants) and
 * fail-closed permission evaluators shared across web/TypeScript modules.
 *
 * Per TPV_COMPLIANCE.md Section 3, missing or unhydrated permission fields
 * MUST evaluate to 0x00000000 (false).
 */

export const PERM_NONE = 0x00000000;
export const PERM_TRANSFER = 0x00002000; // 8192
export const PERM_MODIFY = 0x00004000; // 16384
export const PERM_COPY = 0x00008000; // 32768
export const PERM_EXPORT = 0x00010000; // 65536
export const PERM_MOVE = 0x00080000; // 524288
export const PERM_DAMAGE = 0x00100000; // 1048576
export const PERM_ALL = 0x7fffffff;
export const PERM_FULL_OWNER = 0x0008e000; // TRANSFER | MODIFY | COPY | MOVE

export interface RawPermissionInput {
  baseMask?: number;
  base_mask?: number;
  ownerMask?: number;
  owner_mask?: number;
  groupMask?: number;
  group_mask?: number;
  everyoneMask?: number;
  everyone_mask?: number;
  nextOwnerMask?: number;
  next_owner_mask?: number;
  groupOwned?: boolean;
  is_owner_group?: boolean;
  copy?: boolean;
  modify?: boolean;
  canModify?: boolean;
  transfer?: boolean;
  move?: boolean;
}

export interface NormalizedPermissions {
  baseMask: number;
  ownerMask: number;
  groupMask: number;
  everyoneMask: number;
  nextOwnerMask: number;
  groupOwned: boolean;
  copy: boolean;
  modify: boolean;
  transfer: boolean;
  move: boolean;
}

function toUint32Mask(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value >>> 0;
  }
  return null;
}

/**
 * Builds a bitmask from explicit boolean permission flags.
 * Fail-closed: only flags explicitly equal to `true` set their bit.
 */
export function buildMaskFromExplicitBooleans(perms?: RawPermissionInput | null): number | null {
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
export function normalizePermissions(
  rawPerms?: RawPermissionInput | null,
  groupOwnedFallback = false,
): NormalizedPermissions {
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

export function hasItemPermission(item: any, bit: number): boolean {
  if (!item || typeof item !== 'object') return false;
  const rawPerms =
    item.permissions && typeof item.permissions === 'object' ? item.permissions : item;
  const normalized = normalizePermissions(rawPerms, Boolean(item.groupOwned));
  return (normalized.ownerMask & (bit >>> 0)) !== 0;
}

export function canModifyItem(item: any): boolean {
  return hasItemPermission(item, PERM_MODIFY);
}

export function canCopyItem(item: any): boolean {
  return hasItemPermission(item, PERM_COPY);
}

export function canTransferItem(item: any): boolean {
  return hasItemPermission(item, PERM_TRANSFER);
}

export function evaluateObjectPermission(object: any, permType: string): boolean {
  if (!object || typeof object !== 'object') return false;
  if (object.avatar || object.isAvatar) return false;
  const perms = object.permissions;

  if (permType === 'modify') {
    if (typeof object.canModify === 'boolean') return object.canModify;
    if (perms && typeof perms === 'object') {
      if (perms.isAvatar || perms.avatar) return false;
      if (perms.canModify === false || perms.modify === false) return false;
      const ownerMask = toUint32Mask(perms.ownerMask ?? perms.owner_mask);
      if (ownerMask !== null) return (ownerMask & PERM_MODIFY) !== 0;
      if (typeof perms.canModify === 'boolean') return perms.canModify;
      if (typeof perms.modify === 'boolean') return perms.modify;
    }
    const directOwnerMask = toUint32Mask(object.ownerMask ?? object.owner_mask);
    if (directOwnerMask !== null) return (directOwnerMask & PERM_MODIFY) !== 0;
    return false;
  }

  if (permType === 'copy') {
    if (perms && typeof perms === 'object') {
      if (perms.copy === false) return false;
      const ownerMask = toUint32Mask(perms.ownerMask ?? perms.owner_mask);
      if (ownerMask !== null) return (ownerMask & PERM_COPY) !== 0;
      if (typeof perms.copy === 'boolean') return perms.copy;
    }
    const directOwnerMask = toUint32Mask(object.ownerMask ?? object.owner_mask);
    if (directOwnerMask !== null) return (directOwnerMask & PERM_COPY) !== 0;
    return false;
  }

  if (permType === 'transfer') {
    if (perms && typeof perms === 'object') {
      if (perms.transfer === false) return false;
      const ownerMask = toUint32Mask(perms.ownerMask ?? perms.owner_mask);
      if (ownerMask !== null) return (ownerMask & PERM_TRANSFER) !== 0;
      if (typeof perms.transfer === 'boolean') return perms.transfer;
    }
    const directOwnerMask = toUint32Mask(object.ownerMask ?? object.owner_mask);
    if (directOwnerMask !== null) return (directOwnerMask & PERM_TRANSFER) !== 0;
    return false;
  }

  if (permType === 'move') {
    if (perms && typeof perms === 'object') {
      if (perms.move === false) return false;
      const ownerMask = toUint32Mask(perms.ownerMask ?? perms.owner_mask);
      if (ownerMask !== null) return (ownerMask & PERM_MOVE) !== 0;
      if (typeof perms.move === 'boolean') return perms.move;
    }
    const directOwnerMask = toUint32Mask(object.ownerMask ?? object.owner_mask);
    if (directOwnerMask !== null) return (directOwnerMask & PERM_MOVE) !== 0;
    return false;
  }

  if (!perms || typeof perms !== 'object') return false;
  if (perms.isAvatar || perms.avatar) return false;
  return Boolean(perms[permType]);
}

export function canModifyObject(object: any): boolean {
  return evaluateObjectPermission(object, 'modify');
}
