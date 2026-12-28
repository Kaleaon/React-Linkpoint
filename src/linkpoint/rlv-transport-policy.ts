/**
 * Central RLVa transport policy interceptor for SLBridge.call().
 *
 * Enforces active RLVa restrictions at the transport boundary so no viewer screen
 * or manager can bypass outfit, attachment, touch, edit, rez, inventory, notecard,
 * landmark, map, group, gesture, teleport, or payment restrictions.
 */
import type { RlvController } from './rlv';
import type { RlvObjectInfo } from './rlv-handler';
import { RLV_STRINGS } from './rlv-data';

export interface RlvTransportPolicyDeps {
  rlv: RlvController;
  resolveObjectInfo?: (idOrLocalId: string | number) => RlvObjectInfo | null;
  getAgentPositionGlobal?: () => readonly [number, number, number] | null;
  getCurrentRegionName?: () => string | null;
  getRegionOriginMeters?: () => readonly [number, number];
  isInternalRlvReply?: () => boolean;
}

function fallbackObjectInfo(id: string): RlvObjectInfo {
  return {
    id,
    rootId: id,
    isAttachment: false,
    isHud: false,
    isOwnedByYou: false,
    isVolume: true,
    distanceSquared: 0,
  };
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function extractObjectIds(params?: Record<string, unknown>): Array<string | number> {
  if (!params) return [];
  const ids: Array<string | number> = [];
  const direct = params.id ?? params.objectId ?? params.localId;
  if (typeof direct === 'string' || typeof direct === 'number') {
    ids.push(direct);
  }
  const arrays = [params.objectLocalIds, params.objectIds, params.ids];
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === 'string' || typeof item === 'number') ids.push(item);
    }
  }
  if (Array.isArray(params.objects)) {
    for (const obj of params.objects) {
      if (obj && typeof obj === 'object') {
        const oid = (obj as any).id ?? (obj as any).objectId ?? (obj as any).localId;
        if (typeof oid === 'string' || typeof oid === 'number') ids.push(oid);
      }
    }
  }
  return ids;
}

export function createRlvTransportPolicy(deps: RlvTransportPolicyDeps) {
  const { rlv } = deps;
  const handler = rlv.handler;

  const resolveInfo = (idOrLocalId?: string | number | null): RlvObjectInfo => {
    if (idOrLocalId !== undefined && idOrLocalId !== null && String(idOrLocalId).trim() !== '') {
      const resolved = deps.resolveObjectInfo?.(idOrLocalId);
      if (resolved) return resolved;
      return fallbackObjectInfo(String(idOrLocalId));
    }
    return fallbackObjectInfo('unknown');
  };

  return (method: string, params?: Record<string, unknown>): string | null => {
    if (!handler.isEnabled()) return null;

    const currentObject = handler.getCurrentObject();

    switch (method) {
      // ---- Teleport & Movement ----
      case 'teleport': {
        const isLandmark = Boolean(params?.isLandmark || params?.landmarkId);
        if (isLandmark) {
          if (!handler.canTeleportToLandmark()) return RLV_STRINGS.blockedTeleport;
          return null;
        }
        if (!handler.canTeleportToLocation(currentObject)) {
          return RLV_STRINGS.blockedTeleport;
        }
        const region = asString(params?.region);
        const currentRegion = deps.getCurrentRegionName?.();
        const fromGlobal = deps.getAgentPositionGlobal?.();
        if (
          fromGlobal &&
          region &&
          currentRegion &&
          region.toLowerCase() === currentRegion.toLowerCase() &&
          typeof params?.x === 'number' &&
          typeof params?.y === 'number' &&
          typeof params?.z === 'number'
        ) {
          const [ox, oy] = deps.getRegionOriginMeters?.() ?? [0, 0];
          const toGlobal: [number, number, number] = [ox + params.x, oy + params.y, params.z];
          if (!handler.canTeleportToLocal(fromGlobal, toGlobal, currentObject)) {
            return RLV_STRINGS.blockedTeleport;
          }
        }
        return null;
      }

      case 'teleportHome':
        return handler.canTeleportToLocation(currentObject) ? null : RLV_STRINGS.blockedTeleport;

      case 'acceptLure': {
        const senderId = asString(params?.senderId);
        if (senderId) {
          return handler.canAcceptTpOffer(senderId) ? null : RLV_STRINGS.blockedTeleport;
        }
        return !handler.hasBehaviour('tplure') && handler.canStand(currentObject)
          ? null
          : RLV_STRINGS.blockedTeleport;
      }

      case 'sit': {
        const targetId = params?.id;
        if (typeof targetId === 'string' && targetId.trim()) {
          return handler.canSit(resolveInfo(targetId)) ? null : RLV_STRINGS.blockedGeneric;
        }
        return handler.canGroundSit(currentObject) ? null : RLV_STRINGS.blockedGeneric;
      }

      case 'stand':
        return handler.canStand(currentObject) ? null : RLV_STRINGS.blockedGeneric;

      // ---- Outfit & Attachments ----
      case 'detachAttachment': {
        const id = asString(params?.id);
        const point = asString(params?.attachmentPoint || params?.name);
        if (
          handler.hasBehaviour('detach') ||
          handler.hasBehaviour('remattach') ||
          !rlv.canDetach(point || undefined, id || undefined)
        ) {
          return RLV_STRINGS.blockedGeneric;
        }
        return null;
      }

      case 'removeWorn': {
        const linkId = asString(params?.linkId);
        const wearableType = asString(params?.wearableType || params?.category);
        if (
          !rlv.canRemoveOutfit(wearableType || undefined) ||
          handler.hasBehaviour('detach') ||
          handler.hasBehaviour('remattach') ||
          (linkId && !rlv.canDetach(wearableType || undefined, linkId))
        ) {
          return RLV_STRINGS.blockedGeneric;
        }
        return null;
      }

      case 'wearItem': {
        const wearableType = asString(params?.wearableType || params?.category);
        if (
          !rlv.canAddOutfit(wearableType || undefined) ||
          handler.hasBehaviour('addattach') ||
          handler.hasBehaviour('addoutfit')
        ) {
          return RLV_STRINGS.blockedGeneric;
        }
        return null;
      }

      case 'wearOutfit': {
        if (
          !rlv.canRemoveOutfit() ||
          !rlv.canAddOutfit() ||
          handler.hasBehaviour('detach') ||
          handler.hasBehaviour('remattach') ||
          handler.hasBehaviour('addattach')
        ) {
          return RLV_STRINGS.blockedGeneric;
        }
        return null;
      }

      // ---- Touch & Object Interaction ----
      case 'touchObject': {
        const target = params?.id ?? params?.localId;
        const info = resolveInfo(
          typeof target === 'string' || typeof target === 'number' ? target : undefined,
        );
        if (!handler.canInteract(info) || !handler.canTouch(info)) {
          return RLV_STRINGS.blockedGeneric;
        }
        return null;
      }

      // ---- Build, Rez & Object Editing ----
      case 'addObject':
        return handler.canRez() && handler.canBuild() ? null : RLV_STRINGS.blockedGeneric;

      case 'updatePrimParams':
      case 'linkObjects':
      case 'delinkObjects':
      case 'deleteObject':
      case 'commitObjectTransaction':
      case 'streamObjectDelta':
      case 'commitObjectTransform': {
        const targets = extractObjectIds(params);
        if (targets.length === 0) {
          return handler.canEdit(fallbackObjectInfo('unknown')) ? null : RLV_STRINGS.blockedGeneric;
        }
        for (const target of targets) {
          if (!handler.canEdit(resolveInfo(target))) {
            return RLV_STRINGS.blockedGeneric;
          }
        }
        return null;
      }

      // ---- Inventory, Notecards & Landmarks ----
      case 'getInventory':
      case 'createInventoryFolder':
      case 'removeInventoryItem':
      case 'removeInventoryFolder':
      case 'purgeInventoryTrash':
      case 'updateInventoryItems':
        return handler.canShowInventory() ? null : RLV_STRINGS.blockedGeneric;

      case 'giveInventory': {
        const recipientId = asString(params?.recipientId || params?.targetId || params?.agentId);
        return handler.canGiveInventory(recipientId || undefined)
          ? null
          : RLV_STRINGS.blockedGeneric;
      }

      case 'fetchNotecard':
      case 'saveNotecard':
        return !handler.hasBehaviour('viewnote') ? null : RLV_STRINGS.blockedGeneric;

      case 'createLandmark':
        return handler.canShowLocation() ? null : RLV_STRINGS.blockedGeneric;

      // ---- Payments & Economy ----
      case 'payObject':
      case 'requestPayPrice':
      case 'buyParcel':
      case 'buyParcelPass':
        return handler.canPayObject() ? null : RLV_STRINGS.blockedGeneric;

      case 'payAvatar':
        return handler.canPayAvatar() ? null : RLV_STRINGS.blockedGeneric;

      // ---- Maps, Groups & Gestures ----
      case 'getMapBlocks':
        return handler.canShowWorldMap() && handler.canShowLocation()
          ? null
          : RLV_STRINGS.blockedGeneric;

      case 'activateGroup':
        return handler.canChangeActiveGroup(currentObject) ? null : RLV_STRINGS.blockedGeneric;

      case 'activateGesture':
      case 'activateGestures':
      case 'triggerGestureSound':
        return handler.canPlayGestures() ? null : RLV_STRINGS.blockedGeneric;

      // ---- Chat & IMs (defense-in-depth at transport layer) ----
      case 'sendInstantMessage': {
        const recipientId = asString(params?.recipientId || params?.to || params?.targetId);
        if (recipientId) {
          return handler.canSendIM(recipientId) ? null : RLV_STRINGS.blockedSendIm;
        }
        return !handler.hasBehaviour('sendim') ? null : RLV_STRINGS.blockedSendIm;
      }

      case 'sendChat': {
        if (deps.isInternalRlvReply?.()) return null;
        const channel = Number(params?.channel ?? 0);
        if (Number.isFinite(channel) && channel !== 0 && !handler.canSendChannel(channel)) {
          return RLV_STRINGS.blockedGeneric;
        }
        if (channel === 0 && handler.hasBehaviour('sendchat')) {
          const msg = asString(params?.message);
          const isEmote = msg.startsWith('/me ') || msg.startsWith("/me'");
          if (!isEmote || handler.hasBehaviour('emote')) {
            return RLV_STRINGS.blockedGeneric;
          }
        }
        return null;
      }

      default:
        return null;
    }
  };
}
