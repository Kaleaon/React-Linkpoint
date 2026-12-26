'use strict';
/**
 * Changing what the avatar wears. Modern Second Life keeps the outfit as links in the Current
 * Outfit folder (COF); after changing it the viewer asks the server to rebuild the avatar with the
 * COF version. Attachments are also rezzed or detached directly. None of this has a high-level call
 * in the library, so the pieces are the raw messages the official viewer sends.
 */
const { UUID, AssetType } = require('@caspertech/node-metaverse');
const {
  LinkInventoryItemMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/LinkInventoryItem');
const {
  CreateInventoryFolderMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/CreateInventoryFolder');
const { InventoryFolder } = require('@caspertech/node-metaverse/dist/lib/classes/InventoryFolder');
const {
  RemoveInventoryItemMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/RemoveInventoryItem');
const {
  ObjectDetachMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/ObjectDetach');
const {
  StartLureMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/StartLure');
const {
  AgentSetAppearanceMessage,
} = require('@caspertech/node-metaverse/dist/lib/classes/messages/AgentSetAppearance');
const { Vector3 } = require('@caspertech/node-metaverse/dist/lib/classes/Vector3');
const { TextureEntry } = require('@caspertech/node-metaverse/dist/lib/classes/TextureEntry');
const {
  TextureEntryFace,
} = require('@caspertech/node-metaverse/dist/lib/classes/TextureEntryFace');
const { Color4 } = require('@caspertech/node-metaverse/dist/lib/classes/Color4');
const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');
const { PacketFlags } = require('@caspertech/node-metaverse/dist/lib/enums/PacketFlags');
const { FilterResponse } = require('@caspertech/node-metaverse/dist/lib/enums/FilterResponse');
const { FolderType } = require('@caspertech/node-metaverse/dist/lib/enums/FolderType');
const { Utils } = require('@caspertech/node-metaverse/dist/lib/classes/Utils');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INV_OBJECT = 6;
const INV_WEARABLE = 18;
const LINK_TYPE = 24;
/** Body parts have exactly one worn at a time: Shape, Skin, Hair, Eyes (and Physics). */
const SINGLE_SLOT = new Set([0, 1, 2, 3, 15]);
const BODY_PART = new Set([0, 1, 2, 3]);
const wearableType = (item) => Number(item.flags) & 0xff;
const idOf = (value) => String(value?.toString?.() ?? value ?? '').toLowerCase();

/** Canonical AvatarTextureIndex slots for all 11 server-baked Bakes-on-Mesh channels. */
const BAKED_TEXTURE_SLOTS = {
  head: 8,
  upper: 9,
  lower: 10,
  eyes: 11,
  skirt: 19,
  hair: 20,
  leftarm: 39,
  leftleg: 40,
  aux1: 41,
  aux2: 42,
  aux3: 43,
};

function regionLabel(region) {
  return String(region?.name || region?.regionName || region?.simName || 'unknown');
}

/** Log capability failures by capability name, region, and LLSD error body without logging URLs. */
function logCapFailure(capName, region, errorOrBody) {
  let detail = '';
  if (errorOrBody && typeof errorOrBody === 'object') {
    if (errorOrBody.response?.body !== undefined) {
      detail =
        typeof errorOrBody.response.body === 'string'
          ? errorOrBody.response.body
          : JSON.stringify(errorOrBody.response.body);
    } else if (errorOrBody instanceof Error) {
      detail = errorOrBody.message;
    } else {
      try {
        detail = JSON.stringify(errorOrBody);
      } catch {
        detail = String(errorOrBody);
      }
    }
  } else if (errorOrBody !== undefined) {
    detail = String(errorOrBody);
  }
  console.warn(
    `[sl-outfit] Capability ${capName} failed in region ${regionLabel(region)}: ${detail || 'unknown error'}`,
  );
}

async function resolveCapability(region, capName) {
  const caps = region?.caps;
  if (!caps?.getCapability) return null;
  try {
    return (await caps.getCapability(capName)) || null;
  } catch {
    return null;
  }
}

function requireUuid(value, label) {
  if (!UUID_PATTERN.test(String(value || ''))) throw new Error(`${label} must be a UUID`);
  return String(value);
}

function session(bot, region) {
  const circuit = region?.circuit;
  const agentID = bot?.agent?.agentID;
  if (!circuit?.sendMessage || !agentID)
    throw new Error('Not ready: the region has not loaded yet');
  return { circuit, agentID, sessionID: circuit.sessionID };
}

async function currentOutfitFolder(bot) {
  const folder = await bot.clientCommands.agent.getWearables();
  if (!folder) throw new Error('The Current Outfit folder could not be found');
  return folder;
}

function findItem(bot, itemId) {
  const id = idOf(requireUuid(itemId, 'item id'));
  const direct = bot.agent?.inventory?.main?.itemsByID?.get?.(id);
  if (direct) return direct;
  for (const [key, item] of bot.agent?.inventory?.main?.itemsByID || [])
    if (idOf(key) === id) return item;
  return null;
}

/** Create a link to `item` in the given folder via AISv3 InventoryAPIv3, with UDP fallback. */
async function addLink(bot, region, cof, item) {
  const folderIdStr = String(cof.folderID?.toString?.() ?? cof.folderID ?? '');
  const itemIdStr = String(item.itemID?.toString?.() ?? item.itemID ?? '');
  const aisUrl = await resolveCapability(region, 'InventoryAPIv3');
  if (aisUrl && typeof region?.caps?.capsPerformXMLPost === 'function') {
    const linkUrl = `${String(aisUrl).replace(/\/+$/, '')}/category/${folderIdStr}`;
    const payload = {
      links: [
        {
          linked_id: UUID_PATTERN.test(itemIdStr) ? new UUID(itemIdStr) : itemIdStr,
          type: LINK_TYPE,
          inv_type: Number(item.inventoryType) || INV_OBJECT,
          name: item.name || '',
          desc: item.description || '',
        },
      ],
    };
    try {
      const response = await region.caps.capsPerformXMLPost(linkUrl, payload);
      if (response && response.success === false) {
        logCapFailure('InventoryAPIv3', region, response);
      } else {
        const created =
          response?._embedded?.links?.[0]?.item_id ??
          response?.links?.[0]?.item_id ??
          response?.item_id ??
          null;
        return created;
      }
    } catch (error) {
      logCapFailure('InventoryAPIv3', region, error);
    }
  }

  const { circuit, agentID, sessionID } = session(bot, region);
  const callbackID = Math.floor(Math.random() * 0x7fffffff);
  const message = new LinkInventoryItemMessage();
  message.AgentData = { AgentID: agentID, SessionID: sessionID };
  const targetFolderId =
    typeof cof.folderID === 'string'
      ? UUID_PATTERN.test(cof.folderID)
        ? new UUID(cof.folderID)
        : UUID.random()
      : cof.folderID;
  const targetItemId =
    typeof item.itemID === 'string'
      ? UUID_PATTERN.test(item.itemID)
        ? new UUID(item.itemID)
        : UUID.random()
      : item.itemID;
  message.InventoryBlock = {
    CallbackID: callbackID,
    FolderID: targetFolderId,
    TransactionID: UUID.zero(),
    OldItemID: targetItemId,
    Type: LINK_TYPE,
    InvType: Number(item.inventoryType) || INV_OBJECT,
    Name: Utils.StringToBuffer(item.name || ''),
    Description: Utils.StringToBuffer(item.description || ''),
  };
  circuit.sendMessage(message, PacketFlags.Reliable);
  if (typeof circuit.waitForMessage === 'function') {
    const reply = await circuit.waitForMessage(Message.UpdateCreateInventoryItem, 10000, (m) =>
      (m.InventoryData || []).some((d) => d.CallbackID === callbackID)
        ? FilterResponse.Finish
        : FilterResponse.NoMatch,
    );
    return (reply?.InventoryData || []).find((d) => d.CallbackID === callbackID)?.ItemID;
  }
  return null;
}

/** Delete one link from the Current Outfit folder via AISv3 InventoryAPIv3, with UDP fallback. */
async function removeLink(bot, region, cof, link) {
  const linkIdStr = String(link.itemID?.toString?.() ?? link.itemID ?? '');
  const aisUrl = await resolveCapability(region, 'InventoryAPIv3');
  let removedViaAis = false;
  if (aisUrl && typeof region?.caps?.requestDelete === 'function') {
    const deleteUrl = `${String(aisUrl).replace(/\/+$/, '')}/item/${linkIdStr}`;
    try {
      await region.caps.requestDelete(deleteUrl);
      removedViaAis = true;
    } catch (error) {
      logCapFailure('InventoryAPIv3', region, error);
    }
  }
  if (!removedViaAis) {
    const { circuit, agentID, sessionID } = session(bot, region);
    const message = new RemoveInventoryItemMessage();
    message.AgentData = { AgentID: agentID, SessionID: sessionID };
    message.InventoryData = [{ ItemID: link.itemID }];
    circuit.sendMessage(message, PacketFlags.Reliable);
  }
  try {
    await cof.removeItem(link.itemID, false);
  } catch {
    /* the cache entry is already gone */
  }
}

/** Bump the Current Outfit Folder version via IncrementCOFVersion after COF mutations. */
async function incrementCofVersion(region, cof) {
  const url = await resolveCapability(region, 'IncrementCOFVersion');
  if (!url || typeof region?.caps?.capsPerformXMLPost !== 'function') return cof.version;
  try {
    const result = await region.caps.capsPerformXMLPost(url, {});
    if (result && result.success === false) {
      logCapFailure('IncrementCOFVersion', region, result);
      return cof.version;
    }
    const nextVersion = Number(result?.cof_version ?? result?.version);
    if (Number.isInteger(nextVersion)) {
      cof.version = nextVersion;
    } else if (Number.isFinite(Number(cof.version))) {
      cof.version = Number(cof.version) + 1;
    }
  } catch (error) {
    logCapFailure('IncrementCOFVersion', region, error);
  }
  return cof.version;
}

/**
 * Ask the server to rebuild the avatar from the Current Outfit folder. The server insists on the folder
 * version it expects; when ours is stale it says which one, so retry with that.
 */
async function updateAppearance(region, cof) {
  const caps = region?.caps;
  const url = await resolveCapability(region, 'UpdateAgentAppearance');
  if (!url) return { baked: false, reason: 'This grid has no UpdateAgentAppearance capability' };
  let version = Number(cof.version) || 0;
  let reason = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let result;
    try {
      result = await caps.capsPerformXMLPost(url, { cof_version: version });
    } catch (error) {
      logCapFailure('UpdateAgentAppearance', region, error);
      return { baked: false, reason: error?.message || 'UpdateAgentAppearance request failed' };
    }
    if (!result || result.success !== false) return { baked: true };
    logCapFailure('UpdateAgentAppearance', region, result);
    reason = String(result.error || 'The server did not accept the outfit version');
    const expected = Number(result.expected);
    if (!Number.isInteger(expected) || expected === version) break;
    version = expected;
  }
  return { baked: false, reason };
}

/** Link `item` into the COF (replacing a body part of the same type) and attach it when it is an object. */
async function wearOne(bot, region, cof, item) {
  if (item.inventoryType !== INV_OBJECT && item.inventoryType !== INV_WEARABLE)
    throw new Error(`${item.name || 'This item'} cannot be worn`);
  if (item.inventoryType === INV_WEARABLE && SINGLE_SLOT.has(wearableType(item))) {
    for (const link of [...(cof.items || [])]) {
      if (link.inventoryType === INV_WEARABLE && wearableType(link) === wearableType(item))
        await removeLink(bot, region, cof, link);
    }
  }
  if ((cof.items || []).some((link) => idOf(link.assetID) === idOf(item.itemID))) return;
  if (item.inventoryType === INV_OBJECT) await item.attachToAvatar(0);
  await addLink(bot, region, cof, item);
}

async function wearItem(bot, region, { itemId } = {}) {
  const item = findItem(bot, itemId);
  if (!item) throw new Error('That item is not loaded yet; open its folder in Inventory first');
  const cof = await currentOutfitFolder(bot);
  await wearOne(bot, region, cof, item);
  await incrementCofVersion(region, cof);
  return { worn: item.name, ...(await updateAppearance(region, cof)) };
}

/** Take off one worn item, given the id of its link in the Current Outfit folder. Body parts can only be replaced. */
async function removeOne(bot, region, cof, link) {
  if (link.inventoryType === INV_WEARABLE && BODY_PART.has(wearableType(link))) {
    throw new Error(
      `${link.name || 'A body part'} cannot be taken off; wear another one to replace it`,
    );
  }
  if (link.inventoryType === INV_OBJECT) {
    const target = findItem(bot, idOf(link.assetID));
    if (target) await target.detachFromAvatar();
  }
  await removeLink(bot, region, cof, link);
}

async function removeWorn(bot, region, { linkId } = {}) {
  const id = idOf(requireUuid(linkId, 'link id'));
  const cof = await currentOutfitFolder(bot);
  const link = (cof.items || []).find((item) => idOf(item.itemID) === id);
  if (!link) throw new Error('That item is not part of the current outfit');
  await removeOne(bot, region, cof, link);
  await incrementCofVersion(region, cof);
  return { removed: link.name, ...(await updateAppearance(region, cof)) };
}

/** Put on a saved outfit: clothes and attachments not in it come off, its items go on, body parts are replaced. */
async function wearOutfit(bot, region, { folderId } = {}) {
  const id = idOf(requireUuid(folderId, 'folder id'));
  const skeleton = bot.agent?.inventory?.main?.skeleton;
  const outfit = skeleton && [...skeleton.values()].find((f) => idOf(f.folderID) === id);
  if (!outfit) throw new Error('That outfit folder was not found');
  await outfit.populate(false);
  const cof = await currentOutfitFolder(bot);

  const wanted = (outfit.items || [])
    .map((link) => findItem(bot, idOf(link.assetID)))
    .filter(Boolean);
  if (!wanted.length) throw new Error('That outfit has no items that could be loaded');
  const keep = new Set(wanted.map((item) => idOf(item.itemID)));
  for (const link of [...(cof.items || [])]) {
    const isBody = link.inventoryType === INV_WEARABLE && BODY_PART.has(wearableType(link));
    if (!isBody && !keep.has(idOf(link.assetID))) await removeOne(bot, region, cof, link);
  }
  for (const item of wanted) await wearOne(bot, region, cof, item);
  await incrementCofVersion(region, cof);
  return { worn: wanted.length, ...(await updateAppearance(region, cof)) };
}

/** Detach one of your own attachments by object id, back to inventory. */
function detachAttachment(bot, region, { id } = {}) {
  const { circuit, agentID, sessionID } = session(bot, region);
  const object = region.objects?.getObjectByUUID?.(requireUuid(id, 'object id'));
  const avatar = bot.clientCommands?.agent?.getAvatar?.();
  const localId = object?.ID ?? object?.localID;
  if (!object || !Number.isInteger(localId)) throw new Error('That object is not in view');
  if (!avatar || Number(object.ParentID) !== Number(avatar.ID ?? avatar.localID))
    throw new Error('That object is not attached to you');
  const message = new ObjectDetachMessage();
  message.AgentData = { AgentID: agentID, SessionID: sessionID };
  message.ObjectData = [{ ObjectLocalID: localId }];
  circuit.sendMessage(message, PacketFlags.Reliable);
  return { detached: idOf(id) };
}

/** Offer a teleport to another resident. */
function offerTeleport(bot, region, { id, message = '' } = {}) {
  const { circuit, agentID, sessionID } = session(bot, region);
  const lure = new StartLureMessage();
  lure.AgentData = { AgentID: agentID, SessionID: sessionID };
  lure.Info = { LureType: 0, Message: Utils.StringToBuffer(String(message).slice(0, 254)) };
  lure.TargetData = [{ TargetID: new UUID(requireUuid(id, 'resident id')) }];
  circuit.sendMessage(lure, PacketFlags.Reliable);
  return { offered: idOf(id) };
}

/** The Shape you are wearing as parameter id -> weight, read from its asset. */
async function getShape(bot) {
  const { LLWearable } = require('@caspertech/node-metaverse');
  const cof = await currentOutfitFolder(bot);
  const link = (cof.items || []).find(
    (item) => item.inventoryType === INV_WEARABLE && wearableType(item) === 0,
  );
  if (!link) throw new Error('No shape is worn');
  const target = findItem(bot, idOf(link.assetID)) || link;
  const buffer = await bot.clientCommands.asset.downloadAsset(AssetType.Bodypart, target.assetID);
  const wearable = new LLWearable(Buffer.from(buffer).toString('utf8'));
  return {
    itemId: idOf(target.itemID),
    name: wearable.name || target.name,
    values: { ...wearable.parameters },
  };
}

/**
 * Save edited shape values as a NEW Shape in the Body Parts folder, then wear it. The original is left
 * untouched, so a bad edit can always be undone by wearing it again.
 */
async function saveShape(bot, region, { values, name } = {}) {
  const { LLWearable, InventoryType } = require('@caspertech/node-metaverse');
  if (!values || typeof values !== 'object') throw new Error('Shape values are required');
  const cof = await currentOutfitFolder(bot);
  const link = (cof.items || []).find(
    (item) => item.inventoryType === INV_WEARABLE && wearableType(item) === 0,
  );
  if (!link) throw new Error('No shape is worn');
  const target = findItem(bot, idOf(link.assetID)) || link;
  const buffer = await bot.clientCommands.asset.downloadAsset(AssetType.Bodypart, target.assetID);
  const wearable = new LLWearable(Buffer.from(buffer).toString('utf8'));
  for (const [id, weight] of Object.entries(values)) {
    const number = Number(weight);
    if (!Number.isFinite(number)) throw new Error(`Parameter ${id} is not a number`);
    wearable.parameters[Number(id)] = number;
  }
  const skeleton = bot.agent?.inventory?.main?.skeleton;
  const folder =
    skeleton && [...skeleton.values()].find((f) => f.typeDefault === FolderType.BodyPart);
  if (!folder) throw new Error('The Body Parts folder was not found');
  const title = String(name || `${wearable.name || 'Shape'} (edited)`).slice(0, 63);
  wearable.name = title;
  const created = await folder.uploadAsset(
    AssetType.Bodypart,
    InventoryType.Wearable,
    Buffer.from(wearable.toAsset()),
    title,
    'Edited in Linkpoint',
    target.flags,
  );
  await wearOne(bot, region, cof, created);
  await incrementCofVersion(region, cof);
  return { saved: title, ...(await updateAppearance(region, cof)) };
}

/** Dispatch AgentSetAppearance packet and trigger appearance capability updates. */
async function setAppearance(bot, region, { visualParams = {}, bakedTextures = {} } = {}) {
  const { circuit, agentID, sessionID } = session(bot, region);
  const msg = new AgentSetAppearanceMessage();
  const agentUuid = typeof agentID === 'string' ? new UUID(agentID) : agentID;
  const sessionUuid = typeof sessionID === 'string' ? new UUID(sessionID) : sessionID;

  msg.AgentData = {
    AgentID: agentUuid,
    SessionID: sessionUuid,
    SerialNum: Math.floor(Date.now() / 1000),
    Size: new Vector3(0.45, 0.6, 1.9),
  };

  const wearableData = [];
  for (let i = 0; i < 21; i++) {
    wearableData.push({
      CacheID: UUID.zero(),
      TextureIndex: i,
    });
  }
  msg.WearableData = wearableData;

  const visualParamData = [];
  for (let i = 0; i < 218; i++) {
    const val = Number(visualParams[i] ?? visualParams[String(i)] ?? 0);
    const clamped = Math.max(0, Math.min(255, Math.round(val > 1 ? val : val * 255)));
    visualParamData.push({ ParamValue: clamped });
  }
  msg.VisualParam = visualParamData;

  const textureEntry = new TextureEntry();
  const def = new TextureEntryFace(null);
  def.textureID = UUID.zero();
  def.rgba = Color4.white;
  def.repeatU = 1;
  def.repeatV = 1;
  def.offsetU = 0;
  def.offsetV = 0;
  def.rotation = 0;
  def.materialID = UUID.zero();
  textureEntry.defaultTexture = def;
  if (bakedTextures && typeof bakedTextures === 'object') {
    for (const [slot, id] of Object.entries(bakedTextures)) {
      const idx = BAKED_TEXTURE_SLOTS[String(slot).toLowerCase()];
      if (idx !== undefined && id) {
        try {
          textureEntry.createFace(idx);
          if (textureEntry.faces[idx]) {
            textureEntry.faces[idx].textureID = new UUID(String(id));
          }
        } catch {}
      }
    }
  }
  msg.ObjectData = { TextureEntry: textureEntry.toBuffer() };

  circuit.sendMessage(msg, PacketFlags.Reliable);

  const cof = await currentOutfitFolder(bot).catch(() => null);
  let capResult = { baked: false };
  if (cof) {
    capResult = await updateAppearance(region, cof);
  }

  return { dispatched: true, agentSetAppearanceSent: true, ...capResult };
}

/**
 * Save currently worn items as a new outfit folder under My Outfits.
 * Resolves My Outfits, creates a subfolder, and links all selected worn items into it.
 */
async function saveOutfitAs(bot, region, { name, itemIds } = {}) {
  const folderName = String(name || '')
    .trim()
    .slice(0, 63);
  if (!folderName) throw new Error('Outfit name is required');

  const skeleton = bot.agent?.inventory?.main?.skeleton;
  const myOutfits =
    skeleton &&
    [...skeleton.values()].find(
      (f) => f.typeDefault === FolderType.MyOutfits || f.name === 'My Outfits',
    );
  if (!myOutfits) throw new Error('The My Outfits folder was not found');

  if (skeleton) {
    const existing = [...skeleton.values()].find(
      (f) =>
        idOf(f.parentID) === idOf(myOutfits.folderID) &&
        String(f.name || '')
          .trim()
          .toLowerCase() === folderName.toLowerCase(),
    );
    if (existing) throw new Error('An outfit with that name already exists');
  }

  const { circuit, agentID, sessionID } = session(bot, region);
  const newFolderId = UUID.random();

  const createMsg = new CreateInventoryFolderMessage();
  createMsg.AgentData = { AgentID: agentID, SessionID: sessionID };
  createMsg.FolderData = {
    FolderID: newFolderId,
    ParentID:
      typeof myOutfits.folderID === 'string' ? new UUID(myOutfits.folderID) : myOutfits.folderID,
    Type: FolderType.Outfit,
    Name: Utils.StringToBuffer(folderName),
  };
  const ack = circuit.sendMessage(createMsg, PacketFlags.Reliable);
  if (typeof circuit.waitForAck === 'function') {
    try {
      await circuit.waitForAck(ack, 5000);
    } catch {
      /* ack timeout is non-fatal */
    }
  }

  const newFolder = new InventoryFolder(
    myOutfits.library ?? 0,
    bot.agent?.inventory?.main,
    bot.agent,
  );
  newFolder.typeDefault = FolderType.Outfit;
  newFolder.version = 1;
  newFolder.name = folderName;
  newFolder.folderID = newFolderId;
  newFolder.parentID = myOutfits.folderID;
  newFolder.items = [];
  newFolder.folders = [];

  if (Array.isArray(myOutfits.folders)) {
    myOutfits.folders.push(newFolder);
  }
  if (skeleton) {
    skeleton.set(idOf(newFolderId), newFolder);
  }

  const cof = await currentOutfitFolder(bot);
  const wornList = cof.items || [];

  const targetIds =
    Array.isArray(itemIds) && itemIds.length > 0 ? new Set(itemIds.map((id) => idOf(id))) : null;

  const itemsToSave = targetIds
    ? wornList.filter(
        (item) => targetIds.has(idOf(item.itemID)) || targetIds.has(idOf(item.assetID)),
      )
    : wornList;

  let savedCount = 0;
  const failedItemIds = [];

  for (const link of itemsToSave) {
    const hasValidAssetId = UUID_PATTERN.test(String(link.assetID || ''));
    const targetItem = hasValidAssetId ? findItem(bot, idOf(link.assetID)) : link;
    const resolvedItem = targetItem || link;
    const hasValidItemId = UUID_PATTERN.test(String(resolvedItem.itemID || ''));
    const itemToLink = {
      itemID: hasValidItemId
        ? typeof resolvedItem.itemID === 'string'
          ? new UUID(resolvedItem.itemID)
          : resolvedItem.itemID
        : hasValidAssetId
          ? new UUID(link.assetID.toString())
          : UUID.random(),
      inventoryType: resolvedItem.inventoryType ?? link.inventoryType,
      name: resolvedItem.name || link.name || '',
      description: resolvedItem.description || link.description || '',
      flags: resolvedItem.flags ?? link.flags,
    };

    try {
      const createdItemId = await addLink(bot, region, newFolder, itemToLink);
      const linkRecord = {
        itemID: createdItemId || UUID.random(),
        assetID: itemToLink.itemID,
        inventoryType: itemToLink.inventoryType,
        name: itemToLink.name,
        description: itemToLink.description,
        flags: itemToLink.flags,
      };
      newFolder.items.push(linkRecord);
      if (bot.agent?.inventory?.main?.itemsByID) {
        bot.agent.inventory.main.itemsByID.set(idOf(linkRecord.itemID), linkRecord);
      }
      savedCount++;
    } catch {
      failedItemIds.push(idOf(link.itemID));
    }
  }

  return {
    folderId: idOf(newFolderId),
    itemCount: savedCount,
    failedCount: failedItemIds.length,
    failedItemIds,
  };
}

module.exports = {
  wearItem,
  removeWorn,
  wearOutfit,
  detachAttachment,
  offerTeleport,
  getShape,
  saveShape,
  saveOutfitAs,
  updateAppearance,
  incrementCofVersion,
  setAppearance,
  BAKED_TEXTURE_SLOTS,
  SINGLE_SLOT,
  BODY_PART,
};
