/**
 * Interactions the simulator asks the user to answer: script dialogs (llDialog,
 * llTextBox) and teleport lures. Shared by the web server and the Electron
 * session so both serialize events and answer them identically.
 *
 * node-metaverse hands us event objects that the library later needs back to
 * reply (`respondToScriptDialog(event, index)`, `acceptTeleport(lure)`). The
 * client only ever sees a plain description plus an opaque id; the original
 * events stay here in `PendingInteractions`.
 *
 * Behaviour follows Lumiya's HandleScriptDialog: a button labelled
 * `!!llTextBox!!` turns the dialog into a text box, and the typed text is sent
 * back as the label of that button.
 */

const { randomUUID } = require('node:crypto');

const TEXT_BOX_MARKER = '!!llTextBox!!';
/** A ScriptDialogReply label is a single-byte-length-prefixed field, so 255 UTF-8 bytes at most. */
const MAX_REPLY_BYTES = 255;
/** Unanswered interactions kept per session; the oldest are dropped past this. */
const MAX_PENDING = 50;

const idString = (value) =>
  value && typeof value.toString === 'function' ? value.toString() : null;
/** A finite number from a number or numeric string; anything else (null, '', booleans, objects) is treated as missing. */
const finiteOr = (value, fallback) => {
  const usable = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  return usable && Number.isFinite(Number(value)) ? Number(value) : fallback;
};

function vectorArray(value) {
  if (!value) return null;
  const get = (axis) =>
    typeof value[axis] === 'number'
      ? value[axis]
      : typeof value[`get${axis.toUpperCase()}`] === 'function'
        ? value[`get${axis.toUpperCase()}`]()
        : NaN;
  const out = [get('x'), get('y'), get('z')];
  return out.every(Number.isFinite) ? out : null;
}

/** Describe a ScriptDialogEvent for the client. */
function serializeScriptDialog(event) {
  const buttons = Array.isArray(event.Buttons) ? event.Buttons.map(String) : [];
  const textBoxIndex = buttons.indexOf(TEXT_BOX_MARKER);
  const owner = [event.FirstName, event.LastName].filter(Boolean).join(' ').trim();
  return {
    objectId: idString(event.ObjectID),
    objectName: String(event.ObjectName || ''),
    ownerName: owner,
    message: String(event.Message || ''),
    channel: finiteOr(event.ChatChannel, 0),
    imageId: idString(event.ImageID),
    buttons,
    textBox: textBoxIndex !== -1,
    textBoxIndex,
  };
}

/** Describe a LureEvent (teleport offer) for the client. */
function serializeLure(event) {
  const sessionId = idString(
    event.sessionID || event.sessionId || event.invitingSessionId || event.session_id,
  );
  return {
    fromId: idString(event.from || event.fromId || event.agentID || event.agentId),
    fromName: String(event.fromName || ''),
    message: String(event.lureMessage || ''),
    regionId: idString(event.regionID),
    ...(sessionId ? { sessionId } : {}),
    position: vectorArray(event.position),
    gridX: finiteOr(event.gridX, null),
    gridY: finiteOr(event.gridY, null),
  };
}

/** Describe a GroupNoticeEvent. Notices need no answer, so nothing is kept for them. */
function serializeGroupNotice(event) {
  const rawHasAttachment = event.hasAttachment ?? event.HasAttachment ?? event.has_attachment;
  const attachmentItemId = idString(
    event.attachmentItemId ??
      event.AttachmentItemID ??
      event.attachment_item_id ??
      event.attachmentItemID,
  );
  const attachmentName =
    event.attachmentName != null
      ? String(event.attachmentName)
      : event.AttachmentName != null
        ? String(event.AttachmentName)
        : event.attachment_name != null
          ? String(event.attachment_name)
          : null;
  const attachmentType = finiteOr(
    event.attachmentType ?? event.AttachmentType ?? event.attachment_type,
    null,
  );
  const attachmentOwnerId = idString(
    event.attachmentOwnerId ??
      event.AttachmentOwnerID ??
      event.attachment_owner_id ??
      event.attachmentOwnerID,
  );

  const hasAttachment = Boolean(
    rawHasAttachment ?? (attachmentItemId || attachmentName || attachmentType !== null),
  );

  return {
    groupId: idString(event.groupID ?? event.groupId ?? event.group_id),
    fromId: idString(event.from ?? event.fromId ?? event.from_id),
    fromName: String(event.fromName || event.from_name || 'Resident'),
    subject: String(event.subject || 'Group Notice'),
    message: String(event.message || ''),
    hasAttachment,
    attachmentName: hasAttachment ? attachmentName || null : null,
    attachmentItemId: hasAttachment ? attachmentItemId : null,
    attachmentType: hasAttachment ? attachmentType : null,
    attachmentOwnerId: hasAttachment ? attachmentOwnerId : null,
  };
}

/** Describe an InventoryOfferedEvent for the client. */
function serializeInventoryOffer(event) {
  return {
    fromId: idString(event.from),
    fromName: String(event.fromName || 'Resident'),
    requestId: idString(event.requestID),
    message: String(event.message || ''),
    type: event.type !== undefined ? event.type : 0,
  };
}

/** Describe a GroupInviteEvent for the client. */
function serializeGroupInvite(event) {
  return {
    fromId: idString(event.from),
    fromName: String(event.fromName || 'Resident'),
    message: String(event.message || ''),
    inviteId: idString(event.inviteID),
  };
}

/**
 * Original events awaiting an answer, keyed by an opaque id. Bounded, and
 * cleared when the session closes.
 */
class PendingInteractions {
  constructor(max = MAX_PENDING) {
    this.max = max;
    this.items = new Map();
  }

  /** Remember `event` and return the id the client uses to answer it. */
  add(kind, event) {
    const id = randomUUID();
    this.items.set(id, { kind, event });
    while (this.items.size > this.max) this.items.delete(this.items.keys().next().value);
    return id;
  }

  /** The stored event for `id`, which must be of `kind`. Throws if it is unknown or already answered. */
  get(kind, id) {
    const entry = typeof id === 'string' ? this.items.get(id) : undefined;
    if (!entry || entry.kind !== kind) throw new Error('That request is no longer pending');
    return entry.event;
  }

  /** Forget `id`. Returns whether it was pending. */
  remove(id) {
    return this.items.delete(id);
  }

  clear() {
    this.items.clear();
  }

  get size() {
    return this.items.size;
  }
}

function commands(bot) {
  if (!bot || !bot.clientCommands) throw new Error('Not connected to a simulator');
  return bot.clientCommands;
}

/**
 * Answer a script dialog. Pass `buttonIndex` for a button dialog, or `text` for a
 * text box. The dialog stays pending if the grid does not acknowledge, so the
 * user can retry.
 */
async function respondScriptDialog(bot, pending, params) {
  const event = pending.get('script-dialog', params && params.id);
  const buttons = Array.isArray(event.Buttons) ? event.Buttons.map(String) : [];
  const textBoxIndex = buttons.indexOf(TEXT_BOX_MARKER);
  let reply;
  let index;
  if (textBoxIndex !== -1) {
    if (typeof params.text !== 'string' || params.text.length === 0)
      throw new Error('Enter some text to send');
    if (Buffer.byteLength(params.text, 'utf8') > MAX_REPLY_BYTES)
      throw new Error(`The reply is too long (${MAX_REPLY_BYTES} bytes at most)`);
    index = textBoxIndex;
    reply = params.text;
  } else {
    index = params.buttonIndex;
    if (!Number.isInteger(index) || index < 0 || index >= buttons.length)
      throw new Error('That button does not exist');
    reply = buttons[index];
  }
  // The library sends `Buttons[index]` as the reply label, so give it a copy whose label is the answer.
  const labels = buttons.slice();
  labels[index] = reply;
  await commands(bot).comms.respondToScriptDialog(
    { ObjectID: event.ObjectID, ChatChannel: event.ChatChannel, Buttons: labels },
    index,
  );
  pending.remove(params.id);
  return { answered: true };
}

/** Accept a teleport lure and wait for the grid's teleport result. */
async function acceptLure(bot, pending, params) {
  const lure = pending.get('lure', params && params.id);
  const result = await commands(bot).teleport.acceptTeleport(lure);
  pending.remove(params.id);
  return { accepted: true, message: result && result.message ? String(result.message) : '' };
}

const IM_DIALOG_INVENTORY_DECLINED = 6;
const IM_DIALOG_TASK_INVENTORY_OFFERED = 9;
const IM_DIALOG_TASK_INVENTORY_DECLINED = 11;
const IM_DIALOG_LURE_DECLINED = 24;

function resolveInventoryDeclineDialog(offer, params) {
  if (
    params?.fromObject ||
    params?.fromTask ||
    params?.isTask ||
    offer?.fromObject ||
    offer?.fromTask ||
    offer?.isTask ||
    offer?.dialog === IM_DIALOG_TASK_INVENTORY_OFFERED ||
    offer?.type === IM_DIALOG_TASK_INVENTORY_OFFERED
  ) {
    return IM_DIALOG_TASK_INVENTORY_DECLINED;
  }
  return IM_DIALOG_INVENTORY_DECLINED;
}

/** Decline a teleport lure by sending ImprovedInstantMessage dialog 24 (DenyTeleport / LURE_DECLINED). */
async function declineLure(bot, pending, params) {
  const lure = pending.get('lure', params && params.id);
  const senderId =
    idString(lure.from || lure.fromId || lure.agentID || lure.agentId) || params?.agentId || '';
  const sessionId =
    idString(
      lure.lureID || lure.lureId || lure.sessionID || lure.sessionId || lure.invitingSessionId,
    ) ||
    params?.sessionId ||
    '';

  const comms = commands(bot).comms;
  if (senderId && comms) {
    try {
      if (typeof comms.sendImprovedInstantMessage === 'function') {
        await comms.sendImprovedInstantMessage({
          to: senderId,
          recipientId: senderId,
          toAgentId: senderId,
          dialog: IM_DIALOG_LURE_DECLINED,
          id: sessionId,
          sessionId,
          message: 'Teleport offer declined',
        });
      } else if (typeof comms.sendInstantMessage === 'function') {
        await comms.sendInstantMessage(
          senderId,
          'Teleport offer declined',
          IM_DIALOG_LURE_DECLINED,
        );
      }
    } catch {
      // Ignore network/messaging error during decline, still remove lure locally
    }
  } else {
    const circuit = bot?.currentRegion?.circuit || bot?.circuit;
    if (senderId && circuit && typeof circuit.sendMessage === 'function') {
      try {
        const { UUID, Utils } = require('@caspertech/node-metaverse');
        const {
          ImprovedInstantMessageMessage,
        } = require('@caspertech/node-metaverse/dist/lib/classes/messages/ImprovedInstantMessage');
        const { PacketFlags } = require('@caspertech/node-metaverse/dist/lib/enums/PacketFlags');
        const im = new ImprovedInstantMessageMessage();
        im.AgentData = {
          AgentID: bot?.agent?.agentID ? new UUID(String(bot.agent.agentID)) : UUID.zero(),
          SessionID: circuit.sessionID ? new UUID(String(circuit.sessionID)) : UUID.zero(),
        };
        im.MessageBlock = {
          FromGroup: false,
          ToAgentID: new UUID(senderId),
          ParentEstateID: 0,
          RegionID: UUID.zero(),
          Position: { x: 0, y: 0, z: 0 },
          Offline: 0,
          Dialog: IM_DIALOG_LURE_DECLINED,
          ID: sessionId ? new UUID(sessionId) : UUID.zero(),
          Timestamp: Math.floor(Date.now() / 1000),
          FromAgentName: Utils.StringToBuffer(''),
          Message: Utils.StringToBuffer('Teleport offer declined'),
          BinaryBucket: Buffer.alloc(0),
        };
        circuit.sendMessage(im, PacketFlags?.Reliable ?? 0x40);
      } catch {
        // Ignore network packet errors during decline
      }
    }
  }

  if (lure) lure.status = 'declined';
  pending.remove(params.id);
  return { declined: true };
}

/** Accept an inventory offer. */
async function acceptInventoryOffer(bot, pending, params) {
  const offer = pending.get('inventory-offer', params && params.id);
  if (
    commands(bot).inventory &&
    typeof commands(bot).inventory.acceptInventoryOffer === 'function'
  ) {
    await commands(bot).inventory.acceptInventoryOffer(offer);
  }
  pending.remove(params.id);
  return { accepted: true };
}

/** Accept a group invite. */
async function acceptGroupInvite(bot, pending, params) {
  const invite = pending.get('group-invite', params && params.id);
  if (commands(bot).groups && typeof commands(bot).groups.acceptGroupInvite === 'function') {
    await commands(bot).groups.acceptGroupInvite(invite);
  }
  pending.remove(params.id);
  return { accepted: true };
}

/** Accept a group notice attachment. */
async function acceptGroupNoticeAttachment(bot, pending, params = {}) {
  let noticeEvent = null;
  if (params && params.id && pending.items?.has?.(params.id)) {
    try {
      noticeEvent = pending.get('group-notice', params.id);
    } catch {}
  }
  const groupId = idString(params.groupId || noticeEvent?.groupID || noticeEvent?.groupId);
  const attachmentItemId = idString(
    params.attachmentItemId || noticeEvent?.attachmentItemId || noticeEvent?.AttachmentItemID,
  );
  const attachmentOwnerId = idString(
    params.attachmentOwnerId || noticeEvent?.attachmentOwnerId || noticeEvent?.AttachmentOwnerID,
  );
  const folderId = idString(params.folderId);

  const cmd = commands(bot);
  if (cmd.groups && typeof cmd.groups.acceptGroupNoticeAttachment === 'function') {
    await cmd.groups.acceptGroupNoticeAttachment({
      groupId,
      attachmentItemId,
      attachmentOwnerId,
      folderId,
      ...params,
    });
  } else if (cmd.inventory && typeof cmd.inventory.acceptGroupNoticeAttachment === 'function') {
    await cmd.inventory.acceptGroupNoticeAttachment({
      groupId,
      attachmentItemId,
      attachmentOwnerId,
      folderId,
      ...params,
    });
  }
  if (params && params.id) {
    pending.remove(params.id);
  }
  return { accepted: true, groupId: groupId || null, attachmentItemId: attachmentItemId || null };
}

/** Decline an inventory offer using dialog 6 (InventoryDeclined) or 11 (TaskInventoryDeclined). */
async function declineInventoryOffer(bot, pending, params) {
  let offer = null;
  if (params && params.id && pending && typeof pending.get === 'function') {
    try {
      offer = pending.get('inventory-offer', params.id);
    } catch {
      // Offer may already be removed or of a different kind
    }
  }
  const senderId = idString(offer && (offer.from || offer.fromId || offer.fromID));
  const declineDialog = resolveInventoryDeclineDialog(offer, params);

  try {
    const cmd = commands(bot);
    if (cmd.inventory && typeof cmd.inventory.declineInventoryOffer === 'function') {
      await cmd.inventory.declineInventoryOffer(offer);
    } else if (cmd.inventory && typeof cmd.inventory.respondToInventoryOffer === 'function') {
      await cmd.inventory.respondToInventoryOffer(offer, declineDialog);
    } else if (cmd.comms && typeof cmd.comms.sendImprovedInstantMessage === 'function') {
      await cmd.comms.sendImprovedInstantMessage({
        to: senderId,
        recipientId: senderId,
        toAgentId: senderId,
        dialog: declineDialog,
        id: idString(offer && (offer.requestID || offer.requestId || offer.id)) || '',
        message: (offer && offer.message) || '',
      });
    } else if (cmd.comms && typeof cmd.comms.sendInstantMessage === 'function' && senderId) {
      await cmd.comms.sendInstantMessage(senderId, '', declineDialog);
    } else {
      console.warn(
        '[sl-interactions] Unable to send inventory decline packet: missing network dispatch interface',
      );
    }
  } catch (err) {
    console.warn('[sl-interactions] Failed to send inventory decline packet:', err);
  } finally {
    if (params && params.id && pending && typeof pending.remove === 'function') {
      pending.remove(params.id);
    }
  }

  return { declined: true };
}

/** Decline a group invite. */
async function declineGroupInvite(bot, pending, params) {
  if (params && params.id) {
    pending.remove(params.id);
  }
  return { declined: true };
}

/**
 * Dismiss an interaction locally.
 */
function dismissInteraction(pending, params) {
  if (!params || typeof params.id !== 'string') throw new Error('An interaction id is required');
  return { dismissed: pending.remove(params.id) };
}

/**
 * Subscribe to the library's script dialog, lure, inventory offer, and group invite events. `send(type, data)` is
 * the backend's event sink. Returns the subscriptions so the caller can drop them.
 */
function subscribeInteractions(events, pending, send) {
  const subscriptions = [];
  const watch = (subject, kind, serialize) => {
    if (!subject || typeof subject.subscribe !== 'function') return;
    subscriptions.push(
      subject.subscribe((event) => {
        const id = pending.add(kind, event);
        send(kind, { id, receivedAt: Date.now(), ...serialize(event) });
      }),
    );
  };
  watch(events.onScriptDialog, 'script-dialog', serializeScriptDialog);
  watch(events.onLure, 'lure', serializeLure);
  watch(events.onInventoryOffered, 'inventory-offer', serializeInventoryOffer);
  watch(events.onGroupInvite, 'group-invite', serializeGroupInvite);

  if (events.onGroupNotice && typeof events.onGroupNotice.subscribe === 'function') {
    subscriptions.push(
      events.onGroupNotice.subscribe((event) => {
        send('group-notice', {
          id: randomUUID(),
          timestamp: Date.now(),
          ...serializeGroupNotice(event),
        });
      }),
    );
  }
  return subscriptions;
}

module.exports = {
  TEXT_BOX_MARKER,
  MAX_REPLY_BYTES,
  MAX_PENDING,
  serializeScriptDialog,
  serializeLure,
  serializeGroupNotice,
  serializeInventoryOffer,
  serializeGroupInvite,
  PendingInteractions,
  subscribeInteractions,
  respondScriptDialog,
  acceptLure,
  declineLure,
  acceptInventoryOffer,
  declineInventoryOffer,
  acceptGroupInvite,
  declineGroupInvite,
  acceptGroupNoticeAttachment,
  dismissInteraction,
};
