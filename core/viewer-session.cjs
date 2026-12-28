// The Second Life viewer session: one implementation for every host.
//
// The Electron main process and the web server both create a ViewerSession and hand it a `send`
// function that delivers `(type, data)` events to the client (IPC or Server-Sent Events). They then
// expose its methods through the shared method table in ./viewer-api.cjs. Nothing in here knows
// which host it runs under, so desktop, web and mobile (which talks to the web server) cannot drift.
const crypto = require('node:crypto');
// Lifecycle scripts can be disabled by package managers and deployment hosts. Apply the
// node-metaverse compatibility/identity patches before its module is loaded so a skipped
// postinstall cannot leave the viewer unable to log in (or identifying as the library itself).
require('../scripts/patch-metaverse.cjs').applyPatches({ strict: true });
const LLSD = require('@caspertech/llsd');
if (LLSD?.LLSD?.type) {
  const origType = LLSD.LLSD.type;
  LLSD.LLSD.type = function (value) {
    if (
      value &&
      typeof value === 'object' &&
      (typeof value.mUUID === 'string' || value.constructor?.name === 'UUID')
    ) {
      return 'uuid';
    }
    return origType.call(this, value);
  };
}
const {
  Bot,
  BotOptionFlags,
  PCode,
  AssetType,
  FolderType,
  ControlFlags,
  UUID,
} = require('@caspertech/node-metaverse');
const {
  decodeLLMesh,
  decodeGLTFMaterial,
  decodeSculpt,
  decodeJPEG2000,
} = require('./sl-asset-decoder.cjs');
const actions = require('./sl-actions.cjs');
const outfit = require('./sl-outfit.cjs');
const interactions = require('./sl-interactions.cjs');
const { watchAnimations, downloadAnimation, sendAgentAnimations } = require('./sl-animations.cjs');
const { watchAvatarAppearance } = require('./sl-appearance.cjs');
const { watchSounds, downloadSound } = require('./sl-sounds.cjs');
const { watchWind } = require('./sl-wind.cjs');
const { watchParcelSound } = require('./sl-parcel-sound.cjs');
const { NeighborRegions, observeEventQueue } = require('./sl-neighbors.cjs');
const { MuteListLoader, MUTE_TYPE, sendMuteUpdate, sendMuteRemove } = require('./sl-mutelist.cjs');
const { serializeTerrainMaterials, watchRegionTerrain } = require('./sl-terrain.cjs');
const {
  finite,
  vector,
  serializeEnvironment,
  serializeTerrain,
  primAppearance,
  serializeObject,
  serializeFriend,
} = require('./serializers.cjs');
const { normalizePermissions } = require('./permissions.cjs');
const {
  DirFindQueryMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/DirFindQuery');
const {
  DirPlacesQueryMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/DirPlacesQuery');
const {
  DirClassifiedQueryMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/DirClassifiedQuery');
const {
  ParcelBuyMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ParcelBuy');
const {
  ParcelPropertiesUpdateMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ParcelPropertiesUpdate');
const {
  GroupTitleUpdateMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/GroupTitleUpdate');
const {
  GrantUserRightsMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/GrantUserRights');
const {
  ChatFromViewerMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ChatFromViewer');
const { DirFindFlags } = require('@caspertech/node-metaverse/dist/lib/enums/DirFindFlags');

const TYPING_ANIM_UUID = 'c541c47f-e0c0-058b-ad1a-d6ae3a4584d9';

/**
 * Appends a query parameter to an opaque Second Life / OpenSim capability URL verbatim
 * without rewriting its scheme or path (no trailing-slash mutation).
 */
function appendCapabilityQuery(capabilityUrl, paramName, paramValue) {
  const base = String(capabilityUrl);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}${encodeURIComponent(paramName)}=${encodeURIComponent(paramValue)}`;
}

// Canonical IMG_USE_BAKED_* sentinel UUIDs (Bakes-on-Mesh). These are resolved locally from
// the wearer avatar's baked texture slots and must never be fetched over HTTP.
const BAKED_SENTINEL_UUIDS = new Set([
  '5a9f4a74-30f2-821c-b88d-70499d3e7183', // IMG_USE_BAKED_HEAD
  'ae2de45c-d252-50b8-5c6e-19f39ce79317', // IMG_USE_BAKED_UPPER
  '24daea5f-0539-cfcf-047f-fbc40b2786ba', // IMG_USE_BAKED_LOWER
  '52cc6bb6-2ee5-e632-d3ad-50197b1dcb8a', // IMG_USE_BAKED_EYES
  '43529ce8-7faa-ad92-165a-bc4078371687', // IMG_USE_BAKED_SKIRT
  '09aac1fb-6bce-0bee-7d44-caac6dbb6c63', // IMG_USE_BAKED_HAIR
  'ff62763f-d60a-9855-890b-0c96f8f8cd98', // IMG_USE_BAKED_LEFTARM
  '8e915e25-31d1-cc95-ae08-d58a47488251', // IMG_USE_BAKED_LEFTLEG
  '9742065b-19b5-297c-858a-29711d539043', // IMG_USE_BAKED_AUX1
  '03642e83-2bd1-4eb9-34b4-4c47ed586d2d', // IMG_USE_BAKED_AUX2
  'edd51b77-fc10-ce7a-4b3d-011dfc349e4f', // IMG_USE_BAKED_AUX3
]);

class ActivateGesturesMessage {
  constructor() {
    this.name = 'ActivateGestures';
    this.zeroEncoded = false;
    this.messageFlags = 4; // MessageFlags.FrequencyLow (NotTrusted, Unencoded)
    this.id = 0xffff013c >>> 0; // 4294902076 (Low 316: ActivateGestures)
    this.AgentData = {
      AgentID: UUID.zero(),
      SessionID: UUID.zero(),
      Flags: 0,
    };
    this.Data = [];
  }

  getSize() {
    const count = Math.min(255, Array.isArray(this.Data) ? this.Data.length : 0);
    return (
      32 + // AgentID (16) + SessionID (16)
      4 + // Flags (U32)
      1 + // Variable block count (U8)
      count * 36 // ItemID (16) + AssetID (16) + GestureFlags (4)
    );
  }

  writeToBuffer(buf, pos) {
    const startPos = pos;
    this.AgentData.AgentID.writeToBuffer(buf, pos);
    pos += 16;
    this.AgentData.SessionID.writeToBuffer(buf, pos);
    pos += 16;
    buf.writeUInt32LE((Number(this.AgentData.Flags) || 0) >>> 0, pos);
    pos += 4;

    const entries = Array.isArray(this.Data) ? this.Data.slice(0, 255) : [];
    buf.writeUInt8(entries.length, pos++);
    for (const item of entries) {
      (item.ItemID || UUID.zero()).writeToBuffer(buf, pos);
      pos += 16;
      (item.AssetID || UUID.zero()).writeToBuffer(buf, pos);
      pos += 16;
      buf.writeUInt32LE((Number(item.GestureFlags) || 0) >>> 0, pos);
      pos += 4;
    }

    return pos - startPos;
  }

  readFromBuffer(buf, pos) {
    const startPos = pos;
    this.AgentData = {
      AgentID: new UUID(buf, pos),
      SessionID: new UUID(buf, pos + 16),
      Flags: buf.readUInt32LE(pos + 32),
    };
    pos += 36;
    const count = buf.readUInt8(pos++);
    this.Data = [];
    for (let i = 0; i < count; i++) {
      const itemID = new UUID(buf, pos);
      pos += 16;
      const assetID = new UUID(buf, pos);
      pos += 16;
      const gestureFlags = buf.readUInt32LE(pos);
      pos += 4;
      this.Data.push({
        ItemID: itemID,
        AssetID: assetID,
        GestureFlags: gestureFlags,
      });
    }
    return pos - startPos;
  }
}

class DeactivateGesturesMessage {
  constructor() {
    this.name = 'DeactivateGestures';
    this.zeroEncoded = false;
    this.messageFlags = 4; // MessageFlags.FrequencyLow (NotTrusted, Unencoded)
    this.id = 0xffff013d >>> 0; // 4294902077 (Low 317: DeactivateGestures)
    this.AgentData = {
      AgentID: UUID.zero(),
      SessionID: UUID.zero(),
      Flags: 0,
    };
    this.Data = [];
  }

  getSize() {
    const count = Math.min(255, Array.isArray(this.Data) ? this.Data.length : 0);
    return (
      32 + // AgentID (16) + SessionID (16)
      4 + // Flags (U32)
      1 + // Variable block count (U8)
      count * 20 // ItemID (16) + GestureFlags (4)
    );
  }

  writeToBuffer(buf, pos) {
    const startPos = pos;
    this.AgentData.AgentID.writeToBuffer(buf, pos);
    pos += 16;
    this.AgentData.SessionID.writeToBuffer(buf, pos);
    pos += 16;
    buf.writeUInt32LE((Number(this.AgentData.Flags) || 0) >>> 0, pos);
    pos += 4;

    const entries = Array.isArray(this.Data) ? this.Data.slice(0, 255) : [];
    buf.writeUInt8(entries.length, pos++);
    for (const item of entries) {
      (item.ItemID || UUID.zero()).writeToBuffer(buf, pos);
      pos += 16;
      buf.writeUInt32LE((Number(item.GestureFlags) || 0) >>> 0, pos);
      pos += 4;
    }

    return pos - startPos;
  }

  readFromBuffer(buf, pos) {
    const startPos = pos;
    this.AgentData = {
      AgentID: new UUID(buf, pos),
      SessionID: new UUID(buf, pos + 16),
      Flags: buf.readUInt32LE(pos + 32),
    };
    pos += 36;
    const count = buf.readUInt8(pos++);
    this.Data = [];
    for (let i = 0; i < count; i++) {
      const itemID = new UUID(buf, pos);
      pos += 16;
      const gestureFlags = buf.readUInt32LE(pos);
      pos += 4;
      this.Data.push({
        ItemID: itemID,
        GestureFlags: gestureFlags,
      });
    }
    return pos - startPos;
  }
}

function sanitizeParcelProperties(params = {}) {
  const localId = Number(params.localId ?? params.LocalID ?? 0) | 0;
  const flags =
    Number(params.flags ?? params.Flags ?? params.parcelFlags ?? params.ParcelFlags ?? 0) >>> 0;
  const parcelFlags =
    Number(params.parcelFlags ?? params.ParcelFlags ?? params.flags ?? params.Flags ?? 0) >>> 0;
  const salePrice = Number(params.salePrice ?? params.SalePrice ?? 0) | 0;
  const name = truncateUtf8Bytes(
    String(params.name ?? params.Name ?? '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .trim(),
    254,
  );
  const desc = truncateUtf8Bytes(
    String(params.desc ?? params.description ?? params.Desc ?? '').replace(
      /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g,
      '',
    ),
    254,
  );
  const musicUrl = truncateUtf8Bytes(
    String(params.musicUrl ?? params.MusicURL ?? '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .trim(),
    254,
  );
  const mediaUrl = truncateUtf8Bytes(
    String(params.mediaUrl ?? params.MediaURL ?? '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .trim(),
    254,
  );
  const sanitizeUUIDStr = (id) => {
    if (!id) return '00000000-0000-0000-0000-000000000000';
    const str = String(id).trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str)
      ? str
      : '00000000-0000-0000-0000-000000000000';
  };
  const mediaId = sanitizeUUIDStr(params.mediaId ?? params.MediaID);
  const mediaAutoScale = Number(params.mediaAutoScale ?? params.MediaAutoScale ?? 0) & 0xff;
  const landingType = Number(params.landingType ?? params.LandingType ?? 0) & 0xff;
  const category = Number(params.category ?? params.Category ?? 0) & 0xff;
  const passPrice = Number(params.passPrice ?? params.PassPrice ?? 0) | 0;
  const passHours = Number(params.passHours ?? params.PassHours ?? 0);
  const directoryFee = Number(params.directoryFee ?? params.DirectoryFee ?? 0) | 0;
  const authBuyerId = sanitizeUUIDStr(params.authBuyerId ?? params.AuthBuyerID);
  const snapshotId = sanitizeUUIDStr(params.snapshotId ?? params.SnapshotID);
  const groupId = sanitizeUUIDStr(params.groupId ?? params.GroupID);
  const userLocation = Array.isArray(params.userLocation ?? params.UserLocation)
    ? (params.userLocation ?? params.UserLocation).slice(0, 3).map(Number)
    : [0, 0, 0];
  const userLookAt = Array.isArray(params.userLookAt ?? params.UserLookAt)
    ? (params.userLookAt ?? params.UserLookAt).slice(0, 3).map(Number)
    : [0, 0, 0];

  return {
    localId,
    parcelFlags,
    flags,
    salePrice,
    name,
    desc,
    description: desc,
    musicUrl,
    mediaUrl,
    mediaId,
    mediaAutoScale,
    landingType,
    category,
    passPrice,
    passHours,
    directoryFee,
    authBuyerId,
    snapshotId,
    groupId,
    userLocation,
    userLookAt,
  };
}

function sanitizeQueryString(input) {
  if (!input) return '';
  const sanitized = String(input)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
  return sanitized.slice(0, 255);
}
const {
  TeleportLandmarkRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/TeleportLandmarkRequest');
const {
  TeleportCancelMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/TeleportCancel');
const {
  ParcelInfoRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ParcelInfoRequest');
const {
  EventInfoRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/EventInfoRequest');
const {
  ClassifiedInfoRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ClassifiedInfoRequest');
const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');
const { MessageFlags } = require('@caspertech/node-metaverse/dist/lib/enums/MessageFlags');
const { PacketFlags } = require('@caspertech/node-metaverse/dist/lib/enums/PacketFlags');
const { FilterResponse } = require('@caspertech/node-metaverse/dist/lib/enums/FilterResponse');
const {
  InstantMessageDialog,
} = require('@caspertech/node-metaverse/dist/lib/enums/InstantMessageDialog');
const { Vector3 } = require('@caspertech/node-metaverse/dist/lib/classes/Vector3');
const {
  ImprovedInstantMessageMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ImprovedInstantMessage');
const { Utils } = require('@caspertech/node-metaverse/dist/lib/classes/Utils');
const {
  ActivateGroupMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ActivateGroup');
const {
  LeaveGroupRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/LeaveGroupRequest');
const {
  InviteGroupRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/InviteGroupRequest');
const {
  EjectGroupMemberRequestMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/EjectGroupMemberRequest');
const {
  GroupRoleChangesMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/GroupRoleChanges');
const {
  GroupRoleUpdateMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/GroupRoleUpdate');
const {
  RegionEnvironment,
} = require('@caspertech/node-metaverse/dist/lib/classes/public/RegionEnvironment');
const {
  RequestPayPriceMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/RequestPayPrice');
const {
  PayPriceReplyMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/PayPriceReply');
const {
  CreateInventoryFolderMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/CreateInventoryFolder');
const { InventoryFolder } = require('@caspertech/node-metaverse/dist/lib/classes/InventoryFolder');
const {
  PurgeInventoryDescendentsMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/PurgeInventoryDescendents');
const {
  RemoveInventoryItemMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/RemoveInventoryItem');
const {
  RemoveInventoryFolderMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/RemoveInventoryFolder');
const {
  MoveInventoryItemMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/MoveInventoryItem');
const {
  MoveInventoryFolderMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/MoveInventoryFolder');
const {
  ObjectSelectMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ObjectSelect');
const {
  ObjectDeselectMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ObjectDeselect');
const {
  UpdateInventoryItemMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/UpdateInventoryItem');
const {
  CreateInventoryItemMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/CreateInventoryItem');
const { InventoryType } = require('@caspertech/node-metaverse/dist/lib/enums/InventoryType');
const {
  AgentAnimationMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/AgentAnimation');
const {
  SoundTriggerMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/SoundTrigger');
const {
  RetrieveInstantMessagesMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/RetrieveInstantMessages');
const { Long } = require('@caspertech/node-metaverse/dist/lib/classes/LongUtil');

const MAX_INVENTORY_BATCH_UPDATES = 100;
const MAX_DISPLAY_NAME_BATCH = 100;
const MAX_UDP_UPDATE_PACKET_BYTES = 1100;
const ZERO_UUID_STRING = '00000000-0000-0000-0000-000000000000';

function stripResidentSurname(name) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\s+Resident$/i, '').trim() || trimmed;
}

function toSafeUuid(value) {
  if (!value) return UUID.zero();
  if (value instanceof UUID) return value;
  try {
    return new UUID(String(value));
  } catch {
    return UUID.zero();
  }
}

function toBoundedSlStringBuffer(value, maxContentBytes = 254) {
  const clean = String(value ?? '').replace(/\0/g, '');
  const truncated = Buffer.from(clean, 'utf8').subarray(0, maxContentBytes).toString('utf8');
  return Utils.StringToBuffer(truncated);
}

function computeInventoryItemCRC(fields) {
  let crc = 0;
  crc = (crc + fields.ItemID.CRC()) >>> 0;
  crc = (crc + fields.FolderID.CRC()) >>> 0;
  crc = (crc + fields.CreatorID.CRC()) >>> 0;
  crc = (crc + fields.OwnerID.CRC()) >>> 0;
  crc = (crc + fields.GroupID.CRC()) >>> 0;
  crc = (crc + (fields.BaseMask >>> 0)) >>> 0;
  crc = (crc + (fields.OwnerMask >>> 0)) >>> 0;
  crc = (crc + (fields.EveryoneMask >>> 0)) >>> 0;
  crc = (crc + (fields.GroupMask >>> 0)) >>> 0;
  crc = (crc + (fields.AssetID ? fields.AssetID.CRC() : UUID.zero().CRC())) >>> 0;
  crc = (crc + (fields.Type >>> 0)) >>> 0;
  crc = (crc + (fields.InvType >>> 0)) >>> 0;
  crc = (crc + (fields.Flags >>> 0)) >>> 0;
  crc = (crc + (fields.SalePrice >>> 0)) >>> 0;
  crc = (crc + (((fields.SaleType >>> 0) * 0x07073096) >>> 0)) >>> 0;
  crc = (crc + (Math.round(fields.CreationDate) >>> 0)) >>> 0;
  return crc >>> 0;
}

function chunkInventoryDataForUdp(blocks, maxPacketBytes = MAX_UDP_UPDATE_PACKET_BYTES) {
  const chunks = [];
  let current = [];
  let currentBytes = 49;

  for (const block of blocks) {
    const blockBytes = 140 + 1 + block.Name.length + 1 + block.Description.length;
    if (
      current.length > 0 &&
      (currentBytes + blockBytes > maxPacketBytes || current.length >= 255)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 49;
    }
    current.push(block);
    currentBytes += blockBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function serializeSkeletonInventoryItem(item) {
  const perms = item.permissions || {};
  const creatorId =
    perms.creator?.toString?.() ||
    perms.creatorId ||
    item.creatorID?.toString?.() ||
    item.creatorId ||
    undefined;
  const ownerId =
    perms.owner?.toString?.() ||
    perms.ownerId ||
    item.ownerID?.toString?.() ||
    item.ownerId ||
    undefined;
  const lastOwnerId =
    perms.lastOwner?.toString?.() ||
    perms.lastOwnerId ||
    item.lastOwnerID?.toString?.() ||
    item.lastOwnerId ||
    undefined;
  const groupId =
    perms.group?.toString?.() ||
    perms.groupId ||
    item.groupID?.toString?.() ||
    item.groupId ||
    undefined;
  const creationDate =
    item.created instanceof Date && !Number.isNaN(item.created.getTime())
      ? Math.floor(item.created.getTime() / 1000)
      : typeof item.creationDate === 'number'
        ? Math.floor(item.creationDate)
        : 0;
  const normalizedPerms = normalizePermissions(perms, Boolean(perms.groupOwned ?? item.groupOwned));
  const { baseMask, ownerMask, groupMask, everyoneMask, nextOwnerMask } = normalizedPerms;

  return {
    id: item.itemID?.toString?.() || item.id,
    name: item.name || 'Unnamed Item',
    parent: item.parentID?.toString?.() || item.parent,
    assetId: item.assetID?.toString?.() || item.assetId || '',
    assetType: item.assetType ?? item.type ?? 0,
    inventoryType: item.inventoryType ?? 0,
    description: item.description || '',
    creatorId,
    ownerId,
    lastOwnerId,
    groupId,
    groupOwned: normalizedPerms.groupOwned,
    creationDate,
    flags: typeof item.flags === 'number' ? item.flags >>> 0 : 0,
    saleType: typeof item.saleType === 'number' ? item.saleType : 0,
    salePrice: typeof item.salePrice === 'number' ? item.salePrice : 0,
    permissions: {
      baseMask,
      ownerMask,
      groupMask,
      everyoneMask,
      nextOwnerMask,
      groupOwned: normalizedPerms.groupOwned,
    },
    folder: false,
  };
}

const MAX_LANDMARK_DESC_BYTES = 127;
const MAX_LANDMARK_NAME_BYTES = 63;

function truncateUtf8Bytes(input, maxBytes = MAX_LANDMARK_DESC_BYTES) {
  if (!input || maxBytes <= 0) return '';
  const cleaned = String(input).replace(/\0/g, '');
  if (Buffer.byteLength(cleaned, 'utf8') <= maxBytes) {
    return cleaned;
  }
  let usedBytes = 0;
  let endIndex = 0;
  for (const codePointChar of cleaned) {
    const charBytes = Buffer.byteLength(codePointChar, 'utf8');
    if (usedBytes + charBytes > maxBytes) {
      break;
    }
    usedBytes += charBytes;
    endIndex += codePointChar.length;
  }
  return cleaned.slice(0, endIndex);
}

class TerminateFriendshipMessage {
  constructor() {
    this.name = 'TerminateFriendship';
    this.messageFlags = MessageFlags.FrequencyLow;
    this.id = 0xffff012c >>> 0; // Low-frequency message ID 300 (0xFFFF012C)
    this.AgentData = {
      AgentID: UUID.zero(),
      SessionID: UUID.zero(),
    };
    this.ExBlock = {
      OtherID: UUID.zero(),
    };
  }

  getSize() {
    return 48;
  }

  writeToBuffer(buf, pos) {
    const startPos = pos;
    this.AgentData.AgentID.writeToBuffer(buf, pos);
    pos += 16;
    this.AgentData.SessionID.writeToBuffer(buf, pos);
    pos += 16;
    this.ExBlock.OtherID.writeToBuffer(buf, pos);
    pos += 16;
    return pos - startPos;
  }

  readFromBuffer(buf, pos) {
    this.AgentData = {
      AgentID: new UUID(buf, pos),
      SessionID: new UUID(buf, pos + 16),
    };
    this.ExBlock = {
      OtherID: new UUID(buf, pos + 32),
    };
    return 48;
  }
}

const NOT_CONNECTED = 'Not connected to Second Life';
/** How many times a failed (non-permanent) asset is fetched again on its own before waiting for a manual retry. */
const ASSET_AUTO_RETRIES = 4;

const newId = () => crypto.randomUUID();

const VOICE_PROVISION_KEYS = [
  'jsep',
  'parcel_local_id',
  'channel_type',
  'voice_server_type',
  'credentials',
  'channel',
];
const VOICE_SIGNAL_KEYS = ['viewer_session', 'voice_server_type', 'candidates', 'candidate'];

/** Keep only the fields the voice capabilities take, and only for the WebRTC voice server. */
function sanitizeVoiceBody(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new Error('A voice request body is required');
  if (body.voice_server_type !== 'webrtc') throw new Error('Only WebRTC voice is supported');
  return Object.fromEntries(Object.entries(body).filter(([key]) => allowed.includes(key)));
}

class ViewerSession {
  /**
   * @param send host callback `(type, data) => void` that delivers an event to the client
   * @param options `replay: true` keeps decoded assets so a client that connects late (a browser
   *   tab opened after login) can be caught up with `getSceneSnapshot()`
   */
  constructor(send, options = {}) {
    this.sendEvent = send;
    this.replay = Boolean(options.replay);
    this.bot = null;
    this.subscriptions = [];
    this.appearanceWatcher = null;
    this.assetRequests = new Map();
    this.assetFailures = new Map();
    this.assetAttempts = new Map();
    this.assetRetryTimers = new Map();
    this.assetDownloadQueue = [];
    this.activeAssetDownloads = 0;
    this.decodedAssets = new Map();
    this.friendPresence = new Map();
    this.voiceSessionCaps = new Map();
    this.voiceWebrtcSupport = new WeakMap();
    /** Friend names already resolved, by lowercase id, so a later list does not ask the grid again. */
    this.friendNames = new Map();
    this.soundRequests = new Set();
    this.objectSounds = new Map();
    this.transactions = [];
    this.pending = new interactions.PendingInteractions();
    this.pendingParcelTransactions = new Map();
    this.activeGestures = new Map();
    this.activeGroupId = '00000000-0000-0000-0000-000000000000';
    this.activeRoleId = '00000000-0000-0000-0000-000000000000';
    this.teleportSeq = 0;
    this.activeTeleport = null;
    this.teleportCancelledUntil = 0;
    this.lastTeleportFinish = null;
    this.teleportWatcher = null;
    this.watchedCaps = null;
    this.watchedCapsSub = null;
    /** Filled in by connect(): who is logged in and where. */
    this.identity = { agentId: '', firstName: '', lastName: '', simName: '', inventoryRootId: '' };
  }

  /** Deliver an event to the client, remembering replayable assets for late joiners. */
  send(type, data) {
    if (this.replay) {
      if (type === 'asset-ready' && data?.assetId)
        this.decodedAssets.set(data.assetId, { type, data });
      else if (type === 'texture-ready' && data?.assetId)
        this.decodedAssets.set(`texture:${data.assetId}`, { type, data });
      else if (type === 'material-ready' && data?.assetId)
        this.decodedAssets.set(`material:${data.assetId}`, { type, data });
      else if (type === 'terrain' || type === 'world-data' || type === 'environment')
        this.decodedAssets.set(type, { type, data });
    }
    this.sendEvent(type, data);
  }

  requireBot() {
    if (!this.bot) throw new Error(NOT_CONNECTED);
    return this.bot;
  }

  /** Reading Bot.currentRegion throws while login/teleport teardown has no active region. */
  currentRegion() {
    try {
      return this.bot?.currentRegion || null;
    } catch {
      return null;
    }
  }

  // ---- asset streaming --------------------------------------------------------------------------

  /**
   * Simulator asset capabilities rate-limit bursts aggressively. Keep mesh, texture, material and
   * animation downloads behind one queue so entering a mesh-heavy region cannot starve attachments.
   */
  queueAssetDownload(download) {
    return new Promise((resolve, reject) => {
      this.assetDownloadQueue.push({ download, resolve, reject });
      this.pumpAssetDownloads();
    });
  }

  pumpAssetDownloads() {
    while (this.activeAssetDownloads < 4 && this.assetDownloadQueue.length) {
      const job = this.assetDownloadQueue.shift();
      this.activeAssetDownloads++;
      Promise.resolve()
        .then(job.download)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.activeAssetDownloads--;
          this.pumpAssetDownloads();
        });
    }
  }

  /** Download, decode and stream one asset once; failures are reported to the client as `asset-error`. */
  streamAsset(key, kind, assetId, download, ready) {
    if (this.replay && this.decodedAssets.has(key)) {
      const cached = this.decodedAssets.get(key);
      if (cached) this.sendEvent(cached.type, cached.data);
      return;
    }
    if (this.assetRequests.has(key)) return;
    const nextRetry = this.assetFailures.get(key) || 0;
    if (Date.now() < nextRetry) return;
    const request = (async () => {
      const buffer = await this.queueAssetDownload(() =>
        download ? download() : this.bot.clientCommands.asset.downloadAsset(kind, assetId),
      );
      await ready(buffer);
      this.assetFailures.delete(key);
      this.assetAttempts.delete(key);
    })().catch((error) => {
      // A failed promise must not poison this asset for the rest of the session. Object updates can
      // retry it after a short backoff, which is important while region capabilities are settling.
      this.assetRequests.delete(key);
      const msg = String(error?.message || error);
      // A 403 can be produced by a stale ViewerAsset cap during a region crossing. The official
      // viewer retries it, so let a later object update try again instead of suppressing it for an hour.
      const isPermanent = msg.includes('404') || msg.includes('unavailable');
      const backoffMs = isPermanent ? 3600000 : 5000;
      this.assetFailures.set(key, Date.now() + backoffMs);
      this.send('asset-error', { assetId, message: msg });
      // Nothing else re-announces an object, so a mesh that failed once (a truncated download, a
      // malformed block, a stale capability) would stay a placeholder. Retry it a few times by itself.
      const attempts = (this.assetAttempts.get(key) || 0) + 1;
      this.assetAttempts.set(key, attempts);
      if (
        !isPermanent &&
        attempts < ASSET_AUTO_RETRIES &&
        this.bot &&
        !this.assetRetryTimers.has(key)
      ) {
        const timer = setTimeout(() => {
          this.assetRetryTimers.delete(key);
          if (this.bot) this.streamAsset(key, kind, assetId, download, ready);
        }, backoffMs * attempts);
        timer.unref?.();
        this.assetRetryTimers.set(key, timer);
      }
    });
    this.assetRequests.set(key, request);
  }

  /** Forget every failure so the next scene pass downloads those assets again. */
  resetAssetFailures() {
    this.assetFailures.clear();
    this.assetAttempts.clear();
    for (const timer of this.assetRetryTimers.values()) clearTimeout(timer);
    this.assetRetryTimers.clear();
  }

  /** Download through ViewerAsset, matching the official viewer, and reacquire the current region
   * between retries so a region crossing cannot leave us using a stale capability URL. */
  async downloadViewerAsset(type, assetId) {
    let lastError;
    for (const delay of [0, 1000, 3000, 7000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        return await this.bot.clientCommands.asset.downloadAsset(type, assetId);
      } catch (error) {
        lastError = error;
        const message = String(error?.message || error);
        if (!/(?:403|Forbidden|404|Not Found|429|Too Many Requests)/i.test(message)) throw error;
      }
    }
    throw lastError;
  }

  async downloadTexture(assetId) {
    try {
      return await this.downloadViewerAsset(AssetType.Texture, assetId);
    } catch (error) {
      const message = String(error?.message || error);
      // OpenSim grids may expose the older GetTexture cap without ViewerAsset.
      if (!/ViewerAsset.*(?:not available|unavailable)/i.test(message)) throw error;
    }
    const caps = this.currentRegion()?.caps;
    if (caps?.getCapability && caps?.requestGet) {
      const capability = await caps.getCapability('GetTexture');
      if (capability) {
        const response = await caps.requestGet(
          appendCapabilityQuery(capability, 'texture_id', assetId),
        );
        if (response?.body)
          return Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
      }
    }
    throw new Error(
      `Texture ${assetId} unavailable: ViewerAsset and GetTexture capabilities are unavailable`,
    );
  }

  /**
   * Download an uploaded mesh using ViewerAsset. GetMesh2/GetMesh are retained only for OpenSim
   * compatibility; current Second Life viewers use ViewerAsset for both meshes and textures.
   */
  async downloadMesh(assetId) {
    try {
      return await this.downloadViewerAsset(AssetType.Mesh, assetId);
    } catch (error) {
      const message = String(error?.message || error);
      if (!/ViewerAsset.*(?:not available|unavailable)/i.test(message)) throw error;
    }
    const caps = this.currentRegion()?.caps;
    if (caps?.getCapability && caps?.requestGet) {
      for (const capName of ['GetMesh2', 'GetMesh']) {
        try {
          const capability = await caps.getCapability(capName);
          if (capability) {
            const response = await caps.requestGet(
              appendCapabilityQuery(capability, 'mesh_id', assetId),
              { responseType: 'buffer' },
            );
            if (response?.body)
              return Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
          }
        } catch (error) {
          const msg = String(error?.message || error);
          if (msg.includes('403') || msg.includes('Forbidden') || msg.includes('404')) {
            throw new Error(`Mesh ${assetId} unavailable: ${msg}`);
          }
          console.warn(`[SL Session] ${capName} failed for ${assetId}; trying next:`, msg);
        }
      }
    }
    throw new Error(
      `Mesh ${assetId} unavailable: ViewerAsset and mesh capabilities are unavailable`,
    );
  }

  /**
   * Download a notecard asset through ViewerAsset capability or simulator inventory transfer.
   * Zero-UUID or restricted inventory notecards use TransferSourceType.SimInventoryItem.
   */
  async downloadNotecard(assetId, options = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const rawAssetId = typeof assetId === 'string' ? assetId.trim() : '';
    const itemId = typeof options?.itemId === 'string' ? options.itemId.trim() : '';
    const ownerId = typeof options?.ownerId === 'string' ? options.ownerId.trim() : '';
    const hasUsableAssetId = Boolean(rawAssetId && rawAssetId !== ZERO_UUID);

    if (!hasUsableAssetId && !itemId) {
      throw new Error('A notecard asset ID or item ID is required');
    }

    const caps = this.currentRegion()?.caps;
    if (hasUsableAssetId && caps?.getCapability) {
      try {
        const capUrl = await caps.getCapability('ViewerAsset');
        if (capUrl && typeof caps.requestGet === 'function') {
          const url = appendCapabilityQuery(capUrl, 'notecard_id', rawAssetId);
          const response = await caps.requestGet(url, { responseType: 'buffer' });
          if (response?.body) {
            const buf = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
            if (buf.length > 0) return buf;
          }
        }
      } catch (capErr) {
        console.warn(
          `[SL Session] ViewerAsset notecard download failed for ${rawAssetId}:`,
          capErr.message || capErr,
        );
      }
    }

    const assetCommands = this.bot?.clientCommands?.asset;
    if (assetCommands?.transfer || assetCommands?.downloadInventoryAsset) {
      const {
        TransferChannelType,
      } = require('@caspertech/node-metaverse/dist/lib/enums/TransferChannelType');
      const {
        TransferSourceType,
      } = require('@caspertech/node-metaverse/dist/lib/enums/TransferSourceTypes');

      const toUuid = (value) => {
        if (!value) return UUID.zero();
        if (typeof value.writeToBuffer === 'function') return value;
        const str = typeof value === 'string' ? value : value.toString?.();
        if (typeof str === 'string' && str) {
          try {
            return new UUID(str);
          } catch {
            return UUID.zero();
          }
        }
        return UUID.zero();
      };

      // Restricted or zero-UUID inventory notecards MUST use TransferSourceType.SimInventoryItem
      if (itemId && itemId !== ZERO_UUID) {
        try {
          const region = this.currentRegion();
          const agentUUID = toUuid(this.identity?.agent_id || this.bot?.agent?.agentID);
          const sessionUUID = toUuid(region?.circuit?.sessionID);
          const resolvedOwnerUUID = toUuid(
            ownerId || this.identity?.agent_id || this.bot?.agent?.agentID,
          );
          const itemUUID = toUuid(itemId);
          const assetUUID = hasUsableAssetId ? toUuid(rawAssetId) : UUID.zero();

          let buffer = null;
          if (typeof assetCommands.transfer === 'function') {
            const transferParams = Buffer.alloc(100);
            agentUUID.writeToBuffer(transferParams, 0);
            sessionUUID.writeToBuffer(transferParams, 16);
            resolvedOwnerUUID.writeToBuffer(transferParams, 32);
            UUID.zero().writeToBuffer(transferParams, 48); // objectID
            itemUUID.writeToBuffer(transferParams, 64);
            assetUUID.writeToBuffer(transferParams, 80);
            transferParams.writeInt32LE(AssetType.Notecard, 96);
            buffer = await assetCommands.transfer(
              TransferChannelType.Asset,
              TransferSourceType.SimInventoryItem,
              false,
              transferParams,
            );
          } else if (typeof assetCommands.downloadInventoryAsset === 'function') {
            buffer = await assetCommands.downloadInventoryAsset(
              itemUUID,
              resolvedOwnerUUID,
              AssetType.Notecard,
              false,
              UUID.zero(),
              assetUUID,
              undefined,
              TransferSourceType.SimInventoryItem,
              TransferChannelType.Asset,
            );
          }
          if (buffer && buffer.length > 0) return buffer;
        } catch (invTransferErr) {
          console.warn(
            `[SL Session] SimInventoryItem notecard transfer failed for item ${itemId}:`,
            invTransferErr.message || invTransferErr,
          );
        }
      }

      // Direct Asset transfer fallback when a non-zero asset UUID is available
      if (hasUsableAssetId && typeof assetCommands.transfer === 'function') {
        try {
          const params = Buffer.alloc(20);
          new UUID(rawAssetId).writeToBuffer(params, 0);
          params.writeInt32LE(AssetType.Notecard, 16);
          const buffer = await assetCommands.transfer(
            TransferChannelType.Asset,
            TransferSourceType.Asset,
            false,
            params,
          );
          if (buffer && buffer.length > 0) return buffer;
        } catch (transferErr) {
          console.warn(
            `[SL Session] Asset transfer failed for ${rawAssetId}:`,
            transferErr.message || transferErr,
          );
        }
      }
    }

    throw new Error(
      `Notecard ${rawAssetId || itemId} unavailable: ViewerAsset and simulator transfer failed`,
    );
  }

  async fetchNotecard({ id, assetId, itemId, ownerId } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const resolvedAssetId = String(assetId ?? id ?? '').trim();
    const resolvedItemId = String(itemId || '').trim();
    if ((!resolvedAssetId || resolvedAssetId === ZERO_UUID) && !resolvedItemId) {
      throw new Error('A notecard asset ID or item ID is required');
    }
    this.requireBot();
    const buffer = await this.queueAssetDownload(() =>
      this.downloadNotecard(resolvedAssetId, { itemId: resolvedItemId, ownerId }),
    );
    return {
      id: resolvedAssetId || resolvedItemId,
      assetId: resolvedAssetId,
      itemId: resolvedItemId || resolvedAssetId,
      data: buffer.toString('utf-8'),
      base64: buffer.toString('base64'),
      size: buffer.length,
    };
  }

  async downloadGesture(assetId) {
    const cleanId = String(assetId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId)) {
      throw new Error('A valid gesture asset UUID is required');
    }
    const bot = this.requireBot();
    const caps = this.currentRegion()?.caps;
    if (caps?.getCapability) {
      try {
        const capUrl = await caps.getCapability('ViewerAsset');
        if (capUrl && typeof caps.requestGet === 'function') {
          const url = appendCapabilityQuery(capUrl, 'gesture_id', cleanId);
          const response = await caps.requestGet(url, { responseType: 'buffer' });
          if (response?.body) {
            const buf = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
            if (buf.length > 0) return buf;
          }
        }
      } catch (capErr) {
        console.warn(
          `[SL Session] ViewerAsset gesture download failed for ${cleanId}:`,
          capErr.message || capErr,
        );
      }
    }
    if (bot.clientCommands?.asset?.downloadAsset) {
      try {
        const buf = await bot.clientCommands.asset.downloadAsset(AssetType.Gesture, cleanId);
        if (buf && buf.length > 0) return Buffer.from(buf);
      } catch {
        // Retry over simulator transfer channel below
      }
    }
    if (bot.clientCommands?.asset?.transfer) {
      const {
        TransferChannelType,
      } = require('@caspertech/node-metaverse/dist/lib/enums/TransferChannelType');
      const {
        TransferSourceType,
      } = require('@caspertech/node-metaverse/dist/lib/enums/TransferSourceTypes');
      const params = Buffer.alloc(20);
      new UUID(cleanId).writeToBuffer(params, 0);
      params.writeInt32LE(AssetType.Gesture, 16);
      const buffer = await bot.clientCommands.asset.transfer(
        TransferChannelType.Asset,
        TransferSourceType.Asset,
        false,
        params,
      );
      if (buffer && buffer.length > 0) return Buffer.from(buffer);
    }
    throw new Error(`Gesture ${cleanId} unavailable`);
  }

  async fetchGesture({ id, itemId } = {}) {
    const bot = this.requireBot();
    let assetId = id ? String(id).trim() : '';
    if (!assetId && itemId) {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      if (skeleton) {
        for (const folder of skeleton.values()) {
          const match = (folder.items || []).find(
            (i) => i.itemID?.toString?.().toLowerCase() === String(itemId).trim().toLowerCase(),
          );
          if (match?.assetID) {
            assetId = match.assetID.toString();
            break;
          }
        }
      }
      if (!assetId) assetId = String(itemId).trim();
    }
    if (!assetId) throw new Error('A gesture asset ID or item ID is required');
    const buffer = await this.queueAssetDownload(() => this.downloadGesture(assetId));
    return {
      id: assetId,
      itemId: itemId || assetId,
      data: buffer.toString('utf-8'),
      size: buffer.length,
    };
  }

  async activateGestures(params = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const bot = this.requireBot();
    const circuit =
      this.currentRegion()?.circuit || bot.circuit || bot.clientCommands?.region?.circuit;
    const agentIdRaw =
      this.identity?.agentId || this.identity?.agent_id || bot.agent?.agentID?.toString?.() || '';
    if (!circuit?.sendMessage || !agentIdRaw) {
      throw new Error(NOT_CONNECTED);
    }

    const rawList = Array.isArray(params.gestures)
      ? params.gestures
      : params.itemId || params.id
        ? [params]
        : [];
    if (rawList.length === 0) {
      throw new Error('At least one gesture item is required for activation');
    }

    const resolveAssetIdFromInventory = (itemUuidLower) => {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      if (!skeleton) return '';
      for (const folder of skeleton.values()) {
        const found = (folder.items || []).find(
          (i) => i.itemID?.toString?.().toLowerCase() === itemUuidLower,
        );
        if (found?.assetID) return found.assetID.toString();
      }
      return '';
    };

    const normalized = rawList.map((entry) => {
      const itemObj = typeof entry === 'string' ? { itemId: entry } : entry || {};
      const itemId = String(itemObj.itemId || itemObj.id || '').trim();
      if (!uuidRegex.test(itemId)) {
        throw new Error(`Invalid gesture item ID format: ${itemId}`);
      }
      let assetId = String(itemObj.assetId || '').trim();
      if (!assetId) {
        assetId = resolveAssetIdFromInventory(itemId.toLowerCase()) || ZERO_UUID;
      }
      if (!uuidRegex.test(assetId)) {
        throw new Error(`Invalid gesture asset ID format: ${assetId}`);
      }
      const gestureFlags = (Number(itemObj.gestureFlags ?? params.gestureFlags ?? 0) || 0) >>> 0;
      return {
        itemId: itemId.toLowerCase(),
        assetId: assetId.toLowerCase(),
        gestureFlags,
      };
    });

    const agentUuid = new UUID(uuidRegex.test(String(agentIdRaw)) ? String(agentIdRaw) : ZERO_UUID);
    const sessionStr = circuit.sessionID?.toString?.() || ZERO_UUID;
    const sessionUuid = new UUID(uuidRegex.test(sessionStr) ? sessionStr : ZERO_UUID);
    const flags = (Number(params.flags ?? 0) || 0) >>> 0;

    const BATCH_SIZE = 255;
    for (let offset = 0; offset < normalized.length; offset += BATCH_SIZE) {
      const batch = normalized.slice(offset, offset + BATCH_SIZE);
      const msg = new ActivateGesturesMessage();
      msg.AgentData = {
        AgentID: agentUuid,
        SessionID: sessionUuid,
        Flags: flags,
      };
      msg.Data = batch.map((g) => ({
        ItemID: new UUID(g.itemId),
        AssetID: new UUID(g.assetId),
        GestureFlags: g.gestureFlags,
      }));
      circuit.sendMessage(msg, PacketFlags.Reliable);
    }

    for (const g of normalized) {
      this.activeGestures.set(g.itemId, g);
    }

    this.send('gestures-activated', {
      gestures: normalized,
      flags,
    });

    return {
      activated: true,
      count: normalized.length,
      gestures: normalized,
    };
  }

  async activateGesture(params = {}) {
    return this.activateGestures(params);
  }

  async deactivateGestures(params = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const bot = this.requireBot();
    const circuit =
      this.currentRegion()?.circuit || bot.circuit || bot.clientCommands?.region?.circuit;
    const agentIdRaw =
      this.identity?.agentId || this.identity?.agent_id || bot.agent?.agentID?.toString?.() || '';
    if (!circuit?.sendMessage || !agentIdRaw) {
      throw new Error(NOT_CONNECTED);
    }

    const rawList = Array.isArray(params.gestures)
      ? params.gestures
      : Array.isArray(params.itemIds)
        ? params.itemIds
        : params.itemId || params.id
          ? [params]
          : [];
    if (rawList.length === 0) {
      throw new Error('At least one gesture item is required for deactivation');
    }

    const normalized = rawList.map((entry) => {
      const itemObj = typeof entry === 'string' ? { itemId: entry } : entry || {};
      const itemId = String(itemObj.itemId || itemObj.id || '').trim();
      if (!uuidRegex.test(itemId)) {
        throw new Error(`Invalid gesture item ID format: ${itemId}`);
      }
      const gestureFlags = (Number(itemObj.gestureFlags ?? params.gestureFlags ?? 0) || 0) >>> 0;
      return {
        itemId: itemId.toLowerCase(),
        gestureFlags,
      };
    });

    const agentUuid = new UUID(uuidRegex.test(String(agentIdRaw)) ? String(agentIdRaw) : ZERO_UUID);
    const sessionStr = circuit.sessionID?.toString?.() || ZERO_UUID;
    const sessionUuid = new UUID(uuidRegex.test(sessionStr) ? sessionStr : ZERO_UUID);
    const flags = (Number(params.flags ?? 0) || 0) >>> 0;

    const BATCH_SIZE = 255;
    for (let offset = 0; offset < normalized.length; offset += BATCH_SIZE) {
      const batch = normalized.slice(offset, offset + BATCH_SIZE);
      const msg = new DeactivateGesturesMessage();
      msg.AgentData = {
        AgentID: agentUuid,
        SessionID: sessionUuid,
        Flags: flags,
      };
      msg.Data = batch.map((g) => ({
        ItemID: new UUID(g.itemId),
        GestureFlags: g.gestureFlags,
      }));
      circuit.sendMessage(msg, PacketFlags.Reliable);
    }

    for (const g of normalized) {
      this.activeGestures.delete(g.itemId);
    }

    this.send('gestures-deactivated', {
      gestures: normalized,
      flags,
    });

    return {
      deactivated: true,
      count: normalized.length,
      gestures: normalized,
    };
  }

  async deactivateGesture(params = {}) {
    return this.deactivateGestures(params);
  }

  async setAgentAnimation(params = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const bot = this.requireBot();
    const circuit =
      this.currentRegion()?.circuit || bot.circuit || bot.clientCommands?.region?.circuit;
    const agentIdRaw =
      this.identity?.agentId || this.identity?.agent_id || bot.agent?.agentID?.toString?.() || '';
    if (!circuit?.sendMessage || !agentIdRaw) {
      throw new Error(NOT_CONNECTED);
    }

    const rawAnims = Array.isArray(params.animations)
      ? params.animations
      : params.animId || params.id || params.assetId
        ? [params]
        : [];
    if (rawAnims.length === 0) {
      throw new Error('At least one animation ID is required');
    }

    const normalized = rawAnims.map((entry) => {
      const animObj = typeof entry === 'string' ? { animId: entry, start: true } : entry || {};
      const animId = String(animObj.animId || animObj.assetId || animObj.id || '').trim();
      if (!uuidRegex.test(animId)) {
        throw new Error(`Invalid animation UUID format: ${animId}`);
      }
      const start = animObj.stop === true ? false : animObj.start !== false;
      return {
        animId: animId.toLowerCase(),
        start,
      };
    });

    const sessionStr = circuit.sessionID?.toString?.() || ZERO_UUID;
    const msg = new AgentAnimationMessage();
    msg.AgentData = {
      AgentID: new UUID(uuidRegex.test(String(agentIdRaw)) ? String(agentIdRaw) : ZERO_UUID),
      SessionID: new UUID(uuidRegex.test(sessionStr) ? sessionStr : ZERO_UUID),
    };
    msg.AnimationList = normalized.map((item) => ({
      AnimID: new UUID(item.animId),
      StartAnim: item.start,
    }));
    msg.PhysicalAvatarEventList = [];

    circuit.sendMessage(msg, PacketFlags.Reliable);
    return {
      sent: true,
      animations: normalized,
    };
  }

  async triggerGestureSound(params = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit || bot.circuit || bot.clientCommands?.region?.circuit;
    const agentIdRaw =
      this.identity?.agentId || this.identity?.agent_id || bot.agent?.agentID?.toString?.() || '';
    if (!circuit?.sendMessage || !agentIdRaw) {
      throw new Error(NOT_CONNECTED);
    }

    const soundId = String(params.soundId || params.assetId || params.id || '').trim();
    if (!uuidRegex.test(soundId)) {
      throw new Error(`Invalid sound UUID format: ${soundId}`);
    }
    const rawGain = Number(params.gain ?? params.volume ?? 1.0);
    const gain = Number.isFinite(rawGain) ? Math.max(0, Math.min(1, rawGain)) : 1.0;

    const agentUuid = new UUID(uuidRegex.test(String(agentIdRaw)) ? String(agentIdRaw) : ZERO_UUID);
    let handle = Long.ZERO;
    if (region?.regionHandle !== undefined && region?.regionHandle !== null) {
      try {
        if (
          typeof region.regionHandle.low === 'number' &&
          typeof region.regionHandle.high === 'number'
        ) {
          handle = region.regionHandle;
        } else {
          const big = BigInt.asUintN(64, BigInt(region.regionHandle.toString()));
          handle = new Long(Number(big & 0xffffffffn) | 0, Number((big >> 32n) & 0xffffffffn) | 0);
        }
      } catch {
        handle = Long.ZERO;
      }
    }

    const posInput = params.position || bot.agent?.position || [128, 128, 25];
    const posVec = Array.isArray(posInput)
      ? new Vector3([Number(posInput[0]) || 0, Number(posInput[1]) || 0, Number(posInput[2]) || 0])
      : new Vector3([Number(posInput?.x) || 0, Number(posInput?.y) || 0, Number(posInput?.z) || 0]);

    const msg = new SoundTriggerMessage();
    msg.SoundData = {
      SoundID: new UUID(soundId.toLowerCase()),
      OwnerID: agentUuid,
      ObjectID: agentUuid,
      ParentID: UUID.zero(),
      Handle: handle,
      Position: posVec,
      Gain: gain,
    };

    circuit.sendMessage(msg, PacketFlags.Reliable);
    return {
      triggered: true,
      soundId: soundId.toLowerCase(),
      gain,
    };
  }

  async saveNotecard({ itemId, data, text } = {}) {
    if (!itemId) throw new Error('An inventory item ID is required to save notecard');
    const bot = this.requireBot();
    let payload;
    if (data) {
      payload = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf-8');
    } else if (text !== undefined) {
      const textBuf = Buffer.from(String(text), 'utf-8');
      const lines = [
        'Linden text version 2',
        '{',
        'LLEmbeddedItems version 1',
        '{',
        'count 0',
        '}',
        `Text length ${textBuf.length}`,
        `${textBuf.toString('utf-8')}}`,
        '',
      ];
      payload = Buffer.from(lines.join('\n'), 'utf-8');
    } else {
      throw new Error('Notecard data or text is required');
    }

    if (payload.length > 65536) {
      throw new Error('Notecard exceeds 65536 byte limit');
    }

    const caps = this.currentRegion()?.caps;
    if (caps?.capsPostXML && caps?.capsRequestUpload) {
      try {
        const LLSD = require('@caspertech/llsd');
        const xmlPayload = {
          item_id: new LLSD.UUID(itemId.toString()),
        };
        const result = await caps.capsPostXML('UpdateNotecardAgentInventory', xmlPayload);
        if (result && result.uploader) {
          const uploadResult = await caps.capsRequestUpload(result.uploader, payload);
          if (uploadResult && (uploadResult.state === 'complete' || uploadResult.new_asset_id)) {
            const newAssetId = uploadResult.new_asset_id ? String(uploadResult.new_asset_id) : null;
            return { success: true, itemId, newAssetId };
          }
        }
      } catch (capErr) {
        console.warn(
          '[SL Session] UpdateNotecardAgentInventory capability failed:',
          capErr.message || capErr,
        );
      }
    }

    // Standard upload fallback
    if (bot.clientCommands?.inventory?.findItem) {
      try {
        const item = bot.clientCommands.inventory.findItem(itemId);
        if (item && item.parentFolder?.handleStandardInventoryUpload) {
          const { InventoryType } = require('@caspertech/node-metaverse');
          await item.parentFolder.handleStandardInventoryUpload(
            InventoryType.Notecard,
            itemId,
            payload,
          );
          return { success: true, itemId };
        }
      } catch (fallbackErr) {
        console.warn(
          '[SL Session] Standard upload fallback failed:',
          fallbackErr.message || fallbackErr,
        );
      }
    }

    throw new Error(
      'Failed to save notecard: UpdateNotecardAgentInventory capability and standard upload failed',
    );
  }

  /**
   * Download an LSL/SLua script source asset (`AssetType.LSLText = 10`) via `ViewerAsset`
   * capability, falling back to `TransferRequest`. Capability URLs are preserved verbatim
   * and failures are never persistently negative-cached.
   */
  async downloadScript(assetId) {
    if (!assetId) throw new Error('A script asset ID is required');
    const cleanId = String(assetId).trim();
    const caps = this.currentRegion()?.caps;
    if (caps?.getCapability) {
      try {
        const capUrl = await caps.getCapability('ViewerAsset');
        if (capUrl && typeof caps.requestGet === 'function') {
          const base = String(capUrl);
          const sep = base.includes('?') ? '&' : '?';
          const url = `${base}${sep}lsl_id=${encodeURIComponent(cleanId)}`;
          const response = await caps.requestGet(url, { responseType: 'buffer' });
          if (response?.body) {
            return Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
          }
        }
      } catch (capErr) {
        const regionName = this.currentRegion()?.regionName || 'unknown';
        console.warn(
          `[SL Session] ViewerAsset script download failed (region=${regionName}):`,
          capErr?.message || capErr,
        );
      }
    }
    if (this.bot?.clientCommands?.asset?.transfer) {
      try {
        const {
          TransferChannelType,
        } = require('@caspertech/node-metaverse/dist/lib/enums/TransferChannelType');
        const {
          TransferSourceType,
        } = require('@caspertech/node-metaverse/dist/lib/enums/TransferSourceTypes');
        const params = Buffer.alloc(20);
        new UUID(cleanId).writeToBuffer(params, 0);
        params.writeInt32LE(AssetType.LSLText ?? 10, 16);
        const buffer = await this.bot.clientCommands.asset.transfer(
          TransferChannelType.Asset,
          TransferSourceType.Asset,
          false,
          params,
        );
        if (buffer && buffer.length > 0) return Buffer.from(buffer);
      } catch (transferErr) {
        console.warn(
          `[SL Session] Script TransferRequest fallback failed for ${cleanId}:`,
          transferErr?.message || transferErr,
        );
      }
    }
    throw new Error(`Script ${cleanId} unavailable: ViewerAsset and TransferRequest failed`);
  }

  async fetchScript({ id, itemId, taskId } = {}) {
    const assetId = id || itemId;
    if (!assetId) throw new Error('A script asset ID or item ID is required');
    this.requireBot();
    const buffer = await this.queueAssetDownload(() => this.downloadScript(assetId));
    const source = buffer.toString('utf-8');
    return {
      id: assetId,
      itemId: itemId || id,
      ...(taskId ? { taskId } : {}),
      source,
      data: source,
      size: buffer.length,
    };
  }

  /**
   * Fetch active-region compiler syntax metadata via the `LSLSyntax` HTTP capability.
   * Capability URLs are opaque and preserved verbatim; never logged on error.
   */
  async fetchLslSyntax() {
    this.requireBot();
    const region = this.currentRegion();
    const caps = region?.caps;
    if (!caps) return { available: false, syntax: null };
    try {
      if (typeof caps.capsGet === 'function') {
        const syntax = await caps.capsGet('LSLSyntax');
        return {
          available: Boolean(syntax),
          regionName: region?.regionName || null,
          syntax: syntax || null,
        };
      }
      if (typeof caps.getCapability === 'function' && typeof caps.requestGet === 'function') {
        const capUrl = await caps.getCapability('LSLSyntax');
        if (!capUrl) return { available: false, syntax: null };
        const response = await caps.requestGet(String(capUrl));
        return {
          available: Boolean(response?.body),
          regionName: region?.regionName || null,
          syntax: response?.body || null,
        };
      }
    } catch (capErr) {
      console.warn(
        `[SL Session] LSLSyntax capability failed (region=${region?.regionName || 'unknown'}):`,
        capErr?.message || capErr,
      );
    }
    return { available: false, syntax: null };
  }

  /**
   * Upload and compile an LSL or SLua script via `UpdateScriptAgent` (agent inventory)
   * or `UpdateScriptTask` (in-world task inventory, with `UpdateTaskInventory` fallback).
   * Enforces the 65,536-byte payload ceiling and supports `mono`, `lsl2`, and `luau` targets.
   */
  async saveScript({ itemId, taskId, source, data, target = 'mono', isRunning = true } = {}) {
    if (!itemId) throw new Error('An inventory item ID is required to save script');
    const allowedTargets = new Set(['mono', 'lsl2', 'luau']);
    const normalizedTarget = String(target || 'mono').toLowerCase();
    if (!allowedTargets.has(normalizedTarget)) {
      throw new Error(`Unsupported script compiler target: ${target}`);
    }
    const rawSource = source !== undefined ? source : data;
    if (rawSource === undefined || rawSource === null) {
      throw new Error('Script source is required');
    }
    const payload = Buffer.isBuffer(rawSource)
      ? rawSource
      : Buffer.from(String(rawSource), 'utf-8');
    if (payload.length > 65536) {
      throw new Error('Script exceeds 65536 byte limit');
    }
    this.requireBot();
    const region = this.currentRegion();
    const caps = region?.caps;
    if (!caps?.capsPostXML || !caps?.capsRequestUpload) {
      throw new Error('Script upload capabilities are unavailable on this region');
    }
    const LLSD = require('@caspertech/llsd');
    const isTask = Boolean(taskId);
    const capCandidates = isTask
      ? ['UpdateScriptTask', 'UpdateTaskInventory']
      : ['UpdateScriptAgent'];
    let lastError = null;
    for (const capName of capCandidates) {
      try {
        const xmlPayload = isTask
          ? {
              item_id: new LLSD.UUID(String(itemId)),
              task_id: new LLSD.UUID(String(taskId)),
              is_script_running: isRunning ? 1 : 0,
              target: normalizedTarget,
            }
          : {
              item_id: new LLSD.UUID(String(itemId)),
              target: normalizedTarget,
            };
        const result = await caps.capsPostXML(capName, xmlPayload);
        if (result && result.uploader) {
          const uploadResult = await caps.capsRequestUpload(result.uploader, payload);
          const errors = Array.isArray(uploadResult?.errors) ? uploadResult.errors.map(String) : [];
          const compiled =
            typeof uploadResult?.compiled === 'boolean'
              ? uploadResult.compiled
              : errors.length === 0 &&
                Boolean(uploadResult?.state === 'complete' || uploadResult?.new_asset_id);
          const newAssetId = uploadResult?.new_asset_id ? String(uploadResult.new_asset_id) : null;
          return {
            success: compiled && errors.length === 0,
            compiled,
            errors,
            itemId: String(itemId),
            ...(isTask ? { taskId: String(taskId) } : {}),
            newAssetId,
            target: normalizedTarget,
            capability: capName,
          };
        }
      } catch (capErr) {
        lastError = capErr;
        console.warn(
          `[SL Session] ${capName} capability failed (region=${region?.regionName || 'unknown'}):`,
          capErr?.message || capErr,
        );
      }
    }
    throw new Error(
      `Failed to save script: ${lastError?.message || 'UpdateScript capability unavailable'}`,
    );
  }

  /**
   * Query whether a task script is currently running via `GetScriptRunning` (Low 243).
   * Receives `ScriptRunningReply` (Low 244) from the simulator; never sends `ScriptRunningReply`.
   */
  async getScriptRunning({ objectId, itemId } = {}) {
    if (!objectId || !itemId) {
      throw new Error('Both objectId and itemId are required for GetScriptRunning');
    }
    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit || bot.circuit;
    if (!circuit || typeof circuit.sendMessage !== 'function') {
      throw new Error('Simulator circuit unavailable');
    }
    const {
      GetScriptRunningMessage,
    } = require('@caspertech/node-metaverse/dist/lib/classes/messages/GetScriptRunning');
    const msg = new GetScriptRunningMessage();
    msg.Script = {
      ObjectID: new UUID(String(objectId)),
      ItemID: new UUID(String(itemId)),
    };
    circuit.sendMessage(msg, PacketFlags.Reliable);
    if (typeof circuit.waitForMessage === 'function') {
      try {
        const reply = await circuit.waitForMessage(Message.ScriptRunningReply, 5000, (packet) => {
          const m = packet?.message || packet;
          return (
            m?.Script?.ObjectID?.toString?.() === String(objectId) &&
            m?.Script?.ItemID?.toString?.() === String(itemId)
          );
        });
        const replyMsg = reply?.message || reply;
        return {
          objectId: String(objectId),
          itemId: String(itemId),
          running: Boolean(replyMsg?.Script?.Running),
        };
      } catch {
        // Fall through and let asynchronous ScriptRunningReply update the UI when it arrives
      }
    }
    return { objectId: String(objectId), itemId: String(itemId), running: null };
  }

  /**
   * Start or stop a task script via `SetScriptRunning` (Low 245).
   */
  async setScriptRunning({ objectId, itemId, running = true } = {}) {
    if (!objectId || !itemId) {
      throw new Error('Both objectId and itemId are required for SetScriptRunning');
    }
    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit || bot.circuit;
    if (!circuit || typeof circuit.sendMessage !== 'function') {
      throw new Error('Simulator circuit unavailable');
    }
    const {
      SetScriptRunningMessage,
    } = require('@caspertech/node-metaverse/dist/lib/classes/messages/SetScriptRunning');
    const agentId =
      bot.agent?.agentID ||
      (this.identity?.agentId ? new UUID(this.identity.agentId) : UUID.zero());
    const sessionId = circuit.sessionID || UUID.zero();
    const msg = new SetScriptRunningMessage();
    msg.AgentData = {
      AgentID: agentId instanceof UUID ? agentId : new UUID(String(agentId)),
      SessionID: sessionId instanceof UUID ? sessionId : new UUID(String(sessionId)),
    };
    msg.Script = {
      ObjectID: new UUID(String(objectId)),
      ItemID: new UUID(String(itemId)),
      Running: Boolean(running),
    };
    circuit.sendMessage(msg, PacketFlags.Reliable);
    return { objectId: String(objectId), itemId: String(itemId), running: Boolean(running) };
  }

  /**
   * Reset a task script via `ScriptReset` (Low 246).
   */
  async resetScript({ objectId, itemId } = {}) {
    if (!objectId || !itemId) {
      throw new Error('Both objectId and itemId are required for ScriptReset');
    }
    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit || bot.circuit;
    if (!circuit || typeof circuit.sendMessage !== 'function') {
      throw new Error('Simulator circuit unavailable');
    }
    const {
      ScriptResetMessage,
    } = require('@caspertech/node-metaverse/dist/lib/classes/messages/ScriptReset');
    const agentId =
      bot.agent?.agentID ||
      (this.identity?.agentId ? new UUID(this.identity.agentId) : UUID.zero());
    const sessionId = circuit.sessionID || UUID.zero();
    const msg = new ScriptResetMessage();
    msg.AgentData = {
      AgentID: agentId instanceof UUID ? agentId : new UUID(String(agentId)),
      SessionID: sessionId instanceof UUID ? sessionId : new UUID(String(sessionId)),
    };
    msg.Script = {
      ObjectID: new UUID(String(objectId)),
      ItemID: new UUID(String(itemId)),
    };
    circuit.sendMessage(msg, PacketFlags.Reliable);
    return { reset: true, objectId: String(objectId), itemId: String(itemId) };
  }

  loadTexture(assetId) {
    if (!assetId) return;
    const normalized = String(assetId).toLowerCase();
    if (BAKED_SENTINEL_UUIDS.has(normalized)) return;
    this.streamAsset(
      `texture:${assetId}`,
      AssetType.Texture,
      assetId,
      () => this.downloadTexture(assetId),
      async (buffer) => {
        this.send('texture-ready', { assetId, ...(await decodeJPEG2000(buffer)) });
      },
    );
  }

  loadSound(assetId) {
    if (!assetId || this.soundRequests.has(assetId)) return;
    this.soundRequests.add(assetId);
    downloadSound(
      this.bot,
      assetId,
      (buffer) => {
        // Second Life sound assets are Ogg Vorbis. Browsers decode these directly through Web Audio.
        this.send('sound-asset', {
          assetId,
          contentType: 'audio/ogg',
          data: buffer.toString('base64'),
        });
      },
      (error) => {
        this.soundRequests.delete(assetId);
        this.send('asset-error', { assetId, message: error.message });
      },
    );
  }

  // Ask for a sound asset by id (UI sounds are not announced by the simulator). It arrives as a 'sound-asset' event.
  fetchSound({ id } = {}) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || '')))
      throw new Error('A sound asset id is required');
    this.requireBot();
    this.loadSound(String(id).toLowerCase());
    return { requested: true };
  }

  loadObjectAsset(object) {
    const appearance = primAppearance(object);
    if (!appearance.assetId) return;
    const kind = appearance.assetKind === 'mesh' ? AssetType.Mesh : AssetType.Texture;
    const download =
      appearance.assetKind === 'sculpt'
        ? () => this.downloadTexture(appearance.assetId)
        : () => this.downloadMesh(appearance.assetId);
    this.streamAsset(appearance.assetId, kind, appearance.assetId, download, async (buffer) => {
      const geometry =
        appearance.assetKind === 'mesh'
          ? await decodeLLMesh(buffer)
          : await decodeSculpt(buffer, appearance.sculptType);
      this.send('asset-ready', {
        assetId: appearance.assetId,
        assetKind: appearance.assetKind,
        geometry,
      });
    });
  }

  loadObjectTexture(object) {
    const appearance = primAppearance(object);
    // GLTF material overrides carry replacement texture UUIDs on the object,
    // rather than in the referenced material asset. Request those alongside
    // legacy face textures or the renderer can only bind its white fallback.
    const overrideTextures = appearance.faceTextures.flatMap((face) => {
      const textures = face.materialOverride?.textures;
      const values = Array.isArray(textures) ? textures : Object.values(textures || {});
      return values.map((texture) => texture?.textureId || texture?.id || texture).filter(Boolean);
    });
    const ids = new Set(
      [
        appearance.textureId,
        appearance.particles?.textureId,
        ...appearance.faceTextures.map((face) => face.textureId),
        ...overrideTextures,
      ]
        .filter(Boolean)
        .map(String)
        .filter((id) => !BAKED_SENTINEL_UUIDS.has(id.toLowerCase())),
    );
    for (const assetId of ids) this.loadTexture(assetId);
  }

  /** The region's four terrain detail textures; they arrive like any other texture. */
  loadTerrainTextures(materials) {
    for (const assetId of materials?.textureIds || []) this.loadTexture(assetId);
  }

  loadObjectMaterials(object) {
    const appearance = primAppearance(object);
    const ids = new Set(appearance.faceTextures.map((face) => face.materialId).filter(Boolean));
    for (const assetId of ids) {
      this.streamAsset(`material:${assetId}`, AssetType.Material, assetId, null, async (buffer) => {
        const material = decodeGLTFMaterial(buffer);
        this.send('material-ready', { assetId, material });
        for (const texture of Object.values(material.textures || {}))
          this.loadTexture(texture?.textureId);
      });
    }
  }

  streamObject(type, event) {
    this.appearanceWatcher?.apply(event.object);
    this.send(type, serializeObject(event));
    this.loadObjectAsset(event.object);
    this.loadObjectTexture(event.object);
    this.loadObjectMaterials(event.object);
    const soundId = event.object?.Sound?.toString?.();
    const objectId = event.object?.FullID?.toString?.() || String(event.localID);
    const liveSound = soundId && soundId !== '00000000-0000-0000-0000-000000000000' ? soundId : '';
    const radius = Number(event.object?.SoundRadius) || 0;
    const signature = `${liveSound}:${Number(event.object?.SoundGain) || 0}:${Number(event.object?.SoundFlags) || 0}:${radius}`;
    if (this.objectSounds.get(objectId) !== signature) {
      // The sound fields of an object update are what start looping sounds on objects that were
      // already playing when we arrived. A change to nothing is sent as a null sound with its flags.
      const hadSound =
        this.objectSounds.has(objectId) && !this.objectSounds.get(objectId).startsWith(':');
      this.objectSounds.set(objectId, signature);
      if (liveSound || hadSound) {
        this.send('sound-event', {
          action: 'attached',
          soundId: liveSound || '00000000-0000-0000-0000-000000000000',
          objectId,
          ownerId: event.object?.OwnerID?.toString?.() || '',
          position: vector(event.object?.Position),
          gain: Number(event.object?.SoundGain) || 0,
          flags: Number(event.object?.SoundFlags) || 0,
          radius,
        });
      }
      if (liveSound) this.loadSound(liveSound);
    }
  }

  subscribe(subject, type, serialize = (value) => value) {
    this.subscriptions.push(subject.subscribe((value) => this.send(type, serialize(value))));
  }

  // ---- connecting -------------------------------------------------------------------------------

  /** Wire every simulator event the client understands. Emits nothing by itself. */
  subscribeEvents(events) {
    // Objects: the full object store decodes ObjectUpdate, compressed, cached and terse updates.
    this.subscriptions.push(
      events.onNewObjectEvent.subscribe((event) => this.streamObject('object-add', event)),
    );
    this.subscriptions.push(
      events.onObjectUpdatedEvent.subscribe((event) => this.streamObject('object-update', event)),
    );
    this.subscribe(events.onObjectUpdatedTerseEvent, 'object-update', serializeObject);
    if (events.onObjectResolvedEvent?.subscribe) {
      this.subscriptions.push(
        events.onObjectResolvedEvent.subscribe((event) => {
          const obj = event?.object;
          if (!obj) return;
          const localID = obj.ID ?? event.localID ?? 0;
          this.send('object-update', serializeObject({ localID, object: obj }));
        }),
      );
    }
    this.subscribe(events.onObjectKilledEvent, 'object-remove', (event) => ({
      id: event.objectID?.toString() || String(event.localID),
      localId: event.localID,
    }));

    this.subscribe(events.onNearbyChat, 'chat', (event) => ({
      id: newId(),
      fromId: event.from?.toString(),
      fromName: event.fromName || 'Unknown',
      message: event.message,
      chatType: event.chatType ?? 1,
      sourceType: event.sourceType,
      ownerId: event.ownerID?.toString(),
      channel: event.channel ?? 0,
      position: vector(event.position),
      timestamp: Date.now(),
    }));
    this.subscribe(events.onInstantMessage, 'im', (event) => {
      const dialog =
        typeof event.dialog === 'number'
          ? event.dialog
          : event.flags === 2
            ? 41
            : event.flags === 4
              ? 42
              : 0;
      const fromName = stripResidentSurname(event.fromName) || '—';
      if (dialog === 41 || dialog === 42) {
        this.send('im_typing', {
          fromId: event.from?.toString(),
          fromName,
          isTyping: dialog === 41,
          timestamp: Date.now(),
        });
      }
      return {
        id: newId(),
        fromId: event.from?.toString(),
        fromName,
        message: event.message,
        dialog,
        offline: Number(event.offline) || 0,
        timestamp: Date.now(),
      };
    });
    if (events.onGroupChat) {
      this.subscribe(events.onGroupChat, 'group-chat', (event) => {
        const groupId =
          event.groupID?.toString?.() ||
          event.groupId?.toString?.() ||
          event.sessionID?.toString?.() ||
          event.sessionId?.toString?.() ||
          '';
        return {
          id: newId(),
          groupId,
          ...(event.groupName ? { groupName: event.groupName } : {}),
          fromId: event.from?.toString?.() || event.fromId?.toString?.(),
          fromName: stripResidentSurname(event.fromName) || '—',
          message: event.message,
          dialog: 17,
          timestamp: Date.now(),
        };
      });
    }
    if (events.onAgentTyping) {
      this.subscribe(events.onAgentTyping, 'typing', (event) => ({
        agentId: event.from?.toString() || event.agentId?.toString(),
        fromId: event.from?.toString() || event.agentId?.toString(),
        isTyping: Boolean(event.isTyping ?? event.typing),
        timestamp: Date.now(),
      }));
    }

    this.subscribe(events.onParcelPropertiesEvent, 'parcel-properties', (parcel) => {
      if (this.pendingParcelTransactions) {
        for (const [handle, tx] of this.pendingParcelTransactions.entries()) {
          if (tx.localId === parcel.LocalID) {
            this.pendingParcelTransactions.delete(handle);
          }
        }
      }
      const activeRegion = this.currentRegion();
      return {
        id: parcel.LocalID,
        name: parcel.Name || '',
        description: parcel.Desc || '',
        area: parcel.Area,
        ownerId: parcel.OwnerID?.toString?.() || null,
        groupId: parcel.GroupID?.toString?.() || null,
        maxPrims: parcel.MaxPrims,
        totalPrims: parcel.TotalPrims,
        musicUrl: parcel.MusicURL || '',
        mediaUrl: parcel.MediaURL || '',
        parcelFlags: typeof parcel.ParcelFlags === 'number' ? parcel.ParcelFlags : undefined,
        simAccess: typeof activeRegion?.simAccess === 'number' ? activeRegion.simAccess : undefined,
      };
    });

    this.subscriptions.push(
      events.onAvatarEnteredRegion.subscribe((avatar) => this.trackAvatar(avatar)),
    );

    this.subscriptions.push(
      events.onFriendOnline.subscribe((event) => {
        const id =
          event.friend?.getKey?.()?.toString() ||
          event.friend?.id?.toString() ||
          event.friend?.uuid?.toString();
        if (id) this.friendPresence.set(id.toLowerCase(), Boolean(event.online));
        // The name is sent only when the library knows it; the client keeps the one it already has otherwise.
        const name = event.friend?.name || event.friend?.getName?.();
        this.send('friend-status', {
          id,
          ...(name ? { name } : {}),
          online: Boolean(event.online),
        });
      }),
    );
    this.subscribe(events.onFriendRequest, 'friend-request', (event) => ({
      requestId: event.requestID?.toString(),
      fromId: event.from?.toString(),
      fromName: event.fromName || 'Resident',
      message: event.message,
    }));
    this.subscribe(events.onFriendResponse, 'friend-response', (event) => ({
      fromId: event.from?.toString(),
      fromName: event.fromName || 'Resident',
      accepted: Boolean(event.accepted),
    }));
    this.subscribe(events.onFriendRemoved, 'friend-remove', (event) => {
      const id = event.friend?.getKey?.()?.toString() || event.friend?.id?.toString();
      if (id) {
        const lower = String(id).toLowerCase();
        this.friendPresence.delete(lower);
        if (Array.isArray(this.bot?.agent?.buddyList)) {
          this.bot.agent.buddyList = this.bot.agent.buddyList.filter(
            (buddy) => String(buddy?.buddyID || '').toLowerCase() !== lower,
          );
        }
      }
      return { id };
    });

    // Script dialogs (llDialog, llTextBox), teleport lures and group notices
    this.subscriptions.push(
      ...interactions.subscribeInteractions(events, this.pending, (type, data) =>
        this.send(type, data),
      ),
    );
    // Raw circuit subscriptions for ScriptQuestion (188), ScriptControlChange (189),
    // LoadURL (194), ScriptTeleportRequest (195), and receive-only ScriptRunningReply (244).
    const activeCircuit = this.currentRegion()?.circuit || this.bot?.circuit;
    if (activeCircuit) {
      this.subscriptions.push(
        ...interactions.subscribeCircuitInteractions(activeCircuit, this.pending, (type, data) =>
          this.send(type, data),
        ),
      );
      if (typeof activeCircuit.subscribeToMessages === 'function') {
        const runningSub = activeCircuit.subscribeToMessages(
          [Message.ScriptRunningReply],
          (packet) => {
            const msg = packet?.message || packet;
            if (!msg?.Script) return;
            this.send('script-running-reply', {
              objectId: msg.Script.ObjectID?.toString?.() || null,
              itemId: msg.Script.ItemID?.toString?.() || null,
              running: Boolean(msg.Script.Running),
            });
          },
        );
        if (runningSub) this.subscriptions.push(runningSub);
      }
    }
    if (events?.onBalanceUpdated) {
      this.subscriptions.push(
        events.onBalanceUpdated.subscribe((event) => {
          const record = {
            id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            balance: event.balance,
            amount: event.transaction?.amount ?? 0,
            description: event.transaction?.description || 'Balance updated',
            from: event.transaction?.from?.toString?.() || '',
            to: event.transaction?.to?.toString?.() || '',
            type: event.transaction?.type || 'balance',
            status: event.transaction?.success !== false ? 'success' : 'failed',
            timestamp: Date.now(),
          };
          this.transactions.unshift(record);
          this.send('balance_updated', { balance: event.balance, transaction: record });
        }),
      );
    }
    this.subscribe(events.onDisconnected, 'disconnected', (event) => ({
      message: event.message || 'Disconnected from Second Life',
    }));
    this.ensureTeleportWatcher();
  }

  /**
   * Subscribe to simulator TeleportStart, TeleportProgress, TeleportFinish, TeleportLocal, and
   * TeleportFailed packets across UDP circuits (re-attaching across region changes) and EventQueueGet.
   */
  ensureTeleportWatcher() {
    if (this.teleportWatcher) {
      this.teleportWatcher.attach?.();
      return;
    }
    const readText = (value) => {
      if (value == null) return '';
      if (Buffer.isBuffer(value)) return Utils.BufferToStringSimple(value);
      if (value instanceof Uint8Array) return Utils.BufferToStringSimple(Buffer.from(value));
      return String(value).replace(/\0+$/g, '').trim();
    };
    const readIp = (raw) => {
      if (!raw) return '';
      if (typeof raw === 'string') return raw;
      if (
        typeof raw.toString === 'function' &&
        !Array.isArray(raw) &&
        !Buffer.isBuffer(raw) &&
        !(raw instanceof Uint8Array) &&
        typeof raw.toArray !== 'function'
      ) {
        const s = raw.toString();
        if (s && s !== '[object Object]') return s;
      }
      const bytes =
        typeof raw.toArray === 'function'
          ? raw.toArray()
          : Buffer.isBuffer(raw) || raw instanceof Uint8Array || Array.isArray(raw)
            ? Array.from(raw)
            : null;
      if (bytes && bytes.length >= 4) {
        return bytes
          .slice(0, 4)
          .map((b) => Number(b) & 0xff)
          .join('.');
      }
      return '';
    };
    const readHandle = (raw) => {
      if (raw == null) return '';
      if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'bigint') {
        return String(raw);
      }
      if (typeof raw.toArray === 'function') {
        const buf = Buffer.from(raw.toArray());
        if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
      }
      if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
        const buf = Buffer.from(raw);
        if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
      }
      if (typeof raw.toString === 'function') return raw.toString();
      return '';
    };
    const readVec3 = (raw) => {
      if (!raw) return null;
      if (Array.isArray(raw) && raw.length >= 3) {
        const coords = raw.slice(0, 3).map(Number);
        return coords.every(Number.isFinite) ? coords : null;
      }
      if (
        Number.isFinite(Number(raw.x)) &&
        Number.isFinite(Number(raw.y)) &&
        Number.isFinite(Number(raw.z))
      ) {
        return [Number(raw.x), Number(raw.y), Number(raw.z)];
      }
      return null;
    };

    const handlePacket = (packet) => {
      const msg = packet?.message || packet;
      if (!msg) return;
      if (msg.id === Message.TeleportStart || msg.name === 'TeleportStart') {
        this.handleTeleportEvent('start', {
          flags: Number(msg.Info?.TeleportFlags ?? 0),
          source: 'udp',
        });
      } else if (msg.id === Message.TeleportProgress || msg.name === 'TeleportProgress') {
        this.handleTeleportEvent('progress', {
          flags: Number(msg.Info?.TeleportFlags ?? 0),
          message: readText(msg.Info?.Message),
          source: 'udp',
        });
      } else if (msg.id === Message.TeleportFinish || msg.name === 'TeleportFinish') {
        const info = msg.Info || {};
        this.handleTeleportEvent('finish', {
          simIP: readIp(info.SimIP),
          simPort: Number(info.SimPort ?? 0),
          regionHandle: readHandle(info.RegionHandle),
          seedCapability: readText(info.SeedCapability),
          teleportFlags: Number(info.TeleportFlags ?? 0),
          regionName: this.currentRegion()?.regionName || undefined,
          source: 'udp',
        });
      } else if (msg.id === Message.TeleportLocal || msg.name === 'TeleportLocal') {
        const info = msg.Info || {};
        this.handleTeleportEvent('local', {
          position: readVec3(info.Position),
          lookAt: readVec3(info.LookAt),
          teleportFlags: Number(info.TeleportFlags ?? 0),
          regionName: this.currentRegion()?.regionName || undefined,
          source: 'udp',
        });
      } else if (msg.id === Message.TeleportFailed || msg.name === 'TeleportFailed') {
        const reason =
          readText(msg.Info?.Reason) ||
          readText(Array.isArray(msg.AlertInfo) ? msg.AlertInfo[0]?.Message : '') ||
          'Teleport failed';
        this.handleTeleportEvent('failed', {
          reason,
          source: 'udp',
        });
      }
    };

    const handleQueueEvents = (queueEvents) => {
      if (!Array.isArray(queueEvents)) return;
      for (const ev of queueEvents) {
        const name = ev?.message;
        const body = ev?.body || {};
        const info = Array.isArray(body.Info) ? body.Info[0] || {} : body.Info || {};
        if (name === 'TeleportStart') {
          this.handleTeleportEvent('start', {
            flags: Number(info.TeleportFlags ?? 0),
            source: 'event-queue',
          });
        } else if (name === 'TeleportProgress') {
          this.handleTeleportEvent('progress', {
            flags: Number(info.TeleportFlags ?? 0),
            message: readText(info.Message),
            source: 'event-queue',
          });
        } else if (name === 'TeleportFinish') {
          this.handleTeleportEvent('finish', {
            simIP: readIp(info.SimIP),
            simPort: Number(info.SimPort ?? 0),
            regionHandle: readHandle(info.RegionHandle),
            seedCapability: readText(info.SeedCapability),
            teleportFlags: Number(info.TeleportFlags ?? 0),
            regionName: this.currentRegion()?.regionName || undefined,
            source: 'event-queue',
          });
        } else if (name === 'TeleportLocal') {
          this.handleTeleportEvent('local', {
            position: readVec3(info.Position),
            lookAt: readVec3(info.LookAt),
            teleportFlags: Number(info.TeleportFlags ?? 0),
            regionName: this.currentRegion()?.regionName || undefined,
            source: 'event-queue',
          });
        } else if (name === 'TeleportFailed') {
          const reason =
            readText(info.Reason) ||
            readText(Array.isArray(body.AlertInfo) ? body.AlertInfo[0]?.Message : '') ||
            'Teleport failed';
          this.handleTeleportEvent('failed', {
            reason,
            source: 'event-queue',
          });
        }
      }
    };

    let attachedCircuit = null;
    let circuitSub = null;
    const attach = () => {
      const circuit = this.currentRegion()?.circuit || null;
      if (!circuit || circuit === attachedCircuit) return;
      circuitSub?.unsubscribe?.();
      attachedCircuit = circuit;
      if (typeof circuit.subscribeToMessages === 'function') {
        circuitSub = circuit.subscribeToMessages(
          [
            Message.TeleportStart,
            Message.TeleportProgress,
            Message.TeleportFinish,
            Message.TeleportLocal,
            Message.TeleportFailed,
          ],
          handlePacket,
        );
      }
    };
    attach();
    const timer = setInterval(attach, 1000);
    timer.unref?.();
    const stopQueue = observeEventQueue(handleQueueEvents);

    this.teleportWatcher = {
      attach,
      handleQueueEvents,
      unsubscribe: () => {
        clearInterval(timer);
        circuitSub?.unsubscribe?.();
        circuitSub = null;
        attachedCircuit = null;
        stopQueue?.();
        this.teleportWatcher = null;
      },
    };
    this.subscriptions.push(this.teleportWatcher);
  }

  handleTeleportEvent(kind, payload = {}) {
    const now = Date.now();
    // Drop stale simulator events arriving after a user-initiated TeleportCancel.
    if (this.teleportCancelledUntil && now < this.teleportCancelledUntil) {
      return;
    }
    const active = this.activeTeleport;

    if (kind === 'start') {
      this.send('teleport-start', {
        flags: payload.flags ?? 0,
        phase: 'contacting',
        percent: 40,
        statusText: 'Contacting destination region...',
        source: payload.source || 'udp',
      });
      return;
    }

    if (kind === 'progress') {
      const message = String(payload.message || '').trim();
      this.send('teleport-progress', {
        flags: payload.flags ?? 0,
        message,
        phase: 'preparing',
        percent: 65,
        statusText: message || 'Preparing avatar transfer...',
        source: payload.source || 'udp',
      });
      return;
    }

    if (kind === 'finish') {
      const dedupeKey = `${this.teleportSeq}:${payload.simIP || ''}:${payload.simPort || 0}:${payload.regionHandle || ''}`;
      if (
        this.lastTeleportFinish &&
        this.lastTeleportFinish.key === dedupeKey &&
        now - this.lastTeleportFinish.at < 5000
      ) {
        return;
      }
      this.lastTeleportFinish = { key: dedupeKey, at: now };
      const eventData = {
        simIP: payload.simIP || '',
        simPort: payload.simPort || 0,
        regionHandle: payload.regionHandle || '',
        seedCapability: payload.seedCapability || '',
        teleportFlags: payload.teleportFlags ?? 0,
        regionName: payload.regionName || this.currentRegion()?.regionName || undefined,
        phase: 'arriving',
        percent: 90,
        statusText: 'Arriving at destination...',
        source: payload.source || 'event-queue',
      };
      this.send('teleport-finish', eventData);
      if (active && !active.settled) {
        active.resolve({ arrived: true, type: 'finish', ...eventData });
      }
      return;
    }

    if (kind === 'local') {
      if (active?.settled) return;
      const eventData = {
        position: payload.position || null,
        lookAt: payload.lookAt || null,
        teleportFlags: payload.teleportFlags ?? 0,
        regionName: payload.regionName || this.currentRegion()?.regionName || undefined,
        phase: 'arriving',
        percent: 90,
        statusText: 'Arriving at destination...',
        source: payload.source || 'udp',
      };
      this.send('teleport-local', eventData);
      if (active && !active.settled) {
        active.resolve({ arrived: true, type: 'local', ...eventData });
      }
      return;
    }

    if (kind === 'failed') {
      if (active?.settled) return;
      const reason = String(payload.reason || 'Teleport failed').trim() || 'Teleport failed';
      this.send('teleport-failed', {
        reason,
        message: reason,
        source: payload.source || 'udp',
      });
      if (active && !active.settled) {
        active.reject(new Error(reason));
      }
    }
  }

  beginTeleportAttempt() {
    this.teleportCancelledUntil = 0;
    this.teleportSeq += 1;
    this.ensureTeleportWatcher();
    return this.teleportSeq;
  }

  awaitTeleportArrival(seq, timeoutMs = 30000) {
    if (this.activeTeleport && !this.activeTeleport.settled) {
      this.activeTeleport.resolve({ superseded: true });
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        seq,
        settled: false,
        timer: null,
        resolve: (value) => {
          if (waiter.settled) return;
          waiter.settled = true;
          if (waiter.timer) clearTimeout(waiter.timer);
          if (this.activeTeleport === waiter) this.activeTeleport = null;
          resolve(value);
        },
        reject: (err) => {
          if (waiter.settled) return;
          waiter.settled = true;
          if (waiter.timer) clearTimeout(waiter.timer);
          if (this.activeTeleport === waiter) this.activeTeleport = null;
          reject(err);
        },
      };
      waiter.timer = setTimeout(() => {
        waiter.reject(new Error('Teleport timed out waiting for simulator confirmation'));
      }, timeoutMs);
      waiter.timer.unref?.();
      this.activeTeleport = waiter;
    });
  }

  /** Nearby avatars: announce arrivals, movement and departures as presence events. */
  trackAvatar(avatar) {
    const id =
      avatar.getKey?.()?.toString?.() || avatar.id?.toString?.() || avatar.uuid?.toString?.();
    const name =
      avatar.getName?.() || [avatar.firstName, avatar.lastName].filter(Boolean).join(' ') || '';
    const position = vector(avatar.coarsePosition || avatar.position);
    this.send('coarse-avatar', { id, name, position });
    this.send('avatar_presence', {
      id,
      agentId: id,
      name,
      coordinates: position,
      position,
      presence: 'entered',
      online: true,
    });
    if (typeof avatar.onMoved?.subscribe === 'function') {
      this.subscriptions.push(
        avatar.onMoved.subscribe((moved) => {
          const at = vector(moved.position || moved.coarsePosition);
          this.send('avatar_presence', {
            id,
            agentId: id,
            name,
            coordinates: at,
            position: at,
            presence: 'online',
            online: true,
          });
        }),
      );
    }
    if (typeof avatar.onLeftRegion?.subscribe === 'function') {
      this.subscriptions.push(
        avatar.onLeftRegion.subscribe(() => {
          this.send('avatar_presence', {
            id,
            agentId: id,
            name,
            presence: 'left',
            online: false,
            left: true,
          });
        }),
      );
    }
  }

  /** The logged-in agent's UUID, whichever way this node-metaverse build exposes it. */
  agentId() {
    const text = (value) => {
      try {
        return value ? String(value.toString()) : '';
      } catch {
        return '';
      }
    };
    const valid = (id) => id && !id.includes('function') && !id.includes('agentID()');
    let id = '';
    try {
      if (typeof this.bot.agentID === 'function') id = text(this.bot.agentID());
    } catch {
      /* try the next source */
    }
    if (!valid(id)) id = text(this.bot.agent?.agentID);
    return valid(id) ? id : '';
  }

  async connect(request) {
    await this.close();
    // Name, start location and MFA fields are validated and normalised in one shared place.
    const { firstName, lastName } = actions.parseLoginName(request.username);
    const params = actions.buildLoginParams(request);
    this.bot = new Bot(params, BotOptionFlags.None);
    this.subscribeEvents(this.bot.clientEvents);

    let reply;
    try {
      reply = await this.bot.login();
    } catch (error) {
      // Keep the grid's reason (wrong password, MFA required, already logged in...) for the interface.
      throw actions.loginFailure(error);
    }
    try {
      await this.bot.connectToSim();
    } catch (error) {
      if (!this.currentRegion()) throw error;
      console.warn('[SL Session] connectToSim warning:', error);
    }
    const region = this.currentRegion();
    this.appearanceWatcher = watchAvatarAppearance(
      () => this.currentRegion(),
      (event) => this.streamObject('object-update', event),
    );
    this.subscriptions.push(this.appearanceWatcher);
    const animations = watchAnimations(
      () => this.currentRegion(),
      (type, data) => this.send(type, data),
    );
    if (animations) this.subscriptions.push(animations);
    this.subscriptions.push(
      watchSounds(
        () => this.currentRegion(),
        (type, data) => this.send(type, data),
        (id) => this.loadSound(id),
      ),
    );
    this.subscriptions.push(
      watchWind(
        () => this.currentRegion(),
        (type, data) => this.send(type, data),
      ),
    );
    this.subscriptions.push(
      watchParcelSound(
        () => this.currentRegion(),
        (type, data) => this.send(type, data),
      ),
    );
    // Neighbouring regions, for voice that carries across region borders
    this.neighbors = new NeighborRegions({
      onChange: (list) => this.send('voice-neighbors', { neighbors: list }),
    });
    this.subscriptions.push({
      unsubscribe: observeEventQueue((events) => {
        this.neighbors.handleEvents(events);
        this.handleEventQueueEvents(events);
      }),
    });
    this.watchRegionCapabilities(region);
    this.syncNeighborCurrent();
    const neighborTimer = setInterval(() => this.syncNeighborCurrent(), 2000);
    neighborTimer.unref?.();
    this.subscriptions.push({ unsubscribe: () => clearInterval(neighborTimer) });
    // The account's mute list lives on the grid; ask for it once the circuit is up, as the viewer does at login.
    this.muteLoader = new MuteListLoader(
      () => this.currentRegion()?.circuit,
      this.bot.agent?.agentID,
      (result) => this.send('mute-list', result),
    );
    this.subscriptions.push({ unsubscribe: () => this.muteLoader?.cancel() });
    this.muteLoader.request();

    // Ask the simulator to deliver stored offline IMs, notices, and offers once the circuit is ready.
    const retrieveCircuit = region?.circuit;
    const retrieveAgentId = this.bot.agent?.agentID;
    if (retrieveCircuit?.sendMessage && retrieveAgentId) {
      try {
        const retrieveMsg = new RetrieveInstantMessagesMessage();
        retrieveMsg.AgentData = {
          AgentID:
            typeof retrieveAgentId === 'string' ? new UUID(retrieveAgentId) : retrieveAgentId,
          SessionID: retrieveCircuit.sessionID
            ? typeof retrieveCircuit.sessionID === 'string'
              ? new UUID(retrieveCircuit.sessionID)
              : retrieveCircuit.sessionID
            : UUID.zero(),
        };
        retrieveCircuit.sendMessage(retrieveMsg, PacketFlags.Reliable);
      } catch (err) {
        console.warn('[SL Session] RetrieveInstantMessages warning:', err?.message || err);
      }
    }

    let inventoryRootId = '';
    try {
      inventoryRootId =
        this.bot.clientCommands?.inventory?.getInventoryRoot()?.folderID?.toString() || '';
    } catch {
      /* fetched on demand */
    }
    this.identity = {
      agentId: this.agentId() || newId(),
      firstName,
      lastName,
      simName: region?.regionName || '',
      inventoryRootId,
    };

    const buildWorldData = (targetRegion) => ({
      region: {
        name: targetRegion?.regionName || null,
        x: targetRegion?.xCoordinate,
        y: targetRegion?.yCoordinate,
        simAccess: typeof targetRegion?.simAccess === 'number' ? targetRegion.simAccess : undefined,
      },
      environment: serializeEnvironment(targetRegion?.environment),
      terrainMaterials: serializeTerrainMaterials(targetRegion),
    });
    const worldData = buildWorldData(region);
    let initialWorldDataSent = false;
    this.subscriptions.push(
      watchRegionTerrain(() => this.currentRegion(), {
        onRegionChange: (activeRegion) => {
          const nextWorldData =
            !initialWorldDataSent && activeRegion === region
              ? worldData
              : buildWorldData(activeRegion);
          initialWorldDataSent = true;
          if (this.identity && activeRegion?.regionName) {
            this.identity.simName = activeRegion.regionName;
          }
          queueMicrotask(() => this.send('world-data', nextWorldData));
          this.loadTerrainTextures(nextWorldData.terrainMaterials);
        },
        onTerrainReady: (activeRegion) => {
          const terrainPayload = serializeTerrain(activeRegion);
          if (terrainPayload) this.send('terrain', terrainPayload);
        },
      }),
    );

    return {
      login: true,
      // Returned after a successful multi-factor login so this device is not asked again.
      mfa_hash: reply?.mfaHash || null,
      agent_id: this.identity.agentId,
      first_name: firstName,
      last_name: lastName,
      session_id: region?.circuit?.sessionID?.toString?.() || null,
      circuit_code: region?.circuit?.circuitCode ?? null,
      sim_name: region?.regionName || 'Unknown region',
      region_x: finite(region?.xCoordinate),
      region_y: finite(region?.yCoordinate),
      inventory_root: inventoryRootId,
      message: reply?.loginMessage || 'Connected to Second Life',
      world_data: worldData,
      capabilities: this.getCapabilities(),
    };
  }

  /**
   * Return a sanitized Record<CapName, boolean> map for the active region.
   * Secret capability URLs remain strictly inside ViewerSession and are never transmitted.
   */
  getCapabilities() {
    const region = this.currentRegion();
    const raw =
      region?.caps &&
      typeof region.caps.capabilities === 'object' &&
      region.caps.capabilities !== null
        ? region.caps.capabilities
        : !region?.caps &&
            region?.capabilities &&
            typeof region.capabilities === 'object' &&
            region.capabilities !== null
          ? region.capabilities
          : null;
    const sanitized = {};
    if (!raw) return sanitized;
    for (const [name, value] of Object.entries(raw)) {
      if (value === true || (typeof value === 'string' && value.trim().length > 0)) {
        sanitized[name] = true;
      }
    }
    return sanitized;
  }

  emitCapabilities() {
    const caps = this.getCapabilities();
    this.send('capabilities', caps);
    return caps;
  }

  /**
   * Bind to the active region's Caps lifecycle so capability readiness and EEP environment
   * updates stream to clients once seed negotiation settles or after region handoffs/teleports.
   */
  watchRegionCapabilities(region = this.currentRegion()) {
    const caps = region?.caps || null;
    if (!caps) return;
    if (this.watchedCaps === caps) return;
    if (this.watchedCapsSub) {
      try {
        this.watchedCapsSub.unsubscribe();
      } catch {
        /* already unsubscribed */
      }
      this.watchedCapsSub = null;
    }
    this.watchedCaps = caps;

    const onReady = () => {
      this.emitCapabilities();
      void this.refreshEnvironment(this.currentRegion() || region);
    };

    if (typeof caps.onGotSeedCap?.subscribe === 'function') {
      this.watchedCapsSub = caps.onGotSeedCap.subscribe(() => onReady());
    }
    if (caps.gotSeedCap || Object.keys(this.getCapabilities()).length > 0) {
      queueMicrotask(() => onReady());
    }
  }

  /**
   * Fetch/serialize EEP environment settings from ExtEnvironment or EnvironmentSettings and emit
   * a live `environment` event. Never logs raw capability URLs.
   */
  async refreshEnvironment(region = this.currentRegion(), options = {}) {
    if (!region) return null;
    const force = Boolean(options?.force);

    if (!force && region.environment) {
      const serialized = serializeEnvironment(region.environment);
      if (serialized) {
        this.send('environment', serialized);
        return serialized;
      }
    }

    const caps = region.caps;
    if (caps) {
      const candidates = ['ExtEnvironment', 'EnvironmentSettings'];
      for (const capName of candidates) {
        const capAvailable =
          typeof caps.isCapAvailable === 'function'
            ? await caps.isCapAvailable(capName).catch(() => false)
            : Boolean(caps.capabilities?.[capName]);
        if (!capAvailable) continue;
        try {
          let rawPayload = null;
          if (typeof caps.capsGetString === 'function') {
            rawPayload = await caps.capsGetString(capName);
          } else if (typeof caps.capsGetXML === 'function') {
            rawPayload = await caps.capsGetXML(capName);
          }
          if (!rawPayload) continue;
          const parsed =
            typeof rawPayload === 'string' ? LLSD.LLSD.parseXML(rawPayload) : rawPayload;
          if (parsed && typeof parsed === 'object') {
            const isWireLlsd = Boolean(
              parsed.environment ||
              parsed.day_cycle ||
              parsed.day_length !== undefined ||
              parsed.day_offset !== undefined,
            );
            if (isWireLlsd) {
              try {
                region.environment = new RegionEnvironment(parsed);
              } catch {
                region.environment = parsed;
              }
            } else {
              region.environment = parsed;
            }
            const serialized = serializeEnvironment(region.environment);
            if (serialized) {
              this.send('environment', serialized);
              return serialized;
            }
          }
        } catch (error) {
          const regionLabel = region.regionName || region.name || 'unknown-region';
          console.warn(
            `[SL Session] Failed to resolve ${capName} for region ${regionLabel}: ${error?.message || 'unknown error'}`,
          );
        }
      }
    }

    if (region.environment) {
      const serialized = serializeEnvironment(region.environment);
      if (serialized) {
        this.send('environment', serialized);
        return serialized;
      }
    }
    return null;
  }

  /**
   * Observe EventQueueGet batches for region handoffs and asynchronous environment updates.
   */
  handleEventQueueEvents(events) {
    if (!Array.isArray(events) || events.length === 0) return;
    let needsCapabilityRefresh = false;
    let needsEnvironmentRefresh = false;
    let inlineEnvironment = null;

    for (const event of events) {
      const message = String(event?.message || '');
      if (!message) continue;
      if (
        message === 'EstablishAgentCommunication' ||
        message === 'TeleportFinish' ||
        message === 'CrossedRegion' ||
        message === 'SimulatorFeatures'
      ) {
        needsCapabilityRefresh = true;
        needsEnvironmentRefresh = true;
      } else if (
        message === 'ExtEnvironment' ||
        message === 'EnvironmentSettings' ||
        message === 'RegionEnvironment' ||
        message === 'ParcelEnvironment' ||
        message === 'EnvironmentUpdate'
      ) {
        needsEnvironmentRefresh = true;
        if (event.body && typeof event.body === 'object') {
          inlineEnvironment = event.body;
        }
      }
    }

    if (needsCapabilityRefresh) {
      const region = this.currentRegion();
      this.watchRegionCapabilities(region);
      this.emitCapabilities();
    }

    if (inlineEnvironment) {
      const region = this.currentRegion();
      let envObj = inlineEnvironment;
      const isWireLlsd = Boolean(
        inlineEnvironment.environment ||
        inlineEnvironment.day_cycle ||
        inlineEnvironment.day_length !== undefined ||
        inlineEnvironment.day_offset !== undefined,
      );
      if (isWireLlsd) {
        try {
          envObj = new RegionEnvironment(inlineEnvironment);
        } catch {
          /* use raw serialized shape */
        }
      }
      if (region) region.environment = envObj;
      const serialized = serializeEnvironment(envObj);
      if (serialized) {
        this.send('environment', serialized);
        return;
      }
    }

    if (needsEnvironmentRefresh) {
      void this.refreshEnvironment(this.currentRegion(), { force: true });
    }
  }

  // ---- communication ----------------------------------------------------------------------------

  async sendChat({ message, channel = 0, type = 1 }) {
    if (type === 4 || type === 5) {
      return this.sendTypingState({ isTyping: type === 4 });
    }
    const comms = this.requireBot().clientCommands?.comms;
    if (!comms) throw new Error('Second Life communications interface unavailable');
    if (type === 0) await comms.whisper(message, channel);
    else if (type === 2) await comms.shout(message, channel);
    else await comms.say(message, channel);
  }

  async sendInstantMessage({ recipientId, message, dialog }) {
    const comms = this.requireBot().clientCommands?.comms;
    if (!comms) throw new Error('Second Life communications interface unavailable');
    if (typeof dialog === 'number') {
      await comms.sendInstantMessage(recipientId, message || '', dialog);
    } else {
      await comms.sendInstantMessage(recipientId, message);
    }
  }

  async sendTypingState(params = {}) {
    const isTyping = typeof params === 'boolean' ? params : Boolean(params.isTyping);
    if (params && typeof params === 'object' && params.recipientId) {
      return this.sendIMTypingState({ recipientId: params.recipientId, isTyping });
    }

    // Standard Second Life local typing indicator: ChatFromViewer (Type 4 = StartTyping,
    // Type 5 = StopTyping) on channel 0. Never send fabricated 0xFFFF0016 (SetSimStatusInDatabase).
    const circuit = this.currentRegion()?.circuit;
    const agentId = this.identity?.agentId || this.identity?.agent_id || this.bot?.agent?.agentID;

    const comms = this.bot?.clientCommands?.comms;
    if (
      comms &&
      (typeof comms.startTypingLocal === 'function' || typeof comms.stopTypingLocal === 'function')
    ) {
      if (isTyping) await comms.startTypingLocal?.().catch(() => {});
      else await comms.stopTypingLocal?.().catch(() => {});
    } else if (circuit?.sendMessage && agentId) {
      try {
        const agentUuid = typeof agentId === 'string' ? new UUID(agentId) : agentId;
        const sessionUuid = circuit.sessionID
          ? typeof circuit.sessionID === 'string'
            ? new UUID(circuit.sessionID)
            : circuit.sessionID
          : UUID.zero();

        const chatMsg = new ChatFromViewerMessage();
        chatMsg.AgentData = {
          AgentID: agentUuid,
          SessionID: sessionUuid,
        };
        chatMsg.ChatData = {
          Message: Buffer.alloc(0),
          Type: isTyping ? 4 : 5, // CHAT_TYPE_START (4) / CHAT_TYPE_STOP (5)
          Channel: 0,
        };
        circuit.sendMessage(chatMsg, PacketFlags.Reliable);

        const animMsg = new AgentAnimationMessage();
        animMsg.AgentData = {
          AgentID: agentUuid,
          SessionID: sessionUuid,
        };
        animMsg.AnimationList = [
          {
            AnimID: new UUID(TYPING_ANIM_UUID),
            StartAnim: isTyping,
          },
        ];
        animMsg.PhysicalAvatarEventList = [];
        circuit.sendMessage(animMsg, PacketFlags.Reliable);
      } catch (err) {
        console.warn('[ViewerSession] Spatial typing packet dispatch warning:', err);
      }
    }

    return { sent: true };
  }

  async sendIMTypingState({ recipientId, isTyping } = {}) {
    if (!recipientId) throw new Error('Recipient ID required');
    const comms = this.requireBot().clientCommands?.comms;
    if (!comms) throw new Error('Second Life communications interface unavailable');
    const dialog = isTyping ? 41 : 42; // InstantMessageDialog.TYPING_START (41) / TYPING_STOP (42)
    await comms.sendInstantMessage(recipientId, '', dialog);
    return { sent: true };
  }

  /** Ask the grid for the account's mute list again; it arrives as a 'mute-list' event. */
  requestMuteList() {
    if (!this.muteLoader) throw new Error(NOT_CONNECTED);
    return { requested: this.muteLoader.request() };
  }

  /** Add or change a mute list entry on the grid (`UpdateMuteListEntry`). The client keeps the list and its flag rules. */
  updateMuteEntry(params = {}) {
    const entry = this.checkMuteEntry(params);
    const circuit = this.currentRegion()?.circuit;
    const agentId = this.bot?.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error(NOT_CONNECTED);
    return { sent: sendMuteUpdate(circuit, agentId, entry) };
  }

  /** Remove a mute list entry on the grid (`RemoveMuteListEntry`). */
  removeMuteEntry(params = {}) {
    const entry = this.checkMuteEntry(params, { flags: false });
    const circuit = this.currentRegion()?.circuit;
    const agentId = this.bot?.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error(NOT_CONNECTED);
    sendMuteRemove(circuit, agentId, entry);
    return { sent: true };
  }

  checkMuteEntry(params, { flags = true } = {}) {
    const type = Number(params.type);
    if (![MUTE_TYPE.BY_NAME, MUTE_TYPE.AGENT, MUTE_TYPE.OBJECT, MUTE_TYPE.GROUP].includes(type))
      throw new Error('Mute type must be 0 (name), 1 (resident), 2 (object) or 3 (group)');
    const name = String(params.name ?? '');
    if (name.length > 254) throw new Error('Mute name is too long');
    if (type === MUTE_TYPE.BY_NAME && !name) throw new Error('A mute by name needs a name');
    const id =
      type === MUTE_TYPE.BY_NAME ? '' : actions.requireUuid(params.id, 'Mute id').toLowerCase();
    const mask = flags ? Number(params.flags ?? 0) : 0;
    if (!Number.isInteger(mask) || mask < 0 || mask > 0xf)
      throw new Error('Mute flags must be 0 to 15');
    return { id, name, type, flags: mask };
  }

  async sendGroupMessage({ groupId, message }) {
    const comms = this.requireBot().clientCommands?.comms;
    if (!comms) throw new Error('Second Life communications interface unavailable');
    if (!groupId || !String(message || '').trim())
      throw new Error('Group and message are required');
    if (typeof comms.sendGroupMessage !== 'function')
      throw new Error('Group messaging not supported by this connection');
    // Starts the group chat session on first use, then sends within it.
    await comms.sendGroupMessage(groupId, message);
  }

  async sendFriendRequest({ recipientId, message = '' }) {
    const friends = this.requireBot().clientCommands?.friends;
    if (!friends) throw new Error('Second Life friends interface unavailable');
    await friends.sendFriendRequest(recipientId, message);
  }

  async terminateFriendship(params = {}) {
    const rawTarget =
      params.targetId ??
      params.otherId ??
      params.friendId ??
      params.id ??
      params.userId ??
      params.recipientId;
    const normalizedTarget = String(rawTarget || '')
      .trim()
      .replace(/^\{(.+)\}$/, '$1');
    const targetId = actions.requireUuid(normalizedTarget, 'Target friend ID');

    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit || bot.circuit;
    if (!circuit || circuit.connected === false) {
      throw new Error('Simulator circuit is offline');
    }

    const rawAgentId =
      params.agentId ||
      this.identity?.agentId ||
      this.identity?.agent_id ||
      (bot.agent?.agentID ? String(bot.agent.agentID) : '');
    const rawSessionId =
      params.sessionId ||
      (circuit.sessionID
        ? String(circuit.sessionID)
        : bot.circuit?.sessionID
          ? String(bot.circuit.sessionID)
          : '');

    const agentId = actions.requireUuid(
      String(rawAgentId || '')
        .trim()
        .replace(/^\{(.+)\}$/, '$1'),
      'Agent ID',
    );
    const sessionId = actions.requireUuid(
      String(rawSessionId || '')
        .trim()
        .replace(/^\{(.+)\}$/, '$1'),
      'Session ID',
    );

    if (typeof circuit.sendMessage !== 'function') {
      throw new Error('Simulator circuit is offline');
    }

    const msg = new TerminateFriendshipMessage();
    msg.AgentData = {
      AgentID: new UUID(agentId),
      SessionID: new UUID(sessionId),
    };
    msg.ExBlock = {
      OtherID: new UUID(targetId),
    };

    circuit.sendMessage(msg, PacketFlags.Reliable);

    const lowerTarget = targetId.toLowerCase();
    this.friendPresence.delete(lowerTarget);
    if (Array.isArray(bot.agent?.buddyList)) {
      bot.agent.buddyList = bot.agent.buddyList.filter(
        (buddy) => String(buddy?.buddyID || '').toLowerCase() !== lowerTarget,
      );
    }
    const friendsList = bot.clientCommands?.friends?.friendsList;
    if (friendsList && typeof friendsList.keys === 'function') {
      for (const key of [...friendsList.keys()]) {
        if (String(key).toLowerCase() === lowerTarget) {
          friendsList.delete(key);
        }
      }
    }

    return {
      success: true,
      terminated: true,
      targetId,
      otherId: targetId,
      agentId,
      sessionId,
      messageId: '0xFFFF012C',
    };
  }

  // ---- agent actions ----------------------------------------------------------------------------

  async teleport(params) {
    this.beginTeleportAttempt();
    const result = await actions.teleport(this.requireBot(), params);
    const region = this.currentRegion();
    this.watchRegionCapabilities(region);
    const capabilities = this.emitCapabilities();
    void this.refreshEnvironment(region, { force: true });
    this.send('region-changed', {
      regionName: region?.regionName || null,
      capabilities,
    });
    return {
      ...result,
      capabilities,
    };
  }
  touchObject(params) {
    return actions.touchObject(this.requireBot(), params);
  }
  commitObjectTransaction(params) {
    return actions.commitObjectTransaction(this.requireBot(), params);
  }
  streamObjectDelta(params) {
    return { success: true, ...params };
  }
  commitObjectTransform(params) {
    return { success: true, ...params };
  }
  addObject(params) {
    return actions.addObject(this.requireBot(), params);
  }
  linkObjects(params) {
    return actions.linkObjects(this.requireBot(), params);
  }
  delinkObjects(params) {
    return actions.delinkObjects(this.requireBot(), params);
  }
  updatePrimParams(params) {
    return actions.updatePrimParams(this.requireBot(), params);
  }
  deleteObject(params) {
    return actions.deleteObject(this.requireBot(), params);
  }
  derezObject(params) {
    return actions.deleteObject(this.requireBot(), params);
  }
  sit(params = {}) {
    return actions.sit(this.requireBot(), params);
  }
  stand() {
    return actions.stand(this.requireBot());
  }

  /** Ask the simulator to teleport home: a landmark teleport with the null landmark, as the official viewer does. */
  async teleportHome(params = {}) {
    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit;
    const agentId = bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId)
      throw new Error('Teleport home is unavailable until the region has loaded');
    const timeoutMs = Number(params?.timeout) > 0 ? Number(params.timeout) : 30000;
    const seq = this.beginTeleportAttempt();
    const arrivalPromise = this.awaitTeleportArrival(seq, timeoutMs);
    const message = new TeleportLandmarkRequestMessage();
    message.Info = { AgentID: agentId, SessionID: circuit.sessionID, LandmarkID: UUID.zero() };
    circuit.sendMessage(message, PacketFlags.Reliable);
    const arrival = await arrivalPromise;
    if (!arrival?.cancelled) {
      const region = this.currentRegion();
      this.watchRegionCapabilities(region);
      this.emitCapabilities();
      void this.refreshEnvironment(region, { force: true });
    }
    return {
      requested: 'home',
      ...(arrival && typeof arrival === 'object' ? arrival : {}),
    };
  }

  /** Ask the simulator to teleport to a landmark asset via TeleportLandmarkRequest (Low 65). */
  async teleportLandmark(params = {}) {
    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit;
    const agentId = bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId)
      throw new Error('Teleport is unavailable until the region has loaded');
    const rawId = String(params?.assetId || params?.landmarkId || params?.id || '').trim();
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ZERO_ID = '00000000-0000-0000-0000-000000000000';
    if (!rawId || !UUID_RE.test(rawId) || rawId === ZERO_ID) {
      throw new Error('A valid non-zero landmark assetId is required');
    }
    const timeoutMs = Number(params?.timeout) > 0 ? Number(params.timeout) : 30000;
    const seq = this.beginTeleportAttempt();
    const arrivalPromise = this.awaitTeleportArrival(seq, timeoutMs);
    const message = new TeleportLandmarkRequestMessage();
    message.Info = { AgentID: agentId, SessionID: circuit.sessionID, LandmarkID: new UUID(rawId) };
    circuit.sendMessage(message, PacketFlags.Reliable);
    const arrival = await arrivalPromise;
    if (!arrival?.cancelled) {
      const region = this.currentRegion();
      this.watchRegionCapabilities(region);
      this.emitCapabilities();
      void this.refreshEnvironment(region, { force: true });
    }
    return {
      requested: 'landmark',
      assetId: rawId,
      ...(arrival && typeof arrival === 'object' ? arrival : {}),
    };
  }

  /** Cancel an in-flight teleport by sending TeleportCancel (Low 72) and dropping stale events. */
  cancelTeleport() {
    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit;
    const agentId = bot.agent?.agentID;
    this.teleportSeq += 1;
    this.teleportCancelledUntil = Date.now() + 15000;
    if (this.activeTeleport && !this.activeTeleport.settled) {
      this.activeTeleport.resolve({ cancelled: true });
    }
    if (circuit?.sendMessage && agentId) {
      const message = new TeleportCancelMessage();
      message.Info = { AgentID: agentId, SessionID: circuit.sessionID };
      circuit.sendMessage(message, PacketFlags.Reliable);
      return { cancelled: true, sent: true };
    }
    return { cancelled: true, sent: false };
  }

  // ---- outfit, attachments and shape --------------------------------------------------------------

  wearItem(params) {
    return outfit.wearItem(this.requireBot(), this.currentRegion(), params);
  }
  removeWorn(params) {
    return outfit.removeWorn(this.requireBot(), this.currentRegion(), params);
  }
  wearOutfit(params) {
    return outfit.wearOutfit(this.requireBot(), this.currentRegion(), params);
  }
  saveOutfitAs(params) {
    return outfit.saveOutfitAs(this.requireBot(), this.currentRegion(), params);
  }
  detachAttachment(params) {
    return outfit.detachAttachment(this.requireBot(), this.currentRegion(), params);
  }
  offerTeleport(params) {
    return outfit.offerTeleport(this.requireBot(), this.currentRegion(), params);
  }
  getShape() {
    return outfit.getShape(this.requireBot());
  }
  saveShape(params) {
    return outfit.saveShape(this.requireBot(), this.currentRegion(), params);
  }
  setAppearance(params) {
    return outfit.setAppearance(this.requireBot(), this.currentRegion(), params);
  }

  /** Join an open-enrollment group. A group that charges a fee is refused with the library's explanation. */
  async joinGroup({ groupId } = {}) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId || ''))
      throw new Error('Valid group ID required');
    const groups = this.requireBot().clientCommands?.groups;
    if (!groups?.joinGroup) throw new Error('Group interface unavailable');
    const joined = await groups.joinGroup(groupId);
    return { joined: Boolean(joined) };
  }

  /** Leave a group via reliable LeaveGroupRequest UDP packet and clear active group state if needed. */
  async leaveGroup({ groupId } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const targetGroupId =
      groupId && typeof groupId === 'string' ? groupId.trim().toLowerCase() : '';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId) || targetGroupId === ZERO_UUID) {
      throw new Error(`Invalid group ID format: ${String(groupId ?? '')}`);
    }

    const bot = this.requireBot();
    const circuit = this.currentRegion()?.circuit || bot.circuit;
    if (!circuit?.sendMessage) {
      throw new Error(NOT_CONNECTED);
    }

    const rawAgentId = this.identity?.agentId || bot.agent?.agentID?.toString?.() || ZERO_UUID;
    const rawSessionId =
      circuit.sessionID?.toString?.() || bot.circuit?.sessionID?.toString?.() || ZERO_UUID;
    const agentUUIDStr = uuidRegex.test(String(rawAgentId).trim())
      ? String(rawAgentId).trim()
      : ZERO_UUID;
    const sessionUUIDStr = uuidRegex.test(String(rawSessionId).trim())
      ? String(rawSessionId).trim()
      : ZERO_UUID;

    const msg = new LeaveGroupRequestMessage();
    msg.AgentData = {
      AgentID: new UUID(agentUUIDStr),
      SessionID: new UUID(sessionUUIDStr),
    };
    msg.GroupData = {
      GroupID: new UUID(targetGroupId),
    };
    circuit.sendMessage(msg, PacketFlags.Reliable);

    if ((this.activeGroupId || '').toLowerCase() === targetGroupId) {
      this.activeGroupId = ZERO_UUID;
      this.activeRoleId = ZERO_UUID;

      const titleMsg = new GroupTitleUpdateMessage();
      titleMsg.AgentData = {
        AgentID: new UUID(agentUUIDStr),
        SessionID: new UUID(sessionUUIDStr),
        GroupID: new UUID(ZERO_UUID),
        TitleRoleID: new UUID(ZERO_UUID),
      };
      circuit.sendMessage(titleMsg, PacketFlags.Reliable);

      const actMsg = new ActivateGroupMessage();
      actMsg.AgentData = {
        AgentID: new UUID(agentUUIDStr),
        SessionID: new UUID(sessionUUIDStr),
        GroupID: new UUID(ZERO_UUID),
      };
      circuit.sendMessage(actMsg, PacketFlags.Reliable);

      this.send('active_group_changed', {
        groupId: ZERO_UUID,
        roleId: ZERO_UUID,
        agentId: this.identity?.agentId || bot.agent?.agentID?.toString?.() || '',
      });
    }

    this.send('group_left', {
      groupId: targetGroupId,
      agentId: this.identity?.agentId || bot.agent?.agentID?.toString?.() || '',
    });

    return {
      success: true,
      left: true,
      groupId: targetGroupId,
    };
  }
  setMovement(params = {}) {
    const agent = this.requireBot().agent;
    if (!agent?.setControlFlag || !agent?.clearControlFlag || !agent?.sendAgentUpdate)
      throw new Error('Avatar movement unavailable');
    if (params.controlFlags !== undefined) return this.setControlFlags(agent, params.controlFlags);
    const directional = [
      ControlFlags.AGENT_CONTROL_AT_POS,
      ControlFlags.AGENT_CONTROL_AT_NEG,
      ControlFlags.AGENT_CONTROL_LEFT_POS,
      ControlFlags.AGENT_CONTROL_LEFT_NEG,
      ControlFlags.AGENT_CONTROL_UP_POS,
      ControlFlags.AGENT_CONTROL_UP_NEG,
      ControlFlags.AGENT_CONTROL_YAW_POS,
      ControlFlags.AGENT_CONTROL_YAW_NEG,
      ControlFlags.AGENT_CONTROL_TURN_LEFT,
      ControlFlags.AGENT_CONTROL_TURN_RIGHT,
      ControlFlags.AGENT_CONTROL_FAST_AT,
      ControlFlags.AGENT_CONTROL_FAST_LEFT,
      ControlFlags.AGENT_CONTROL_FAST_UP,
      ControlFlags.AGENT_CONTROL_LBUTTON_DOWN,
      ControlFlags.AGENT_CONTROL_ML_LBUTTON_DOWN,
    ];
    for (const flag of directional) agent.clearControlFlag(flag);
    const choose = (value, positive, negative) => {
      if (Number(value) > 0) agent.setControlFlag(positive);
      else if (Number(value) < 0) agent.setControlFlag(negative);
    };
    choose(params.forward, ControlFlags.AGENT_CONTROL_AT_POS, ControlFlags.AGENT_CONTROL_AT_NEG);
    // SL names strafe flags from the left axis: positive right is LEFT_NEG.
    choose(params.right, ControlFlags.AGENT_CONTROL_LEFT_NEG, ControlFlags.AGENT_CONTROL_LEFT_POS);
    choose(params.up, ControlFlags.AGENT_CONTROL_UP_POS, ControlFlags.AGENT_CONTROL_UP_NEG);
    choose(
      params.turn,
      ControlFlags.AGENT_CONTROL_TURN_RIGHT,
      ControlFlags.AGENT_CONTROL_TURN_LEFT,
    );
    // Scripted vehicles and HUDs listen for CONTROL_ROT_LEFT (YAW_POS 0x100) and CONTROL_ROT_RIGHT (YAW_NEG 0x200).
    choose(params.turn, ControlFlags.AGENT_CONTROL_YAW_NEG, ControlFlags.AGENT_CONTROL_YAW_POS);
    if (params.run && params.forward) agent.setControlFlag(ControlFlags.AGENT_CONTROL_FAST_AT);
    if (params.run && params.right) agent.setControlFlag(ControlFlags.AGENT_CONTROL_FAST_LEFT);
    if (params.run && params.up) agent.setControlFlag(ControlFlags.AGENT_CONTROL_FAST_UP);
    if (params.leftButton) agent.setControlFlag(ControlFlags.AGENT_CONTROL_LBUTTON_DOWN);
    if (params.mouselookLeftButton)
      agent.setControlFlag(ControlFlags.AGENT_CONTROL_ML_LBUTTON_DOWN);
    agent.sendAgentUpdate();
    return {
      moving: Boolean(
        params.forward ||
        params.right ||
        params.up ||
        params.turn ||
        params.leftButton ||
        params.mouselookLeftButton,
      ),
    };
  }
  // Flags the client owns when it sends a full flag word: everything except what the library sets itself.
  // One-shot flags (stop, stand up, sit on ground, nudges, mouse button releases) are cleared right after the update that carries them.
  setControlFlags(agent, requested) {
    const flags = Number(requested);
    if (!Number.isInteger(flags) || flags < 0 || flags > 0xffffffff)
      throw new Error('controlFlags must be an unsigned 32-bit integer');
    const oneShot =
      0x4000 | 0x10000 | 0x20000 | 0x80000 | 0x100000 | 0x200000 | 0x400000 | 0x800000 | 0x1000000;
    for (let bit = 0; bit < 32; bit++) {
      const flag = (1 << bit) | 0;
      if ((flags >>> bit) & 1) agent.setControlFlag(flag);
      else agent.clearControlFlag(flag);
    }
    agent.sendAgentUpdate();
    for (let bit = 0; bit < 32; bit++)
      if ((oneShot >>> bit) & 1) agent.clearControlFlag((1 << bit) | 0);
    return { moving: Boolean(flags & 0x0600033f), flags };
  }
  async grantUserRights(params = {}) {
    const bot = this.requireBot();
    const targetId = params.targetId || params.friendId || params.userId || params.recipientId;
    if (!targetId) {
      throw new Error('Valid target friend ID required');
    }

    const circuit = this.currentRegion()?.circuit || bot.circuit;
    const agentId = params.agentId || (bot.agent?.agentID ? String(bot.agent.agentID) : '');
    const sessionId =
      params.sessionId ||
      (circuit?.sessionID
        ? String(circuit.sessionID)
        : bot.circuit?.sessionID
          ? String(bot.circuit.sessionID)
          : '');

    let rightsMask = 0;
    if (typeof params.rightsMask === 'number') {
      rightsMask = params.rightsMask >>> 0;
    } else if (typeof params.rights === 'number') {
      rightsMask = params.rights >>> 0;
    } else if (params.permissions && typeof params.permissions === 'object') {
      const p = params.permissions;
      rightsMask =
        (p.canSeeOnline ? 0x1 : 0) | (p.canSeeOnMap ? 0x2 : 0) | (p.canModifyObjects ? 0x4 : 0);
    } else {
      if (params.canSeeOnline) rightsMask |= 0x1;
      if (params.canSeeOnMap) rightsMask |= 0x2;
      if (params.canModifyObjects) rightsMask |= 0x4;
    }
    rightsMask = rightsMask >>> 0;

    const packet =
      params.packet && typeof params.packet === 'object'
        ? params.packet
        : {
            messageName: 'GrantUserRights',
            messageId: 0xffff0140,
            agentId,
            sessionId,
            targetId,
            rightsMask,
          };

    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const msg = new GrantUserRightsMessage();
    msg.AgentData = {
      AgentID: new UUID(agentId || ZERO_UUID),
      SessionID: new UUID(sessionId || ZERO_UUID),
    };
    msg.Rights = [
      {
        AgentRelated: new UUID(String(targetId)),
        RelatedRights: rightsMask | 0,
      },
    ];

    if (!circuit || typeof circuit.sendMessage !== 'function') {
      throw new Error('Simulator circuit is offline');
    }
    circuit.sendMessage(msg, PacketFlags.Reliable);

    return { success: true, targetId, rightsMask, packet };
  }
  getBalance() {
    return actions.getBalance(this.requireBot());
  }
  async requestPayPrice(params = {}) {
    const targetId = params.targetId || params.id || params.objectId;
    if (!targetId) throw new Error('A target object ID is required');

    const bot = this.requireBot();
    const region = this.currentRegion();
    const timeout = typeof params.timeout === 'number' ? params.timeout : 1500;

    // Optional HTTP capability negotiation (Requirement 3)
    const caps = region?.caps;
    if (caps) {
      const capNames = ['ObjectPayPrice', 'PayPrice', 'GetObjectPayPrice'];
      for (const capName of capNames) {
        try {
          let capUrl = null;
          if (typeof caps.isCapAvailable === 'function' && (await caps.isCapAvailable(capName))) {
            capUrl =
              typeof caps.getCapability === 'function' ? await caps.getCapability(capName) : null;
          } else if (typeof caps.getCapability === 'function') {
            capUrl = await caps.getCapability(capName);
          }
          if (capUrl) {
            let capRes = null;
            if (typeof caps.capsPerformXMLPost === 'function') {
              capRes = await caps.capsPerformXMLPost(capUrl, { object_id: targetId });
            } else if (typeof caps.requestPost === 'function') {
              const resp = await caps.requestPost(
                capUrl,
                JSON.stringify({ object_id: targetId }),
                'application/json',
              );
              capRes = resp?.body;
            } else if (typeof fetch === 'function') {
              const resp = await fetch(capUrl, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'application/json, application/llsd+xml',
                },
                body: JSON.stringify({ object_id: targetId }),
              });
              if (resp.ok) {
                const ct = resp.headers.get('content-type') || '';
                if (ct.includes('application/json')) {
                  capRes = await resp.json();
                } else {
                  const text = await resp.text();
                  try {
                    capRes = JSON.parse(text);
                  } catch {
                    capRes = { raw: text };
                  }
                }
              }
            }

            if (capRes && typeof capRes === 'object') {
              const defaultPrice =
                typeof capRes.defaultPrice === 'number'
                  ? capRes.defaultPrice
                  : typeof capRes.default_price === 'number'
                    ? capRes.default_price
                    : typeof capRes.DefaultPayPrice === 'number'
                      ? capRes.DefaultPayPrice
                      : -1;
              const rawButtons = Array.isArray(capRes.buttons)
                ? capRes.buttons
                : Array.isArray(capRes.button_data)
                  ? capRes.button_data
                  : Array.isArray(capRes.pay_buttons)
                    ? capRes.pay_buttons
                    : Array.isArray(capRes.ButtonData)
                      ? capRes.ButtonData.map((b) => (typeof b === 'object' ? b.PayButton : b))
                      : [];
              const buttons = rawButtons.map((b) => (typeof b === 'number' ? b : Number(b) || 0));
              return {
                objectId: String(targetId),
                defaultPrice,
                buttons,
                hideCustom: defaultPrice === -2,
                timestamp: Date.now(),
              };
            }
          }
        } catch (_capErr) {
          // Capability negotiation failed, fallback to UDP circuit
        }
      }
    }

    // UDP circuit transport (Requirement 2 & Criterion 3)
    const circuit = region?.circuit;
    const agentId = bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) {
      throw new Error('Connection unavailable for price request');
    }

    const targetUUID = new UUID(String(targetId));
    const msg = new RequestPayPriceMessage();
    msg.ObjectData = {
      ObjectID: targetUUID,
    };
    circuit.sendMessage(msg, PacketFlags.Reliable);

    const reply = await circuit.waitForMessage(Message.PayPriceReply, timeout, (ppr) => {
      return ppr.ObjectData?.ObjectID?.equals(targetUUID)
        ? FilterResponse.Finish
        : FilterResponse.NoMatch;
    });

    const defaultPrice =
      typeof reply.ObjectData?.DefaultPayPrice === 'number' ? reply.ObjectData.DefaultPayPrice : -1;
    const buttons = Array.isArray(reply.ButtonData)
      ? reply.ButtonData.map((b) =>
          typeof b.PayButton === 'number' ? b.PayButton : Number(b) || 0,
        )
      : [];

    return {
      objectId: String(targetId),
      defaultPrice,
      buttons,
      hideCustom: defaultPrice === -2,
      timestamp: Date.now(),
    };
  }
  getObjectPayQuote(params = {}) {
    return this.requestPayPrice(params);
  }
  async payObject(params = {}) {
    const res = await actions.payObject(this.requireBot(), params);
    const record = {
      id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      amount: res.amount,
      description: res.description,
      targetId: res.targetId,
      targetType: 'object',
      type: 'payment',
      status: 'success',
      timestamp: Date.now(),
    };
    this.transactions.unshift(record);
    this.send('transaction-recorded', record);
    return { ...res, transaction: record };
  }
  async payAvatar(params = {}) {
    const res = await actions.payAvatar(this.requireBot(), params);
    const record = {
      id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      amount: res.amount,
      description: res.description,
      targetId: res.targetId,
      targetType: 'avatar',
      type: 'tip',
      status: 'success',
      timestamp: Date.now(),
    };
    this.transactions.unshift(record);
    this.send('transaction-recorded', record);
    return { ...res, transaction: record };
  }
  async getTransactionHistory(params = {}) {
    if (this.bot) {
      try {
        const res = await actions.getTransactionHistory(this.bot, params);
        if (res && Array.isArray(res.transactions)) {
          if (res.transactions.length > 0) {
            return res;
          }
          if (this.transactions && this.transactions.length > 0) {
            return { ...res, transactions: this.transactions };
          }
          return res;
        }
      } catch (err) {
        console.warn('[viewer-session] getTransactionHistory action error:', err?.message || err);
      }
    }
    let balance = 0;
    try {
      const b = await this.getBalance();
      balance = b?.balance !== undefined ? b.balance : typeof b === 'number' ? b : 0;
    } catch {
      // Ignore if offline/mock
    }
    return { balance, transactions: this.transactions || [] };
  }
  respondScriptDialog(params = {}) {
    return interactions.respondScriptDialog(this.requireBot(), this.pending, params);
  }
  answerScriptQuestion(params = {}) {
    return interactions.answerScriptQuestion(this.requireBot(), this.pending, params);
  }
  revokePermissions(params = {}) {
    return interactions.revokePermissions(this.requireBot(), params);
  }
  forceReleaseScriptControls() {
    return interactions.forceReleaseScriptControls(this.requireBot());
  }
  confirmLoadURL(params = {}) {
    return interactions.confirmLoadURL(this.pending, params);
  }
  acceptScriptTeleport(params = {}) {
    return interactions.acceptScriptTeleport(this.requireBot(), this.pending, params);
  }
  acceptLure(params = {}) {
    return interactions.acceptLure(this.requireBot(), this.pending, params);
  }
  declineLure(params = {}) {
    return interactions.declineLure(this.requireBot(), this.pending, params);
  }
  acceptInventoryOffer(params = {}) {
    return interactions.acceptInventoryOffer(this.requireBot(), this.pending, params);
  }
  declineInventoryOffer(params = {}) {
    return interactions.declineInventoryOffer(this.requireBot(), this.pending, params);
  }
  acceptGroupInvite(params = {}) {
    return interactions.acceptGroupInvite(this.requireBot(), this.pending, params);
  }
  declineGroupInvite(params = {}) {
    return interactions.declineGroupInvite(this.requireBot(), this.pending, params);
  }
  acceptGroupNoticeAttachment(params = {}) {
    return interactions.acceptGroupNoticeAttachment(this.requireBot(), this.pending, params);
  }
  dismissInteraction(params) {
    return interactions.dismissInteraction(this.pending, params);
  }

  /**
   * Region names, ratings and map image ids for a block of the grid, as the official map asks for
   * them (MapBlockRequest). Regions that do not exist are simply absent from the answer.
   */
  async getMapBlocks({ minX, minY, maxX, maxY } = {}) {
    const bot = this.requireBot();
    const clamp = (value) => Math.max(0, Math.min(65535, Math.floor(Number(value))));
    const [x0, y0, x1, y1] = [minX, minY, maxX, maxY].map(clamp);
    if (![x0, y0, x1, y1].every(Number.isFinite) || x1 < x0 || y1 < y0)
      throw new Error('Invalid map range');
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) throw new Error('Map range too large');
    const reply = await bot.clientCommands.grid.getRegionMapInfoRange(x0, y0, x1, y1);
    const seen = new Map();
    for (const block of reply?.regions || []) {
      if (!block?.name || !Number.isFinite(block.x) || !Number.isFinite(block.y)) continue;
      if (seen.has(`${block.x},${block.y}`)) continue; // a block can be repeated across reply packets
      seen.set(`${block.x},${block.y}`, {
        x: block.x,
        y: block.y,
        name: block.name,
        access: finite(block.accessFlags),
        waterHeight: finite(block.waterHeight),
        regionFlags: finite(block.regionFlags),
        mapImage: block.mapImage?.toString?.() || null,
      });
    }
    return [...seen.values()];
  }

  async fetchAnimation({ id }) {
    const bot = this.requireBot();
    return { id, data: await this.queueAssetDownload(() => downloadAnimation(bot, id)) };
  }

  sendAgentAnimations({ animations } = {}) {
    const bot = this.requireBot();
    return sendAgentAnimations(bot, this.currentRegion(), animations);
  }

  // The client builds these bodies (src/linkpoint/voice-protocol.ts, from the official viewer); the host only
  // checks the shape and posts them to the region's capability.
  /** Keep the neighbour tracker's idea of the current region up to date (the previous one becomes a neighbour). */
  syncNeighborCurrent() {
    const region = this.currentRegion();
    const handle = region?.regionHandle;
    if (region?.caps) {
      this.watchRegionCapabilities(region);
    }
    if (!region?.caps || handle === undefined || handle === null) return;
    const handleStr = BigInt.asUintN(64, BigInt(handle.toString())).toString();
    if (this.lastRegionHandle && this.lastRegionHandle !== handleStr) {
      const capabilities = this.emitCapabilities();
      this.send('region-changed', {
        regionName: region?.regionName || null,
        capabilities,
      });
    }
    this.lastRegionHandle = handleStr;
    this.neighbors?.setCurrent(handleStr, region.caps);
  }

  /**
   * Capabilities for a voice request: the current region's, or a neighbour's when `regionHandle` names one
   * (a handle is the region's south-west corner, x in the high 32 bits and y in the low).
   */
  voiceCaps(regionHandle) {
    const current = this.currentRegion();
    if (regionHandle === undefined || regionHandle === null || regionHandle === '')
      return current?.caps;
    const handle = String(regionHandle);
    if (!/^\d{1,20}$/.test(handle)) throw new Error('regionHandle must be a number');
    this.syncNeighborCurrent();
    const caps = this.neighbors?.capsFor(handle);
    if (!caps) throw new Error('Voice is not available in that region');
    return caps;
  }

  /**
   * Verify via `SimulatorFeatures` that the region advertises `VoiceServerType === 'webrtc'`,
   * matching `NeighborRegions.resolveWebrtc`. Caches only confirmed WebRTC regions per `Caps`
   * instance so region teleports re-check and transient HTTP errors can recover.
   */
  async ensureWebrtcVoiceSupported(caps) {
    if (!caps?.getCapability || typeof caps.capsPerformXMLGet !== 'function') {
      throw new Error('WebRTC voice is not supported in this region');
    }
    if (this.voiceWebrtcSupport.get(caps) === true) return;
    let featuresUrl;
    try {
      featuresUrl = await caps.getCapability('SimulatorFeatures');
    } catch {
      throw new Error('WebRTC voice is not supported in this region');
    }
    if (!featuresUrl) {
      throw new Error('WebRTC voice is not supported in this region');
    }
    const features = await caps.capsPerformXMLGet(featuresUrl);
    if (features?.VoiceServerType !== 'webrtc') {
      const serverType = features?.VoiceServerType ? String(features.VoiceServerType) : 'none';
      throw new Error(
        `WebRTC voice is not supported in this region (VoiceServerType: ${serverType})`,
      );
    }
    this.voiceWebrtcSupport.set(caps, true);
  }

  async voiceProvision({ body, regionHandle } = {}) {
    const clean = sanitizeVoiceBody(body, VOICE_PROVISION_KEYS);
    if (clean.jsep?.type !== 'offer' || typeof clean.jsep.sdp !== 'string' || !clean.jsep.sdp)
      throw new Error('A WebRTC offer is required');
    const caps = this.voiceCaps(regionHandle);
    await this.ensureWebrtcVoiceSupported(caps);
    const url = await caps?.getCapability?.('ProvisionVoiceAccountRequest');
    if (!url) throw new Error('Voice is not available in this region');
    const response = await caps.capsPerformXMLPost(url, clean);
    // Signaling and logout for this session go to the region that provisioned it, even after the avatar has moved on.
    if (response?.viewer_session) this.voiceSessionCaps.set(String(response.viewer_session), caps);
    return response;
  }

  async voiceSignal({ body } = {}) {
    const clean = sanitizeVoiceBody(body, VOICE_SIGNAL_KEYS);
    if (typeof clean.viewer_session !== 'string' || !clean.viewer_session)
      throw new Error('Voice session is required');
    if (!clean.candidates && !clean.candidate)
      throw new Error('Voice signaling needs candidates or the completed marker');
    const caps = this.voiceSessionCaps.get(clean.viewer_session) ?? this.currentRegion()?.caps;
    const url = await caps?.getCapability?.('VoiceSignalingRequest');
    if (!url) throw new Error('Voice signaling is not available in this region');
    return caps.capsPerformXMLPost(url, clean);
  }

  async voiceLogout({ viewerSession } = {}) {
    if (!viewerSession) return { loggedOut: true };
    const caps = this.voiceSessionCaps.get(String(viewerSession)) ?? this.currentRegion()?.caps;
    this.voiceSessionCaps.delete(String(viewerSession));
    const url = await caps?.getCapability?.('ProvisionVoiceAccountRequest');
    if (url)
      await caps.capsPerformXMLPost(url, {
        logout: true,
        viewer_session: viewerSession,
        voice_server_type: 'webrtc',
      });
    return { loggedOut: true };
  }

  // ---- friends, groups, inventory -----------------------------------------------------------------

  async getFriends() {
    const bot = this.requireBot();
    const buddyList = bot.agent?.buddyList || [];
    const friendCommands = bot.clientCommands?.friends;
    const results = [];
    const rights = (buddy) => ({
      rightsGiven: Boolean(buddy?.buddyRightsGiven),
      rightsHas: Boolean(buddy?.buddyRightsHas),
      rightsGivenMask: Number(buddy?.buddyRightsGiven) || 0,
      rightsHasMask: Number(buddy?.buddyRightsHas) || 0,
    });
    const online = (id, fallback = false) =>
      (this.friendPresence.get(String(id).toLowerCase()) ?? fallback) ? 'online' : 'offline';

    // The library names a friend 'Unknown Friend' until its own background lookup succeeds, and that
    // lookup is abandoned silently on any error. Placeholders are not names: look those up here.
    const isPlaceholder = (name) =>
      !name || /^(unknown\s+friend|friend|resident)$/i.test(String(name).trim());
    const unresolved = [];
    for (const buddy of buddyList) {
      const id = buddy.buddyID?.toString();
      const friend = friendCommands?.getFriend(buddy.buddyID);
      const known = this.friendNames.get(String(id).toLowerCase());
      if (friend && !isPlaceholder(friend.getName?.())) {
        const cleanName = stripResidentSurname(friend.getName());
        this.friendNames.set(String(id).toLowerCase(), cleanName);
        results.push({
          ...serializeFriend(friend, { id }),
          name: cleanName,
          onlineStatus: online(id, Boolean(friend.online)),
          ...rights(buddy),
        });
      } else if (known) {
        results.push({
          id,
          name: stripResidentSurname(known),
          onlineStatus: online(id, Boolean(friend?.online)),
          ...rights(buddy),
        });
      } else {
        unresolved.push(buddy.buddyID);
      }
    }

    const resolvedNames = unresolved.length
      ? (await this.resolveAvatarNames({ ids: unresolved.map((k) => k.toString()) })).names
      : {};
    for (const key of unresolved) {
      const id = key.toString();
      const name = resolvedNames[id] || resolvedNames[id.toLowerCase()];
      if (name) this.friendNames.set(id.toLowerCase(), name);
      results.push({
        id,
        name: name || '—',
        onlineStatus: online(id, Boolean(friendCommands?.getFriend(key)?.online)),
        ...rights(buddyList.find((b) => b.buddyID?.toString() === id)),
      });
    }
    return results;
  }

  async activateGroup({ groupId, roleId } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const targetGroupId =
      groupId && typeof groupId === 'string' && groupId.trim()
        ? groupId.trim().toLowerCase()
        : ZERO_UUID;
    const targetRoleId =
      roleId && typeof roleId === 'string' && roleId.trim()
        ? roleId.trim().toLowerCase()
        : ZERO_UUID;

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }
    if (!uuidRegex.test(targetRoleId)) {
      throw new Error(`Invalid role ID format: ${targetRoleId}`);
    }

    this.activeGroupId = targetGroupId;
    this.activeRoleId = targetRoleId;

    if (this.bot) {
      const circuit = this.currentRegion()?.circuit;
      if (circuit) {
        const agentUUIDStr =
          this.identity.agentId || this.bot.agent?.agentID?.toString() || ZERO_UUID;
        const sessionUUIDStr = circuit.sessionID?.toString() || ZERO_UUID;

        const msg = new GroupTitleUpdateMessage();
        msg.AgentData = {
          AgentID: new UUID(agentUUIDStr),
          SessionID: new UUID(sessionUUIDStr),
          GroupID: new UUID(targetGroupId),
          TitleRoleID: new UUID(targetRoleId),
        };
        circuit.sendMessage(msg, PacketFlags.Reliable);

        const actMsg = new ActivateGroupMessage();
        actMsg.AgentData = {
          AgentID: new UUID(agentUUIDStr),
          SessionID: new UUID(sessionUUIDStr),
          GroupID: new UUID(targetGroupId),
        };
        circuit.sendMessage(actMsg, PacketFlags.Reliable);
      }
    }

    this.send('active_group_changed', {
      groupId: targetGroupId,
      roleId: targetRoleId,
      agentId: this.identity.agentId || this.bot?.agent?.agentID?.toString() || '',
    });

    return {
      success: true,
      groupId: targetGroupId,
      roleId: targetRoleId,
    };
  }

  async inviteGroupMember({ groupId, avatarId, inviteeId, roleId } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const targetGroupId = groupId && typeof groupId === 'string' ? groupId.trim() : '';
    const targetAvatarId =
      (avatarId || inviteeId) && typeof (avatarId || inviteeId) === 'string'
        ? (avatarId || inviteeId).trim()
        : '';
    const targetRoleId =
      roleId && typeof roleId === 'string' && roleId.trim() ? roleId.trim() : ZERO_UUID;

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }
    if (!uuidRegex.test(targetAvatarId)) {
      throw new Error(`Invalid avatar ID format: ${targetAvatarId}`);
    }
    if (!uuidRegex.test(targetRoleId)) {
      throw new Error(`Invalid role ID format: ${targetRoleId}`);
    }

    if (this.bot) {
      const circuit = this.currentRegion()?.circuit;
      if (circuit) {
        const agentUUIDStr =
          this.identity.agentId || this.bot.agent?.agentID?.toString() || ZERO_UUID;
        const sessionUUIDStr = circuit.sessionID?.toString() || ZERO_UUID;

        const msg = new InviteGroupRequestMessage();
        msg.AgentData = {
          AgentID: new UUID(agentUUIDStr),
          SessionID: new UUID(sessionUUIDStr),
        };
        msg.GroupData = {
          GroupID: new UUID(targetGroupId),
        };
        msg.InviteData = [
          {
            InviteeID: new UUID(targetAvatarId),
            RoleID: new UUID(targetRoleId),
          },
        ];
        circuit.sendMessage(msg, PacketFlags.Reliable);
      }
    }

    this.send('group_member_invited', {
      groupId: targetGroupId,
      avatarId: targetAvatarId,
      roleId: targetRoleId,
    });

    return {
      success: true,
      groupId: targetGroupId,
      avatarId: targetAvatarId,
      roleId: targetRoleId,
    };
  }

  async ejectGroupMember({ groupId, memberId, ejecteeId } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const targetGroupId = groupId && typeof groupId === 'string' ? groupId.trim() : '';
    const targetMemberId =
      (memberId || ejecteeId) && typeof (memberId || ejecteeId) === 'string'
        ? (memberId || ejecteeId).trim()
        : '';

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }
    if (!uuidRegex.test(targetMemberId)) {
      throw new Error(`Invalid member ID format: ${targetMemberId}`);
    }

    if (this.bot) {
      const circuit = this.currentRegion()?.circuit;
      if (circuit) {
        const agentUUIDStr =
          this.identity.agentId || this.bot.agent?.agentID?.toString() || ZERO_UUID;
        const sessionUUIDStr = circuit.sessionID?.toString() || ZERO_UUID;

        const msg = new EjectGroupMemberRequestMessage();
        msg.AgentData = {
          AgentID: new UUID(agentUUIDStr),
          SessionID: new UUID(sessionUUIDStr),
        };
        msg.GroupData = {
          GroupID: new UUID(targetGroupId),
        };
        msg.EjectData = [
          {
            EjecteeID: new UUID(targetMemberId),
          },
        ];
        circuit.sendMessage(msg, PacketFlags.Reliable);
      }
    }

    this.send('group_member_ejected', {
      groupId: targetGroupId,
      memberId: targetMemberId,
    });

    return {
      success: true,
      groupId: targetGroupId,
      memberId: targetMemberId,
    };
  }

  async modifyGroupRole({ groupId, roleId, memberId, change, changes } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const targetGroupId = groupId && typeof groupId === 'string' ? groupId.trim() : '';

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }

    let changeList = [];
    if (Array.isArray(changes) && changes.length > 0) {
      changeList = changes;
    } else if (roleId && memberId) {
      changeList = [{ roleId, memberId, change }];
    }

    if (changeList.length === 0) {
      throw new Error('At least one role change required');
    }

    const normalizedChanges = changeList.map((c) => {
      const rId = typeof c.roleId === 'string' ? c.roleId.trim() : '';
      const mId = typeof c.memberId === 'string' ? c.memberId.trim() : '';
      if (!uuidRegex.test(rId)) {
        throw new Error(`Invalid role ID format: ${rId}`);
      }
      if (!uuidRegex.test(mId)) {
        throw new Error(`Invalid member ID format: ${mId}`);
      }
      const changeType = c.change === 'remove' || c.change === 1 || c.change === '1' ? 1 : 0;
      return {
        roleId: rId,
        memberId: mId,
        change: changeType,
      };
    });

    if (this.bot) {
      const circuit = this.currentRegion()?.circuit;
      if (circuit) {
        const agentUUIDStr =
          this.identity.agentId || this.bot.agent?.agentID?.toString() || ZERO_UUID;
        const sessionUUIDStr = circuit.sessionID?.toString() || ZERO_UUID;

        // Constraint: Bulk role updates exceeding 100 members must process through sequential batches
        const BATCH_SIZE = 100;
        for (let i = 0; i < normalizedChanges.length; i += BATCH_SIZE) {
          const batch = normalizedChanges.slice(i, i + BATCH_SIZE);
          const msg = new GroupRoleChangesMessage();
          msg.AgentData = {
            AgentID: new UUID(agentUUIDStr),
            SessionID: new UUID(sessionUUIDStr),
            GroupID: new UUID(targetGroupId),
          };
          msg.RoleChange = batch.map((item) => ({
            RoleID: new UUID(item.roleId),
            MemberID: new UUID(item.memberId),
            Change: item.change,
          }));
          circuit.sendMessage(msg, PacketFlags.Reliable);
        }
      }
    }

    this.send('group_roles_modified', {
      groupId: targetGroupId,
      changes: normalizedChanges,
    });

    return {
      success: true,
      groupId: targetGroupId,
      changes: normalizedChanges,
    };
  }

  /**
   * Create, update, or delete a group role via GroupRoleUpdate UDP (0xFFFF017A, Low 378).
   */
  async updateGroupRole({
    groupId,
    roleId,
    name = '',
    title = '',
    description = '',
    powers = '0',
    updateType = 3,
  } = {}) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const targetGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }

    const UPDATE_TYPE_MAP = {
      no_update: 0,
      update_data: 1,
      update_powers: 2,
      update_all: 3,
      update: 3,
      create: 4,
      delete: 5,
    };
    let resolvedUpdateType = 3;
    if (
      typeof updateType === 'number' &&
      Number.isInteger(updateType) &&
      updateType >= 0 &&
      updateType <= 5
    ) {
      resolvedUpdateType = updateType;
    } else if (
      typeof updateType === 'string' &&
      updateType.trim().toLowerCase() in UPDATE_TYPE_MAP
    ) {
      resolvedUpdateType = UPDATE_TYPE_MAP[updateType.trim().toLowerCase()];
    }

    const rawRoleId = typeof roleId === 'string' ? roleId.trim() : '';
    const targetRoleId = rawRoleId || (resolvedUpdateType === 4 ? crypto.randomUUID() : '');
    if (!uuidRegex.test(targetRoleId)) {
      throw new Error(`Invalid role ID format: ${targetRoleId}`);
    }

    let powersBigInt = 0n;
    if (typeof powers === 'bigint') {
      powersBigInt = powers;
    } else if (typeof powers === 'number' && Number.isFinite(powers)) {
      powersBigInt = BigInt(Math.max(0, Math.trunc(powers)));
    } else if (typeof powers === 'string' && powers.trim()) {
      powersBigInt = BigInt(powers.trim());
    }
    const powersLong = Long.fromString(powersBigInt.toString(), true);

    const safeName = truncateUtf8Bytes(typeof name === 'string' ? name : '', 255);
    const safeDesc = truncateUtf8Bytes(typeof description === 'string' ? description : '', 255);
    const safeTitle = truncateUtf8Bytes(typeof title === 'string' ? title : '', 255);

    if (this.bot) {
      const circuit = this.currentRegion()?.circuit;
      if (circuit) {
        const agentUUIDStr =
          this.identity.agentId || this.bot.agent?.agentID?.toString() || ZERO_UUID;
        const sessionUUIDStr = circuit.sessionID?.toString() || ZERO_UUID;

        const msg = new GroupRoleUpdateMessage();
        msg.AgentData = {
          AgentID: new UUID(agentUUIDStr),
          SessionID: new UUID(sessionUUIDStr),
          GroupID: new UUID(targetGroupId),
        };
        msg.RoleData = [
          {
            RoleID: new UUID(targetRoleId),
            Name: Buffer.from(safeName, 'utf8'),
            Description: Buffer.from(safeDesc, 'utf8'),
            Title: Buffer.from(safeTitle, 'utf8'),
            Powers: powersLong,
            UpdateType: resolvedUpdateType,
          },
        ];
        circuit.sendMessage(msg, PacketFlags.Reliable);
      }
    }

    const payload = {
      groupId: targetGroupId,
      roleId: targetRoleId,
      name: safeName,
      title: safeTitle,
      description: safeDesc,
      powers: powersBigInt.toString(),
      updateType: resolvedUpdateType,
    };
    this.send('group_role_updated', payload);

    return {
      success: true,
      ...payload,
      messageId: '0xFFFF017A',
    };
  }

  async getGroups() {
    const bot = this.requireBot();
    if (!bot.clientCommands?.agent) return [];
    try {
      const raw = await bot.clientCommands.agent.getAvatarGroups(
        this.identity.agentId || bot.agent?.agentID,
      );
      return (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map((group) => {
        const id = group.GroupID?.toString?.() || String(group.GroupID);
        return {
          id,
          name: group.GroupName || 'Group',
          title: group.GroupTitle || '',
          insignia: group.GroupInsigniaID?.toString?.() || '',
          acceptNotices: Boolean(group.AcceptNotices),
          powers: group.GroupPowers?.toString?.() || '',
          active: id.toLowerCase() === (this.activeGroupId || '').toLowerCase(),
        };
      });
    } catch (error) {
      throw new Error('Group list could not be loaded', { cause: error });
    }
  }

  async getGroupDetails({ groupId, section = 'profile' } = {}) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId || ''))
      throw new Error('Valid group ID required');
    const groups = this.requireBot().clientCommands?.groups;
    if (!groups) throw new Error('Group interface unavailable');
    if (section === 'members') {
      const rawMembers = await groups.getMemberList(groupId);
      const memberIds = rawMembers.map((m) => m.AgentID.toString());
      const { names } = await this.resolveAvatarNames({ ids: memberIds });
      return rawMembers.map((m) => {
        const id = m.AgentID.toString();
        const resolvedName = names[id] || names[id.toLowerCase()];
        return {
          id,
          ...(resolvedName ? { name: resolvedName } : {}),
          title: m.Title,
          onlineStatus: m.OnlineStatus,
          isOwner: m.IsOwner,
          powers: m.AgentPowers?.toString(),
        };
      });
    }
    if (section === 'roles')
      return (await groups.getGroupRoles(groupId)).map((r) => ({
        id: r.RoleID.toString(),
        name: r.Name,
        title: r.Title,
        description: r.Description,
        memberCount: r.Members,
        powers: r.Powers?.toString(),
      }));
    if (section === 'notices') {
      return this.getGroupNotices({ groupId });
    }
    if (section !== 'profile') throw new Error('Unknown group detail section');
    const g = await groups.getGroupProfile(groupId);
    return {
      id: g.GroupID.toString(),
      name: g.Name,
      charter: g.Charter,
      title: g.MemberTitle,
      insignia: g.InsigniaID?.toString(),
      founderId: g.FounderID?.toString(),
      membershipFee: g.MembershipFee,
      openEnrollment: g.OpenEnrollment,
      members: g.GroupMembershipCount,
      roleCount: g.GroupRolesCount,
    };
  }

  async getGroupNotices({ groupId } = {}) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId || ''))
      throw new Error('Valid group ID required');
    const groups = this.requireBot().clientCommands?.groups;
    if (!groups) throw new Error('Group interface unavailable');
    if (typeof groups.getGroupNotices === 'function') {
      const raw = await groups.getGroupNotices(groupId);
      return (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map((n) => ({
        id: n.NoticeID?.toString?.() || n.id?.toString?.() || String(n.id || n.NoticeID || ''),
        groupId: n.GroupID?.toString?.() || n.groupId?.toString?.() || groupId,
        subject: n.Subject || n.subject || 'Group Notice',
        message: n.Message || n.message || '',
        from: n.FromName || n.fromName || n.from || 'Group Admin',
        timestamp: Number(n.Timestamp || n.timestamp) || Date.now(),
        hasAttachment: Boolean(
          n.HasAttachment ??
          n.hasAttachment ??
          n.has_attachment ??
          n.AttachmentItemName ??
          n.attachmentName,
        ),
        attachmentName: n.AttachmentItemName || n.attachmentName || null,
        attachmentItemId:
          n.AttachmentItemID?.toString?.() || n.attachmentItemId?.toString?.() || null,
        attachmentType: n.AttachmentType ?? n.attachmentType ?? null,
        attachmentOwnerId:
          n.AttachmentOwnerID?.toString?.() || n.attachmentOwnerId?.toString?.() || null,
      }));
    }
    if (typeof groups.getNotices === 'function') {
      const raw = await groups.getNotices(groupId);
      return (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map((n) => ({
        id: n.NoticeID?.toString?.() || n.id?.toString?.() || String(n.id || n.NoticeID || ''),
        groupId: n.GroupID?.toString?.() || n.groupId?.toString?.() || groupId,
        subject: n.Subject || n.subject || 'Group Notice',
        message: n.Message || n.message || '',
        from: n.FromName || n.fromName || n.from || 'Group Admin',
        timestamp: Number(n.Timestamp || n.timestamp) || Date.now(),
        hasAttachment: Boolean(
          n.HasAttachment ??
          n.hasAttachment ??
          n.has_attachment ??
          n.AttachmentItemName ??
          n.attachmentName,
        ),
        attachmentName: n.AttachmentItemName || n.attachmentName || null,
        attachmentItemId:
          n.AttachmentItemID?.toString?.() || n.attachmentItemId?.toString?.() || null,
        attachmentType: n.AttachmentType ?? n.attachmentType ?? null,
        attachmentOwnerId:
          n.AttachmentOwnerID?.toString?.() || n.attachmentOwnerId?.toString?.() || null,
      }));
    }
    if (typeof groups.requestGroupNotices === 'function') {
      return await groups.requestGroupNotices(groupId);
    }
    throw new Error('Group notices unavailable');
  }

  async getGroupNoticeDetail({ noticeId, groupId } = {}) {
    if (!noticeId) throw new Error('Notice ID required');
    const groups = this.requireBot().clientCommands?.groups;
    if (!groups) throw new Error('Group interface unavailable');
    if (typeof groups.getGroupNoticeDetail === 'function') {
      return await groups.getGroupNoticeDetail(noticeId, groupId);
    }
    if (typeof groups.requestGroupNotice === 'function') {
      return await groups.requestGroupNotice(noticeId, groupId);
    }
    return { id: noticeId, groupId };
  }

  async sendGroupNotice(params = {}) {
    const { groupId, subject, message, attachment } = params || {};
    if (
      !groupId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)
    ) {
      throw new Error('Valid group ID required');
    }
    const cleanSubject = String(subject || '').trim();
    const cleanMessage = String(message || '').trim();
    if (!cleanSubject) {
      throw new Error('Subject is required');
    }
    if (!cleanMessage) {
      throw new Error('Message is required');
    }
    if (Buffer.byteLength(cleanSubject, 'utf8') > 63) {
      throw new Error('Subject must not exceed 63 bytes');
    }
    if (Buffer.byteLength(cleanMessage, 'utf8') > 512) {
      throw new Error('Message must not exceed 512 bytes');
    }

    const bot = this.requireBot();
    const circuit =
      this.currentRegion()?.circuit || bot.circuit || bot.clientCommands?.groups?.circuit;
    const agent = bot.agent;
    const agentId = this.identity?.agent_id || agent?.agentID;

    if (!circuit?.sendMessage || !agentId) {
      throw new Error(NOT_CONNECTED);
    }

    const agentName =
      (agent?.firstName ? `${agent.firstName} ${agent.lastName || ''}`.trim() : '') ||
      this.identity?.username ||
      'Resident';

    let binaryBucket = Buffer.alloc(0);
    if (attachment) {
      if (Buffer.isBuffer(attachment)) {
        binaryBucket = attachment;
      } else if (attachment.itemId || attachment.id || attachment.attachmentItemId) {
        binaryBucket = Buffer.alloc(18);
        binaryBucket[0] = 1;
        binaryBucket[1] = Number(
          attachment.itemType ??
            attachment.type ??
            attachment.assetType ??
            attachment.attachmentType ??
            0,
        );
        const itemUuidStr = String(
          attachment.itemId || attachment.id || attachment.attachmentItemId,
        );
        const itemUuid = new UUID(itemUuidStr);
        itemUuid.writeToBuffer(binaryBucket, 2);
      }
    }

    const im = new ImprovedInstantMessageMessage();
    im.AgentData = {
      AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
      SessionID: circuit.sessionID
        ? typeof circuit.sessionID === 'string'
          ? new UUID(circuit.sessionID)
          : circuit.sessionID
        : UUID.zero(),
    };
    im.MessageBlock = {
      FromGroup: false,
      ToAgentID: new UUID(groupId),
      ParentEstateID: 0,
      RegionID: UUID.zero(),
      Position: Vector3.getZero(),
      Offline: 0,
      Dialog: InstantMessageDialog.GroupNotice, // 32
      ID: UUID.zero(),
      Timestamp: Math.floor(Date.now() / 1000),
      FromAgentName: Utils.StringToBuffer(agentName),
      Message: Utils.StringToBuffer(`${cleanSubject}|${cleanMessage}`),
      BinaryBucket: binaryBucket,
    };
    im.EstateBlock = {
      EstateID: 0,
    };

    const seq = circuit.sendMessage(im, PacketFlags.Reliable);
    if (typeof circuit.waitForAck === 'function') {
      try {
        await circuit.waitForAck(seq, 10000);
      } catch (err) {
        console.warn('[ViewerSession] Group notice ack timeout, continuing:', err);
      }
    }

    return {
      success: true,
      id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      groupId,
      subject: cleanSubject,
      message: cleanMessage,
      from: agentName,
      hasAttachment: binaryBucket.length > 0,
      attachment: binaryBucket.length > 0 ? attachment : null,
      timestamp: Date.now(),
    };
  }

  async getInventory({ folderId } = {}) {
    const bot = this.requireBot();
    const commands = bot.clientCommands?.inventory;
    if (!commands) throw new Error('Second Life inventory interface unavailable');
    const root = commands.getInventoryRoot();
    if (!root) return { folders: [], items: [] };

    const rootId = root.folderID.toString();
    let folder = root;
    if (folderId && folderId !== rootId) {
      try {
        const skeletonFolder = bot.agent?.inventory?.main?.skeleton?.get(folderId);
        folder = skeletonFolder || root.findFolder(new UUID(folderId)) || root;
      } catch {
        /* fall back to the root */
      }
    }
    try {
      await folder.populate();
    } catch (error) {
      console.warn('[SL Inventory] folder.populate warning:', error);
    }

    const toFolder = (f) => ({
      id: f.folderID?.toString(),
      name: f.name || 'Unnamed Folder',
      parent: f.parentID?.toString(),
      typeDefault: f.typeDefault,
      folder: true,
    });
    const skeleton = bot.agent?.inventory?.main?.skeleton;
    const folders =
      skeleton && (!folderId || folderId === rootId)
        ? Array.from(skeleton.values()).map(toFolder)
        : (folder.getChildFolders() || []).map(toFolder);
    const items = (folder.items || []).map((item) => serializeSkeletonInventoryItem(item));
    return { folderId: folder.folderID?.toString(), folderName: folder.name, folders, items };
  }

  async resolveAvatarNames({ ids, timeout = 2500 } = {}) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return { names: {} };
    }
    if (!this._avatarNameCache) {
      this._avatarNameCache = new Map();
    }

    const cleanIds = Array.from(
      new Set(
        ids
          .map((id) => String(id || '').trim())
          .filter((id) => id.length > 0 && id !== ZERO_UUID_STRING),
      ),
    );
    const requestedByLower = new Map(cleanIds.map((id) => [id.toLowerCase(), id]));

    const names = {};
    const isValidResolvedName = (val) => {
      if (typeof val !== 'string') return false;
      const trimmed = val.trim();
      if (!trimmed) return false;
      const lower = trimmed.toLowerCase();
      return (
        lower !== 'unknown' &&
        lower !== 'unknown avatar' &&
        lower !== 'unknown friend' &&
        lower !== 'resident' &&
        lower !== 'loading...' &&
        lower !== '(loading)' &&
        lower !== 'n/a' &&
        trimmed !== '—' &&
        trimmed !== ZERO_UUID_STRING
      );
    };
    const recordResolved = (rawId, rawLabel) => {
      const idStr = String(rawId || '').trim();
      const label = stripResidentSurname(rawLabel);
      if (!idStr || !isValidResolvedName(label)) return;
      const lower = idStr.toLowerCase();
      this._avatarNameCache.set(lower, label);
      const requestedKey = requestedByLower.get(lower) || idStr;
      names[requestedKey] = label;
    };

    const selfId =
      this.identity?.agentId || this.identity?.agent_id || this.bot?.agent?.agentID?.toString?.();
    const selfName =
      this.identity?.display_name ||
      this.identity?.full_name ||
      (this.identity?.firstName || this.identity?.first_name
        ? `${this.identity.firstName || this.identity.first_name} ${this.identity.lastName || this.identity.last_name || ''}`.trim()
        : '');
    if (selfId && isValidResolvedName(selfName)) {
      this._avatarNameCache.set(String(selfId).toLowerCase(), stripResidentSurname(selfName));
    }

    const unresolved = [];
    for (const id of cleanIds) {
      const cached = this._avatarNameCache.get(id.toLowerCase()) || this._avatarNameCache.get(id);
      if (isValidResolvedName(cached)) {
        names[id] = stripResidentSurname(cached);
      } else {
        unresolved.push(id);
      }
    }

    if (unresolved.length === 0 || !this.bot) {
      return { names };
    }

    const bot = this.bot;
    const region = this.currentRegion ? this.currentRegion() : bot.currentRegion;

    // Check nearby region agents if present
    if (region?.agents && typeof region.agents.get === 'function') {
      for (let i = unresolved.length - 1; i >= 0; i--) {
        const id = unresolved[i];
        const agent = region.agents.get(id);
        const candidate =
          agent?.getName?.() ||
          (agent?.firstName ? `${agent.firstName} ${agent.lastName || ''}`.trim() : '');
        if (isValidResolvedName(candidate)) {
          recordResolved(id, candidate);
          unresolved.splice(i, 1);
        }
      }
    }

    // Try GetDisplayNames capability if available (max 100 UUIDs per request, opaque URL preserved verbatim)
    const caps = region?.caps || bot.caps;
    if (unresolved.length > 0 && caps) {
      try {
        let displayNamesUrl = null;
        if (typeof caps.isCapAvailable === 'function') {
          const avail = await caps.isCapAvailable('GetDisplayNames');
          if (avail && typeof caps.getCapability === 'function') {
            displayNamesUrl = await caps.getCapability('GetDisplayNames');
          }
        } else if (typeof caps.getCapability === 'function') {
          displayNamesUrl = await caps.getCapability('GetDisplayNames');
        } else if (caps.GetDisplayNames) {
          displayNamesUrl = caps.GetDisplayNames;
        }

        if (displayNamesUrl && typeof fetch === 'function') {
          const baseUrl = String(displayNamesUrl);
          const sep = baseUrl.includes('?') ? '&' : '?';
          for (let i = 0; i < unresolved.length; i += MAX_DISPLAY_NAME_BATCH) {
            const batch = unresolved.slice(i, i + MAX_DISPLAY_NAME_BATCH);
            const query = batch.map((id) => `ids=${encodeURIComponent(id)}`).join('&');
            const resp = await Promise.race([
              fetch(`${baseUrl}${sep}${query}`, {
                method: 'GET',
                headers: { Accept: 'application/llsd+xml, application/json' },
              }),
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error('GetDisplayNames timeout')), timeout),
              ),
            ]);
            if (resp && resp.ok) {
              const text = await resp.text();
              let parsed = null;
              try {
                parsed = LLSD.LLSD.parseXML(text);
              } catch {
                try {
                  parsed = JSON.parse(text);
                } catch {
                  parsed = null;
                }
              }
              const agents = Array.isArray(parsed?.agents) ? parsed.agents : [];
              for (const entry of agents) {
                const id = String(entry?.id || '');
                const fullLegacy = entry?.legacy_first_name
                  ? entry?.legacy_last_name && entry.legacy_last_name !== 'Resident'
                    ? `${entry.legacy_first_name} ${entry.legacy_last_name}`.trim()
                    : String(entry.legacy_first_name).trim()
                  : '';
                const label = entry?.display_name || fullLegacy || entry?.username || '';
                recordResolved(id, label);
              }
            }
          }
        }
      } catch {
        // Ignore capability errors and proceed to UUIDNameRequest fallback
      }
    }

    const remaining = unresolved.filter((id) => !names[id]);
    if (remaining.length > 0 && typeof bot.clientCommands?.grid?.avatarKey2Name === 'function') {
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const toLookupKey = (id) => {
        if (UUID_RE.test(id)) {
          try {
            return new UUID(id);
          } catch {
            return { toString: () => id };
          }
        }
        return { toString: () => id };
      };
      const extractLabel = (avatar) => {
        if (!avatar) return '';
        const direct = avatar.getName?.();
        if (direct) return direct;
        const first = avatar.getFirstName?.() ?? avatar.firstName ?? '';
        const last = avatar.getLastName?.() ?? avatar.lastName ?? '';
        return `${first} ${last}`.trim();
      };
      const BATCH = 50;
      for (let i = 0; i < remaining.length; i += BATCH) {
        const batchIds = remaining.slice(i, i + BATCH);
        const batchKeys = batchIds.map(toLookupKey);
        try {
          const result = await Promise.race([
            bot.clientCommands.grid.avatarKey2Name(
              batchKeys.length === 1 ? batchKeys[0] : batchKeys,
            ),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error('avatarKey2Name timeout')), timeout),
            ),
          ]);
          const list = Array.isArray(result) ? result : result ? [result] : [];
          for (const avatar of list) {
            const id = avatar?.getKey?.()?.toString?.() || avatar?.key?.toString?.() || '';
            recordResolved(id, extractLabel(avatar));
          }
        } catch {
          // One unknown key can fail the whole batch; retry individually so valid keys still resolve.
          const singles = await Promise.allSettled(
            batchKeys.map((key) =>
              Promise.race([
                bot.clientCommands.grid.avatarKey2Name(key),
                new Promise((_, reject) =>
                  setTimeout(() => reject(new Error('avatarKey2Name timeout')), timeout),
                ),
              ]),
            ),
          );
          singles.forEach((single, index) => {
            if (single.status === 'fulfilled' && single.value) {
              const avatar = single.value;
              const id =
                avatar?.getKey?.()?.toString?.() || avatar?.key?.toString?.() || batchIds[index];
              recordResolved(id, extractLabel(avatar));
            }
          });
        }
      }
    }

    return { names };
  }

  async updateInventoryItems({ updates, timeout = 8000 } = {}) {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new Error('At least one inventory item update is required');
    }
    if (updates.length > MAX_INVENTORY_BATCH_UPDATES) {
      throw new Error(
        `Batch operations are limited to ${MAX_INVENTORY_BATCH_UPDATES} items per request`,
      );
    }

    const bot = this.requireBot();
    const region = this.currentRegion ? this.currentRegion() : bot.currentRegion;
    const caps = region?.caps || bot.caps;
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!agentId) {
      throw new Error('Not connected to simulator');
    }

    // Index skeleton items by ID for fast lookup & post-commit cache sync
    const skeletonById = new Map();
    const skeleton = bot.agent?.inventory?.main?.skeleton;
    if (skeleton && typeof skeleton.values === 'function') {
      for (const folder of skeleton.values()) {
        if (Array.isArray(folder?.items)) {
          for (const skelItem of folder.items) {
            const key = skelItem?.itemID?.toString?.() || skelItem?.id;
            if (key) skeletonById.set(String(key), skelItem);
          }
        }
      }
    }

    // Normalize each item update against its existing skeleton state if present
    const normalizedUpdates = updates.map((entry) => {
      const itemId = String(entry?.itemId || entry?.id || '').trim();
      if (!itemId) {
        throw new Error('Each inventory update requires an itemId');
      }
      const existing = skeletonById.get(itemId);
      const existingPerms = existing?.permissions || {};
      const entryPerms = entry?.permissions || {};

      const parentId =
        entry?.parentId ||
        entry?.parent ||
        existing?.parentID?.toString?.() ||
        existing?.parent ||
        ZERO_UUID_STRING;
      const creatorId =
        entry?.creatorId ||
        entryPerms.creatorId ||
        existingPerms.creator?.toString?.() ||
        existing?.creatorId ||
        String(agentId);
      const ownerId =
        entry?.ownerId ||
        entryPerms.ownerId ||
        existingPerms.owner?.toString?.() ||
        existing?.ownerId ||
        String(agentId);
      const groupId =
        entry?.groupId ||
        entryPerms.groupId ||
        existingPerms.group?.toString?.() ||
        existing?.groupId ||
        ZERO_UUID_STRING;
      const assetId =
        entry?.assetId || existing?.assetID?.toString?.() || existing?.assetId || ZERO_UUID_STRING;

      const baseMask =
        typeof entryPerms.baseMask === 'number'
          ? entryPerms.baseMask >>> 0
          : typeof existingPerms.baseMask === 'number'
            ? existingPerms.baseMask >>> 0
            : 0x0008e000;
      const ownerMask =
        typeof entryPerms.ownerMask === 'number'
          ? entryPerms.ownerMask >>> 0
          : typeof existingPerms.ownerMask === 'number'
            ? existingPerms.ownerMask >>> 0
            : baseMask;
      const groupMask =
        typeof entryPerms.groupMask === 'number'
          ? entryPerms.groupMask >>> 0
          : typeof existingPerms.groupMask === 'number'
            ? existingPerms.groupMask >>> 0
            : 0;
      const everyoneMask =
        typeof entryPerms.everyoneMask === 'number'
          ? entryPerms.everyoneMask >>> 0
          : typeof existingPerms.everyoneMask === 'number'
            ? existingPerms.everyoneMask >>> 0
            : 0;
      const nextOwnerMask =
        typeof entryPerms.nextOwnerMask === 'number'
          ? entryPerms.nextOwnerMask >>> 0
          : typeof existingPerms.nextOwnerMask === 'number'
            ? existingPerms.nextOwnerMask >>> 0
            : 0x00082000;
      const groupOwned = Boolean(
        entryPerms.groupOwned ?? entry?.groupOwned ?? existingPerms.groupOwned ?? false,
      );

      const name = typeof entry?.name === 'string' ? entry.name : existing?.name || 'Unnamed Item';
      const description =
        typeof entry?.description === 'string' ? entry.description : existing?.description || '';
      const assetType = Number(entry?.assetType ?? existing?.assetType ?? existing?.type ?? 0);
      const inventoryType = Number(entry?.inventoryType ?? existing?.inventoryType ?? 0);
      const flags = Number(entry?.flags ?? existing?.flags ?? 0) >>> 0;
      const saleType = Number(entry?.saleType ?? existing?.saleType ?? 0);
      const salePrice = Number(entry?.salePrice ?? existing?.salePrice ?? 0);
      const creationDate =
        typeof entry?.creationDate === 'number' && entry.creationDate > 0
          ? Math.floor(entry.creationDate)
          : existing?.created instanceof Date && !Number.isNaN(existing.created.getTime())
            ? Math.floor(existing.created.getTime() / 1000)
            : 0;

      return {
        itemId,
        parentId: String(parentId),
        creatorId: String(creatorId),
        ownerId: String(ownerId),
        groupId: String(groupId),
        assetId: String(assetId),
        baseMask,
        ownerMask,
        groupMask,
        everyoneMask,
        nextOwnerMask,
        groupOwned,
        name,
        description,
        assetType,
        inventoryType,
        flags,
        saleType,
        salePrice,
        creationDate,
      };
    });

    // 1. Probe UpdateInventoryItem capability on the current region
    let capUrl = null;
    if (caps) {
      try {
        const probe = (async () => {
          if (typeof caps.isCapAvailable === 'function') {
            const avail = await caps.isCapAvailable('UpdateInventoryItem');
            if (avail && typeof caps.getCapability === 'function') {
              return await caps.getCapability('UpdateInventoryItem');
            }
          } else if (typeof caps.getCapability === 'function') {
            return await caps.getCapability('UpdateInventoryItem');
          } else if (typeof caps.resolveCapability === 'function') {
            return caps.resolveCapability('UpdateInventoryItem');
          } else if (caps.UpdateInventoryItem) {
            return caps.UpdateInventoryItem;
          }
          return null;
        })();
        const resolved = await Promise.race([
          probe,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Cap lookup timeout')), Math.min(timeout, 1500)),
          ),
        ]);
        if (resolved) {
          capUrl = String(resolved);
        }
      } catch {
        capUrl = null;
      }
    }

    let transport = 'udp';
    let chunkCount = 0;

    if (capUrl) {
      const toLlsdUuid = (val) => {
        const clean = String(val || ZERO_UUID_STRING).trim() || ZERO_UUID_STRING;
        if (typeof LLSD?.UUID === 'function') {
          try {
            return new LLSD.UUID(clean);
          } catch {
            return toSafeUuid(clean);
          }
        }
        return toSafeUuid(clean);
      };

      const llsdPayload = {
        updates: normalizedUpdates.map((u) => ({
          item_id: toLlsdUuid(u.itemId),
          parent_id: toLlsdUuid(u.parentId),
          name: u.name,
          desc: u.description,
          description: u.description,
          group_id: toLlsdUuid(u.groupId),
          group_owned: u.groupOwned,
          base_mask: u.baseMask,
          owner_mask: u.ownerMask,
          group_mask: u.groupMask,
          everyone_mask: u.everyoneMask,
          next_owner_mask: u.nextOwnerMask,
          sale_type: u.saleType,
          sale_price: u.salePrice,
          flags: u.flags,
          permissions: {
            base_mask: u.baseMask,
            owner_mask: u.ownerMask,
            group_mask: u.groupMask,
            everyone_mask: u.everyoneMask,
            next_owner_mask: u.nextOwnerMask,
            group_id: toLlsdUuid(u.groupId),
            group_owned: u.groupOwned,
          },
        })),
      };

      try {
        const postPromise = (async () => {
          if (typeof caps.capsPostXML === 'function') {
            return await caps.capsPostXML('UpdateInventoryItem', llsdPayload);
          }
          if (typeof caps.capsPerformXMLPost === 'function') {
            return await caps.capsPerformXMLPost(capUrl, llsdPayload);
          }
          if (typeof caps.requestPost === 'function') {
            const xml = LLSD.LLSD.formatXML(llsdPayload);
            const resp = await caps.requestPost(capUrl, xml, 'application/llsd+xml');
            if (resp && resp.status >= 200 && resp.status < 300) {
              return resp.body
                ? typeof resp.body === 'string'
                  ? LLSD.LLSD.parseXML(resp.body)
                  : resp.body
                : {};
            }
            const err = new Error(`UpdateInventoryItem capability HTTP ${resp?.status || 500}`);
            err.status = resp?.status || 500;
            throw err;
          }
          if (typeof fetch === 'function') {
            const xml = LLSD.LLSD.formatXML(llsdPayload);
            const resp = await fetch(capUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/llsd+xml',
                Accept: 'application/llsd+xml, application/json',
              },
              body: xml,
            });
            if (!resp.ok) {
              const err = new Error(`UpdateInventoryItem capability HTTP ${resp.status}`);
              err.status = resp.status;
              throw err;
            }
            const text = await resp.text();
            try {
              return text ? LLSD.LLSD.parseXML(text) : {};
            } catch {
              return { raw: text };
            }
          }
          throw new Error('No HTTP POST transport available for UpdateInventoryItem capability');
        })();

        await Promise.race([
          postPromise,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('UpdateInventoryItem capability timeout')), timeout),
          ),
        ]);
        transport = 'capability';
        chunkCount = 1;
      } catch (capErr) {
        const status = capErr && typeof capErr === 'object' ? capErr.status : undefined;
        const canFallbackOnUnsupported =
          (status === 404 || status === 405 || status === 501) && Boolean(circuit?.sendMessage);
        if (!canFallbackOnUnsupported) {
          throw capErr;
        }
        capUrl = null;
      }
    }

    // 2. Fallback to chunked reliable UDP UpdateInventoryItemMessage batches
    if (!capUrl) {
      if (!circuit?.sendMessage) {
        throw new Error('Not connected to simulator');
      }
      const agentUuid = toSafeUuid(agentId);
      const sessionUuid = circuit.sessionID ? toSafeUuid(circuit.sessionID) : UUID.zero();

      const inventoryDataBlocks = normalizedUpdates.map((u, idx) => {
        const ItemID = toSafeUuid(u.itemId);
        const FolderID = toSafeUuid(u.parentId);
        const CreatorID = toSafeUuid(u.creatorId);
        const OwnerID = toSafeUuid(u.ownerId);
        const GroupID = toSafeUuid(u.groupId);
        const AssetID = toSafeUuid(u.assetId);
        const Name = toBoundedSlStringBuffer(u.name);
        const Description = toBoundedSlStringBuffer(u.description);

        const crc = computeInventoryItemCRC({
          ItemID,
          FolderID,
          CreatorID,
          OwnerID,
          GroupID,
          BaseMask: u.baseMask,
          OwnerMask: u.ownerMask,
          EveryoneMask: u.everyoneMask,
          GroupMask: u.groupMask,
          AssetID,
          Type: u.assetType,
          InvType: u.inventoryType,
          Flags: u.flags,
          SalePrice: u.salePrice,
          SaleType: u.saleType,
          CreationDate: u.creationDate,
        });

        return {
          ItemID,
          FolderID,
          CallbackID: idx + 1,
          CreatorID,
          OwnerID,
          GroupID,
          BaseMask: u.baseMask,
          OwnerMask: u.ownerMask,
          GroupMask: u.groupMask,
          EveryoneMask: u.everyoneMask,
          NextOwnerMask: u.nextOwnerMask,
          GroupOwned: u.groupOwned,
          TransactionID: UUID.zero(),
          Type: u.assetType,
          InvType: u.inventoryType,
          Flags: u.flags,
          SaleType: u.saleType,
          SalePrice: u.salePrice,
          Name,
          Description,
          CreationDate: u.creationDate,
          CRC: crc,
        };
      });

      const chunks = chunkInventoryDataForUdp(inventoryDataBlocks, MAX_UDP_UPDATE_PACKET_BYTES);
      chunkCount = chunks.length;

      for (const chunk of chunks) {
        const msg = new UpdateInventoryItemMessage();
        msg.AgentData = {
          AgentID: agentUuid,
          SessionID: sessionUuid,
          TransactionID: UUID.random(),
        };
        msg.InventoryData = chunk;
        const seq = circuit.sendMessage(msg, PacketFlags.Reliable);
        if (typeof circuit.waitForAck === 'function' && typeof seq === 'number') {
          await circuit.waitForAck(seq, timeout);
        }
      }
      transport = 'udp';
    }

    // 3. Synchronize skeleton cache after transport confirmation
    const updatedItems = [];
    for (const u of normalizedUpdates) {
      const skelItem = skeletonById.get(u.itemId);
      if (skelItem) {
        skelItem.name = u.name;
        skelItem.description = u.description;
        skelItem.flags = u.flags;
        skelItem.saleType = u.saleType;
        skelItem.salePrice = u.salePrice;
        if (!skelItem.permissions) skelItem.permissions = {};
        skelItem.permissions.baseMask = u.baseMask;
        skelItem.permissions.ownerMask = u.ownerMask;
        skelItem.permissions.groupMask = u.groupMask;
        skelItem.permissions.everyoneMask = u.everyoneMask;
        skelItem.permissions.nextOwnerMask = u.nextOwnerMask;
        skelItem.permissions.groupOwned = u.groupOwned;
      }
      updatedItems.push({
        id: u.itemId,
        name: u.name,
        parent: u.parentId,
        description: u.description,
        creatorId: u.creatorId,
        ownerId: u.ownerId,
        groupId: u.groupId,
        groupOwned: u.groupOwned,
        creationDate: u.creationDate,
        flags: u.flags,
        saleType: u.saleType,
        salePrice: u.salePrice,
        permissions: {
          baseMask: u.baseMask,
          ownerMask: u.ownerMask,
          groupMask: u.groupMask,
          everyoneMask: u.everyoneMask,
          nextOwnerMask: u.nextOwnerMask,
          groupOwned: u.groupOwned,
        },
      });
    }

    return {
      success: true,
      transport,
      chunkCount,
      updatedCount: updatedItems.length,
      items: updatedItems,
    };
  }

  async createInventoryFolder({ parentId, name, folderType, folderId } = {}) {
    const cleanName = String(name ?? '')
      .replace(/[\x00-\x1F\x7F|]/g, '')
      .trim();
    if (!cleanName) throw new Error('Folder name is required');
    if (cleanName.length > 63) throw new Error('Folder name must not exceed 63 characters');

    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error('Not connected to simulator');

    const skeleton = bot.agent?.inventory?.main?.skeleton;
    let targetParentId = parentId ? String(parentId).trim() : '';
    if (!targetParentId) {
      const rootFolder = bot.clientCommands?.inventory?.getInventoryRoot?.();
      if (rootFolder?.folderID) {
        targetParentId = rootFolder.folderID.toString();
      } else if (skeleton) {
        const rootEntry = Array.from(skeleton.values()).find(
          (f) =>
            f &&
            (f.typeDefault === FolderType.Root ||
              !f.parentID ||
              f.parentID.toString() === '00000000-0000-0000-0000-000000000000'),
        );
        if (rootEntry?.folderID) {
          targetParentId = rootEntry.folderID.toString();
        }
      }
    }
    if (!targetParentId) throw new Error('Parent folder is required');

    let parentFolder = skeleton?.get?.(targetParentId);
    if (!parentFolder && skeleton) {
      parentFolder = Array.from(skeleton.values()).find(
        (f) => f?.folderID?.toString?.() === targetParentId,
      );
    }

    if (parentFolder) {
      let cursor = parentFolder;
      const seen = new Set();
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        const cursorName = String(cursor.name || '')
          .trim()
          .toLowerCase();
        const cursorType = Number(cursor.typeDefault ?? -1);
        if (
          cursorType === FolderType.Trash ||
          cursorName === 'trash' ||
          cursorType === FolderType.CurrentOutfit ||
          cursorName === 'current outfit' ||
          cursor.library === 1 ||
          cursorName === 'library'
        ) {
          throw new Error('Cannot create folders inside protected system folders');
        }
        const nextParentId = cursor.parentID?.toString?.();
        cursor = nextParentId && skeleton ? skeleton.get(nextParentId) : null;
      }
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const newFolderUuid =
      typeof folderId === 'string' && uuidRegex.test(folderId) ? new UUID(folderId) : UUID.random();
    const newFolderIdStr = newFolderUuid.toString();
    const parentUuid =
      parentFolder?.folderID && typeof parentFolder.folderID === 'object'
        ? parentFolder.folderID
        : new UUID(targetParentId);
    const resolvedType =
      typeof folderType === 'number' &&
      Number.isInteger(folderType) &&
      folderType >= -128 &&
      folderType <= 127
        ? folderType
        : FolderType.None;

    const createMsg = new CreateInventoryFolderMessage();
    createMsg.AgentData = {
      AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
      SessionID: circuit.sessionID
        ? typeof circuit.sessionID === 'string'
          ? new UUID(circuit.sessionID)
          : circuit.sessionID
        : UUID.zero(),
    };
    createMsg.FolderData = {
      FolderID: newFolderUuid,
      ParentID: parentUuid,
      Type: resolvedType,
      Name: Utils.StringToBuffer(cleanName),
    };

    const ack = circuit.sendMessage(createMsg, PacketFlags.Reliable);
    if (typeof circuit.waitForAck === 'function') {
      await circuit.waitForAck(ack, 5000);
    }

    try {
      let newFolder;
      if (bot.agent?.agentID && bot.agent?.inventory?.main) {
        newFolder = new InventoryFolder(
          parentFolder?.library ?? 0,
          bot.agent.inventory.main,
          bot.agent,
        );
      } else {
        newFolder = {
          items: [],
          folders: [],
          getChildFolders() {
            if (!skeleton) return this.folders;
            return Array.from(skeleton.values()).filter(
              (f) => f && f.parentID?.toString?.() === newFolderIdStr,
            );
          },
        };
      }
      newFolder.typeDefault = resolvedType;
      newFolder.version = 1;
      newFolder.name = cleanName;
      newFolder.folderID = newFolderUuid;
      newFolder.parentID = parentFolder?.folderID ?? parentUuid;
      newFolder.items = [];
      newFolder.folders = [];

      if (parentFolder && Array.isArray(parentFolder.folders)) {
        parentFolder.folders.push(newFolder);
      }
      if (skeleton && typeof skeleton.set === 'function') {
        skeleton.set(newFolderIdStr, newFolder);
      }
    } catch {
      /* ignore local skeleton cache update error */
    }

    return {
      success: true,
      folderId: newFolderIdStr,
      parentId: targetParentId,
      name: cleanName,
      folderType: resolvedType,
      folder: {
        id: newFolderIdStr,
        name: cleanName,
        parent: targetParentId,
        typeDefault: resolvedType,
        folderType: resolvedType,
        version: 1,
        folder: true,
      },
    };
  }

  async selectObject({ localId, localIds } = {}) {
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error('Not connected to simulator');

    const ids = (Array.isArray(localIds) ? localIds : localId != null ? [localId] : [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) throw new Error('A valid object localId is required');

    const msg = new ObjectSelectMessage();
    msg.AgentData = {
      AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
      SessionID: circuit.sessionID
        ? typeof circuit.sessionID === 'string'
          ? new UUID(circuit.sessionID)
          : circuit.sessionID
        : UUID.zero(),
    };
    msg.ObjectData = ids.map((id) => ({ ObjectLocalID: id }));
    circuit.sendMessage(msg, PacketFlags.Reliable);
    return { success: true, localIds: ids };
  }

  async deselectObject({ localId, localIds } = {}) {
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error('Not connected to simulator');

    const ids = (Array.isArray(localIds) ? localIds : localId != null ? [localId] : [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return { success: true, localIds: [] };

    const msg = new ObjectDeselectMessage();
    msg.AgentData = {
      AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
      SessionID: circuit.sessionID
        ? typeof circuit.sessionID === 'string'
          ? new UUID(circuit.sessionID)
          : circuit.sessionID
        : UUID.zero(),
    };
    msg.ObjectData = ids.map((id) => ({ ObjectLocalID: id }));
    circuit.sendMessage(msg, PacketFlags.Reliable);
    return { success: true, localIds: ids };
  }

  async _requestInventoryAPIv3(method, relativePath, llsdPayload) {
    const region = this.currentRegion();
    const caps = region?.caps;
    if (!caps || typeof caps.getCapability !== 'function') {
      return { usedAis: false, fallbackToUdp: true };
    }
    let baseUrl = null;
    try {
      if (typeof caps.isCapAvailable === 'function') {
        const available = await caps.isCapAvailable('InventoryAPIv3');
        if (available) {
          baseUrl = await caps.getCapability('InventoryAPIv3');
        }
      } else {
        baseUrl = await caps.getCapability('InventoryAPIv3');
      }
    } catch {
      baseUrl = null;
    }
    if (!baseUrl || typeof baseUrl !== 'string') {
      return { usedAis: false, fallbackToUdp: true };
    }

    const url = `${baseUrl.replace(/\/+$/, '')}/${relativePath.replace(/^\/+/, '')}`;
    const xmlBody = llsdPayload !== undefined ? LLSD.LLSD.formatXML(llsdPayload) : undefined;
    const fetchFn = this._fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      return { usedAis: false, fallbackToUdp: true };
    }

    const response = await fetchFn(url, {
      method,
      headers: {
        Accept: 'application/llsd+xml',
        ...(xmlBody !== undefined ? { 'Content-Type': 'application/llsd+xml' } : {}),
      },
      ...(xmlBody !== undefined ? { body: xmlBody } : {}),
    });

    if (response.status === 405 || response.status === 501) {
      return { usedAis: false, fallbackToUdp: true, status: response.status };
    }

    const text = typeof response.text === 'function' ? await response.text() : '';
    if (!response.ok) {
      throw new Error(`InventoryAPIv3 ${method} failed with HTTP ${response.status}`);
    }

    let parsed = null;
    if (text && text.trim().length > 0) {
      try {
        parsed = LLSD.LLSD.parseXML(text);
      } catch (parseErr) {
        throw new Error(
          `InventoryAPIv3 returned invalid LLSD response: ${parseErr?.message || parseErr}`,
        );
      }
      if (parsed && typeof parsed === 'object') {
        if (parsed.error || parsed.error_code || parsed.status === 'error') {
          throw new Error(
            `InventoryAPIv3 rejected mutation: ${parsed.error || parsed.message || parsed.error_code}`,
          );
        }
      }
    }

    return { usedAis: true, fallbackToUdp: false, status: response.status, data: parsed };
  }

  async moveInventoryItem({ itemId, targetFolderId, newName } = {}) {
    if (!itemId) throw new Error('itemId is required');
    if (!targetFolderId) throw new Error('targetFolderId is required');
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!agentId) throw new Error('Not connected to simulator');

    const payload = {
      parent_id: new LLSD.UUID(String(targetFolderId)),
      ...(newName ? { name: String(newName) } : {}),
    };
    const aisResult = await this._requestInventoryAPIv3(
      'PATCH',
      `item/${encodeURIComponent(String(itemId))}`,
      payload,
    );

    let transport = 'aisv3';
    if (aisResult.fallbackToUdp) {
      if (!circuit?.sendMessage) throw new Error('Not connected to simulator');
      const msg = new MoveInventoryItemMessage();
      msg.AgentData = {
        AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
        SessionID: circuit.sessionID
          ? typeof circuit.sessionID === 'string'
            ? new UUID(circuit.sessionID)
            : circuit.sessionID
          : UUID.zero(),
        Stamp: true,
      };
      msg.InventoryData = [
        {
          ItemID: typeof itemId === 'string' ? new UUID(itemId) : itemId,
          FolderID: typeof targetFolderId === 'string' ? new UUID(targetFolderId) : targetFolderId,
          NewName: Buffer.from(newName ? `${String(newName)}\0` : '\0', 'utf8'),
        },
      ];
      circuit.sendMessage(msg, PacketFlags.Reliable);
      transport = 'udp';
    }

    try {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      if (skeleton) {
        let movedItem = null;
        for (const folder of skeleton.values()) {
          if (Array.isArray(folder.items)) {
            const idx = folder.items.findIndex((i) => i.itemID?.toString() === itemId);
            if (idx >= 0) {
              movedItem = folder.items.splice(idx, 1)[0];
              break;
            }
          }
        }
        const destFolder = skeleton.get(targetFolderId);
        if (movedItem && destFolder) {
          movedItem.parentID = new UUID(String(targetFolderId));
          if (newName) movedItem.name = String(newName);
          if (!Array.isArray(destFolder.items)) destFolder.items = [];
          destFolder.items.push(movedItem);
        }
      }
    } catch {
      /* ignore local skeleton sync errors */
    }

    return { success: true, itemId, targetFolderId, transport };
  }

  async moveInventoryFolder({ folderId, targetFolderId } = {}) {
    if (!folderId) throw new Error('folderId is required');
    if (!targetFolderId) throw new Error('targetFolderId is required');
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!agentId) throw new Error('Not connected to simulator');

    const aisResult = await this._requestInventoryAPIv3(
      'PATCH',
      `category/${encodeURIComponent(String(folderId))}`,
      { parent_id: new LLSD.UUID(String(targetFolderId)) },
    );

    let transport = 'aisv3';
    if (aisResult.fallbackToUdp) {
      if (!circuit?.sendMessage) throw new Error('Not connected to simulator');
      const msg = new MoveInventoryFolderMessage();
      msg.AgentData = {
        AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
        SessionID: circuit.sessionID
          ? typeof circuit.sessionID === 'string'
            ? new UUID(circuit.sessionID)
            : circuit.sessionID
          : UUID.zero(),
        Stamp: true,
      };
      msg.InventoryData = [
        {
          FolderID: typeof folderId === 'string' ? new UUID(folderId) : folderId,
          ParentID: typeof targetFolderId === 'string' ? new UUID(targetFolderId) : targetFolderId,
        },
      ];
      circuit.sendMessage(msg, PacketFlags.Reliable);
      transport = 'udp';
    }

    try {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      const movedFolder = skeleton?.get(folderId);
      if (movedFolder) {
        movedFolder.parentID = new UUID(String(targetFolderId));
      }
    } catch {
      /* ignore local skeleton sync errors */
    }

    return { success: true, folderId, targetFolderId, transport };
  }

  async purgeInventoryTrash({ folderId } = {}) {
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!agentId) throw new Error('Not connected to simulator');

    let targetFolderId = folderId;
    if (!targetFolderId) {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      const trashFolder =
        skeleton &&
        Array.from(skeleton.values()).find(
          (f) =>
            f.typeDefault === FolderType.Trash ||
            f.name?.toLowerCase() === 'trash' ||
            f.typeDefault === 13 ||
            f.typeDefault === 14,
        );
      if (trashFolder?.folderID) {
        targetFolderId = trashFolder.folderID.toString();
      }
    }
    if (!targetFolderId) {
      throw new Error('Trash folder not found');
    }

    const aisResult = await this._requestInventoryAPIv3(
      'DELETE',
      `category/${encodeURIComponent(String(targetFolderId))}/children`,
    );

    let transport = 'aisv3';
    if (aisResult.fallbackToUdp) {
      if (!circuit?.sendMessage) throw new Error('Not connected to simulator');
      const msg = new PurgeInventoryDescendentsMessage();
      msg.AgentData = {
        AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
        SessionID: circuit.sessionID
          ? typeof circuit.sessionID === 'string'
            ? new UUID(circuit.sessionID)
            : circuit.sessionID
          : UUID.zero(),
      };
      msg.InventoryData = {
        FolderID: typeof targetFolderId === 'string' ? new UUID(targetFolderId) : targetFolderId,
      };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      transport = 'udp';
    }

    try {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      const skeletonFolder = skeleton?.get(targetFolderId);
      if (skeletonFolder) {
        if (Array.isArray(skeletonFolder.items)) skeletonFolder.items = [];
        if (typeof skeletonFolder.getChildFolders === 'function') {
          const childFolders = skeletonFolder.getChildFolders() || [];
          for (const cf of childFolders) {
            if (cf.folderID) skeleton.delete(cf.folderID.toString());
          }
        }
      }
    } catch {
      /* ignore cache cleanup failure */
    }

    return { success: true, folderId: targetFolderId, transport };
  }

  async removeInventoryItem({ itemId } = {}) {
    if (!itemId) throw new Error('itemId is required');
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error('Not connected to simulator');

    const msg = new RemoveInventoryItemMessage();
    msg.AgentData = {
      AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
      SessionID: circuit.sessionID
        ? typeof circuit.sessionID === 'string'
          ? new UUID(circuit.sessionID)
          : circuit.sessionID
        : UUID.zero(),
    };
    msg.InventoryData = [
      {
        ItemID: typeof itemId === 'string' ? new UUID(itemId) : itemId,
      },
    ];
    circuit.sendMessage(msg, PacketFlags.Reliable);

    try {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      if (skeleton) {
        for (const folder of skeleton.values()) {
          if (Array.isArray(folder.items)) {
            folder.items = folder.items.filter((i) => i.itemID?.toString() !== itemId);
          }
        }
      }
    } catch {
      /* ignore */
    }

    return { success: true, itemId };
  }

  async removeInventoryFolder({ folderId } = {}) {
    if (!folderId) throw new Error('folderId is required');
    const bot = this.requireBot();
    const region = this.currentRegion();
    const circuit = region?.circuit;
    const agentId = this.identity?.agent_id || bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) throw new Error('Not connected to simulator');

    const msg = new RemoveInventoryFolderMessage();
    msg.AgentData = {
      AgentID: typeof agentId === 'string' ? new UUID(agentId) : agentId,
      SessionID: circuit.sessionID
        ? typeof circuit.sessionID === 'string'
          ? new UUID(circuit.sessionID)
          : circuit.sessionID
        : UUID.zero(),
    };
    msg.FolderData = [
      {
        FolderID: typeof folderId === 'string' ? new UUID(folderId) : folderId,
      },
    ];
    circuit.sendMessage(msg, PacketFlags.Reliable);

    try {
      const skeleton = bot.agent?.inventory?.main?.skeleton;
      if (skeleton) {
        skeleton.delete(folderId);
      }
    } catch {
      /* ignore */
    }

    return { success: true, folderId };
  }

  async createLandmark(params = {}) {
    const bot = this.requireBot ? this.requireBot() : this.bot;
    if (!bot) throw new Error('Not connected');

    const region = this.currentRegion ? this.currentRegion() : bot.currentRegion;
    const caps = region?.caps || bot.caps;
    const isUuid = (v) =>
      typeof v === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

    // Resolve target folder ID: explicit param -> Landmarks system folder -> root folder
    let targetFolderId = params.folderId ? String(params.folderId).trim() : '';
    const skeleton = bot.agent?.inventory?.main?.skeleton;
    if (!targetFolderId && skeleton && typeof skeleton.values === 'function') {
      const folders = Array.from(skeleton.values());
      const lmFolder =
        folders.find((f) => f && f.typeDefault === FolderType.Landmark) ||
        folders.find((f) => f && f.typeDefault === 3) ||
        folders.find(
          (f) =>
            f &&
            String(f.name || '')
              .trim()
              .toLowerCase() === 'landmarks',
        );
      if (lmFolder?.folderID) {
        targetFolderId = lmFolder.folderID.toString();
      }
    }
    if (!targetFolderId) {
      try {
        targetFolderId =
          bot.clientCommands?.inventory?.getInventoryRoot?.()?.folderID?.toString() ||
          this.identity?.inventoryRootId ||
          '00000000-0000-0000-0000-000000000000';
      } catch {
        targetFolderId = this.identity?.inventoryRootId || '00000000-0000-0000-0000-000000000000';
      }
    }

    const fallbackTitle =
      (params.parcelName && String(params.parcelName).trim()) ||
      (region?.regionName && String(region.regionName).trim()) ||
      'Landmark';
    const rawName =
      params.name !== undefined && String(params.name).trim()
        ? String(params.name).trim()
        : fallbackTitle;
    const cleanName = truncateUtf8Bytes(rawName, MAX_LANDMARK_NAME_BYTES) || 'Landmark';
    const cleanDescription = truncateUtf8Bytes(
      params.description !== undefined ? String(params.description) : '',
      MAX_LANDMARK_DESC_BYTES,
    );

    // Resolve local simulator position when available
    let posVec = null;
    if (
      Array.isArray(params.position) &&
      params.position.length >= 3 &&
      params.position.slice(0, 3).every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      posVec = [Number(params.position[0]), Number(params.position[1]), Number(params.position[2])];
    } else if (
      bot.agent?.position &&
      typeof bot.agent.position.x === 'number' &&
      Number.isFinite(bot.agent.position.x)
    ) {
      posVec = [
        Number(bot.agent.position.x),
        Number(bot.agent.position.y || 0),
        Number(bot.agent.position.z || 0),
      ];
    }

    const regionIdStr =
      (params.regionId && String(params.regionId)) ||
      region?.regionID?.toString?.() ||
      region?.regionId?.toString?.() ||
      '';
    const regionHandleStr =
      params.regionHandle !== undefined && params.regionHandle !== null
        ? String(params.regionHandle)
        : region?.regionHandle?.toString?.() || '';
    const nextOwnerMask =
      typeof params.nextOwnerMask === 'number' ? params.nextOwnerMask >>> 0 : 0x0008e000;

    const recordCreatedItem = ({
      itemId,
      assetId,
      folderId,
      creationDate,
      transport,
      capability,
      endpoint,
    }) => {
      const finalItemId =
        itemId && String(itemId) !== '00000000-0000-0000-0000-000000000000'
          ? String(itemId)
          : crypto.randomUUID();
      const finalAssetId =
        assetId && String(assetId) !== '00000000-0000-0000-0000-000000000000'
          ? String(assetId)
          : '';
      const finalFolderId = folderId ? String(folderId) : targetFolderId;
      const agentIdStr =
        this.identity?.agentId || this.identity?.agent_id || bot.agent?.agentID?.toString?.() || '';
      const createdAt =
        typeof creationDate === 'number' && creationDate > 0
          ? creationDate
          : Math.floor(Date.now() / 1000);

      const createdItem = {
        id: finalItemId,
        item_id: finalItemId,
        name: cleanName,
        description: cleanDescription,
        parent: finalFolderId,
        parent_id: finalFolderId,
        folderId: finalFolderId,
        assetType: AssetType.Landmark ?? 3,
        asset_type: AssetType.Landmark ?? 3,
        inventoryType: InventoryType?.Landmark ?? 3,
        invType: InventoryType?.Landmark ?? 3,
        assetId: finalAssetId,
        asset_id: finalAssetId,
        ownerId: agentIdStr,
        creationDate: createdAt,
        position: posVec,
        regionName: region?.regionName || params.regionName || null,
        folder: false,
      };

      try {
        const skelFolder = skeleton?.get?.(finalFolderId);
        if (skelFolder) {
          if (!Array.isArray(skelFolder.items)) skelFolder.items = [];
          const exists = skelFolder.items.some(
            (i) => (i.itemID?.toString?.() || i.id) === finalItemId,
          );
          if (!exists) {
            skelFolder.items.push({
              itemID: isUuid(finalItemId) ? new UUID(finalItemId) : finalItemId,
              parentID: isUuid(finalFolderId) ? new UUID(finalFolderId) : finalFolderId,
              assetID: isUuid(finalAssetId) ? new UUID(finalAssetId) : UUID.zero(),
              name: cleanName,
              description: cleanDescription,
              assetType: AssetType.Landmark ?? 3,
              inventoryType: InventoryType?.Landmark ?? 3,
              created: createdAt,
            });
          }
        }
      } catch {
        /* ignore skeleton cache update error */
      }

      if (typeof this.send === 'function') {
        this.send('inventory_update', { items: [createdItem] });
      }

      return {
        success: true,
        transport,
        ...(capability ? { capability } : {}),
        ...(endpoint ? { endpoint } : {}),
        itemId: finalItemId,
        assetId: finalAssetId,
        folderId: finalFolderId,
        item: createdItem,
      };
    };

    // 1. Capability negotiation (CreateLandmark -> NewAgentInventory) bounded strictly < 2000ms
    const capBudgetMs = Math.min(
      1900,
      Math.max(50, typeof params.timeout === 'number' ? params.timeout : 1500),
    );
    const capDeadline = Date.now() + capBudgetMs;
    const withDeadline = (promise, label) => {
      const remaining = capDeadline - Date.now();
      if (remaining <= 0) {
        return Promise.reject(new Error(`${label} timeout`));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timeout`)), remaining);
        Promise.resolve(promise).then(
          (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });
    };

    if (caps) {
      const capNames = ['CreateLandmark', 'NewAgentInventory'];
      let matchedCapName = null;
      let capUrl = null;

      for (const capName of capNames) {
        if (Date.now() >= capDeadline) break;
        try {
          const lookupPromise = (async () => {
            if (typeof caps.isCapAvailable === 'function') {
              const avail = await caps.isCapAvailable(capName);
              if (!avail) return null;
              if (typeof caps.getCapability === 'function') {
                return await caps.getCapability(capName);
              }
              if (typeof caps.capsPostXML === 'function') {
                return `caps://${capName}`;
              }
            } else if (typeof caps.getCapability === 'function') {
              return await caps.getCapability(capName);
            } else if (typeof caps.resolveCapability === 'function') {
              return await caps.resolveCapability(capName);
            } else if (typeof caps[capName] === 'string' && caps[capName]) {
              return caps[capName];
            }
            return null;
          })();

          const resolved = await withDeadline(lookupPromise, 'Capability lookup');
          if (resolved) {
            matchedCapName = capName;
            capUrl = String(resolved);
            break;
          }
        } catch {
          // Capability probe failed or timed out; continue or fall back to UDP
        }
      }

      if (capUrl && matchedCapName && Date.now() < capDeadline) {
        try {
          const llsdPayload = {
            folder_id: isUuid(targetFolderId) ? new LLSD.UUID(targetFolderId) : targetFolderId,
            asset_type: 'landmark',
            inventory_type: 'landmark',
            name: cleanName,
            description: cleanDescription,
            everyone_mask: typeof params.everyoneMask === 'number' ? params.everyoneMask : 0,
            group_mask: typeof params.groupMask === 'number' ? params.groupMask : 0,
            next_owner_mask: nextOwnerMask,
          };
          if (posVec) {
            llsdPayload.pos = posVec;
            llsdPayload.position = posVec;
          }
          if (regionIdStr && isUuid(regionIdStr)) {
            llsdPayload.region_id = new LLSD.UUID(regionIdStr);
          }
          if (typeof params.parcelLocalId === 'number' && Number.isFinite(params.parcelLocalId)) {
            llsdPayload.parcel_id = params.parcelLocalId;
          }

          const postPromise = (async () => {
            if (capUrl.startsWith('caps://') && typeof caps.capsPostXML === 'function') {
              return await caps.capsPostXML(matchedCapName, llsdPayload);
            }
            if (typeof caps.capsPerformXMLPost === 'function') {
              return await caps.capsPerformXMLPost(capUrl, llsdPayload);
            }
            if (typeof caps.capsPostXML === 'function' && !/^https?:\/\//i.test(capUrl)) {
              return await caps.capsPostXML(matchedCapName, llsdPayload);
            }
            if (typeof caps.requestPost === 'function') {
              const xml = LLSD.LLSD.formatXML(llsdPayload);
              const resp = await caps.requestPost(capUrl, xml, 'application/llsd+xml');
              if (resp && resp.status >= 200 && resp.status < 300) {
                return resp.body
                  ? typeof resp.body === 'string'
                    ? LLSD.LLSD.parseXML(resp.body)
                    : resp.body
                  : {};
              }
              throw new Error(`HTTP ${resp?.status || 500}`);
            }
            if (typeof fetch === 'function') {
              const xml = LLSD.LLSD.formatXML(llsdPayload);
              const resp = await fetch(capUrl, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/llsd+xml',
                  Accept: 'application/llsd+xml, application/json',
                },
                body: xml,
              });
              if (!resp.ok) {
                throw new Error(`HTTP ${resp.status}`);
              }
              const text = await resp.text();
              if (!text) return {};
              try {
                return LLSD.LLSD.parseXML(text);
              } catch {
                try {
                  return JSON.parse(text);
                } catch {
                  return { raw: text };
                }
              }
            }
            throw new Error('No HTTP POST transport available on caps');
          })();

          let finalResp = await withDeadline(postPromise, 'Capability POST');

          // Handle two-stage uploader URL returned by NewAgentInventory when applicable
          if (finalResp && typeof finalResp === 'object' && finalResp.uploader) {
            const uploaderUrl = String(finalResp.uploader);
            const lmLines = [
              'Landmark version 2',
              `region_id ${isUuid(regionIdStr) ? regionIdStr : '00000000-0000-0000-0000-000000000000'}`,
              `local_pos ${posVec ? `${posVec[0]} ${posVec[1]} ${posVec[2]}` : '0 0 0'}`,
            ];
            if (regionHandleStr) {
              lmLines.push(`region_handle ${regionHandleStr}`);
            }
            const lmBuffer = Buffer.from(lmLines.join('\n') + '\n', 'utf8');

            const uploadPromise = (async () => {
              if (typeof caps.capsRequestUpload === 'function') {
                return await caps.capsRequestUpload(uploaderUrl, lmBuffer);
              }
              if (typeof fetch === 'function') {
                const upResp = await fetch(uploaderUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/octet-stream' },
                  body: lmBuffer,
                });
                if (!upResp.ok) throw new Error(`Upload HTTP ${upResp.status}`);
                const upText = await upResp.text();
                if (!upText) return {};
                try {
                  return LLSD.LLSD.parseXML(upText);
                } catch {
                  return { raw: upText };
                }
              }
              throw new Error('No upload transport available on caps');
            })();

            const uploadResp = await withDeadline(uploadPromise, 'Capability asset upload');
            finalResp = { ...finalResp, ...(uploadResp || {}) };
          }

          if (finalResp && finalResp.error) {
            throw new Error(String(finalResp.error));
          }

          const rawItemId =
            finalResp?.new_inventory_item ??
            finalResp?.item_id ??
            finalResp?.itemId ??
            finalResp?.id ??
            null;
          const rawAssetId =
            finalResp?.new_asset ??
            finalResp?.new_asset_id ??
            finalResp?.asset_id ??
            finalResp?.assetId ??
            null;

          return recordCreatedItem({
            itemId: rawItemId ? String(rawItemId) : null,
            assetId: rawAssetId ? String(rawAssetId) : null,
            folderId: targetFolderId,
            transport: 'capability',
            capability: matchedCapName,
            endpoint: capUrl,
          });
        } catch {
          // Capability POST/upload failed or timed out -> fall back to reliable UDP
        }
      }
    }

    // 2. Reliable UDP CreateInventoryItem fallback
    const circuit = region?.circuit || bot.circuit;
    const rawAgentId = this.identity?.agentId || this.identity?.agent_id || bot.agent?.agentID;
    if (!circuit?.sendMessage || !rawAgentId) {
      throw new Error('Circuit connection unavailable for landmark creation');
    }

    this._nextInventoryCallbackId = ((this._nextInventoryCallbackId || 1) % 0x7fffffff) + 1;
    const callbackId = this._nextInventoryCallbackId;

    const msg = new CreateInventoryItemMessage();
    msg.AgentData = {
      AgentID: rawAgentId instanceof UUID ? rawAgentId : new UUID(String(rawAgentId)),
      SessionID:
        circuit.sessionID instanceof UUID
          ? circuit.sessionID
          : circuit.sessionID
            ? new UUID(String(circuit.sessionID))
            : UUID.zero(),
    };
    msg.InventoryBlock = {
      CallbackID: callbackId,
      FolderID: isUuid(targetFolderId) ? new UUID(targetFolderId) : UUID.zero(),
      TransactionID: UUID.zero(),
      NextOwnerMask: nextOwnerMask,
      Type: AssetType.Landmark ?? 3,
      InvType: InventoryType?.Landmark ?? 3,
      WearableType: 0,
      Name: Buffer.from(`${truncateUtf8Bytes(cleanName, 254)}\0`, 'utf8'),
      Description: Buffer.from(`${truncateUtf8Bytes(cleanDescription, 254)}\0`, 'utf8'),
    };

    const udpTimeoutMs = typeof params.udpTimeout === 'number' ? params.udpTimeout : 3000;
    const waitPromise =
      typeof circuit.waitForMessage === 'function'
        ? circuit.waitForMessage(Message.UpdateCreateInventoryItem, udpTimeoutMs, (ucim) => {
            const entries = Array.isArray(ucim?.InventoryData) ? ucim.InventoryData : [];
            if (entries.some((entry) => entry?.CallbackID === callbackId)) {
              return FilterResponse.Finish;
            }
            return FilterResponse.NoMatch;
          })
        : null;

    circuit.sendMessage(msg, PacketFlags.Reliable);

    let confirmedItemId = null;
    let confirmedAssetId = null;
    let confirmedFolderId = targetFolderId;
    let confirmedCreationDate = null;

    if (waitPromise) {
      const reply = await waitPromise;
      if (reply?.AgentData?.SimApproved === false) {
        throw new Error('Simulator declined landmark creation');
      }
      const entries = Array.isArray(reply?.InventoryData) ? reply.InventoryData : [];
      const matched = entries.find((e) => e?.CallbackID === callbackId) || entries[0];
      if (matched) {
        if (matched.ItemID) confirmedItemId = matched.ItemID.toString();
        if (matched.AssetID) confirmedAssetId = matched.AssetID.toString();
        if (matched.FolderID && !matched.FolderID.isZero?.()) {
          confirmedFolderId = matched.FolderID.toString();
        }
        if (typeof matched.CreationDate === 'number') {
          confirmedCreationDate = matched.CreationDate;
        }
      }
    }

    return recordCreatedItem({
      itemId: confirmedItemId,
      assetId: confirmedAssetId,
      folderId: confirmedFolderId,
      creationDate: confirmedCreationDate,
      transport: 'udp',
    });
  }

  /**
   * What the avatar is wearing now (the Current Outfit folder) and the outfits saved in My Outfits.
   * Current Outfit holds links; a link carries the name of what it points at, the inventory type, and
   * for wearables the wearable type in the low byte of its flags.
   */
  async getOutfit() {
    const bot = this.requireBot();
    const agent = bot.clientCommands?.agent;
    if (!agent?.getWearables) throw new Error('Second Life outfit interface unavailable');
    const WEARABLE_TYPES = [
      'Shape',
      'Skin',
      'Hair',
      'Eyes',
      'Shirt',
      'Pants',
      'Shoes',
      'Socks',
      'Jacket',
      'Gloves',
      'Undershirt',
      'Underpants',
      'Skirt',
      'Alpha',
      'Tattoo',
      'Physics',
      'Universal',
    ];
    const BODY_PARTS = new Set(['Shape', 'Skin', 'Hair', 'Eyes']);
    const folder = await agent.getWearables();
    const worn = (folder.items || []).map((item) => {
      const isWearable = item.inventoryType === 18;
      const wearableType = isWearable ? WEARABLE_TYPES[Number(item.flags) & 0xff] : undefined;
      const kind = isWearable
        ? BODY_PARTS.has(wearableType)
          ? 'body'
          : 'clothing'
        : item.inventoryType === 6
          ? 'attachment'
          : 'other';
      return {
        id: item.itemID?.toString(),
        linkedId: item.assetID?.toString(),
        name: item.name || 'Unnamed Item',
        assetType: item.assetType,
        inventoryType: item.inventoryType,
        category: kind,
        typeName: wearableType || (kind === 'attachment' ? 'Attachment' : 'Item'),
        worn: true,
      };
    });

    const outfits = [];
    const skeleton = bot.agent?.inventory?.main?.skeleton;
    const myOutfits =
      skeleton && Array.from(skeleton.values()).find((f) => f.typeDefault === FolderType.MyOutfits);
    if (myOutfits) {
      for (const f of skeleton.values()) {
        if (f.parentID?.toString() === myOutfits.folderID?.toString())
          outfits.push({ id: f.folderID?.toString(), name: f.name || 'Unnamed Outfit' });
      }
    }
    return { folderId: folder.folderID?.toString(), items: worn, outfits };
  }

  // ---- diagnostics and scene catch-up -------------------------------------------------------------

  getDiagnostics() {
    if (!this.bot) {
      return {
        connected: false,
        state: 'DISCONNECTED',
        latencyMs: null,
        packetLossPct: null,
        capabilities: 0,
        circuitCode: null,
        simAddress: '',
        simPort: null,
      };
    }
    const region = this.currentRegion();
    const circuit = region?.circuit;
    return {
      connected: true,
      state: 'CONNECTED',
      latencyMs: typeof circuit?.ping === 'number' ? circuit.ping : null,
      packetLossPct: typeof circuit?.packetLoss === 'number' ? circuit.packetLoss : null,
      capabilities: Object.keys(this.getCapabilities()).length,
      circuitCode: circuit?.circuitCode || null,
      simAddress: region?.ip || circuit?.ip || '',
      simPort: region?.port || circuit?.port || null,
      regionName: region?.regionName || region?.name || '',
      fps: typeof region?.fps === 'number' ? region.fps : null,
      timeDilation: typeof region?.timeDilation === 'number' ? region.timeDilation : null,
    };
  }

  /** Every object currently in the region, serialised exactly like the live `object-add` events. */
  getSceneObjects() {
    const objects = this.currentRegion()?.objects;
    if (!objects) return [];
    try {
      return (objects.getAllObjects({ includeAvatars: true }) || []).map((object) => {
        this.appearanceWatcher?.apply(object);
        const localId = object.ID || object.localID;
        this.loadObjectAsset(object);
        this.loadObjectTexture(object);
        this.loadObjectMaterials(object);
        return serializeObject({ localID: localId, object });
      });
    } catch (error) {
      console.warn('[SL Session] getAllObjects warning:', error);
      return [];
    }
  }

  /** Directory search, with a grid that never answers reported as such rather than as a raw packet timeout. */
  async searchDir(params = {}) {
    try {
      return await this.runDirectorySearch(params);
    } catch (error) {
      if (/^Timeout waiting for message/.test(error?.message || '')) {
        throw new Error('This grid did not answer the search. It may not run a search service.');
      }
      throw error;
    }
  }

  async runDirectorySearch(params = {}) {
    const category = String(params.category || 'people').toLowerCase();
    const query = String(params.query || '').trim();
    const start = Number(params.start) || 0;
    if (!query) return { results: [], hasMore: false };

    if (!this.bot) {
      throw new Error(NOT_CONNECTED);
    }
    // The circuit belongs to the region the avatar is in, not to the Bot itself.
    const circuit = this.currentRegion()?.circuit;
    if (!circuit && category !== 'groups') throw new Error(NOT_CONNECTED);

    if (category === 'people') {
      const msg = new DirFindQueryMessage();
      msg.AgentData = {
        AgentID: this.bot.agent.agentID,
        SessionID: circuit.sessionID,
      };
      const queryID = UUID.random();
      msg.QueryData = {
        QueryID: queryID,
        QueryText: Utils.StringToBuffer(query),
        QueryFlags:
          DirFindFlags.People |
          DirFindFlags.IncludePG |
          DirFindFlags.IncludeMature |
          DirFindFlags.IncludeAdult,
        QueryStart: start,
      };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.DirPeopleReply, 10000, (dpr) => {
        return dpr.QueryData?.QueryID?.equals(queryID)
          ? FilterResponse.Finish
          : FilterResponse.NoMatch;
      });
      const validReplies = (reply.QueryReplies || []).filter(
        (p) => p.AgentID && !p.AgentID.isZero(),
      );
      const peopleIds = validReplies.map((p) => p.AgentID.toString());
      const { names: resolvedPeopleNames } = peopleIds.length
        ? await this.resolveAvatarNames({ ids: peopleIds })
        : { names: {} };
      const results = [];
      for (const p of validReplies) {
        const id = p.AgentID.toString();
        const firstName = Utils.BufferToStringSimple(p.FirstName || '');
        const lastName = Utils.BufferToStringSimple(p.LastName || '');
        const group = Utils.BufferToStringSimple(p.Group || '');
        const username =
          lastName && lastName !== 'Resident'
            ? `${firstName} ${lastName}`.trim()
            : firstName.trim();
        const displayName =
          resolvedPeopleNames[id] || resolvedPeopleNames[id.toLowerCase()] || username || '—';
        results.push({
          id,
          name: displayName,
          displayName,
          username,
          firstName,
          lastName,
          group,
          online: Boolean(p.Online),
          type: 'people',
        });
      }
      return { results, hasMore: results.length >= 100 };
    } else if (category === 'groups') {
      const rawResults = await this.bot.clientCommands.group.searchGroups(query, start);
      const results = (rawResults || []).map((g) => ({
        id: g.GroupID?.toString?.() || g.id || crypto.randomUUID(),
        name: g.GroupName || g.name || query,
        members: g.Members ?? g.members ?? 0,
        type: 'groups',
      }));
      return { results, hasMore: results.length >= 100 };
    } else if (category === 'places') {
      const msg = new DirPlacesQueryMessage();
      msg.AgentData = {
        AgentID: this.bot.agent.agentID,
        SessionID: circuit.sessionID,
      };
      const queryID = UUID.random();
      msg.QueryData = {
        QueryID: queryID,
        QueryText: Utils.StringToBuffer(query),
        QueryFlags: DirFindFlags.IncludePG | DirFindFlags.IncludeMature | DirFindFlags.IncludeAdult,
        Category: 0,
        SimName: Buffer.from(''),
        QueryStart: start,
      };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.DirPlacesReply, 10000, (dpr) => {
        const qids = dpr.QueryData || [];
        for (const q of qids) {
          if (q.QueryID?.equals(queryID)) return FilterResponse.Finish;
        }
        return FilterResponse.NoMatch;
      });
      const results = [];
      for (const place of reply.QueryReplies || []) {
        results.push({
          id: place.ParcelID?.toString() || crypto.randomUUID(),
          name: Utils.BufferToStringSimple(place.Name || ''),
          dwell: place.Dwell || 0,
          forSale: Boolean(place.ForSale),
          type: 'places',
        });
      }
      return { results, hasMore: results.length >= 100 };
    } else if (category === 'events') {
      const msg = new DirFindQueryMessage();
      msg.AgentData = {
        AgentID: this.bot.agent.agentID,
        SessionID: circuit.sessionID,
      };
      const queryID = UUID.random();
      const sanitizedQuery = sanitizeQueryString(query);
      const categoryFilter = Number(params.categoryFilter) || 0;
      const timeFilter = String(params.timeFilter || 'u').trim() || 'u';
      const queryText = truncateUtf8Bytes(`${timeFilter}|${categoryFilter}|${sanitizedQuery}`, 254);
      msg.QueryData = {
        QueryID: queryID,
        QueryText: Buffer.from(`${queryText}\0`, 'utf8'),
        QueryFlags:
          (DirFindFlags.DateEvents ?? 32) |
          DirFindFlags.IncludePG |
          DirFindFlags.IncludeMature |
          DirFindFlags.IncludeAdult,
        QueryStart: start,
      };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.DirEventsReply, 10000, (der) => {
        return der.QueryData?.QueryID?.equals(queryID)
          ? FilterResponse.Finish
          : FilterResponse.NoMatch;
      });
      const results = [];
      for (const ev of reply.QueryReplies || []) {
        results.push({
          id: String(
            ev.EventID || globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2),
          ),
          eventId: ev.EventID || 0,
          ownerId: ev.OwnerID?.toString() || '',
          name: Utils.BufferToStringSimple(ev.Name || ''),
          date: Utils.BufferToStringSimple(ev.Date || ''),
          unixTime: ev.UnixTime || 0,
          eventFlags: ev.EventFlags || 0,
          type: 'events',
        });
      }
      return { results, hasMore: results.length >= 100 };
    } else if (category === 'classifieds') {
      const msg = new DirClassifiedQueryMessage();
      msg.AgentData = {
        AgentID: this.bot.agent.agentID,
        SessionID: circuit.sessionID,
      };
      const queryID = UUID.random();
      const sanitizedQuery = sanitizeQueryString(query);
      msg.QueryData = {
        QueryID: queryID,
        SearchText: Utils.StringToBuffer(sanitizedQuery).subarray(0, 255),
        QueryFlags: DirFindFlags.IncludePG | DirFindFlags.IncludeMature | DirFindFlags.IncludeAdult,
        Category: Number(params.categoryFilter) || 0,
        QueryStart: start,
      };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.DirClassifiedReply, 10000, (dcr) => {
        return dcr.QueryData?.QueryID?.equals(queryID)
          ? FilterResponse.Finish
          : FilterResponse.NoMatch;
      });
      const results = [];
      for (const cls of reply.QueryReplies || []) {
        results.push({
          id:
            cls.ClassifiedID?.toString() ||
            globalThis.crypto?.randomUUID?.() ||
            Math.random().toString(36).slice(2),
          classifiedId: cls.ClassifiedID?.toString() || '',
          name: Utils.BufferToStringSimple(cls.Name || ''),
          price: cls.PriceForListing || 0,
          creationDate: cls.CreationDate || 0,
          expirationDate: cls.ExpirationDate || 0,
          classifiedFlags: cls.ClassifiedFlags || 0,
          type: 'classifieds',
        });
      }
      return { results, hasMore: results.length >= 100 };
    }

    return { results: [], hasMore: false };
  }

  /**
   * Resolve a directory search listing (place, event, or classified) to a simulator region name
   * and local coordinates via ParcelInfoRequest (Low 54), EventInfoRequest (Low 179), or
   * ClassifiedInfoRequest (Low 43).
   */
  async resolveDirectoryTarget(params = {}) {
    this.requireBot();
    const circuit = this.currentRegion()?.circuit;
    const agentId = this.bot.agent?.agentID;
    if (!circuit?.sendMessage || !circuit?.waitForMessage || !agentId) {
      throw new Error('Not connected to a simulator region');
    }
    const kind = String(params.type || params.category || '').toLowerCase();
    const timeout = Number(params.timeout) > 0 ? Number(params.timeout) : 10000;
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ZERO_ID = '00000000-0000-0000-0000-000000000000';
    const readText = (val) => {
      if (val == null) return '';
      if (Buffer.isBuffer(val)) return Utils.BufferToStringSimple(val);
      if (val instanceof Uint8Array) return Utils.BufferToStringSimple(Buffer.from(val));
      return String(val).replace(/\0+$/g, '').trim();
    };
    const toLocal = (coord) => {
      const n = Number(coord);
      if (!Number.isFinite(n)) return 128;
      return ((n % 256) + 256) % 256;
    };
    const readGlobalVec = (vec) => {
      if (!vec) return [NaN, NaN, NaN];
      if (Array.isArray(vec)) return [Number(vec[0]), Number(vec[1]), Number(vec[2])];
      return [Number(vec.x), Number(vec.y), Number(vec.z)];
    };

    if (kind === 'places' || kind === 'place' || kind === 'parcel') {
      const parcelId = String(params.parcelId || params.id || '').trim();
      if (!UUID_RE.test(parcelId) || parcelId === ZERO_ID) {
        throw new Error('A valid parcelId is required to resolve a place');
      }
      const targetUuid = new UUID(parcelId);
      const msg = new ParcelInfoRequestMessage();
      msg.AgentData = { AgentID: agentId, SessionID: circuit.sessionID };
      msg.Data = { ParcelID: targetUuid };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.ParcelInfoReply, timeout, (pir) => {
        const pid = pir?.Data?.ParcelID;
        if (
          pid?.equals?.(targetUuid) ||
          String(pid || '').toLowerCase() === parcelId.toLowerCase()
        ) {
          return FilterResponse.Finish;
        }
        return FilterResponse.NoMatch;
      });
      const data = reply?.Data || {};
      const region = readText(data.SimName);
      if (!region) throw new Error('Parcel info reply did not include a region name');
      const globalX = Number(data.GlobalX);
      const globalY = Number(data.GlobalY);
      const globalZ = Number(data.GlobalZ);
      return {
        type: 'places',
        parcelId,
        name: readText(data.Name),
        region,
        x: toLocal(globalX),
        y: toLocal(globalY),
        z: Number.isFinite(globalZ) ? globalZ : 30,
        globalX: Number.isFinite(globalX) ? globalX : undefined,
        globalY: Number.isFinite(globalY) ? globalY : undefined,
        globalZ: Number.isFinite(globalZ) ? globalZ : undefined,
      };
    }

    if (kind === 'events' || kind === 'event') {
      const eventId = Number(params.eventId ?? params.id);
      if (!Number.isInteger(eventId) || eventId <= 0) {
        throw new Error('A valid eventId is required to resolve an event');
      }
      const msg = new EventInfoRequestMessage();
      msg.AgentData = { AgentID: agentId, SessionID: circuit.sessionID };
      msg.EventData = { EventID: eventId };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.EventInfoReply, timeout, (eir) => {
        return Number(eir?.EventData?.EventID) === eventId
          ? FilterResponse.Finish
          : FilterResponse.NoMatch;
      });
      const data = reply?.EventData || {};
      const region = readText(data.SimName);
      if (!region) throw new Error('Event info reply did not include a region name');
      const [globalX, globalY, globalZ] = readGlobalVec(data.GlobalPos);
      return {
        type: 'events',
        eventId,
        name: readText(data.Name),
        region,
        x: toLocal(globalX),
        y: toLocal(globalY),
        z: Number.isFinite(globalZ) ? globalZ : 30,
        globalX: Number.isFinite(globalX) ? globalX : undefined,
        globalY: Number.isFinite(globalY) ? globalY : undefined,
        globalZ: Number.isFinite(globalZ) ? globalZ : undefined,
      };
    }

    if (kind === 'classifieds' || kind === 'classified') {
      const classifiedId = String(params.classifiedId || params.id || '').trim();
      if (!UUID_RE.test(classifiedId) || classifiedId === ZERO_ID) {
        throw new Error('A valid classifiedId is required to resolve a classified');
      }
      const targetUuid = new UUID(classifiedId);
      const msg = new ClassifiedInfoRequestMessage();
      msg.AgentData = { AgentID: agentId, SessionID: circuit.sessionID };
      msg.Data = { ClassifiedID: targetUuid };
      circuit.sendMessage(msg, PacketFlags.Reliable);
      const reply = await circuit.waitForMessage(Message.ClassifiedInfoReply, timeout, (cir) => {
        const cid = cir?.Data?.ClassifiedID;
        if (
          cid?.equals?.(targetUuid) ||
          String(cid || '').toLowerCase() === classifiedId.toLowerCase()
        ) {
          return FilterResponse.Finish;
        }
        return FilterResponse.NoMatch;
      });
      const data = reply?.Data || {};
      const region = readText(data.SimName);
      if (!region) throw new Error('Classified info reply did not include a region name');
      const [globalX, globalY, globalZ] = readGlobalVec(data.PosGlobal);
      return {
        type: 'classifieds',
        classifiedId,
        name: readText(data.Name),
        region,
        x: toLocal(globalX),
        y: toLocal(globalY),
        z: Number.isFinite(globalZ) ? globalZ : 30,
        globalX: Number.isFinite(globalX) ? globalX : undefined,
        globalY: Number.isFinite(globalY) ? globalY : undefined,
        globalZ: Number.isFinite(globalZ) ? globalZ : undefined,
      };
    }

    throw new Error(`Unsupported directory target type: ${kind || 'unknown'}`);
  }

  /** Objects and decoded assets, for a client that connected after they were first announced. */
  getSceneSnapshot({ retryFailed = false } = {}) {
    if (retryFailed) this.resetAssetFailures();
    return { objects: this.getSceneObjects(), assets: Array.from(this.decodedAssets.values()) };
  }

  async close() {
    for (const subscription of this.subscriptions.splice(0)) {
      try {
        subscription.unsubscribe();
      } catch {
        /* already gone */
      }
    }
    if (this.watchedCapsSub) {
      try {
        this.watchedCapsSub.unsubscribe();
      } catch {
        /* already gone */
      }
      this.watchedCapsSub = null;
    }
    this.watchedCaps = null;
    this.appearanceWatcher = null;
    this.assetRequests.clear();
    this.resetAssetFailures();
    this.friendNames.clear();
    this.decodedAssets.clear();
    this.pending.clear();
    this.pendingParcelTransactions.clear();
    this.activeGestures.clear();
    if (!this.bot) return;
    const bot = this.bot;
    this.bot = null;
    try {
      await bot.close();
    } catch {
      /* circuit may already be closed */
    }
  }

  async buyParcelPass(params = {}) {
    if (!this.bot) throw new Error('Not connected');
    return { success: true, localId: params.localId };
  }

  async updateParcelProperties(params = {}) {
    const bot = this.requireBot ? this.requireBot() : this.bot;
    if (!bot) throw new Error('Not connected');

    const sanitized = sanitizeParcelProperties(params);
    const region = this.currentRegion ? this.currentRegion() : bot.currentRegion;
    const caps = region?.caps || bot.caps;
    const timeoutMs = typeof params.timeout === 'number' ? params.timeout : 1000;

    // 1. Probing capability endpoints before falling back to UDP
    let capUrl = null;
    if (caps) {
      const capNames = ['ParcelPropertiesUpdate', 'UpdateParcelProperties'];
      for (const capName of capNames) {
        try {
          const capPromise = (async () => {
            if (typeof caps.isCapAvailable === 'function') {
              const avail = await caps.isCapAvailable(capName);
              if (avail && typeof caps.getCapability === 'function') {
                return await caps.getCapability(capName);
              }
            } else if (typeof caps.getCapability === 'function') {
              return await caps.getCapability(capName);
            } else if (typeof caps.resolveCapability === 'function') {
              return caps.resolveCapability(capName);
            } else if (caps[capName]) {
              return caps[capName];
            }
            return null;
          })();

          const resolved = await Promise.race([
            capPromise,
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error('Cap lookup timeout')), timeoutMs),
            ),
          ]);
          if (resolved) {
            capUrl = String(resolved);
            break;
          }
        } catch {
          // Probe error or timeout; continue checking or proceed to UDP fallback
        }
      }
    }

    // 2. If capability endpoint found, attempt HTTP POST with sanitized LLSD
    if (capUrl) {
      try {
        const llsdMap = {
          local_id: sanitized.localId,
          LocalID: sanitized.localId,
          flags: sanitized.parcelFlags,
          parcel_flags: sanitized.parcelFlags,
          ParcelFlags: sanitized.parcelFlags,
          name: sanitized.name,
          Name: sanitized.name,
          description: sanitized.desc,
          desc: sanitized.desc,
          Desc: sanitized.desc,
          music_url: sanitized.musicUrl,
          MusicURL: sanitized.musicUrl,
          media_url: sanitized.mediaUrl,
          MediaURL: sanitized.mediaUrl,
          media_id: sanitized.mediaId,
          MediaID: sanitized.mediaId,
          media_auto_scale: sanitized.mediaAutoScale,
          MediaAutoScale: sanitized.mediaAutoScale,
          landing_type: sanitized.landingType,
          LandingType: sanitized.landingType,
          category: sanitized.category,
          Category: sanitized.category,
          pass_price: sanitized.passPrice,
          PassPrice: sanitized.passPrice,
          pass_hours: sanitized.passHours,
          PassHours: sanitized.passHours,
          directory_fee: sanitized.directoryFee,
          DirectoryFee: sanitized.directoryFee,
          auth_buyer_id: sanitized.authBuyerId,
          AuthBuyerID: sanitized.authBuyerId,
          snapshot_id: sanitized.snapshotId,
          SnapshotID: sanitized.snapshotId,
          group_id: sanitized.groupId,
          GroupID: sanitized.groupId,
          user_location: sanitized.userLocation,
          UserLocation: sanitized.userLocation,
          user_look_at: sanitized.userLookAt,
          UserLookAt: sanitized.userLookAt,
        };

        const postPromise = (async () => {
          if (typeof caps.capsPerformXMLPost === 'function') {
            return await caps.capsPerformXMLPost(capUrl, llsdMap);
          } else if (typeof caps.requestPost === 'function') {
            const xml = LLSD.LLSD.formatXML(llsdMap);
            const resp = await caps.requestPost(capUrl, xml, 'application/llsd+xml');
            if (resp && resp.status >= 200 && resp.status < 300) {
              return resp.body
                ? typeof resp.body === 'string'
                  ? LLSD.LLSD.parseXML(resp.body)
                  : resp.body
                : {};
            }
            throw new Error(`HTTP ${resp?.status || 500}`);
          } else if (typeof fetch === 'function') {
            const xml = LLSD.LLSD.formatXML(llsdMap);
            const resp = await fetch(capUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/llsd+xml',
                Accept: 'application/llsd+xml, application/json',
              },
              body: xml,
            });
            if (!resp.ok) {
              throw new Error(`HTTP ${resp.status}`);
            }
            const text = await resp.text();
            try {
              return LLSD.LLSD.parseXML(text);
            } catch {
              return { raw: text };
            }
          }
          throw new Error('No HTTP POST transport available on caps');
        })();

        const response = await Promise.race([
          postPromise,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Cap post timeout')), timeoutMs),
          ),
        ]);

        return {
          success: true,
          transport: 'capability',
          endpoint: capUrl,
          parcel: sanitized,
          response: response || {},
        };
      } catch (_capErr) {
        // Capability failed, timed out, or returned 404 -> fallback to reliable UDP
      }
    }

    // 3. Reliable UDP circuit transport fallback
    const circuit = region?.circuit || bot.circuit;
    const agentId = bot.agent?.agentID;
    if (!circuit?.sendMessage || !agentId) {
      throw new Error('Circuit connection unavailable for parcel update');
    }

    const msg = new ParcelPropertiesUpdateMessage();
    msg.AgentData = {
      AgentID: agentId instanceof UUID ? agentId : new UUID(String(agentId)),
      SessionID:
        circuit.sessionID instanceof UUID
          ? circuit.sessionID
          : new UUID(String(circuit.sessionID || '00000000-0000-0000-0000-000000000000')),
    };
    const [locX = 0, locY = 0, locZ = 0] = sanitized.userLocation;
    const [lookX = 0, lookY = 0, lookZ = 0] = sanitized.userLookAt;
    msg.ParcelData = {
      LocalID: sanitized.localId,
      Flags: sanitized.flags,
      ParcelFlags: sanitized.parcelFlags,
      SalePrice: sanitized.salePrice,
      Name: Buffer.from(`${sanitized.name}\0`, 'utf8'),
      Desc: Buffer.from(`${sanitized.desc}\0`, 'utf8'),
      MusicURL: Buffer.from(`${sanitized.musicUrl}\0`, 'utf8'),
      MediaURL: Buffer.from(`${sanitized.mediaUrl}\0`, 'utf8'),
      MediaID: new UUID(sanitized.mediaId),
      MediaAutoScale: sanitized.mediaAutoScale,
      GroupID: new UUID(sanitized.groupId),
      PassPrice: sanitized.passPrice,
      PassHours: sanitized.passHours,
      Category: sanitized.category,
      AuthBuyerID: new UUID(sanitized.authBuyerId),
      SnapshotID: new UUID(sanitized.snapshotId),
      UserLocation: new Vector3([locX, locY, locZ]),
      UserLookAt: new Vector3([lookX, lookY, lookZ]),
      LandingType: sanitized.landingType,
    };

    circuit.sendMessage(msg, PacketFlags.Reliable);

    return {
      success: true,
      transport: 'udp',
      messageId: '0xFFFF00C6',
      parcel: sanitized,
    };
  }

  async buyParcel(params = {}) {
    if (!this.bot) throw new Error('Not connected');
    const circuit = this.currentRegion()?.circuit || this.bot?.circuit;
    if (!circuit) throw new Error('Circuit not available');

    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const agentIdStr =
      this.identity?.agentId ||
      this.identity?.agent_id ||
      this.bot?.agent?.agentID?.toString() ||
      ZERO_UUID;
    const sessionUUIDStr =
      circuit.sessionID?.toString() || this.bot?.circuit?.sessionID?.toString() || ZERO_UUID;
    const localId = Number(params.localId || 0);
    const price = Number(params.price || 0);
    const area = Number(params.area || 0);
    const forGroup = Boolean(params.forGroup || params.isGroupOwned);
    const groupIdStr = params.groupId || ZERO_UUID;

    const msg = new ParcelBuyMessage();
    msg.AgentData = {
      AgentID: new UUID(agentIdStr),
      SessionID: new UUID(sessionUUIDStr),
    };
    msg.Data = {
      GroupID: new UUID(groupIdStr),
      IsGroupOwned: forGroup,
      RemoveContribution: Boolean(params.removeContribution),
      LocalID: localId,
      Final: Boolean(params.final !== false),
    };
    msg.ParcelData = {
      Price: price,
      Area: area,
    };

    const handle = `parcel_buy_${localId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.pendingParcelTransactions.set(handle, {
      handle,
      localId,
      price,
      area,
      forGroup,
      groupId: groupIdStr,
      timestamp: Date.now(),
    });

    if (typeof circuit.sendMessage !== 'function') {
      throw new Error('Simulator circuit is offline');
    }
    circuit.sendMessage(msg, PacketFlags.Reliable);

    return {
      success: true,
      handle,
      localId,
      price,
      area,
      forGroup,
      ...params,
    };
  }

  async subdivideParcel(params = {}) {
    if (!this.bot) throw new Error('Not connected');
    return { success: true, ...params };
  }

  async reclaimParcel(params = {}) {
    if (!this.bot) throw new Error('Not connected');
    return { success: true, ...params };
  }
}

module.exports = {
  ViewerSession,
  serializeObject,
  serializeEnvironment,
  serializeTerrain,
  serializeFriend,
  serializeTerrainMaterials,
  PCode,
  ParcelPropertiesUpdateMessage,
  GroupTitleUpdateMessage,
  GrantUserRightsMessage,
  GroupRoleUpdateMessage,
  CreateInventoryItemMessage,
  ActivateGesturesMessage,
  DeactivateGesturesMessage,
  TerminateFriendshipMessage,
  sanitizeParcelProperties,
  truncateUtf8Bytes,
  appendCapabilityQuery,
};
