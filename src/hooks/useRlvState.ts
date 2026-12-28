import { useEffect, useState } from 'react';
import { app } from '../linkpoint/app';
import { RLV_STRINGS } from '../linkpoint/rlv-data';

export interface RlvUiState {
  enabled: boolean;
  canShowLocation: boolean;
  canShowWorldMap: boolean;
  canShowMiniMap: boolean;
  canShowNearbyAgents: boolean;
  canShowInventory: boolean;
  canShowNames: boolean;
  canViewNotecard: boolean;
  canPreviewTextures: boolean;
  canPlayGestures: boolean;
  canBuild: boolean;
  canRez: boolean;
  canPayAvatar: boolean;
  canPayObject: boolean;
  canTeleportLocation: boolean;
  canTeleportLandmark: boolean;
  canRemoveOutfit: boolean;
  canAddOutfit: boolean;
  canDetach: boolean;
  canStand: boolean;
  canSit: boolean;
  canFly: boolean;
  canChangeActiveGroup: boolean;
  revision: number;
}

function readRlvSnapshot(revision: number): RlvUiState {
  const rlv = app.rlv;
  const handler = rlv?.handler;
  const enabled = Boolean(handler?.isEnabled());
  if (!enabled || !handler) {
    return {
      enabled: false,
      canShowLocation: true,
      canShowWorldMap: true,
      canShowMiniMap: true,
      canShowNearbyAgents: true,
      canShowInventory: true,
      canShowNames: true,
      canViewNotecard: true,
      canPreviewTextures: true,
      canPlayGestures: true,
      canBuild: true,
      canRez: true,
      canPayAvatar: true,
      canPayObject: true,
      canTeleportLocation: true,
      canTeleportLandmark: true,
      canRemoveOutfit: true,
      canAddOutfit: true,
      canDetach: true,
      canStand: true,
      canSit: true,
      canFly: true,
      canChangeActiveGroup: true,
      revision,
    };
  }

  return {
    enabled: true,
    canShowLocation: handler.canShowLocation(),
    canShowWorldMap: handler.canShowWorldMap(),
    canShowMiniMap: handler.canShowMiniMap(),
    canShowNearbyAgents: handler.canShowNearbyAgents(),
    canShowInventory: handler.canShowInventory(),
    canShowNames: handler.canShowName(),
    canViewNotecard: rlv.canViewNotecard(),
    canPreviewTextures: handler.canPreviewTextures(),
    canPlayGestures: handler.canPlayGestures(),
    canBuild: handler.canBuild(),
    canRez: handler.canRez(),
    canPayAvatar: handler.canPayAvatar(),
    canPayObject: handler.canPayObject(),
    canTeleportLocation: handler.canTeleportToLocation(''),
    canTeleportLandmark: handler.canTeleportToLandmark(),
    canRemoveOutfit: rlv.canRemoveOutfit(),
    canAddOutfit: rlv.canAddOutfit(),
    canDetach: rlv.canDetach(),
    canStand: handler.canStand(),
    canSit: rlv.canSit(),
    canFly: handler.canFly(),
    canChangeActiveGroup: handler.canChangeActiveGroup(),
    revision,
  };
}

/**
 * Reactive React hook subscribing to live RLVa restriction changes on `app.rlv.handler`.
 */
export function useRlvState(): RlvUiState {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const handler = app.rlv?.handler;
    if (!handler) return undefined;
    const bump = () => setRevision((v) => v + 1);
    const events = ['enabled', 'reset', 'clear', 'behaviour', 'toggle'];
    events.forEach((ev) => handler.on(ev, bump));
    return () => {
      events.forEach((ev) => handler.off(ev, bump));
    };
  }, []);

  return readRlvSnapshot(revision);
}

/** Returns either the resident's real name or a deterministic RLVa anonym when `@shownames=n` applies. */
export function maskRlvName(agentId: string | undefined, rawName: string): string {
  const handler = app.rlv?.handler;
  if (!handler?.isEnabled()) return rawName;
  if (handler.canShowName(agentId || '')) return rawName;
  return handler.anonym(rawName || agentId || 'Resident');
}

export { RLV_STRINGS };
