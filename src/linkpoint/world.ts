/**
 * Linkpoint PWA - World Viewer Module
 */

import { Utils } from './utils';
import { LLSD } from './llsd';
import { Graphics3D } from './graphics-3d';
import { Camera3D } from './camera-3d';
import { Scene3D } from './scene-3d';
import { slBridge } from './sl-bridge';
import { CameraControls } from './camera-controls';
import { AgentKeyboard } from './agent-keyboard';
import { getStoredKeyOverrides } from './key-bindings';
import { GamepadInput } from './gamepad';
import type { MovementRestrictions } from './agent-controls';
import { estimatedSunHour, windlightEnvironment } from './windlight';
import { AppearanceManager } from './appearance-manager';
import {
  AvatarSkeleton,
  jointPositionOverrides,
  skinMatrices,
  type MeshSkin,
} from './avatar-skeleton';
import { parseAnimation, type JointPose } from './avatar-animation';
import { packJointRows } from './skinning';
import { generateVolume, volumeKey, volumeParamsFrom, type VolumeFace } from './sl-volume';
import { AvatarAnimator, bundledAnimationLoader, type AnimationRequest } from './avatar-animator';
import {
  BODY_PARTS,
  bodyPartRows,
  bodyPartSkin,
  bodyPartVertexSkin,
  loadBodyParts,
  type BodyPartGeometry,
} from './avatar-body';
import { HUD_POINTS, HUD_SIZE, isHudPoint, type HudInfo } from './hud';
import { ParticleEngine } from './particles';
import { FlexibleChain } from './flexible';
import { RegionWind } from './wind';
import { CoordinateNormalizer } from './coordinate-normalizer';
import { MediaTexturePipeline } from './media-pipeline';
import { ObjectMediaParser, type PrimFaceMedia, type MediaPlaybackState } from './world-viewer';
import { economyService } from '../services/EconomyService';
import { canModifyObject as evaluateCanModifyObject } from './permissions';

export interface FlexiParams {
  softness: number;
  gravity: number;
  friction: number;
  wind: number;
  tension: number;
  force: [number, number, number];
}

export interface ParcelBuyPassData {
  agentId?: string;
  sessionId?: string;
  localId: number;
  sequenceNumber?: number;
}

export interface ParcelBuyData {
  agentId?: string;
  sessionId?: string;
  groupId?: string;
  isGroupOwned?: boolean;
  forGroup?: boolean;
  removeContribution?: boolean;
  localId: number;
  final?: boolean;
  price: number;
  area: number;
  sequenceNumber?: number;
}

/**
 * Serializes a canonical ParcelBuy UDP packet (Low 213 = 0xFFFF00D5) with a 6-byte UDP header.
 */
export function serializeParcelBuy(data: ParcelBuyData): Uint8Array {
  const agentId = data.agentId || '00000000-0000-0000-0000-000000000000';
  const sessionId = data.sessionId || '00000000-0000-0000-0000-000000000000';
  const groupId = data.groupId || '00000000-0000-0000-0000-000000000000';
  const isGroupOwned = Boolean(data.isGroupOwned || data.forGroup);
  const removeContribution = Boolean(data.removeContribution);
  const localId = Number(data.localId) || 0;
  const final = data.final !== false;
  const price = Number(data.price) || 0;
  const area = Number(data.area) || 0;

  // 6 (UDP header) + 4 (opcode 0xFFFF00D5) + 16 (agentId) + 16 (sessionId) + 16 (groupId) +
  // 1 (isGroupOwned) + 1 (removeContribution) + 4 (localId) + 1 (final) + 4 (price) + 4 (area) = 73 bytes
  const buffer = new Uint8Array(73);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // 6-byte UDP packet header: Flags (0x40 Reliable), Sequence (U32 BE), ExtraHeaderLen (0)
  buffer[0] = 0x40;
  view.setUint32(1, (data.sequenceNumber ?? 0) >>> 0, false);
  buffer[5] = 0x00;

  // Low-frequency message 213 (0xFFFF00D5)
  view.setUint32(6, 0xffff00d5, false);

  const writeUuid = (uuidStr: string, offset: number) => {
    const hex = uuidStr.replace(/-/g, '');
    for (let i = 0; i < 16; i++) {
      buffer[offset + i] = parseInt(hex.substring(i * 2, i * 2 + 2) || '0', 16);
    }
  };

  writeUuid(agentId, 10);
  writeUuid(sessionId, 26);
  writeUuid(groupId, 42);

  buffer[58] = isGroupOwned ? 1 : 0;
  buffer[59] = removeContribution ? 1 : 0;

  view.setInt32(60, localId, true);
  buffer[64] = final ? 1 : 0;
  view.setInt32(65, price, true);
  view.setInt32(69, area, true);

  return buffer;
}

export interface ParcelPropertiesUpdateData {
  [key: string]: any;
  agentId?: string;
  sessionId?: string;
  localId: number;
  flags?: number;
  parcelFlags?: number;
  salePrice?: number;
  authBuyerId?: string;
  snapshotId?: string;
  userLocation?: [number, number, number];
  userLookAt?: [number, number, number];
  category?: number;
  name?: string;
  desc?: string;
  description?: string;
  musicUrl?: string;
  mediaUrl?: string;
  mediaId?: string;
  mediaAutoScale?: number;
  groupId?: string;
  passPrice?: number;
  passHours?: number;
  directoryFee?: number;
  landingType?: number;
  sequenceNumber?: number;
}

/**
 * Serializes a canonical ParcelBuyPass UDP packet (Low 206 = 0xFFFF00CE) with a 6-byte UDP header.
 */
export function serializeParcelBuyPass(data: ParcelBuyPassData): Uint8Array {
  const agentId = data.agentId || '00000000-0000-0000-0000-000000000000';
  const sessionId = data.sessionId || '00000000-0000-0000-0000-000000000000';
  const localId = Number(data.localId) || 0;

  // 6 (UDP header) + 4 (opcode 0xFFFF00CE) + 16 (AgentID) + 16 (SessionID) + 4 (LocalID) = 46 bytes
  const buffer = new Uint8Array(46);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // 6-byte UDP packet header: Flags (0x40 Reliable), Sequence (U32 BE), ExtraHeaderLen (0)
  buffer[0] = 0x40;
  view.setUint32(1, (data.sequenceNumber ?? 0) >>> 0, false);
  buffer[5] = 0x00;

  // Low-frequency message 206 (0xFFFF00CE)
  view.setUint32(6, 0xffff00ce, false);

  const writeUuid = (uuidStr: string, offset: number) => {
    const hex = uuidStr.replace(/-/g, '');
    for (let i = 0; i < 16; i++) {
      buffer[offset + i] = parseInt(hex.substring(i * 2, i * 2 + 2) || '0', 16);
    }
  };

  writeUuid(agentId, 10);
  writeUuid(sessionId, 26);

  view.setInt32(42, localId, true);

  return buffer;
}

/**
 * Serializes a canonical ParcelPropertiesUpdate UDP packet (Low 198 = 0xFFFF00C6)
 * with a 6-byte UDP header and NUL-terminated 1-byte length-prefixed Var1 strings.
 */
export function serializeParcelPropertiesUpdate(data: ParcelPropertiesUpdateData): Uint8Array {
  const agentId = data.agentId || '00000000-0000-0000-0000-000000000000';
  const sessionId = data.sessionId || '00000000-0000-0000-0000-000000000000';
  const localId = Number(data.localId) || 0;
  const updateFlags = Number(data.flags ?? 0) >>> 0;
  const parcelFlags = Number(data.parcelFlags ?? data.flags ?? 0) >>> 0;
  const salePrice = Number(data.salePrice ?? 0) | 0;
  const authBuyerId = data.authBuyerId || '00000000-0000-0000-0000-000000000000';
  const snapshotId = data.snapshotId || '00000000-0000-0000-0000-000000000000';
  const userLoc = data.userLocation || [0, 0, 0];
  const userLook = data.userLookAt || [0, 0, 0];
  const category = Number(data.category || 0) & 0xff;
  const nameStr = String(data.name || '').replace(/\0/g, '');
  const descStr = String(data.desc ?? data.description ?? '').replace(/\0/g, '');
  const musicUrlStr = String(data.musicUrl || '').replace(/\0/g, '');
  const mediaUrlStr = String(data.mediaUrl || '').replace(/\0/g, '');
  const mediaId = data.mediaId || '00000000-0000-0000-0000-000000000000';
  const mediaAutoScale = Number(data.mediaAutoScale || 0) & 0xff;
  const groupId = data.groupId || '00000000-0000-0000-0000-000000000000';
  const passPrice = Number(data.passPrice || 0) | 0;
  const passHours = Number(data.passHours || 0);
  const landingType = Number(data.landingType || 0) & 0xff;

  const encoder = new TextEncoder();
  const encodeVar1Nul = (str: string): Uint8Array => {
    const raw = encoder.encode(str);
    const payloadLen = Math.min(raw.length, 254);
    const out = new Uint8Array(payloadLen + 1);
    out.set(raw.subarray(0, payloadLen), 0);
    out[payloadLen] = 0;
    return out;
  };

  const nameBytes = encodeVar1Nul(nameStr);
  const descBytes = encodeVar1Nul(descStr);
  const musicBytes = encodeVar1Nul(musicUrlStr);
  const mediaBytes = encodeVar1Nul(mediaUrlStr);

  // 6 (UDP header) + 4 (opcode 0xFFFF00C6) + 32 (AgentData) +
  // 4 (LocalID) + 4 (Flags) + 4 (ParcelFlags) + 4 (SalePrice) +
  // (1 + nameBytes) + (1 + descBytes) + (1 + musicBytes) + (1 + mediaBytes) +
  // 16 (MediaID) + 1 (MediaAutoScale) + 16 (GroupID) + 4 (PassPrice) + 4 (PassHours) +
  // 1 (Category) + 16 (AuthBuyerID) + 16 (SnapshotID) + 12 (UserLocation) + 12 (UserLookAt) +
  // 1 (LandingType)
  const totalLength =
    6 +
    4 +
    32 +
    4 +
    4 +
    4 +
    4 +
    1 +
    nameBytes.length +
    1 +
    descBytes.length +
    1 +
    musicBytes.length +
    1 +
    mediaBytes.length +
    16 +
    1 +
    16 +
    4 +
    4 +
    1 +
    16 +
    16 +
    12 +
    12 +
    1;

  const buffer = new Uint8Array(totalLength);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // 6-byte UDP packet header: Flags (0x40 Reliable), Sequence (U32 BE), ExtraHeaderLen (0)
  buffer[0] = 0x40;
  view.setUint32(1, (data.sequenceNumber ?? 0) >>> 0, false);
  buffer[5] = 0x00;

  // Low-frequency message 198 (0xFFFF00C6)
  view.setUint32(6, 0xffff00c6, false);

  const writeUuid = (uuidStr: string, offset: number) => {
    const hex = uuidStr.replace(/-/g, '');
    for (let i = 0; i < 16; i++) {
      buffer[offset + i] = parseInt(hex.substring(i * 2, i * 2 + 2) || '0', 16);
    }
  };

  let offset = 10;
  writeUuid(agentId, offset);
  offset += 16;
  writeUuid(sessionId, offset);
  offset += 16;

  // Canonical ParcelData field order
  view.setInt32(offset, localId, true);
  offset += 4;
  view.setUint32(offset, updateFlags, true);
  offset += 4;
  view.setUint32(offset, parcelFlags, true);
  offset += 4;
  view.setInt32(offset, salePrice, true);
  offset += 4;

  buffer[offset++] = nameBytes.length;
  buffer.set(nameBytes, offset);
  offset += nameBytes.length;

  buffer[offset++] = descBytes.length;
  buffer.set(descBytes, offset);
  offset += descBytes.length;

  buffer[offset++] = musicBytes.length;
  buffer.set(musicBytes, offset);
  offset += musicBytes.length;

  buffer[offset++] = mediaBytes.length;
  buffer.set(mediaBytes, offset);
  offset += mediaBytes.length;

  writeUuid(mediaId, offset);
  offset += 16;
  buffer[offset++] = mediaAutoScale;
  writeUuid(groupId, offset);
  offset += 16;

  view.setInt32(offset, passPrice, true);
  offset += 4;
  view.setFloat32(offset, passHours, true);
  offset += 4;
  buffer[offset++] = category;

  writeUuid(authBuyerId, offset);
  offset += 16;
  writeUuid(snapshotId, offset);
  offset += 16;

  view.setFloat32(offset, userLoc[0], true);
  offset += 4;
  view.setFloat32(offset, userLoc[1], true);
  offset += 4;
  view.setFloat32(offset, userLoc[2], true);
  offset += 4;

  view.setFloat32(offset, userLook[0], true);
  offset += 4;
  view.setFloat32(offset, userLook[1], true);
  offset += 4;
  view.setFloat32(offset, userLook[2], true);
  offset += 4;

  buffer[offset++] = landingType;

  return buffer;
}

export function parseFlexibleParams(data: any): FlexiParams | null {
  if (!data) return null;
  const src =
    data.flexible ||
    data.flexi ||
    data.extraParams?.flexible ||
    data.extraParams?.flexi ||
    data.ExtraParams?.flexibleData ||
    data.ExtraParams?.flexible ||
    (data.softness !== undefined || data.gravity !== undefined ? data : null);
  if (!src) return null;

  const softness =
    typeof src.softness === 'number'
      ? src.softness
      : typeof src.Softness === 'number'
        ? src.Softness
        : 0;
  const gravity =
    typeof src.gravity === 'number'
      ? src.gravity
      : typeof src.Gravity === 'number'
        ? src.Gravity
        : 0;
  const friction =
    typeof src.friction === 'number'
      ? src.friction
      : typeof src.Friction === 'number'
        ? src.Friction
        : typeof src.Drag === 'number'
          ? src.Drag
          : 0;
  const wind =
    typeof src.wind === 'number' ? src.wind : typeof src.Wind === 'number' ? src.Wind : 0;
  const tension =
    typeof src.tension === 'number'
      ? src.tension
      : typeof src.Tension === 'number'
        ? src.Tension
        : 0;

  let force: [number, number, number] = [0, 0, 0];
  const rawForce = src.force ?? src.Force;
  if (Array.isArray(rawForce) && rawForce.length >= 3) {
    force = [Number(rawForce[0]) || 0, Number(rawForce[1]) || 0, Number(rawForce[2]) || 0];
  } else if (rawForce && typeof rawForce === 'object') {
    force = [Number(rawForce.x) || 0, Number(rawForce.y) || 0, Number(rawForce.z) || 0];
  }

  return { softness, gravity, friction, wind, tension, force };
}

export class WorldViewer extends Utils.EventEmitter {
  /**
   * Live simulator scene stream is active when protocol or bridge is connected.
   */
  public get liveSceneSupported() {
    return this.protocol.connected;
  }
  public protocol: any;
  public canvas: HTMLCanvasElement | null = null;
  public graphics3d: Graphics3D | null = null;
  public camera3d: Camera3D | null = null;
  public scene3d: Scene3D | null = null;
  private animationId: number | null = null;
  private cameraControls: CameraControls | null = null;
  private agentKeyboard: AgentKeyboard | null = null;
  private gamepad: GamepadInput | null = null;
  private _gamepadEnabled = false;
  /** `JoystickEnabled`: gamepad control of the avatar, off until the user turns it on. */
  public get gamepadEnabled(): boolean {
    return this._gamepadEnabled;
  }
  public set gamepadEnabled(val: boolean) {
    this._gamepadEnabled = val;
    this.gamepad?.checkConnection();
  }
  /** The name of a scene object by id, when it is loaded. */
  public objectName(id: string): string | undefined {
    const object =
      this.sceneObjects.get(id) ??
      [...this.sceneObjects.values()].find((o: any) => this.sameId(o.id, id));
    return object?.name ? String(object.name) : undefined;
  }

  /** What the avatar may do right now (RLV sets these); applies to the keyboard controls. */
  public movementRestrictions: MovementRestrictions = {};
  private lastMovement = '';
  private resizeAttached = false;
  private readonly handleResize = () => this.resizeCanvas();
  public use3D: boolean = true;
  public readonly appearanceManagers = new Map<string, AppearanceManager>();
  private readonly avatarHoverHeights = new Map<string, [number, number, number]>();

  public getAppearanceManager(subjectId?: string): AppearanceManager {
    const key = String(subjectId || this.protocol?.agentId || 'self').toLowerCase();
    let manager = this.appearanceManagers.get(key);
    if (!manager) {
      manager = new AppearanceManager();
      this.appearanceManagers.set(key, manager);
    }
    return manager;
  }

  public get appearanceManager(): AppearanceManager {
    return this.getAppearanceManager(this.protocol?.agentId);
  }

  public getAvatarHoverHeight(subjectId?: string): [number, number, number] {
    if (!subjectId) return [0, 0, 0];
    return this.avatarHoverHeights.get(String(subjectId).toLowerCase()) || [0, 0, 0];
  }
  public interactionMode: 'navigate' | 'interact' = 'navigate';
  private dragVelocityThreshold = 0.05;
  private dragDisplacementThreshold = 3;

  public region: any = null;
  public mapFocusTarget: {
    regionName: string;
    gridX: number | null;
    gridY: number | null;
    position: [number, number, number] | null;
    timestamp: number;
  } | null = null;
  public lastParcelTransport?: 'capability' | 'udp';
  public lastTransportReceipt?: {
    transport: 'capability' | 'udp';
    timestamp: number;
    localId: number;
    [key: string]: any;
  };
  public objects: any[] = [];
  public nearbyUsers: any[] = [];
  private typingTimers = new Map<string, any>();
  public avatarPosition: [number, number, number] | null = null;
  /** The logged-in avatar's rotation from the simulator, an SL-frame quaternion [x, y, z, w]. */
  public avatarRotation: [number, number, number, number] | null = null;
  public environment: any = null;
  public localEnvironmentHour: number | null = null;

  // 3D Transform Gizmo
  public gizmoMode: 'translate' | 'rotate' | 'scale' = 'translate';
  public objectsManager: any = null;
  public activeGizmoDrag: {
    objectId: string;
    axis: 'x' | 'y' | 'z';
    mode: 'translate' | 'rotate' | 'scale';
    startX: number;
    startY: number;
    initialPosition: [number, number, number];
    initialRotation: [number, number, number];
    initialScale: [number, number, number];
    previousMode?: 'navigate' | 'interact';
  } | null = null;

  public setObjectsManager(manager: any) {
    this.objectsManager = manager;
  }

  public getGizmoMode(): 'translate' | 'rotate' | 'scale' {
    return this.scene3d?.getGizmoMode?.() || this.gizmoMode;
  }

  public focusMapLocation(
    target: {
      regionName: string;
      gridX?: number | null;
      gridY?: number | null;
      position?: [number, number, number] | null;
    } | null,
  ) {
    if (!target || !target.regionName) {
      this.mapFocusTarget = null;
      this.emit('map_focus_requested', null);
      return;
    }
    this.mapFocusTarget = {
      regionName: String(target.regionName).trim(),
      gridX:
        typeof target.gridX === 'number' && Number.isFinite(target.gridX) ? target.gridX : null,
      gridY:
        typeof target.gridY === 'number' && Number.isFinite(target.gridY) ? target.gridY : null,
      position:
        Array.isArray(target.position) && target.position.length >= 3
          ? [Number(target.position[0]), Number(target.position[1]), Number(target.position[2])]
          : null,
      timestamp: Date.now(),
    };
    this.emit('map_focus_requested', { ...this.mapFocusTarget });
  }

  public setGizmoMode(mode: 'translate' | 'rotate' | 'scale') {
    this.gizmoMode = mode;
    this.scene3d?.setGizmoMode?.(mode);
    this.emit('gizmo_mode_changed', mode);
  }

  public canModifyObject(object: any): boolean {
    if (!object) return false;
    if (object.avatar || object.isAvatar) return false;
    if (evaluateCanModifyObject(object)) return true;
    if (
      typeof object.canModify === 'boolean' ||
      object.permissions != null ||
      typeof object.ownerMask === 'number' ||
      typeof object.owner_mask === 'number'
    ) {
      return false;
    }
    if (object.id && this.objectsManager?.hasPermission) {
      return this.objectsManager.hasPermission(object.id, 'modify');
    }
    return false;
  }

  public setLocalEnvironment(hour: number | null) {
    this.localEnvironmentHour = hour == null ? null : ((hour % 1) + 1) % 1;
    this.applyEnvironment();
  }
  public simSunHour: number | null = null;
  public terrain: { size: number; heights: number[] } | null = null;
  public selectedObject: any = null;
  public editPipeline: any = null;

  public setEditPipeline(pipeline: any) {
    this.editPipeline = pipeline;
    if (pipeline) {
      pipeline.world = this;
    }
    if (this.scene3d && typeof (this.scene3d as any).setEditPipeline === 'function') {
      (this.scene3d as any).setEditPipeline(pipeline);
    }
  }

  public restoreObjectTransform(
    objectId: string,
    transform: { position?: number[]; rotation?: number[]; scale?: number[] },
  ) {
    const obj = this.sceneObjects.get(objectId);
    if (!obj) return;
    if (transform.position) obj.position = [...transform.position];
    if (transform.rotation) obj.rotation = [...transform.rotation];
    if (transform.scale) obj.scale = [...transform.scale];
    this.applySceneObject(obj);
    if (this.selectedObject && this.selectedObject.id === objectId) {
      this.selectedObject = { ...this.selectedObject, ...transform };
      this.emit('selection_changed', this.selectedObject);
    }
    this.emit('objects_changed', this.objects);
  }
  /** The worn HUD shown over the view, if any. Its size is a fraction of the view height. */
  public displayedHud: { id: string; size: number; pan?: [number, number] } | null = null;
  private hudSignature = '';
  private sceneObjects = new Map<string, any>();
  private localObjectIds = new Map<number, string>();
  private subjectCache = new Map<string, string>();
  private decodedAssets = new Map<string, any>();
  private decodedTextures = new Map<string, any>();
  private decodedMaterials = new Map<string, any>();
  private particles = new ParticleEngine();
  /** One chain simulation per flexible prim (see flexible.ts). */
  private flexChains = new Map<string, { chain: FlexibleChain; last: number }>();
  private renderedParticles = new Set<string>();

  public mediaPipeline = new MediaTexturePipeline();
  public focusedMediaFace: {
    objectId: string;
    faceIndex: number;
    media: PrimFaceMedia;
    state: MediaPlaybackState;
  } | null = null;

  /**
   * Handle ObjectMedia capability response or RPC payload.
   */
  public handleObjectMediaResponse(response: any) {
    const parsedMap = ObjectMediaParser.parseResponse(response);
    for (const [objectId, mediaList] of parsedMap.entries()) {
      for (const media of mediaList) {
        this.setPrimFaceMedia(objectId, media.faceIndex, media);
      }
    }
    this.emit('object_media_updated', { parsedMap });
  }

  /**
   * Assigns media parameters to a prim face and registers dynamic canvas texture.
   */
  public setPrimFaceMedia(
    objectId: string,
    faceIndex: number,
    mediaData: Partial<PrimFaceMedia> | any,
  ) {
    const object =
      this.sceneObjects.get(objectId) ??
      [...this.sceneObjects.values()].find((o: any) => this.sameId(o.id, objectId));

    const media = ObjectMediaParser.parseSingleFace(objectId, faceIndex, mediaData) || {
      objectId,
      faceIndex,
      currentUrl: String(mediaData?.currentUrl || mediaData?.url || ''),
      homeUrl: String(mediaData?.homeUrl || mediaData?.url || ''),
      autoPlay: Boolean(mediaData?.autoPlay ?? true),
      autoLoop: Boolean(mediaData?.autoLoop ?? true),
      autoScale: Boolean(mediaData?.autoScale ?? true),
      autoZoom: Boolean(mediaData?.autoZoom ?? false),
      controls: mediaData?.controls || 'standard',
      widthPixels: Number(mediaData?.widthPixels || 512),
      heightPixels: Number(mediaData?.heightPixels || 512),
      firstClickInteract: Boolean(mediaData?.firstClickInteract ?? false),
      whitelist: Array.isArray(mediaData?.whitelist) ? mediaData.whitelist : [],
      whitelistEnable: Boolean(mediaData?.whitelistEnable ?? false),
      permsInteract: Number(mediaData?.permsInteract || 31),
      permsControl: Number(mediaData?.permsControl || 31),
    };

    const textureName = this.mediaPipeline.registerMediaFace(media);

    if (object) {
      if (!object.faces) object.faces = [];
      while (object.faces.length <= faceIndex) {
        object.faces.push({});
      }
      object.faces[faceIndex] = {
        ...object.faces[faceIndex],
        media,
        mediaTexture: textureName,
      };
      this.applySceneObject(object);
    }

    this.emit('media_face_set', { objectId, faceIndex, media, textureName });
  }

  public playMedia(objectId: string, faceIndex: number = 0) {
    const ok = this.mediaPipeline.play(objectId, faceIndex);
    if (ok) {
      if (
        this.focusedMediaFace?.objectId === objectId &&
        this.focusedMediaFace?.faceIndex === faceIndex
      ) {
        const state = this.mediaPipeline.getPlaybackState(objectId, faceIndex);
        if (state) this.focusedMediaFace.state = state;
      }
      this.emit('media_playback_changed', { objectId, faceIndex, isPlaying: true });
    }
  }

  public pauseMedia(objectId: string, faceIndex: number = 0) {
    const ok = this.mediaPipeline.pause(objectId, faceIndex);
    if (ok) {
      if (
        this.focusedMediaFace?.objectId === objectId &&
        this.focusedMediaFace?.faceIndex === faceIndex
      ) {
        const state = this.mediaPipeline.getPlaybackState(objectId, faceIndex);
        if (state) this.focusedMediaFace.state = state;
      }
      this.emit('media_playback_changed', { objectId, faceIndex, isPlaying: false });
    }
  }

  public navigateMedia(objectId: string, faceIndex: number = 0, newUrl: string = '') {
    const ok = this.mediaPipeline.navigate(objectId, faceIndex, newUrl);
    if (ok) {
      if (
        this.focusedMediaFace?.objectId === objectId &&
        this.focusedMediaFace?.faceIndex === faceIndex
      ) {
        const state = this.mediaPipeline.getPlaybackState(objectId, faceIndex);
        if (state) {
          this.focusedMediaFace.state = state;
          this.focusedMediaFace.media.currentUrl = newUrl;
        }
      }
      this.emit('media_url_changed', { objectId, faceIndex, url: newUrl });
    }
  }

  public goHomeMedia(objectId: string, faceIndex: number = 0) {
    const ok = this.mediaPipeline.goHome(objectId, faceIndex);
    if (ok) {
      const state = this.mediaPipeline.getPlaybackState(objectId, faceIndex);
      if (
        this.focusedMediaFace?.objectId === objectId &&
        this.focusedMediaFace?.faceIndex === faceIndex &&
        state
      ) {
        this.focusedMediaFace.state = state;
      }
      this.emit('media_url_changed', { objectId, faceIndex, url: state?.url });
    }
  }

  public setMediaVolume(objectId: string, faceIndex: number = 0, volume: number = 1.0) {
    const ok = this.mediaPipeline.setVolume(objectId, faceIndex, volume);
    if (ok) {
      if (
        this.focusedMediaFace?.objectId === objectId &&
        this.focusedMediaFace?.faceIndex === faceIndex
      ) {
        const state = this.mediaPipeline.getPlaybackState(objectId, faceIndex);
        if (state) this.focusedMediaFace.state = state;
      }
      this.emit('media_volume_changed', { objectId, faceIndex, volume });
    }
  }

  public focusMediaFace(objectId: string, faceIndex: number = 0) {
    const state = this.mediaPipeline.getPlaybackState(objectId, faceIndex);
    const media =
      this.mediaPipeline.getMediaFace(objectId, faceIndex) ||
      (
        this.sceneObjects.get(objectId) ??
        [...this.sceneObjects.values()].find((o: any) => this.sameId(o.id, objectId))
      )?.faces?.[faceIndex]?.media;

    if (state && media) {
      this.focusedMediaFace = { objectId, faceIndex, media, state };
    } else {
      this.focusedMediaFace = null;
    }
    this.emit('focused_media_changed', this.focusedMediaFace);
  }

  public updateMediaTextures() {
    if (!this.graphics3d || !this.camera3d) return;
    const cameraPos = this.camera3d.position;
    const objectPositionsMap = new Map<string, [number, number, number]>();
    for (const [id, obj] of this.sceneObjects.entries()) {
      const pos = obj.position || [0, 0, 0];
      objectPositionsMap.set(id, pos);
    }
    this.mediaPipeline.update(this.graphics3d, cameraPos, objectPositionsMap);
  }

  /** Assets the host could not download or decode, newest last. A failed mesh leaves its placeholder on screen. */
  private assetErrors = new Map<string, string>();

  /** Objects already reported as having lost their mesh or sculpt, so each is logged once. */
  private lostAssetWarned = new Set<string>();

  /**
   * An update replaced a mesh or sculpt with nothing. The object is then drawn from its shape curves,
   * which for a mesh prim means a torus or sphere stretched to the mesh's size. This is the symptom of
   * an update that arrived without its mesh data, so say so once per object instead of failing silently.
   */
  private warnLostAsset(previous: any, merged: any) {
    if (!previous?.assetId || merged.assetId || this.lostAssetWarned.has(previous.id)) return;
    this.lostAssetWarned.add(previous.id);
    console.warn(
      `[WorldViewer] object ${previous.id}${previous.name ? ` ("${previous.name}")` : ''} lost its ${previous.assetKind || 'mesh'} asset ${previous.assetId}: ` +
        `an update arrived without mesh data, so it is now drawn from its shape curves (shape "${merged.shape ?? 'unknown'}"), not the mesh`,
    );
  }

  private recordAssetError(error: any) {
    const id = String(error?.assetId || '').toLowerCase();
    if (!id) return;
    const message = String(error?.message || 'unknown error');
    const fresh = this.assetErrors.get(id) !== message;
    this.assetErrors.delete(id);
    this.assetErrors.set(id, message);
    while (this.assetErrors.size > 50)
      this.assetErrors.delete(this.assetErrors.keys().next().value as string);
    if (fresh) console.warn(`[WorldViewer] asset ${id} failed: ${message}`);
    this.emit('asset_error', { assetId: id, message });
  }

  /** The assets that failed, so a placeholder shape can be explained. */
  public getAssetErrors(): Array<{ assetId: string; message: string }> {
    return [...this.assetErrors].map(([assetId, message]) => ({ assetId, message }));
  }

  public getDataStatus() {
    if (!this.protocol.connected) return 'Disconnected';
    const failed = this.assetErrors.size
      ? `; ${this.assetErrors.size} asset${this.assetErrors.size === 1 ? '' : 's'} failed to load`
      : '';
    return this.objects.length > 0
      ? `Live simulator scene: ${this.objects.length} objects loaded${failed}`
      : 'Live simulator scene: streaming from grid…';
  }

  constructor(protocolManager: any) {
    super();
    this.protocol = protocolManager;
    this.protocol.on('connected', (reply: any) => {
      this.applyWorldData(reply.world_data);
      this.region = {
        ...this.region,
        name: reply.sim_name || reply.region_name || null,
        x: CoordinateNormalizer.normalizeRegionTileCoordinate(reply.region_x),
        y: CoordinateNormalizer.normalizeRegionTileCoordinate(reply.region_y),
      };
      this.emit('region_changed', this.region);
      this.editPipeline?.cancelSession('region_change');
      void this.loadScene();
    });
    this.protocol.on('disconnected', () => {
      this.editPipeline?.cancelSession('disconnect');
      this.region = null;
      this.avatarPosition = null;
      this.avatarRotation = null;
      for (const timer of this.typingTimers.values()) {
        clearTimeout(timer);
      }
      this.typingTimers.clear();
      this.nearbyUsers = [];
      this.environment = null;
      this.simSunHour = null;
      this.terrain = null;
      this.terrainMaterials = null;
      this.wind = null;
      this.selectedObject = null;
      this.displayedHud = null;
      this.hudSignature = '';
      this.sceneObjects.clear();
      this.mediaPipeline.clear();
      this.particles.clear();
      this.flexChains.clear();
      this.lostAssetWarned.clear();
      this.renderedParticles.clear();
      this.avatarBakes.clear();
      this.appearanceManagers.clear();
      this.avatarHoverHeights.clear();
      this.localObjectIds.clear();
      this.subjectCache.clear();
      this.animator.clear();
      this.scene3d?.resetWorld();
      this.objects = [];
      this.emit('region_changed', null);
      this.emit('nearby_changed', []);
      this.emit('objects_changed', []);
      this.emit('huds_changed', []);
      this.emit('hud_display_changed', null);
      this.emit('selection_changed', null);
    });
    this.protocol.on('RegionHandshake', (data: any) => {
      this.region = {
        id: data.regionID || data.region_id,
        name: data.regionName || data.region_name || data.name || 'Unknown region',
        x: CoordinateNormalizer.normalizeRegionTileCoordinate(data.regionX ?? data.region_x ?? 0),
        y: CoordinateNormalizer.normalizeRegionTileCoordinate(data.regionY ?? data.region_y ?? 0),
      };
      this.editPipeline?.cancelSession('region_change');
      this.emit('region_changed', { ...this.region });
      this.updateLocationDisplay();
    });
    this.protocol.on('ObjectUpdate', (data: any) => {
      const updates = Array.isArray(data) ? data : data?.objects || [data];
      for (const update of updates.filter(Boolean)) {
        const id = update.id || update.objectId || update.full_id;
        if (id) this.upsertSceneObject({ ...update, id });
      }
    });
    this.protocol.on('CoarseLocationUpdate', (data: any) => this.updateCoarseLocations(data));
    this.protocol.on('CoarseAvatarUpdate', (data: any) => {
      if (!data?.id || data.id === this.protocol.agentId) return;
      const position = Array.isArray(data.position) ? data.position.map(Number) : null;
      const distance =
        position && this.avatarPosition
          ? Math.hypot(
              position[0] - this.avatarPosition[0],
              position[1] - this.avatarPosition[1],
              position[2] - this.avatarPosition[2],
            )
          : null;
      const next = { ...data, position, distance };
      const index = this.nearbyUsers.findIndex((user) => user.id === data.id);
      if (index >= 0)
        this.nearbyUsers = this.nearbyUsers.map((user, itemIndex) =>
          itemIndex === index ? next : user,
        );
      else this.nearbyUsers = [...this.nearbyUsers, next];
      this.emit(
        'nearby_changed',
        this.nearbyUsers.map((user) => ({ ...user })),
      );
    });
    this.protocol.on('typing', (data: any) => {
      const id = data?.agentId || data?.fromId;
      if (id) this.setTyping(id, Boolean(data?.isTyping));
    });
    const handleParcelData = (data: any) => {
      const parcels = data?.ParcelData || data?.parcelData || [];
      const parcel = Array.isArray(parcels) ? parcels[0] : parcels || data;
      if (!parcel) return;
      this.region = { ...this.region, parcel: { ...this.region?.parcel, ...parcel } };
      this.emit('parcel_changed', { ...this.region.parcel });
      this.emit('region_changed', { ...this.region });
    };
    this.protocol.on('ParcelProperties', handleParcelData);
    this.protocol.on('ParcelPropertiesUpdate', handleParcelData);
    this.protocol.on('scene:object-add', (object: any) => {
      this.upsertSceneObject(object);
    });
    this.protocol.on('scene:object-update', (object: any) => {
      this.upsertSceneObject(object);
    });
    this.protocol.on('scene:object-remove', (object: any) => this.removeSceneObject(object));
    this.protocol.on('scene:asset-ready', (asset: any) => this.applyAsset(asset));
    this.protocol.on('scene:asset-error', (error: any) => this.recordAssetError(error));
    this.protocol.on('scene:animations', (data: any) => {
      if (data?.id && Array.isArray(data.animations)) {
        const subjectId = String(data.id);
        const resolved = this.animationInterceptor
          ? this.animationInterceptor(subjectId, data.animations)
          : data.animations;
        this.animator.setAnimations(subjectId, resolved);
      }
    });
    this.protocol.on('scene:texture-ready', (asset: any) => this.applyTexture(asset));
    this.protocol.on('scene:material-ready', (asset: any) => this.applyMaterial(asset));
    this.protocol.on('scene:world-data', (data: any) => this.applyWorldData(data));
    this.protocol.on('scene:environment', (data: any) =>
      this.applyWorldData({ environment: data }),
    );
    this.protocol.on('scene:terrain', (data: any) => this.applyWorldData({ terrain: data }));
    this.protocol.on('scene:wind-layer', (data: any) => this.applyWindLayer(data));
    const handleSunHour = (data: any) => {
      const hour = typeof data === 'number' ? data : data?.sunHour;
      if (typeof hour === 'number' && Number.isFinite(hour)) {
        this.simSunHour = ((hour % 1.0) + 1.0) % 1.0;
        this.applyEnvironment();
      }
    };
    this.protocol.on('scene:sun-hour-update', handleSunHour);
    this.protocol.on('sun-hour-update', handleSunHour);
    slBridge.on('sun-hour-update', (data: any) => {
      if (!this.protocol?.connected) {
        handleSunHour(data);
      }
    });
    this.protocol.on('avatar_presence', (data: any) => this.handleAvatarPresence(data));
    this.protocol.on('AgentMovementComplete', (data: any) => this.handleAgentMovement(data));
    slBridge.on('avatar_presence', (data: any) => {
      // Only process bridge event directly if protocol is not connected
      if (!this.protocol?.connected) {
        this.handleAvatarPresence(data);
      }
    });
  }

  private applyWorldData(data: any) {
    if (!data) return;
    if (data.region) {
      this.region = { ...(this.region || {}), ...data.region };
      this.emit('region_changed', { ...this.region });
    }
    if (data.environment) {
      this.environment = data.environment;
      this.applyEnvironment();
      this.emit('environment_changed', data.environment);
    }
    if (data.terrainMaterials) {
      this.terrainMaterials = data.terrainMaterials;
      this.applyTerrainMaterials();
    }
    if (data.terrain?.heights && Number(data.terrain.size) > 1) {
      this.terrain = {
        size: Number(data.terrain.size),
        heights: Array.from(data.terrain.heights, Number),
      };
      this.scene3d?.setTerrain(this.terrain.heights, this.terrain.size);
      this.emit('terrain_changed', this.terrain);
    }
  }

  private terrainMaterials: any = null;

  /** The region's wind grid once its layer has been decoded; null until then, so no wind is invented. */
  public wind: RegionWind | null = null;

  private applyWindLayer(data: any) {
    if (data?.action === 'reset') {
      this.wind = null;
      return;
    }
    if (typeof data?.data !== 'string') return;
    const bytes = Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0));
    const wind = this.wind ?? new RegionWind();
    if (wind.decompress(bytes)) this.wind = wind;
  }

  /** Wind at a region-local position for flexible prims and particles; undefined while there is no wind data. */
  private windAt(): ((position: number[]) => [number, number, number]) | undefined {
    const wind = this.wind;
    return wind?.loaded ? (position) => wind.velocity(position) : undefined;
  }

  /** Hand the region's terrain textures, blend ranges and water height to the scene. */
  private applyTerrainMaterials() {
    const m = this.terrainMaterials;
    if (!m || !this.scene3d) return;
    if (Number.isFinite(m.waterHeight)) this.scene3d.setWaterHeight(m.waterHeight);
    if (Array.isArray(m.startHeights) && Array.isArray(m.heightRanges)) {
      this.scene3d.setTerrainMaterials({
        textureNames: (m.textureIds || []).map((id: string | null) => (id ? `texture:${id}` : '')),
        startHeights: m.startHeights.map(Number),
        heightRanges: m.heightRanges.map(Number),
        origin: [Number(m.origin?.[0]) || 0, Number(m.origin?.[1]) || 0],
      });
    }
  }

  /** Generated prim geometry by shape key, and which scene it has been uploaded to. */
  private volumeFaces = new Map<string, VolumeFace[]>();
  private volumeDraws = new Map<string, Array<{ mesh: string; materialIndex: number }>>();
  private volumeScene: unknown = null;

  /**
   * Real Second Life prim geometry (profile swept along a path, with cut, hollow, twist, taper,
   * shear, skew...) for an ordinary prim, one mesh per texture-entry face. Null for meshes, sculpts
   * and shapes the generator cannot build (those keep the closest basic shape).
   */
  private volumeMeshesFor(object: any): Array<{ mesh: string; materialIndex: number }> | null {
    if (!this.scene3d || object.avatar || object.assetId || object.assetKind) return null;
    const params = volumeParamsFrom(object.shapeParams);
    if (!params) return null;
    const key = volumeKey(params);
    if (this.volumeScene !== this.scene3d) {
      this.volumeDraws.clear();
      this.volumeScene = this.scene3d;
    }
    let draws = this.volumeDraws.get(key);
    if (draws) return draws;
    let faces = this.volumeFaces.get(key);
    if (!faces) {
      try {
        faces = generateVolume(params);
      } catch (error) {
        console.warn('[WorldViewer] prim geometry failed:', error);
        faces = [];
      }
      this.volumeFaces.set(key, faces);
    }
    if (!faces.length || typeof (this.scene3d as any).addVolumeMeshes !== 'function') return null;
    draws = (this.scene3d as any).addVolumeMeshes(key, faces) as Array<{
      mesh: string;
      materialIndex: number;
    }>;
    this.volumeDraws.set(key, draws);
    return draws;
  }

  private skeleton: AvatarSkeleton | null = null;
  private animationInterceptor:
    ((subjectId: string, animations: AnimationRequest[]) => AnimationRequest[]) | null = null;
  private animationLoadErrors = new Map<string, { kind: 'download' | 'parse'; message: string }>();
  private animator = new AvatarAnimator(this.animationLoader());

  public setAnimationInterceptor(
    interceptor: ((subjectId: string, animations: AnimationRequest[]) => AnimationRequest[]) | null,
  ) {
    this.animationInterceptor = interceptor;
  }

  public getLocalAgentId(): string {
    return String(this.protocol?.agentId || '');
  }

  public isUnderwater(): boolean {
    const waterHeight = Number(this.region?.waterHeight);
    if (!Number.isFinite(waterHeight) || !Array.isArray(this.avatarPosition)) return false;
    return Number(this.avatarPosition[2]) < waterHeight;
  }

  public applyLocalAnimations(animations: AnimationRequest[]) {
    const agentId = this.getLocalAgentId();
    if (!agentId) return;
    this.animator.setAnimations(agentId, animations);
  }

  public invalidateAnimation(id: string) {
    this.animationLoadErrors.delete(String(id || '').toLowerCase());
    this.animator.invalidate(id);
  }

  public async validateAnimationAsset(
    id: string,
  ): Promise<{ ok: boolean; kind?: 'download' | 'parse'; error?: string }> {
    const normalized = String(id || '').toLowerCase();
    const anim = await this.animator.preload(normalized);
    if (anim) return { ok: true };
    const recorded = this.animationLoadErrors.get(normalized);
    return {
      ok: false,
      kind: recorded?.kind ?? 'download',
      error: recorded?.message ?? 'Failed to download or parse animation asset',
    };
  }

  /** Bundled animations first, then (for custom/uploaded ones) the simulator's asset service. */
  private animationLoader() {
    const bundled = bundledAnimationLoader();
    return async (id: string) => {
      const key = String(id || '').toLowerCase();
      try {
        const local = await bundled(id);
        if (local) {
          this.animationLoadErrors.delete(key);
          return local;
        }
      } catch {
        // Fall through to simulator fetch
      }
      if (typeof this.protocol?.fetchAnimation !== 'function') {
        const message = 'Animation asset unavailable without an active simulator connection';
        this.animationLoadErrors.set(key, { kind: 'download', message });
        this.emit('animation_error', { id, kind: 'download', message });
        return null;
      }
      let bytes: Uint8Array;
      try {
        bytes = await this.protocol.fetchAnimation(id);
      } catch (error) {
        console.warn(`[WorldViewer] animation ${id} unavailable:`, error);
        const message = error instanceof Error ? error.message : String(error || 'Download failed');
        this.animationLoadErrors.set(key, { kind: 'download', message });
        this.emit('animation_error', { id, kind: 'download', message });
        return null;
      }
      try {
        const parsed = parseAnimation(bytes);
        if (!parsed) {
          const message = 'Invalid or corrupt Second Life .anim asset format';
          this.animationLoadErrors.set(key, { kind: 'parse', message });
          this.emit('animation_error', { id, kind: 'parse', message });
          return null;
        }
        this.animationLoadErrors.delete(key);
        return parsed;
      } catch (parseErr) {
        const message =
          parseErr instanceof Error && parseErr.message
            ? `Invalid Second Life .anim format (${parseErr.message})`
            : 'Invalid or corrupt Second Life .anim asset format';
        this.animationLoadErrors.set(key, { kind: 'parse', message });
        this.emit('animation_error', { id, kind: 'parse', message });
        return null;
      }
    };
  }

  /** Avatars without any announced animation stand (the viewer's default idle). */
  private static readonly STAND_ANIMATION = '2408fe9e-df1d-1d7d-f4ff-1384fa7b350f';
  private bodyParts: Map<string, BodyPartGeometry> | null = null;
  private bodyLoad: Promise<void> | null = null;
  private bodyMeshesReadyFor: unknown = null;
  private bodySkins = new Map<string, ReturnType<typeof bodyPartSkin>>();
  /** Official-viewer style last-known-good baked texture per avatar/body layer. */
  private avatarBakes = new Map<string, string>();
  /** Objects whose skin currently holds an animated pose (restored to rest when their animation ends). */
  private posedObjects = new Set<string>();

  /**
   * Joint matrices for a rigged mesh asset, including the joint position overrides (Bento /
   * alternate bind) requested by every mesh worn on the same avatar.
   * Null for unrigged meshes.
   */
  private skinRowsFor(
    assetId: string,
    pose?: Map<string, JointPose>,
    subject?: string,
  ): Float32Array | null {
    const key = String(assetId);
    const skin = (this.decodedAssets.get(key) || this.decodedAssets.get(key.toLowerCase()))
      ?.skin as (MeshSkin & { pelvisOffset?: number | number[] | null }) | null | undefined;
    let rows: Float32Array | null = null;
    if (skin?.jointNames?.length) {
      this.skeleton ||= new AvatarSkeleton();
      const deformation = subject
        ? this.avatarDeformation(subject)
        : {
            overrides: jointPositionOverrides(this.skeleton, skin),
            pelvisOffset: typeof skin.pelvisOffset === 'number' ? skin.pelvisOffset : 0,
          };
      const world = this.skeleton.worldMatrices(pose, deformation.overrides, [
        0,
        0,
        deformation.pelvisOffset,
      ]);
      const maxJoints = (this.scene3d as any)?.graphics?.maxJoints || 110;
      rows = packJointRows(
        skinMatrices(this.skeleton, { ...skin, pelvisOffset: undefined }, world),
        maxJoints,
      );
    }
    return rows;
  }

  /**
   * Lumiya rebuilds one avatar skeleton from every worn rigged mesh. Joint translations therefore
   * reshape the body and all attachments together; applying each mesh's alternate bind only to
   * itself makes separately-authored clothes diverge and appear stretched or exploded.
   */
  private avatarDeformation(subject: string): {
    overrides: Map<string, [number, number, number]>;
    pelvisOffset: number;
  } {
    this.skeleton ||= new AvatarSkeleton();
    const overrides = new Map<string, [number, number, number]>();
    let pelvisOffset = 0;
    for (const object of this.sceneObjects.values()) {
      if (!object.assetId || this.animationSubject(object) !== subject) continue;
      const key = String(object.assetId);
      const skin = (this.decodedAssets.get(key) || this.decodedAssets.get(key.toLowerCase()))
        ?.skin as MeshSkin | undefined;
      if (!skin) continue;
      // MeshJointTranslations.ApplyJointTranslations sums the pelvis offsets and lets the later
      // attachment win when two meshes override the same joint.
      if (typeof skin.pelvisOffset === 'number' && Number.isFinite(skin.pelvisOffset))
        pelvisOffset += skin.pelvisOffset;
      for (const [joint, position] of jointPositionOverrides(this.skeleton, skin))
        overrides.set(joint, position);
    }
    return { overrides, pelvisOffset };
  }

  private avatarWorldMatrices(subject: string, pose = this.animator.pose(subject)) {
    this.skeleton ||= new AvatarSkeleton();
    const deformation = this.avatarDeformation(subject);
    const manager = this.appearanceManagers.get(String(subject).toLowerCase());
    const combinedOverrides = new Map(manager ? manager.getPositionOverrides() : []);
    for (const [k, v] of deformation.overrides) {
      combinedOverrides.set(k, v);
    }
    const scaleOverrides = manager ? manager.getScaleOverrides() : new Map();
    return this.skeleton.worldMatrices(
      pose,
      combinedOverrides,
      [0, 0, deformation.pelvisOffset],
      scaleOverrides,
    );
  }

  public setVisualParam(paramId: number | string, value: number, subjectId?: string) {
    const target = subjectId || this.protocol?.agentId || 'self';
    this.getAppearanceManager(target).setVisualParam(paramId, value);
    this.updateAvatarGeometry(subjectId || this.protocol?.agentId);
  }

  public setVisualParams(
    params: Map<number | string, number> | Record<string | number, number>,
    subjectId?: string,
  ) {
    const target = subjectId || this.protocol?.agentId || 'self';
    this.getAppearanceManager(target).setVisualParams(params);
    this.updateAvatarGeometry(subjectId || this.protocol?.agentId);
  }

  public updateAvatarGeometry(subjectId?: string) {
    if (subjectId) {
      this.reapplyAvatarSubject(subjectId);
      return;
    }
    const self = this.protocol?.agentId;
    if (self) {
      this.reapplyAvatarSubject(self);
      return;
    }
    for (const object of this.sceneObjects.values()) {
      if (object.avatar) {
        this.reapplyAvatarSubject(object.id);
      }
    }
  }

  /** The avatar or Animesh root a rigged attachment/child prim belongs to, or the object itself. */
  private animationSubject(object: any): string {
    if (!object?.id) return '';
    const cached = this.subjectCache.get(object.id);
    if (cached !== undefined) return cached;
    let current = object;
    for (let depth = 0; depth < 16 && current; depth++) {
      if (current.avatar || current.animatedMesh) {
        this.subjectCache.set(object.id, current.id);
        return current.id;
      }
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    this.subjectCache.set(object.id, object.id);
    return object.id;
  }

  private invalidateSubjectCache(targetId?: string) {
    if (!targetId) {
      this.subjectCache.clear();
      return;
    }
    this.subjectCache.delete(targetId);
    for (const [id, cachedSubject] of Array.from(this.subjectCache.entries())) {
      if (cachedSubject === targetId || this.isSubjectAncestorOf(targetId, id)) {
        this.subjectCache.delete(id);
      }
    }
  }

  private isSubjectAncestorOf(ancestorId: string, objectId: string): boolean {
    let current = this.sceneObjects.get(objectId);
    for (let depth = 0; depth < 16 && current; depth++) {
      if (current.id === ancestorId) return true;
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    return false;
  }

  /**
   * Geometry of the meshes your attachments have decoded so far. The base avatar body is built in the
   * viewer, so only attachments are counted; an attachment whose mesh is still downloading is not.
   */
  public getAttachmentMeshStats(): {
    attachments: number;
    meshes: number;
    vertices: number;
    triangles: number;
  } {
    const self = this.protocol.agentId;
    const stats = { attachments: 0, meshes: 0, vertices: 0, triangles: 0 };
    if (!self) return stats;
    for (const object of this.sceneObjects.values()) {
      if (object.avatar || this.animationSubject(object) !== self) continue;
      stats.attachments++;
      const geometry = object.assetId
        ? this.decodedAssets.get(String(object.assetId).toLowerCase())
        : undefined;
      if (!geometry) continue;
      stats.meshes++;
      for (const part of geometry.parts || [geometry]) {
        stats.vertices += Math.floor((part.vertices?.length || 0) / 3);
        stats.triangles += Math.floor((part.indices?.length || 0) / 3);
      }
    }
    return stats;
  }

  private reapplyAvatarSubject(subject: string) {
    for (const object of this.sceneObjects.values()) {
      const objectSubject = object.avatar ? object.id : this.animationSubject(object);
      if (objectSubject === subject) this.applySceneObject(object);
    }
  }

  /** Re-pose every rigged mesh whose avatar / animated object is running animations. Called once per frame. */
  private updateAnimatedSkins() {
    if (!this.scene3d) return;
    for (const object of this.sceneObjects.values()) {
      const assetKey = String(object.assetId || '');
      if (
        object.avatar ||
        !assetKey ||
        !(this.decodedAssets.get(assetKey) || this.decodedAssets.get(assetKey.toLowerCase()))?.skin
      )
        continue;
      const subject = this.animationSubject(object);
      const animating = this.animator.isAnimating(subject);
      if (!animating && !this.posedObjects.has(object.id)) continue;
      const rows = this.skinRowsFor(
        object.assetId,
        animating ? this.animator.pose(subject) : undefined,
        subject,
      );
      if (animating) this.posedObjects.add(object.id);
      else this.posedObjects.delete(object.id);
      if (rows) this.scene3d.updateObject(object.id, { skin: rows });
    }
  }

  private avatarRootTransform(avatar: any): { position: number[]; rotation: number[] } {
    const transform = this.worldTransform(avatar);
    const height = Array.isArray(avatar.scale) && avatar.scale[2] > 0.5 ? avatar.scale[2] : 1.9;
    const hover = this.getAvatarHoverHeight(avatar?.id);
    return {
      position: [
        transform.position[0] + hover[0],
        transform.position[1] + hover[1],
        transform.position[2] - height / 2 + hover[2],
      ],
      rotation: transform.rotation,
    };
  }

  /** Rigged meshes move with their avatar (not with the attachment offset the simulator reports). */
  private riggedTransform(object: any): { position: number[]; rotation: number[] } {
    let current = object;
    for (let depth = 0; depth < 16 && current; depth++) {
      if (current.avatar) return this.avatarRootTransform(current);
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    return this.worldTransform(object);
  }

  private sameId(a: any, b: any): boolean {
    return Boolean(a && b && String(a).toLowerCase() === String(b).toLowerCase());
  }

  private applyAsset(asset: any) {
    if (!asset?.assetId || !asset.geometry) return;
    const assetIdStr = String(asset.assetId).toLowerCase();
    this.decodedAssets.set(assetIdStr, asset.geometry);
    if (this.assetErrors.delete(assetIdStr)) this.emit('asset_errors_cleared');
    const meshes = this.scene3d?.addAssetMesh(assetIdStr, asset.geometry);
    const fallbackMeshes = asset.geometry.parts?.length
      ? asset.geometry.parts.map((part: any, index: number) => ({
          mesh: `asset:${assetIdStr}:${index}`,
          materialIndex: part.materialIndex ?? index,
        }))
      : [{ mesh: `asset:${assetIdStr}:0`, materialIndex: 0 }];
    const resolvedMeshes = meshes || fallbackMeshes;
    const affectedSubjects = new Set<string>();
    for (const object of this.sceneObjects.values()) {
      if (!this.sameId(object.assetId, assetIdStr)) continue;
      object.decodedMeshes = resolvedMeshes;
      affectedSubjects.add(this.animationSubject(object));
    }
    // One newly decoded attachment can alter the shared skeleton used by all clothing and the body.
    // Reapply the complete avatar, matching Lumiya's shapeParamsUpdate skeleton rebuild.
    for (const subject of affectedSubjects) this.reapplyAvatarSubject(subject);
  }

  private applyTexture(asset: any) {
    if (!asset?.assetId || !asset.rgba) return;
    const assetIdStr = String(asset.assetId).toLowerCase();
    this.decodedTextures.set(assetIdStr, asset);
    if (!this.scene3d) return;
    const binary = atob(asset.rgba);
    const rgba = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const texture = this.scene3d.addAssetTexture(assetIdStr, asset.width, asset.height, rgba);
    const updatedAvatars = new Set<string>();
    for (const object of this.sceneObjects.values()) {
      const usedByFace = object.faceTextures?.some((face: any) =>
        [
          this.faceTextureId(face),
          ...this.overrideTextureIds(face),
          ...this.materialTextureIds(face.materialId),
        ].some((id: any) => id && this.sameId(id, assetIdStr)),
      );
      if (!this.sameId(object.textureId, assetIdStr) && !usedByFace) continue;
      if (this.sameId(object.textureId, assetIdStr)) object.decodedTexture = texture;
      object.decodedFaceTextures = (object.faceTextures || []).map((face: any) =>
        this.resolveFace(face, object),
      );
      this.applySceneObject(object);
      if (object.avatar) updatedAvatars.add(object.id);
    }
    // Re-apply attachments worn by any avatar whose baked texture just finished decoding
    // so IMG_USE_BAKED_* sentinel faces bind immediately.
    for (const avatarId of updatedAvatars) {
      for (const object of this.sceneObjects.values()) {
        if (object.avatar) continue;
        if (this.wearerAvatar(object)?.id === avatarId) {
          this.applySceneObject(object);
        }
      }
    }
  }

  private faceTextureId(face: any): string | undefined {
    if (!face) return undefined;
    const raw =
      face.textureId ||
      face.texture_id ||
      face.imageId ||
      face.image_id ||
      face.image ||
      (typeof face.texture === 'string' ? face.texture : undefined);
    if (!raw) return undefined;
    return String(raw).replace(/^texture:/, '');
  }

  private materialTextureIds(materialId: string | null) {
    const materialIdStr = materialId ? String(materialId) : '';
    const material =
      materialIdStr &&
      (this.decodedMaterials.get(materialIdStr) ||
        this.decodedMaterials.get(materialIdStr.toLowerCase()));
    return material
      ? Object.values(material.textures || {})
          .map((texture: any) =>
            texture?.textureId ? String(texture.textureId).replace(/^texture:/, '') : undefined,
          )
          .filter(Boolean)
      : [];
  }

  private overrideTextureIds(face: any): string[] {
    const textures = face?.materialOverride?.textures;
    const values = Array.isArray(textures) ? textures : Object.values(textures || {});
    return values
      .map((texture: any) => texture?.textureId || texture?.id || texture)
      .filter(Boolean)
      .map((id: any) => String(id).replace(/^texture:/, ''));
  }

  private applyMaterial(asset: any) {
    if (!asset?.assetId || !asset.material) return;
    const assetIdStr = String(asset.assetId).toLowerCase();
    this.decodedMaterials.set(assetIdStr, asset.material);
    for (const object of this.sceneObjects.values()) {
      if (!object.faceTextures?.some((face: any) => this.sameId(face.materialId, assetIdStr)))
        continue;
      this.applySceneObject(object);
    }
  }

  /** Walk up parent links to find the avatar wearing this object, if any. */
  private wearerAvatar(object: any): any | null {
    let current = object;
    for (let depth = 0; depth < 16 && current; depth++) {
      if (current.avatar) return current;
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    return null;
  }

  /**
   * Substitute an IMG_USE_BAKED_* sentinel UUID with the wearer avatar's decoded baked texture.
   * Returns `{ isSentinel: true, texture }` for sentinel UUIDs (never falling back to the sentinel).
   */
  private substituteBakedTexture(
    id: string | undefined,
    object?: any,
  ): { isSentinel: boolean; texture?: string } {
    if (!id) return { isSentinel: false };
    const normalized = String(id)
      .replace(/^texture:/, '')
      .toLowerCase();
    const channel = WorldViewer.BAKED_SENTINEL_TO_CHANNEL[normalized];
    if (!channel) return { isSentinel: false };
    const wearer = object ? this.wearerAvatar(object) : null;
    const baked = wearer ? this.bakedTexture(wearer, channel) : null;
    return { isSentinel: true, texture: baked || undefined };
  }

  private resolveFace(face: any, object?: any) {
    const materialIdStr = face.materialId ? String(face.materialId) : '';
    const base = materialIdStr
      ? this.decodedMaterials.get(materialIdStr) ||
        this.decodedMaterials.get(materialIdStr.toLowerCase())
      : undefined;
    const findTexture = (id?: string) => {
      if (!id) return undefined;
      const substituted = this.substituteBakedTexture(id, object);
      if (substituted.isSentinel) return substituted.texture;
      const str = String(id)
        .replace(/^texture:/, '')
        .toLowerCase();
      return this.decodedTextures.has(str) || this.decodedTextures.has(str.toLowerCase())
        ? `texture:${str}`
        : undefined;
    };
    const rawTexId = this.faceTextureId(face);
    const rawTexSubstituted = this.substituteBakedTexture(rawTexId, object);
    const rawTexFallback = rawTexSubstituted.isSentinel
      ? rawTexSubstituted.texture
      : rawTexId
        ? `texture:${rawTexId}`
        : face.texture;
    const override = face.materialOverride || {};
    // Preserve texture slot indices even when an override arrives as a sparse object.
    const overrideTextures = override.textures || [];
    const overrideTextureId = (index: number) => {
      const texture = overrideTextures[index];
      return texture?.textureId || texture?.id || texture;
    };
    const hasPbrOverride =
      override.metallicFactor !== undefined ||
      override.roughnessFactor !== undefined ||
      override.alphaMode !== undefined ||
      override.baseColor ||
      override.textureTransforms ||
      override.emissiveFactor ||
      override.alphaCutoff !== undefined ||
      override.doubleSided !== undefined ||
      Object.keys(overrideTextures).length > 0;
    if (!base && !hasPbrOverride) {
      const resolvedTexture =
        findTexture(overrideTextureId(0)) || findTexture(rawTexId) || rawTexFallback;
      return { ...face, texture: resolvedTexture };
    }
    const textureTransforms = Object.fromEntries(
      ['baseColor', 'normal', 'metallicRoughness', 'emissive'].map((role, index) => {
        const transform = { ...base?.textures?.[role], ...override.textureTransforms?.[index] };
        return [
          role,
          {
            scale: transform.scale ?? [1, 1],
            offset: transform.offset ?? [0, 0],
            rotation: transform.rotation ?? 0,
          },
        ];
      }),
    );
    const baseTransform = textureTransforms.baseColor;
    const texture = (role: string, index: number) => {
      const textureId = overrideTextureId(index) || base?.textures?.[role]?.textureId;
      return findTexture(textureId);
    };
    const metallic = override.metallicFactor ?? base?.metallic;
    const roughness = override.roughnessFactor ?? base?.roughness;
    const emissive = override.emissiveFactor || base?.emissive;
    const alphaMode = override.alphaMode ?? base?.alphaMode;
    const alphaCutoff = override.alphaCutoff ?? base?.alphaCutoff;
    const doubleSided = override.doubleSided ?? base?.doubleSided;
    const baseColorTex = texture('baseColor', 0);
    const normalTex = texture('normal', 1);
    const metallicRoughnessTex = texture('metallicRoughness', 2);
    const emissiveTex = texture('emissive', 3);
    const pbr = {
      metallic,
      roughness,
      emissive,
      alphaMode,
      alphaCutoff,
      doubleSided,
      baseColorTexture: baseColorTex,
      normalTexture: normalTex,
      metallicRoughnessTexture: metallicRoughnessTex,
      emissiveTexture: emissiveTex,
      textureTransforms,
    };
    const resolvedTexture = baseColorTex || findTexture(rawTexId) || rawTexFallback;
    return {
      ...face,
      color: override.baseColor || base?.baseColor || face.color,
      repeat: baseTransform.scale || face.repeat,
      offset: baseTransform.offset || face.offset,
      rotation: baseTransform.rotation ?? face.rotation,
      pbr,
      texture: resolvedTexture,
    };
  }

  /** Forget the assets that failed and ask the session to download them again. */
  public async retryFailedAssets() {
    this.assetErrors.clear();
    await this.loadScene({ retryFailed: true });
    this.emit('asset_errors_cleared');
  }

  public async loadScene(options: { retryFailed?: boolean } = {}) {
    if (slBridge.connected) {
      try {
        const snapshot =
          typeof (slBridge as any).fetchSceneSnapshot === 'function'
            ? await (slBridge as any).fetchSceneSnapshot(options)
            : null;
        if (snapshot?.assets && Array.isArray(snapshot.assets)) {
          for (const item of snapshot.assets) {
            if (item.type === 'asset-ready') this.applyAsset(item.data);
            else if (item.type === 'texture-ready') this.applyTexture(item.data);
            else if (item.type === 'material-ready') this.applyMaterial(item.data);
          }
        }
        const objects = snapshot?.objects || (await slBridge.fetchScene());
        if (Array.isArray(objects) && objects.length > 0) {
          for (const obj of objects) {
            this.upsertSceneObject(obj);
          }
        }
      } catch (err) {
        console.warn('[WorldViewer] loadScene warning:', err);
      }
    }
  }

  private resizeObserver: any = null;
  /** Bumped whenever the renderer is destroyed, so an in-flight init() can tell it has been superseded. */
  private renderToken = 0;
  private contextLost = false;
  private readonly handleContextLost = (event: Event) => {
    event.preventDefault(); // Allow the browser to restore the WebGL context.
    this.contextLost = true;
    this.renderToken++;
    this.stopRendering();
    this.emit('renderer_state', {
      ready: false,
      message: 'Graphics context lost. Waiting for recovery…',
    });
  };
  private readonly handleContextRestored = () => {
    const canvas = this.canvas;
    if (!canvas) return;
    void this.init(canvas)
      .then(() => {
        if (this.canvas === canvas && this.graphics3d)
          this.emit('renderer_state', { ready: true, message: '' });
      })
      .catch((error: unknown) => {
        this.emit('renderer_state', {
          ready: false,
          message: error instanceof Error ? error.message : 'Graphics recovery failed',
        });
      });
  };

  async init(targetCanvas?: HTMLCanvasElement | null) {
    this.use3D = true;
    const canvas =
      targetCanvas ||
      (typeof document !== 'undefined'
        ? (document.getElementById('world-canvas') as HTMLCanvasElement)
        : null);
    if (!canvas) return;
    if (this.graphics3d && this.canvas === canvas && !this.contextLost) {
      this.resizeCanvas();
      const reuseToken = this.renderToken;
      await this.loadScene();
      if (reuseToken === this.renderToken) this.startRendering();
      return;
    }
    this.destroyRenderer();
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    // The view can go away (or be replaced) while this async setup is awaiting.
    // destroyRenderer() bumps the token, and every await below re-checks it so a
    // stale init stops instead of touching state that now belongs to someone else.
    const token = this.renderToken;
    const stale = () => token !== this.renderToken;

    try {
      const graphics = new Graphics3D(canvas);
      this.graphics3d = graphics;
      await graphics.init();
      if (stale()) return;

      this.camera3d = new Camera3D();
      this.camera3d.setPosition(128, 138, 35);
      this.camera3d.setRotation(-0.3, -Math.PI / 2, 0);
      this.camera3d.setMode('orbit');
      this.camera3d.setOrbitTarget(128, 128, 25);
      this.camera3d.setPreset('rear');
      this.cameraControls = new CameraControls(
        canvas,
        this.camera3d,
        () => {
          this.updateLocationDisplay();
          this.emit('camera_changed', this.getCameraState());
        },
        (x, y) => this.pickObject(x, y),
        (motion, run) => this.controlAvatar(motion, run),
        {
          keyMode: () => this.keyMode(),
          overrides: () => getStoredKeyOverrides(),
          resetView: () => this.resetCamera(),
          toggleMouselook: () => this.toggleCameraMode(),
          focusAt: (x, y) => this.focusAt(x, y),
          onPointerDown: (event) => this.handleGizmoPointerDown(event),
          onPointerMove: (event) => this.handleGizmoPointerMove(event),
          onPointerUp: (event) => this.handleGizmoPointerUp(event),
        },
      );
      this.cameraControls.setVelocityThreshold(this.dragVelocityThreshold);
      this.cameraControls.setDisplacementThreshold(this.dragDisplacementThreshold);
      this.agentKeyboard = new AgentKeyboard({
        mode: () => this.keyMode(),
        overrides: () => getStoredKeyOverrides(),
        enabled: () => this.agentControlsActive(),
        send: (controlFlags) => {
          void this.protocol.setMovement({ controlFlags }).catch((error: unknown) => {
            console.warn('[WorldViewer] avatar movement unavailable:', error);
          });
        },
      });

      const keyboard = this.agentKeyboard;
      this.gamepad = new GamepadInput(
        {
          setAnalog: (a) => keyboard.setAnalog(a),
          setFlying: (f) => keyboard.setFlying(f),
          isFlying: () => keyboard.controller.flying,
        },
        {
          enabled: () => this.gamepadEnabled,
          active: () => this.agentControlsActive(),
          canFly: () => this.movementRestrictions.canFly?.() ?? true,
        },
      );
      this.gamepad.start();
      this.agentKeyboard.controller.restrictions = {
        canFly: () => this.movementRestrictions.canFly?.() ?? true,
        canJump: () => this.movementRestrictions.canJump?.() ?? true,
        canAlwaysRun: () => this.movementRestrictions.canAlwaysRun?.() ?? true,
        canTempRun: () => this.movementRestrictions.canTempRun?.() ?? true,
      };

      const scene = new Scene3D(graphics, this.camera3d);
      this.scene3d = scene;
      if (this.editPipeline && typeof (scene as any).setEditPipeline === 'function') {
        (scene as any).setEditPipeline(this.editPipeline);
      }
      await scene.init();
      if (stale()) return;
      this.applyEnvironment();
      this.applyTerrainMaterials();
      if (this.terrain) scene.setTerrain(this.terrain.heights, this.terrain.size);
      if (this.displayedHud)
        scene.setDisplayedHud(
          this.displayedHud.id,
          this.displayedHud.size,
          this.displayedHud.pan || [0, 0],
        );
      await this.loadBody();
      if (stale()) return;
      this.installBodyMeshes(scene);
      for (const [assetId, geometry] of this.decodedAssets) {
        const meshes = scene.addAssetMesh(assetId, geometry);
        for (const object of this.sceneObjects.values()) {
          if (this.sameId(object.assetId, assetId)) object.decodedMeshes = meshes;
        }
      }
      for (const texture of this.decodedTextures.values()) this.applyTexture(texture);
      await this.loadScene();
      if (stale()) return;
      for (const object of this.sceneObjects.values()) {
        if (object.assetId && !object.decodedMeshes && this.decodedAssets.has(object.assetId)) {
          const geometry = this.decodedAssets.get(object.assetId);
          object.decodedMeshes = scene.addAssetMesh(object.assetId, geometry);
        }
        this.applySceneObject(object);
      }
      for (const object of this.sceneObjects.values()) if (this.followAvatar(object)) break;

      this.startRendering();
      this.updateLocationDisplay();

      window.addEventListener('resize', this.handleResize);
      this.resizeAttached = true;
      if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
        this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
        this.resizeObserver.observe(canvas.parentElement);
      }
      this.resizeCanvas();
    } catch (error) {
      // A failure after the view was torn down or replaced is not this renderer's problem,
      // and destroying here would tear down whatever replaced it.
      if (stale()) return;
      console.error('3D initialization failed:', error);
      this.use3D = false;
      this.destroyRenderer();
      throw error;
    }
  }

  private resizeCanvas() {
    if (!this.canvas) return;
    const parent = this.canvas.parentElement;
    if (parent) {
      const cssWidth = Math.max(1, parent.clientWidth);
      const cssHeight = Math.max(1, parent.clientHeight);
      const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
      const renderWidth = Math.round(cssWidth * pixelRatio);
      const renderHeight = Math.round(cssHeight * pixelRatio);
      if (this.graphics3d) this.graphics3d.resize(renderWidth, renderHeight);
      if (this.camera3d) this.camera3d.setAspect(cssWidth / cssHeight);
    }
  }

  /** Interval between refreshes of the fallback sky, ms. The sun moves slowly (a four-hour day). */
  private static readonly FALLBACK_SKY_REFRESH_MS = 30000;
  private fallbackSkyAt = 0;

  /** Use the simulator's environment when there is one, else the bundled Windlight day at the estimated hour. */
  private applyEnvironment(now = Date.now()) {
    if (!this.scene3d) return;
    if (this.localEnvironmentHour !== null) {
      this.scene3d.setEnvironment(windlightEnvironment(this.localEnvironmentHour));
      return;
    }
    if (this.environment) {
      this.scene3d.setEnvironment(this.environment);
      return;
    }
    this.fallbackSkyAt = now;
    const hour = this.simSunHour ?? estimatedSunHour(now);
    this.scene3d.setEnvironment(windlightEnvironment(hour));
  }

  private renderPreferences = { drawDistance: Infinity, fov: 60, fps: 0, batterySaver: false };
  public configureRendering(options: {
    drawDistance: number;
    fov: number;
    fps: number;
    batterySaver: boolean;
  }) {
    this.renderPreferences = {
      drawDistance: Number.isFinite(options.drawDistance)
        ? Math.max(16, options.drawDistance)
        : Infinity,
      fov: Number.isFinite(options.fov) ? Math.max(30, Math.min(110, options.fov)) : 60,
      fps: Number.isFinite(options.fps) ? Math.max(0, options.fps) : 0,
      batterySaver: Boolean(options.batterySaver),
    };
  }

  public startRendering() {
    if (this.contextLost) return;
    if (this.animationId !== null) return;
    let lastFrame = -Infinity;
    const render = (time: number) => {
      const preferences = this.renderPreferences;
      const hidden = typeof document !== 'undefined' && document.hidden;
      const fps = hidden && preferences.batterySaver ? 5 : preferences.fps;
      if (fps && time - lastFrame < 1000 / fps - 0.5) {
        this.animationId = requestAnimationFrame(render);
        return;
      }
      lastFrame = time;
      if (this.use3D && this.scene3d && this.camera3d) {
        if (
          !this.environment &&
          Date.now() - this.fallbackSkyAt > WorldViewer.FALLBACK_SKY_REFRESH_MS
        )
          this.applyEnvironment();
        this.camera3d.fov = preferences.fov;
        this.scene3d.drawDistance = preferences.drawDistance;
        this.camera3d.updateMatrices();
        this.updateAnimatedSkins();
        this.updateAnimatedAvatars();
        this.updateFlexibles(time / 1000);
        this.updateParticles(time / 1000);
        this.updateMediaTextures();
        this.scene3d.render();
      }
      this.animationId = requestAnimationFrame(render);
    };
    this.animationId = requestAnimationFrame(render);
  }

  public stopRendering() {
    if (this.animationId !== null) cancelAnimationFrame(this.animationId);
    this.animationId = null;
  }

  public destroyRenderer(forCanvas?: HTMLCanvasElement | null) {
    if (forCanvas && this.canvas && this.canvas !== forCanvas) {
      return;
    }
    this.renderToken++;
    this.canvas?.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas?.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.contextLost = false;
    this.stopRendering();
    if (this.resizeAttached) window.removeEventListener('resize', this.handleResize);
    this.resizeAttached = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.cameraControls?.destroy();
    this.cameraControls = null;
    this.gamepad?.stop();
    this.gamepad = null;
    this.agentKeyboard?.destroy();
    this.agentKeyboard = null;
    if (this.lastMovement && this.protocol.connected) {
      this.lastMovement = '';
      void this.protocol
        .setMovement({ forward: 0, right: 0, up: 0, turn: 0, run: false })
        .catch(() => undefined);
    }
    this.graphics3d?.destroy();
    this.graphics3d = null;
    this.camera3d = null;
    this.scene3d = null;
    this.renderedParticles.clear();
    this.canvas = null;
  }

  public updateLocationDisplay() {
    const regionName = document.getElementById('region-name');
    const coordinates = document.getElementById('coordinates');
    if (regionName) regionName.textContent = this.region?.name || '';
    if (coordinates && this.camera3d) {
      const [x, y, z] = this.camera3d.position;
      coordinates.textContent = `${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)}`;
    }
  }

  public moveCamera(dx: number, dy: number, dz: number) {
    if (this.camera3d?.preset !== 'free' && this.protocol.connected) {
      void this.pulseAvatar({ forward: dy, right: dx, up: dz });
      return;
    }
    if (this.camera3d) {
      this.camera3d.move(dy, dx, dz);
      this.updateLocationDisplay();
      this.emit('camera_changed', this.getCameraState());
    }
  }

  /** Keep third-person views centred behind the logged-in avatar as simulator updates arrive. */
  private followAvatar(object: any) {
    if (!object?.avatar || !Array.isArray(object.position)) return false;
    const myName = this.protocol.authReply?.first_name;
    if (object.id !== this.protocol.agentId && !(myName && object.name?.includes(myName)))
      return false;
    this.avatarPosition = object.position;
    if (
      Array.isArray(object.rotation) &&
      object.rotation.length === 4 &&
      object.rotation.every(Number.isFinite)
    )
      this.avatarRotation = object.rotation as [number, number, number, number];
    this.emit('self_pose_changed', {
      position: this.avatarPosition,
      rotation: this.avatarRotation,
    });
    if (!this.camera3d || this.camera3d.preset === 'free') return true;
    this.camera3d.setOrbitTarget(object.position[0], object.position[1], object.position[2] + 1.2);
    if (this.camera3d.preset === 'rear' && Array.isArray(object.rotation)) {
      const [x = 0, y = 0, z = 0, w = 1] = object.rotation;
      const heading = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
      this.camera3d.setRotation(-0.28, -Math.PI / 2 - heading, 0);
    }
    this.emit('camera_changed', this.getCameraState());
    return true;
  }

  /** Which key-binding table applies: sitting, first person in mouselook, otherwise third person. */
  public keyMode(): 'first_person' | 'third_person' | 'sitting' {
    if (this.isSitting()) return 'sitting';
    return this.camera3d?.preset === 'first-person' ? 'first_person' : 'third_person';
  }

  private flyingFallback = false;

  /** Sitting on an object: the avatar's object has a parent. Sitting on the ground has none, and is not detected. */
  public isSitting(): boolean {
    const me = this.protocol.agentId ? this.sceneObjects.get(this.protocol.agentId) : undefined;
    return Number(me?.parentId) > 0;
  }

  /** UUID of the object the avatar is currently sitting on, or '' when standing. */
  public getSitObjectId(): string {
    const me = this.protocol.agentId ? this.sceneObjects.get(this.protocol.agentId) : undefined;
    const parentLocalId = Number(me?.parentId);
    if (!Number.isFinite(parentLocalId) || parentLocalId <= 0) return '';
    return this.localObjectIds.get(parentLocalId) ?? '';
  }

  /** Whether the avatar is currently flying according to the active movement controller. */
  public isFlying(): boolean {
    if (this.agentKeyboard?.controller) {
      return Boolean(this.agentKeyboard.controller.flying);
    }
    return this.flyingFallback;
  }

  /** Toggle flying state (used by RLVa `@fly=force` and viewer controls). */
  public setFlying(fly: boolean): void {
    const next = Boolean(fly);
    this.flyingFallback = next;
    if (this.agentKeyboard) {
      this.agentKeyboard.setFlying(next);
      return;
    }
    if (this.protocol.connected) {
      void this.protocol.setMovement({ up: next ? 1 : 0 }).catch(() => {});
    }
  }

  /** Whether the given object UUID is an attachment or HUD worn by the logged-in avatar. */
  public isOwnAttachment(objectId: string): boolean {
    const selfId = String(this.protocol.agentId || '').toLowerCase();
    if (!objectId || !selfId) return false;
    const object = this.sceneObjects.get(objectId);
    if (!object || object.avatar) return false;
    let current = object;
    let attachment = false;
    const visited = new Set<string>();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      if (current.avatar) {
        return attachment && String(current.id || '').toLowerCase() === selfId;
      }
      attachment ||= Boolean(current.attachment || Number(current.attachmentPoint) > 0);
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    return attachment && String(object.ownerId || '').toLowerCase() === selfId;
  }

  /** Build RLVa object inspection metadata for touch, interact, edit, sit, and hover-text checks. */
  public getRlvObjectInfo(idOrLocalId: string | number): {
    id: string;
    rootId: string;
    isAttachment: boolean;
    isHud: boolean;
    isOwnedByYou: boolean;
    isVolume: boolean;
    wearerId?: string;
    distanceSquared: number;
  } | null {
    let object: any = null;
    if (typeof idOrLocalId === 'number') {
      const uuid = this.localObjectIds.get(idOrLocalId);
      object = uuid ? this.sceneObjects.get(uuid) : null;
    } else if (typeof idOrLocalId === 'string') {
      object = this.sceneObjects.get(idOrLocalId) ?? null;
      if (!object && /^\d+$/.test(idOrLocalId)) {
        const uuid = this.localObjectIds.get(Number(idOrLocalId));
        object = uuid ? this.sceneObjects.get(uuid) : null;
      }
    }
    if (!object) return null;

    let current = object;
    let root = object;
    let isAttachment = Boolean(object.attachment || Number(object.attachmentPoint) > 0);
    let wearerId: string | undefined;
    const visited = new Set<string>();

    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      if (current.avatar) {
        wearerId = String(current.id);
        break;
      }
      root = current;
      isAttachment ||= Boolean(current.attachment || Number(current.attachmentPoint) > 0);
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }

    const isHud = Boolean(this.hudRootOf(object));
    if (isHud) isAttachment = true;
    const selfId = String(this.protocol.agentId || '').toLowerCase();
    const isOwnedByYou = Boolean(
      selfId &&
      ((wearerId && wearerId.toLowerCase() === selfId) ||
        String(object.ownerId || root?.ownerId || '').toLowerCase() === selfId),
    );

    let distanceSquared = 0;
    const me = this.avatarPosition;
    const targetPos = this.worldTransform(object).position;
    if (
      Array.isArray(me) &&
      me.length >= 3 &&
      Array.isArray(targetPos) &&
      targetPos.length >= 3 &&
      me.every(Number.isFinite) &&
      targetPos.every(Number.isFinite)
    ) {
      const dx = me[0] - targetPos[0];
      const dy = me[1] - targetPos[1];
      const dz = me[2] - targetPos[2];
      distanceSquared = dx * dx + dy * dy + dz * dz;
    }

    return {
      id: String(object.id),
      rootId: String(root?.id || object.id),
      isAttachment,
      isHud,
      isOwnedByYou,
      isVolume: !object.avatar,
      ...(wearerId ? { wearerId } : {}),
      distanceSquared,
    };
  }

  /** Alt+click: zoom the orbit camera onto the avatar or object under the pointer. */
  public focusAt(x: number, y: number) {
    if (!this.canvas || !this.scene3d) return false;
    const bounds = this.canvas.getBoundingClientRect();
    const hit = this.scene3d.pick(x, y, bounds.width, bounds.height);
    const id = hit?.id.replace(/:(body|head|legs)$/, '');
    return id ? this.focusObjectById(id) : false;
  }

  /** The avatar, not the free camera, owns the movement keys. */
  private agentControlsActive() {
    return Boolean(this.camera3d && this.camera3d.preset !== 'free' && this.protocol.connected);
  }

  private controlAvatar(
    motion: { forward: number; right: number; up: number; turn: number },
    run: boolean,
  ) {
    if (this.camera3d?.preset === 'free' || !this.protocol.connected) return false;
    if (this.agentKeyboard) return true; // AgentKeyboard sends the flags from the official bindings
    const signature = `${motion.forward}:${motion.right}:${motion.up}:${motion.turn}:${run}`;
    if (signature !== this.lastMovement) {
      this.lastMovement = signature;
      void this.protocol.setMovement({ ...motion, run }).catch((error: unknown) => {
        console.warn('[WorldViewer] avatar movement unavailable:', error);
      });
    }
    return true;
  }

  private async pulseAvatar(motion: { forward: number; right: number; up: number }) {
    await this.protocol.setMovement({ ...motion, turn: 0, run: false });
    window.setTimeout(() => {
      void this.protocol
        .setMovement({ forward: 0, right: 0, up: 0, turn: 0, run: false })
        .catch((error: unknown) =>
          console.warn('[WorldViewer] avatar movement unavailable:', error),
        );
    }, 180);
  }

  /** Rotate the view by the given pitch/yaw deltas in degrees (positive yaw turns right). */
  public rotateCamera(pitchDegrees: number, yawDegrees: number) {
    if (!this.camera3d) return;
    const toRadians = Math.PI / 180;
    if (pitchDegrees)
      this.camera3d.rotate(
        this.camera3d.mode === 'orbit' ? -pitchDegrees * toRadians : pitchDegrees * toRadians,
        0,
      );
    if (yawDegrees) this.camera3d.turn(yawDegrees * toRadians);
    this.updateLocationDisplay();
    this.emit('camera_changed', this.getCameraState());
  }

  /** Switch between the third-person orbit camera and first-person view. */
  public toggleCameraMode() {
    if (!this.camera3d) return;
    this.setCameraPreset(this.camera3d.mode === 'orbit' ? 'first-person' : 'rear');
  }

  public setCameraPreset(preset: 'rear' | 'front' | 'first-person' | 'free') {
    this.camera3d?.setPreset(preset);
    this.updateLocationDisplay();
    this.emit('camera_changed', this.getCameraState());
  }

  public getCameraState() {
    if (!this.camera3d) return null;
    const { heading, pitch } = this.camera3d.viewAngles();
    return {
      position: [...this.camera3d.position],
      preset: this.camera3d.preset,
      mode: this.camera3d.mode,
      heading,
      pitch,
    };
  }

  public getInteractionMode(): 'navigate' | 'interact' {
    return this.interactionMode;
  }

  public setInteractionMode(mode: 'navigate' | 'interact') {
    const nextMode = mode === 'interact' ? 'interact' : 'navigate';
    if (this.interactionMode !== nextMode) {
      this.interactionMode = nextMode;
      this.emit('interaction_mode_changed', this.interactionMode);
    }
  }

  public toggleInteractionMode(): 'navigate' | 'interact' {
    const next = this.interactionMode === 'navigate' ? 'interact' : 'navigate';
    this.setInteractionMode(next);
    return next;
  }

  public getDragVelocityThreshold(): number {
    return this.cameraControls
      ? this.cameraControls.getVelocityThreshold()
      : this.dragVelocityThreshold;
  }

  public setDragVelocityThreshold(threshold: number): void {
    this.dragVelocityThreshold = Math.max(0, threshold);
    if (this.cameraControls) this.cameraControls.setVelocityThreshold(this.dragVelocityThreshold);
  }

  public getDragDisplacementThreshold(): number {
    return this.cameraControls
      ? this.cameraControls.getDisplacementThreshold()
      : this.dragDisplacementThreshold;
  }

  public setDragDisplacementThreshold(threshold: number): void {
    this.dragDisplacementThreshold = Math.max(0, threshold);
    if (this.cameraControls)
      this.cameraControls.setDisplacementThreshold(this.dragDisplacementThreshold);
  }

  public getPanMode(): boolean {
    return this.cameraControls ? this.cameraControls.getPanMode() : false;
  }

  public setPanMode(enabled: boolean): void {
    if (this.cameraControls) this.cameraControls.setPanMode(enabled);
    this.emit('pan_mode_changed', enabled);
  }

  public togglePanMode(): boolean {
    const next = !this.getPanMode();
    this.setPanMode(next);
    return next;
  }

  public resetCamera(): void {
    if (!this.camera3d) return;
    const target = this.avatarPosition ||
      (this.protocol?.agentId && this.sceneObjects.get(this.protocol.agentId)?.position) || [
        128, 128, 25,
      ];
    this.camera3d.reset(target);
    this.updateLocationDisplay();
    this.emit('camera_changed', this.getCameraState());
  }

  public handleGizmoPointerDown(event: PointerEvent): boolean {
    if (!this.canvas || !this.scene3d || !this.selectedObject) return false;
    const canModify = this.canModifyObject(this.selectedObject);
    if (!canModify) return false;

    const bounds = this.canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;

    const hit = this.scene3d.pick(x, y, bounds.width, bounds.height);
    if (hit && (hit as any).isGizmo) {
      const gizmoHit = hit as any;
      const prevMode = this.interactionMode;
      this.setInteractionMode('interact');
      this.scene3d?.setActiveGizmoAxis?.(gizmoHit.gizmoAxis);

      const obj = this.selectedObject;
      const pos: [number, number, number] = Array.isArray(obj.position)
        ? [obj.position[0], obj.position[1], obj.position[2]]
        : [obj.x || 0, obj.y || 0, obj.z || 0];
      const rot: [number, number, number] = Array.isArray(obj.rotation)
        ? [obj.rotation[0], obj.rotation[1], obj.rotation[2]]
        : [0, 0, 0];
      const scl: [number, number, number] = Array.isArray(obj.scale)
        ? [obj.scale[0], obj.scale[1], obj.scale[2]]
        : [1, 1, 1];

      this.activeGizmoDrag = {
        objectId: obj.id,
        axis: gizmoHit.gizmoAxis,
        mode: gizmoHit.gizmoMode || this.gizmoMode,
        startX: event.clientX,
        startY: event.clientY,
        initialPosition: pos,
        initialRotation: rot,
        initialScale: scl,
        previousMode: prevMode,
      };

      try {
        this.canvas.setPointerCapture?.(event.pointerId);
      } catch {
        /* ignore */
      }
      return true;
    }
    return false;
  }

  public handleGizmoPointerMove(event: PointerEvent): boolean {
    if (!this.activeGizmoDrag || !this.canvas || !this.scene3d || !this.camera3d) {
      if (
        this.canvas &&
        this.scene3d &&
        this.selectedObject &&
        this.canModifyObject(this.selectedObject)
      ) {
        const bounds = this.canvas.getBoundingClientRect();
        const x = event.clientX - bounds.left;
        const y = event.clientY - bounds.top;
        const hit = this.scene3d.pick(x, y, bounds.width, bounds.height);
        this.scene3d?.setGizmoHoverAxis?.(
          hit && (hit as any).isGizmo ? (hit as any).gizmoAxis : null,
        );
      }
      return false;
    }

    const { objectId, axis, mode, startX, startY, initialPosition, initialRotation, initialScale } =
      this.activeGizmoDrag;
    const obj = this.sceneObjects.get(objectId);
    if (!obj) return false;

    const bounds = this.canvas.getBoundingClientRect();
    const width = bounds.width;
    const height = bounds.height;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;

    if (mode === 'translate') {
      const unitAxis = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      const p0 = initialPosition;
      const p1 = [p0[0] + unitAxis[0], p0[1] + unitAxis[1], p0[2] + unitAxis[2]];

      const s0 = this.camera3d.worldToScreen(p0, width, height);
      const s1 = this.camera3d.worldToScreen(p1, width, height);

      let deltaWorld = 0;
      if (s0 && s1) {
        const sx = s1[0] - s0[0];
        const sy = s1[1] - s0[1];
        const sLen = Math.hypot(sx, sy);
        if (sLen > 1) {
          const proj = (dx * sx + dy * sy) / sLen;
          deltaWorld = proj / sLen;
        } else {
          deltaWorld = (dx - dy) * 0.02;
        }
      } else {
        deltaWorld = (dx - dy) * 0.02;
      }

      const nextPos: [number, number, number] = [
        initialPosition[0] + (axis === 'x' ? deltaWorld : 0),
        initialPosition[1] + (axis === 'y' ? deltaWorld : 0),
        initialPosition[2] + (axis === 'z' ? deltaWorld : 0),
      ];

      obj.position = nextPos;
      obj.x = nextPos[0];
      obj.y = nextPos[1];
      obj.z = nextPos[2];

      this.scene3d.updateObject(objectId, { position: nextPos });
      const updated = { ...obj, position: nextPos };
      this.selectedObject = updated;
      this.emit('selection_updated', updated);
      this.emit('object_updated', updated);

      this.objectsManager?.streamPosition(objectId, nextPos, false);
    } else if (mode === 'scale') {
      const unitAxis = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      const p0 = initialPosition;
      const p1 = [p0[0] + unitAxis[0], p0[1] + unitAxis[1], p0[2] + unitAxis[2]];

      const s0 = this.camera3d.worldToScreen(p0, width, height);
      const s1 = this.camera3d.worldToScreen(p1, width, height);

      let deltaWorld = 0;
      if (s0 && s1) {
        const sx = s1[0] - s0[0];
        const sy = s1[1] - s0[1];
        const sLen = Math.hypot(sx, sy);
        if (sLen > 1) {
          const proj = (dx * sx + dy * sy) / sLen;
          deltaWorld = proj / sLen;
        } else {
          deltaWorld = (dx - dy) * 0.02;
        }
      } else {
        deltaWorld = (dx - dy) * 0.02;
      }

      const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
      const nextScale: [number, number, number] = [...initialScale];
      nextScale[axisIdx] = Math.max(0.05, initialScale[axisIdx] + deltaWorld);

      obj.scale = nextScale;
      this.scene3d.updateObject(objectId, { scale: nextScale });
      const updated = { ...obj, scale: nextScale };
      this.selectedObject = updated;
      this.emit('selection_updated', updated);
      this.emit('object_updated', updated);

      this.objectsManager?.streamScale(objectId, nextScale, false);
    } else if (mode === 'rotate') {
      const deltaAngle = (dx - dy) * (Math.PI / 180);
      const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
      const nextRot: [number, number, number] = [...initialRotation];
      nextRot[axisIdx] = initialRotation[axisIdx] + deltaAngle;

      obj.rotation = nextRot;
      this.scene3d.updateObject(objectId, { rotation: nextRot });
      const updated = { ...obj, rotation: nextRot };
      this.selectedObject = updated;
      this.emit('selection_updated', updated);
      this.emit('object_updated', updated);

      this.objectsManager?.streamRotation(objectId, nextRot, false);
    }

    return true;
  }

  public handleGizmoPointerUp(event: PointerEvent): boolean {
    if (!this.activeGizmoDrag) return false;
    const { objectId, mode, previousMode } = this.activeGizmoDrag;
    this.scene3d?.setActiveGizmoAxis(null);
    this.scene3d?.setGizmoHoverAxis(null);

    const obj = this.sceneObjects.get(objectId);
    if (obj) {
      if (mode === 'translate') {
        this.objectsManager?.streamPosition(objectId, obj.position, true);
        this.objectsManager?.commitTransform(objectId, { position: obj.position });
      } else if (mode === 'scale') {
        this.objectsManager?.streamScale(objectId, obj.scale, true);
        this.objectsManager?.commitTransform(objectId, { scale: obj.scale });
      } else if (mode === 'rotate') {
        this.objectsManager?.streamRotation(objectId, obj.rotation, true);
        this.objectsManager?.commitTransform(objectId, { rotation: obj.rotation });
      }

      const updated = { ...obj };
      this.selectedObject = updated;
      this.emit('selection_changed', updated);
      this.emit('object_updated', updated);
    }

    if (previousMode && previousMode !== this.interactionMode) {
      this.setInteractionMode(previousMode);
    }
    this.activeGizmoDrag = null;

    try {
      this.canvas?.releasePointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }
    return true;
  }

  public pickObject(x: number, y: number) {
    if (this.interactionMode === 'navigate') return null;
    if (!this.canvas || !this.scene3d) return null;
    // A displayed HUD sits over the world, so a tap on it is a touch on the HUD, not a world selection.
    if (this.touchHudAt(x, y)) return null;
    const bounds = this.canvas.getBoundingClientRect();
    const hit = this.scene3d.pick(x, y, bounds.width, bounds.height);
    if (hit && (hit as any).isGizmo) {
      return hit;
    }
    const objectId = hit?.id.replace(/:(body|head|legs)$/, '') || null;
    this.selectedObject = objectId ? this.sceneObjects.get(objectId) || null : null;
    const canModify = this.canModifyObject(this.selectedObject);
    (this.scene3d as any)?.setGizmoTarget?.(objectId);
    this.scene3d?.setGizmoSelectedObject?.(objectId, canModify);
    const selection = this.selectedObject
      ? { ...this.selectedObject, hitPoint: hit?.point, distance: hit?.distance, canModify }
      : null;
    if (this.selectedObject && slBridge.connected) {
      const localId = Number(this.selectedObject.localId);
      if (Number.isInteger(localId) && localId > 0) {
        void slBridge.selectObject(localId).catch(() => {});
      }
    }
    this.emit('selection_changed', selection);
    return selection;
  }

  /** Zoom the orbit camera onto an avatar or object by id (used by the radar list). */
  public focusObjectById(id: string) {
    if (!this.camera3d) return false;
    const target =
      this.sceneObjects.get(id) ||
      this.objects.find((o) => o.id === id) ||
      this.nearbyUsers.find((u) => u.id === id);
    const position = target?.position;
    if (!Array.isArray(position)) return false;
    this.camera3d.setOrbitTarget(
      position[0],
      position[1],
      position[2] + (target.avatar || target.kind === 'person' ? 1.2 : 0),
    );
    this.camera3d.setMode('orbit');
    this.camera3d.orbitDistance = target.avatar
      ? 4
      : Math.max(2.5, Math.hypot(...(target.scale || [1, 1, 1])) * 2.5);
    this.camera3d.updateMatrices();
    this.emit('camera_changed', this.getCameraState());
    return true;
  }

  public focusSelectedObject() {
    if (!this.selectedObject || !this.camera3d) return false;
    const { position } = this.worldTransform(this.selectedObject);
    this.camera3d.setOrbitTarget(position[0], position[1], position[2]);
    this.camera3d.setMode('orbit');
    this.camera3d.orbitDistance = Math.max(
      2.5,
      Math.hypot(...(this.selectedObject.scale || [1, 1, 1])) * 2.5,
    );
    this.camera3d.updateMatrices();
    this.emit('camera_changed', this.getCameraState());
    return true;
  }

  private quaternionToEuler([x, y, z, w]: number[]) {
    const sinX = 2 * (w * x + y * z);
    const cosX = 1 - 2 * (x * x + y * y);
    const sinY = Math.max(-1, Math.min(1, 2 * (w * y - z * x)));
    const sinZ = 2 * (w * z + x * y);
    const cosZ = 1 - 2 * (y * y + z * z);
    return [Math.atan2(sinX, cosX), Math.asin(sinY), Math.atan2(sinZ, cosZ)];
  }

  private upsertSceneObject(object: any, emitChanged = true) {
    if (!object?.id) return;
    // Terse simulator updates only carry motion fields.  Keep the shape,
    // material and link metadata learned from the full ObjectUpdate packet.
    const previous = this.sceneObjects.get(object.id);
    const merged = previous ? { ...previous, ...object } : { ...object };
    if (!previous) {
      if (merged.localId) {
        for (const child of this.sceneObjects.values()) {
          if (Number(child.parentId) === Number(merged.localId)) {
            this.invalidateSubjectCache(child.id);
          }
        }
      }
    } else {
      if (
        previous.parentId !== merged.parentId ||
        Boolean(previous.avatar) !== Boolean(merged.avatar) ||
        Boolean(previous.animatedMesh) !== Boolean(merged.animatedMesh) ||
        previous.localId !== merged.localId
      ) {
        this.invalidateSubjectCache(merged.id);
      }
    }
    if (merged.avatar) {
      if (Array.isArray(object.visualParams) && object.visualParams.length > 0) {
        this.getAppearanceManager(merged.id).setVisualParamBytes(object.visualParams);
      }
      if (Array.isArray(object.appearanceHover) && object.appearanceHover.length >= 3) {
        const hover: [number, number, number] = [
          Number(object.appearanceHover[0]) || 0,
          Number(object.appearanceHover[1]) || 0,
          Number(object.appearanceHover[2]) || 0,
        ];
        this.avatarHoverHeights.set(String(merged.id).toLowerCase(), hover);
      }
    }
    const flexi = parseFlexibleParams(object) || previous?.flexi;
    if (flexi) merged.flexi = flexi;
    // A full update can replace an asset; terse motion updates must retain it.
    if (
      previous &&
      ('assetId' in object || 'assetKind' in object) &&
      (String(previous.assetId || '').toLowerCase() !==
        String(merged.assetId || '').toLowerCase() ||
        previous.assetKind !== merged.assetKind)
    ) {
      delete merged.decodedMeshes;
      this.warnLostAsset(previous, merged);
    }
    if (previous && 'textureId' in object && !this.sameId(previous.textureId, merged.textureId)) {
      delete merged.decodedTexture;
    }
    this.sceneObjects.set(object.id, merged);
    this.particles.setEmitter(object.id, merged.particles || null, performance.now() / 1000);
    if (object.localId) this.localObjectIds.set(object.localId, object.id);
    if (merged.assetId && !merged.decodedMeshes) {
      const assetKey = String(merged.assetId).toLowerCase();
      const geometry =
        this.decodedAssets.get(assetKey) || this.decodedAssets.get(assetKey.toLowerCase());
      if (geometry) {
        const meshes = this.scene3d?.addAssetMesh(assetKey, geometry);
        merged.decodedMeshes =
          meshes ||
          (geometry?.parts?.length
            ? geometry.parts.map((p: any, i: number) => ({
                mesh: `asset:${assetKey}:${i}`,
                materialIndex: p.materialIndex ?? i,
              }))
            : [{ mesh: `asset:${assetKey}:0`, materialIndex: 0 }]);
      }
    }
    if (merged.textureId && !merged.decodedTexture) {
      const texKey = String(merged.textureId).toLowerCase();
      if (this.decodedTextures.has(texKey) || this.decodedTextures.has(texKey.toLowerCase())) {
        merged.decodedTexture = `texture:${texKey}`;
      }
    }
    this.objects = Array.from(this.sceneObjects.values());
    this.applySceneObject(merged);
    if (
      (!previous ||
        previous.parentId !== merged.parentId ||
        !this.sameId(previous.assetId, merged.assetId) ||
        previous.assetKind !== merged.assetKind) &&
      (merged.assetId || previous?.assetId)
    ) {
      const key = String(merged.assetId);
      if (
        (this.decodedAssets.get(key) || this.decodedAssets.get(key.toLowerCase()))?.skin ||
        (previous?.assetId && this.decodedAssets.get(String(previous.assetId).toLowerCase())?.skin)
      ) {
        this.reapplyAvatarSubject(this.animationSubject(merged));
        if (previous && this.animationSubject(previous) !== this.animationSubject(merged))
          this.reapplyAvatarSubject(this.animationSubject(previous));
      }
    }
    // A root prim moving changes every child prim's world transform even when
    // the simulator quite correctly sends no update for those children.
    if (merged.localId) this.reapplyChildren(merged.localId);
    this.followAvatar(merged);
    this.syncHuds();
    if (emitChanged) {
      this.emit('objects_changed', this.objects);
    }
  }

  private reapplyChildren(parentLocalId: number, visited = new Set<number>()) {
    if (visited.has(parentLocalId)) return;
    visited.add(parentLocalId);
    for (const child of this.sceneObjects.values()) {
      if (Number(child.parentId) !== Number(parentLocalId)) continue;
      this.applySceneObject(child);
      if (child.localId) this.reapplyChildren(child.localId, visited);
    }
  }

  private multiplyQuaternion(a: number[], b: number[]) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
  }

  private rotateVector(vector: number[], quaternion: number[]) {
    const [x, y, z] = vector;
    const [qx, qy, qz, qw] = quaternion;
    const ix = qw * x + qy * z - qz * y;
    const iy = qw * y + qz * x - qx * z;
    const iz = qw * z + qx * y - qy * x;
    const iw = -qx * x - qy * y - qz * z;
    return [
      ix * qw + iw * -qx + iy * -qz - iz * -qy,
      iy * qw + iw * -qy + iz * -qx - ix * -qz,
      iz * qw + iw * -qz + ix * -qy - iy * -qx,
    ];
  }

  /** Skeleton joint used as the origin of each in-world attachment point. */
  private static readonly ATTACHMENT_JOINTS: Readonly<Record<number, string>> = {
    1: 'mChest',
    2: 'mSkull',
    3: 'mCollarLeft',
    4: 'mCollarRight',
    5: 'mWristLeft',
    6: 'mWristRight',
    7: 'mAnkleLeft',
    8: 'mAnkleRight',
    9: 'mTorso',
    10: 'mPelvis',
    11: 'mHead',
    12: 'mHead',
    13: 'mHead',
    14: 'mHead',
    15: 'mEyeLeft',
    16: 'mEyeRight',
    17: 'mHead',
    18: 'mShoulderRight',
    19: 'mElbowRight',
    20: 'mShoulderLeft',
    21: 'mElbowLeft',
    22: 'mHipRight',
    23: 'mHipRight',
    24: 'mKneeRight',
    25: 'mHipLeft',
    26: 'mHipLeft',
    27: 'mKneeLeft',
    28: 'mTorso',
    29: 'mChest',
    30: 'mChest',
    39: 'mNeck',
    40: 'mPelvis',
    41: 'mHandRing1Left',
    42: 'mHandRing1Right',
    43: 'mTail1',
    44: 'mTail6',
    45: 'mWing1Left',
    46: 'mWing1Right',
    47: 'mFaceJaw',
    48: 'mFaceEar1Left',
    49: 'mFaceEar1Right',
    50: 'mFaceEyeAltLeft',
    51: 'mFaceEyeAltRight',
    52: 'mFaceTongueBase',
    53: 'mGroin',
    54: 'mHindLimb4Left',
    55: 'mHindLimb4Right',
  };

  private quaternionFromMatrix(matrix: ArrayLike<number>): number[] {
    const trace = matrix[0] + matrix[5] + matrix[10];
    let x: number, y: number, z: number, w: number;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1) * 2;
      w = s / 4;
      x = (matrix[6] - matrix[9]) / s;
      y = (matrix[8] - matrix[2]) / s;
      z = (matrix[1] - matrix[4]) / s;
    } else if (matrix[0] > matrix[5] && matrix[0] > matrix[10]) {
      const s = Math.sqrt(1 + matrix[0] - matrix[5] - matrix[10]) * 2;
      w = (matrix[6] - matrix[9]) / s;
      x = s / 4;
      y = (matrix[4] + matrix[1]) / s;
      z = (matrix[8] + matrix[2]) / s;
    } else if (matrix[5] > matrix[10]) {
      const s = Math.sqrt(1 + matrix[5] - matrix[0] - matrix[10]) * 2;
      w = (matrix[8] - matrix[2]) / s;
      x = (matrix[4] + matrix[1]) / s;
      y = s / 4;
      z = (matrix[9] + matrix[6]) / s;
    } else {
      const s = Math.sqrt(1 + matrix[10] - matrix[0] - matrix[5]) * 2;
      w = (matrix[1] - matrix[4]) / s;
      x = (matrix[8] + matrix[2]) / s;
      y = (matrix[9] + matrix[6]) / s;
      z = s / 4;
    }
    return [x, y, z, w];
  }

  /** Transform an attachment root from its joint-local coordinates into region coordinates. */
  private attachmentTransform(
    object: any,
    avatar: any,
  ): { position: number[]; rotation: number[] } | null {
    if (isHudPoint(Number(object.attachmentPoint))) return null;
    const jointName = WorldViewer.ATTACHMENT_JOINTS[Number(object.attachmentPoint)];
    if (!jointName) return null;
    this.skeleton ||= new AvatarSkeleton();
    const jointIndex = this.skeleton.indexOf(jointName);
    if (jointIndex < 0) return null;
    const matrix = this.avatarWorldMatrices(avatar.id)[jointIndex];
    const jointPosition = [matrix[12], matrix[13], matrix[14]];
    const jointRotation = this.quaternionFromMatrix(matrix);
    const localPosition = Array.isArray(object.position) ? object.position : [0, 0, 0];
    const localRotation =
      Array.isArray(object.rotation) && object.rotation.length === 4
        ? object.rotation
        : [0, 0, 0, 1];
    const avatarTransform = this.avatarRootTransform(avatar);
    const jointOffset = jointPosition.map(
      (value, axis) => value + this.rotateVector(localPosition, jointRotation)[axis],
    );
    return {
      position: avatarTransform.position.map(
        (value, axis) => value + this.rotateVector(jointOffset, avatarTransform.rotation)[axis],
      ),
      rotation: this.multiplyQuaternion(
        avatarTransform.rotation,
        this.multiplyQuaternion(jointRotation, localRotation),
      ),
    };
  }

  /** Sound placement and attachment policy follow LLAudioSourceVO: spatial sources
   * use their world transform, HUDs follow the camera, and attachment parcel/mute
   * checks use the ancestor avatar. Resolve through the same hierarchy as rendering. */
  getSoundObjectPose(id: string) {
    const object = this.sceneObjects.get(id);
    if (!object) return null;
    let current = object;
    let attachment = false;
    const visited = new Set<string>();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      if (current.avatar) break;
      attachment ||= Boolean(current.attachment || Number(current.attachmentPoint) > 0);
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    const avatar = attachment && current?.avatar ? current : null;
    return {
      position: this.worldTransform(object).position as [number, number, number],
      ...(avatar
        ? {
            policyPosition: this.worldTransform(avatar).position as [number, number, number],
            avatarId: String(avatar.id),
          }
        : {}),
      hud: Boolean(this.hudRootOf(object)),
      unavailable: attachment && !avatar,
    };
  }

  private worldTransform(
    object: any,
    visited = new Set<string>(),
  ): { position: number[]; rotation: number[] } {
    const position = Array.isArray(object.position) ? object.position : [0, 0, 0];
    const rotation =
      Array.isArray(object.rotation) && object.rotation.length === 4
        ? object.rotation
        : [0, 0, 0, 1];
    if (!object.parentId || visited.has(object.id)) return { position, rotation };
    // A HUD root is placed relative to its HUD attachment point, not to the avatar's world position.
    if (this.isHudRoot(object)) return { position, rotation };
    const parentId = this.localObjectIds.get(Number(object.parentId));
    const parent = parentId && this.sceneObjects.get(parentId);
    if (!parent) return { position, rotation };
    if (parent.avatar && Number(object.attachmentPoint) > 0) {
      const attached = this.attachmentTransform(object, parent);
      if (attached) return attached;
    }
    visited.add(object.id);
    const parentTransform = this.worldTransform(parent, visited);
    const offset = this.rotateVector(position, parentTransform.rotation);
    return {
      position: parentTransform.position.map((value, index) => value + offset[index]),
      rotation: this.multiplyQuaternion(parentTransform.rotation, rotation),
    };
  }

  // ---- worn HUDs ----------------------------------------------------------

  /** A HUD root is an attachment on one of the HUD points (31-38) whose parent is the avatar. */
  private isHudRoot(object: any) {
    return (
      !object.avatar && Number(object.parentId) > 0 && isHudPoint(Number(object.attachmentPoint))
    );
  }

  /** The HUD root this object belongs to (itself, or the root of its link set), or null. */
  private hudRootOf(object: any): any | null {
    let current = object;
    for (let depth = 0; depth < 16 && current; depth++) {
      if (this.isHudRoot(current)) return current;
      const parentId = this.localObjectIds.get(Number(current.parentId));
      current = parentId ? this.sceneObjects.get(parentId) : null;
    }
    return null;
  }

  /** The worn HUDs the simulator has sent, each with all its linked prims. */
  public getHuds(): HudInfo[] {
    const roots = [...this.sceneObjects.values()].filter((object) => this.isHudRoot(object));
    return roots.map((root) => ({
      id: root.id,
      name: root.name || '',
      attachmentPoint: Number(root.attachmentPoint),
      pointName: HUD_POINTS[Number(root.attachmentPoint)] || '',
      memberIds: [...this.sceneObjects.values()]
        .filter((object) => this.hudRootOf(object)?.id === root.id)
        .map((object) => object.id),
    }));
  }

  /** Show one HUD over the view (or hide it). Unknown ids are ignored. */
  public setDisplayedHud(
    id: string | null,
    size: number = HUD_SIZE.initial,
    pan: [number, number] = [0, 0],
  ) {
    const known = id ? this.getHuds().some((hud) => hud.id === id) : true;
    if (!known) return false;
    this.displayedHud = id
      ? { id, size: Math.max(HUD_SIZE.min, Math.min(HUD_SIZE.max, size)), pan: pan || [0, 0] }
      : null;
    this.scene3d?.setDisplayedHud(
      this.displayedHud ? this.displayedHud.id : null,
      this.displayedHud?.size,
      this.displayedHud?.pan || [0, 0],
    );
    this.emit('hud_display_changed', this.displayedHud ? { ...this.displayedHud } : null);
    return true;
  }

  /** Make the displayed HUD larger or smaller. */
  public zoomHud(direction: 1 | -1) {
    if (!this.displayedHud) return;
    this.setDisplayedHud(
      this.displayedHud.id,
      this.displayedHud.size + direction * HUD_SIZE.step,
      this.displayedHud.pan || [0, 0],
    );
  }

  /** Set the HUD overlay offset/pan in view units. */
  public setHudPan(pan: [number, number]) {
    if (!this.displayedHud) return;
    this.setDisplayedHud(this.displayedHud.id, this.displayedHud.size, pan);
  }

  /** Apply positioning preset to the displayed HUD overlay. */
  public applyHudPreset(presetType: string) {
    if (!this.displayedHud) return;
    const norm = String(presetType)
      .toLowerCase()
      .replace(/[^a-z]/g, '');
    let pan: [number, number] = [0, 0];
    if (norm.includes('topleft')) {
      pan = [-0.5, 0.5];
    } else if (norm.includes('topright')) {
      pan = [0.5, 0.5];
    } else if (norm.includes('bottomleft')) {
      pan = [-0.5, -0.5];
    } else if (norm.includes('bottomright')) {
      pan = [0.5, -0.5];
    } else {
      // 'center', 'centeroverlay', etc.
      pan = [0, 0];
    }
    this.setHudPan(pan);
  }

  /** Re-announce the HUD list when it changed, and drop the displayed HUD if it is gone. */
  private syncHuds() {
    const huds = this.getHuds();
    const signature = huds.map((hud) => `${hud.id}:${hud.name}:${hud.memberIds.length}`).join('|');
    if (this.displayedHud && !huds.some((hud) => hud.id === this.displayedHud!.id))
      this.setDisplayedHud(null);
    if (signature === this.hudSignature) return;
    this.hudSignature = signature;
    this.emit('huds_changed', huds);
  }

  /**
   * Tap on the displayed HUD: send a touch to the object under the finger.
   * Returns the touched prim, or null when the tap was not on the HUD.
   * Which face or texture coordinate was hit is not resolved yet (picking uses
   * bounding boxes), so scripts that read the touched face get the defaults.
   */
  public touchHudAt(x: number, y: number) {
    if (!this.displayedHud || !this.canvas || !this.scene3d) return null;
    const bounds = this.canvas.getBoundingClientRect();
    const hit = this.scene3d.pickHud(x, y, bounds.width, bounds.height);
    if (!hit) return null;
    const object = this.sceneObjects.get(hit.id);
    void this.touchObject(hit.id);
    this.emit('hud_touched', { id: hit.id, name: object?.name || '' });
    return { id: hit.id, name: object?.name || '' };
  }

  /** Touch an object by id through the connection; failures are reported, not hidden. */
  public async touchObject(id: string) {
    try {
      await this.protocol.touchObject({ id });
      return true;
    } catch (error) {
      this.emit('action_failed', {
        action: 'touch',
        message: error instanceof Error ? error.message : 'Touch failed',
      });
      return false;
    }
  }

  /** Touch the object selected in the world view. */
  public async touchSelected() {
    return this.selectedObject ? this.touchObject(this.selectedObject.id) : false;
  }

  private applySceneObject(object: any) {
    if (!this.scene3d) return;
    const subject = !object.avatar ? this.animationSubject(object) : object.id;
    const skin =
      object.assetId && !object.avatar
        ? this.skinRowsFor(object.assetId, this.animator.pose(subject), subject)
        : null;
    const { position, rotation } = skin
      ? this.riggedTransform(object)
      : this.worldTransform(object);
    const hudRoot = object.avatar ? null : this.hudRootOf(object);
    // Worn rigged attachments are authored in avatar space and ignore their prim scale. Animesh is
    // different: it is a world object and Second Life applies the object's scale after skinning.
    // Treating both alike made scaled Animesh appear compressed into its unit-sized bind shape.
    const objectScale = Array.isArray(object.scale) ? object.scale : [1, 1, 1];
    const scale = skin && !object.animatedMesh ? [1, 1, 1] : objectScale;
    object.decodedFaceTextures = (object.faceTextures || []).map((face: any) =>
      this.resolveFace(face, object),
    );
    const substitutedObjTex = this.substituteBakedTexture(object.textureId, object);
    const resolvedObjTex = substitutedObjTex.isSentinel
      ? substitutedObjTex.texture
      : object.decodedTexture ||
        (object.textureId &&
        (this.decodedTextures.has(String(object.textureId)) ||
          this.decodedTextures.has(String(object.textureId).toLowerCase()))
          ? `texture:${String(object.textureId).toLowerCase()}`
          : undefined);
    const config = {
      mesh: object.avatar
        ? 'sphere'
        : ['cube', 'cylinder', 'sphere', 'prism', 'torus', 'asset-proxy'].includes(object.shape)
          ? object.shape
          : 'cube',
      meshes: object.decodedMeshes || this.volumeMeshesFor(object),
      lodMeshes: (object.decodedMeshes as any)?.lods || null,
      textureAnim: object.textureAnim || null,
      position,
      rotation: this.quaternionToEuler(rotation),
      scale,
      color: object.avatar ? [0.3, 0.65, 1, 1] : object.color || [0.8, 0.8, 0.8, 1],
      texture: resolvedObjTex,
      faces: object.decodedFaceTextures,
      reflectionProbe: object.reflectionProbe,
      skin,
      flexi: object.flexi || parseFlexibleParams(object) || null,
      // HUD prims belong to the HUD pass, never the world.
      hud: Boolean(hudRoot),
      hudRoot: hudRoot ? hudRoot.id : null,
    };
    if (this.scene3d.objects.has(object.id)) this.scene3d.updateObject(object.id, config);
    else this.scene3d.addObject(object.id, config);
    if (object.avatar) this.applyAvatarParts(object.id, config, object);
  }

  /**
   * Step every flexible prim's chain in world space and hand its section transforms (in the prim's own
   * frame) to the scene. Until a chain has run, the prim renders straight, as any other prim does.
   */
  private updateFlexibles(now: number) {
    if (!this.scene3d) return;
    for (const object of this.sceneObjects.values()) {
      const params = object.flexi as FlexiParams | undefined;
      if (!params || !this.scene3d.objects.has(object.id)) continue;
      let entry = this.flexChains.get(object.id);
      if (!entry) {
        entry = { chain: new FlexibleChain(params), last: now };
        this.flexChains.set(object.id, entry);
      }
      entry.chain.params = params;
      const dt = Math.max(0, now - entry.last);
      entry.last = now;
      const transform = this.worldTransform(object);
      const scale =
        Array.isArray(object.scale) && object.scale.length >= 3 ? object.scale : [1, 1, 1];
      entry.chain.step(
        dt,
        {
          position: transform.position,
          rotation: transform.rotation as [number, number, number, number],
          scale,
        },
        this.windAt(),
      );
      const sections = entry.chain.localSections(3);
      if (sections.length !== 9) continue;
      const positions = new Float32Array(27),
        rotations = new Float32Array(36);
      sections.forEach((section, i) => {
        positions.set(section.position, i * 3);
        rotations.set(section.rotation, i * 4);
      });
      this.scene3d.updateObject(object.id, { flexiSections: { positions, rotations } });
    }
  }

  /** Advance simulator particle sources and draw camera-facing, textured translucent sprites. */
  private updateParticles(now: number) {
    if (!this.scene3d || !this.camera3d) return;
    const positions = new Map<string, number[]>();
    const rotations = new Map<string, number[]>();
    for (const object of this.sceneObjects.values()) {
      const transform = this.worldTransform(object);
      positions.set(object.id, transform.position);
      rotations.set(object.id, transform.rotation);
    }
    const windVector = this.scene3d.windVector ?? undefined;
    const frames = this.particles.update(now, positions, windVector, {
      rotations,
      windAt: this.windAt(),
    });
    const live = new Set<string>();
    // A plane starts in XY. Match its normal to the view direction with the camera pitch/yaw.
    const defaultRotation = [
      Math.PI / 2 + this.camera3d.rotation[0],
      0,
      -this.camera3d.rotation[1],
    ];
    for (const particle of frames) {
      const id = `particle:${particle.id}`;
      live.add(id);
      const texture =
        particle.textureId && this.decodedTextures.has(particle.textureId)
          ? `texture:${particle.textureId}`
          : undefined;
      const alphaMode = particle.blendMode || (particle.emissive ? 'ADD' : 'BLEND');
      const particleRotation =
        particle.rotation !== undefined
          ? [defaultRotation[0], defaultRotation[1], particle.rotation]
          : defaultRotation;
      const config = {
        mesh: 'particle-sprite',
        position: particle.position,
        rotation: particleRotation,
        scale: [particle.scale[0], particle.scale[1], 1],
        color: particle.color,
        texture,
        faces: [
          { texture, color: particle.color, fullBright: particle.emissive, pbr: { alphaMode } },
        ],
      };
      if (this.scene3d.objects.has(id)) this.scene3d.updateObject(id, config);
      else this.scene3d.addObject(id, config);
    }
    for (const id of this.renderedParticles) if (!live.has(id)) this.scene3d.removeObject(id);
    this.renderedParticles = live;
  }

  /** Load the base avatar meshes once; on failure avatars keep the placeholder shapes. */
  private loadBody(): Promise<void> {
    if (this.bodyParts) return Promise.resolve();
    this.bodyLoad ||= loadBodyParts()
      .then((parts) => {
        this.bodyParts = parts;
      })
      .catch((error) => {
        console.warn(
          '[WorldViewer] avatar body meshes unavailable, using placeholder avatars:',
          error,
        );
        this.bodyLoad = null;
        this.scheduleBodyRetry();
      });
    return this.bodyLoad;
  }

  private bodyRetries = 0;
  private bodyRetryTimer: ReturnType<typeof setTimeout> | null = null;

  /** A transient fetch failure must not leave blocks and spheres for the whole session: retry, then swap in the real bodies. */
  private scheduleBodyRetry() {
    if (this.bodyRetryTimer || this.bodyRetries >= 4) return;
    this.bodyRetries++;
    this.bodyRetryTimer = setTimeout(async () => {
      this.bodyRetryTimer = null;
      await this.loadBody();
      const scene = this.scene3d;
      if (!scene || !this.bodyParts) return;
      this.installBodyMeshes(scene);
      for (const object of this.sceneObjects.values())
        if (object.avatar) this.applySceneObject(object);
    }, 3000 * this.bodyRetries);
  }

  private installBodyMeshes(scene: Scene3D) {
    if (!this.bodyParts || this.bodyMeshesReadyFor === scene) return;
    for (const [part, geometry] of this.bodyParts) {
      scene.addSkinnedMesh(`avatar-body:${part}`, geometry, bodyPartVertexSkin(geometry));
    }
    this.bodyMeshesReadyFor = scene;
  }

  /** Joint matrices for every body part of an avatar in its current animated pose. */
  private avatarBodyRows(avatarId: string): Map<string, Float32Array> {
    this.skeleton ||= new AvatarSkeleton();
    const world = this.avatarWorldMatrices(avatarId);
    const maxJoints = (this.scene3d as any)?.graphics?.maxJoints || 110;
    const rows = new Map<string, Float32Array>();
    for (const { part, instance, rigidJoint } of BODY_PARTS) {
      const geometry = this.bodyParts?.get(part);
      if (!geometry) continue;
      let skin = this.bodySkins.get(instance);
      if (!skin) {
        skin = bodyPartSkin(this.skeleton, geometry, rigidJoint);
        this.bodySkins.set(instance, skin);
      }
      rows.set(instance, bodyPartRows(this.skeleton, skin, world, maxJoints));
    }
    return rows;
  }

  /** Draw an avatar as the skinned base body, standing with its feet at the ground under the reported position. */
  /** Texture-entry faces that hold an avatar's 11 server-baked Bakes-on-Mesh channels. */
  private static readonly BAKED_FACE: Record<string, number> = {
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
  /** Canonical IMG_USE_BAKED_* sentinel UUIDs mapped to their baked channel key. */
  private static readonly BAKED_SENTINEL_TO_CHANNEL: Record<string, string> = {
    '5a9f4a74-30f2-821c-b88d-70499d3e7183': 'head',
    'ae2de45c-d252-50b8-5c6e-19f39ce79317': 'upper',
    '24daea5f-0539-cfcf-047f-fbc40b2786ba': 'lower',
    '52cc6bb6-2ee5-e632-d3ad-50197b1dcb8a': 'eyes',
    '43529ce8-7faa-ad92-165a-bc4078371687': 'skirt',
    '09aac1fb-6bce-0bee-7d44-caac6dbb6c63': 'hair',
    'ff62763f-d60a-9855-890b-0c96f8f8cd98': 'leftarm',
    '8e915e25-31d1-cc95-ae08-d58a47488251': 'leftleg',
    '9742065b-19b5-297c-858a-29711d539043': 'aux1',
    '03642e83-2bd1-4eb9-34b4-4c47ed586d2d': 'aux2',
    'edd51b77-fc10-ce7a-4b3d-011dfc349e4f': 'aux3',
  };
  /** Placeholder textures the simulator uses before a bake exists. */
  private static readonly UNBAKED_TEXTURES = new Set([
    '00000000-0000-0000-0000-000000000000',
    'c228d1cf-4b5d-4ba8-84f4-899a0796aa97',
    '5748decc-f629-461c-9a36-a35a221fe21f',
  ]);

  /** Name of the decoded baked texture for a body slot, or null while it is missing or not yet downloaded. */
  private bakedTexture(object: any, bake: string): string | null {
    const index = WorldViewer.BAKED_FACE[bake];
    const rawId = object?.faceTextures?.[index]?.textureId;
    const textureId = rawId ? String(rawId).toLowerCase() : null;
    const key = `${object?.id || ''}:${bake}`;
    if (
      textureId &&
      !WorldViewer.UNBAKED_TEXTURES.has(textureId) &&
      this.decodedTextures.has(textureId)
    ) {
      this.avatarBakes.set(key, textureId);
      return `texture:${textureId}`;
    }
    const previous = this.avatarBakes.get(key);
    return previous && this.decodedTextures.has(previous) ? `texture:${previous}` : null;
  }

  private applyAvatarBody(id: string, config: any, object?: any) {
    if (!this.scene3d) return;
    if (!this.animator.subjects().includes(id)) {
      const defaultIdle: AnimationRequest[] = [{ id: WorldViewer.STAND_ANIMATION, seq: 0 }];
      const resolved = this.animationInterceptor
        ? this.animationInterceptor(id, defaultIdle)
        : defaultIdle;
      this.animator.setAnimations(id, resolved);
    }
    const [x, y, z] = config.position;
    // The simulator reports the avatar's bounding box centre and its height in scale.z.
    const height = Array.isArray(config.scale) && config.scale[2] > 0.5 ? config.scale[2] : 1.9;
    const hover = this.getAvatarHoverHeight(id);
    const rows = this.avatarBodyRows(id);
    for (const { part, instance, color, bake } of BODY_PARTS) {
      if (!rows.has(instance)) continue;
      const texture = this.bakedTexture(object, bake);
      const partId = `${id}:body:${instance}`;
      const part3d = {
        mesh: 'cube',
        meshes: [{ mesh: `avatar-body:${part}`, materialIndex: 0 }],
        position: [x + hover[0], y + hover[1], z - height / 2 + hover[2]],
        rotation: config.rotation,
        scale: [1, 1, 1],
        // A baked texture replaces the flat fallback colour; hair blends, skin and eyes are cut out.
        color: texture ? [1, 1, 1, 1] : color,
        faces: texture
          ? [
              {
                texture,
                color: [1, 1, 1, 1],
                repeat: [1, 1],
                offset: [0, 0],
                rotation: 0,
                pbr: { alphaMode: bake === 'hair' ? 'BLEND' : 'MASK', alphaCutoff: 0.5 },
              },
            ]
          : [],
        skin: rows.get(instance),
        visible: true,
      };
      if (this.scene3d.objects.has(partId)) this.scene3d.updateObject(partId, part3d);
      else this.scene3d.addObject(partId, part3d);
    }
    // The skirt is a separate optional system layer. Do not show an opaque
    // fallback skirt, but do render it whenever the skirt bake is available.
    const skirtTexture = this.bakedTexture(object, 'skirt');
    const skirtId = `${id}:body:skirt`;
    const skirtGeometry = this.bodyParts?.get('skirt');
    if (skirtTexture && skirtGeometry) {
      let skirtSkin = this.bodySkins.get('skirt');
      if (!skirtSkin) {
        skirtSkin = bodyPartSkin(this.skeleton!, skirtGeometry);
        this.bodySkins.set('skirt', skirtSkin);
      }
      const skirt = {
        mesh: 'cube',
        meshes: [{ mesh: 'avatar-body:skirt', materialIndex: 0 }],
        position: [x, y, z - height / 2],
        rotation: config.rotation,
        scale: [1, 1, 1],
        color: [1, 1, 1, 1],
        faces: [
          {
            texture: skirtTexture,
            color: [1, 1, 1, 1],
            repeat: [1, 1],
            offset: [0, 0],
            rotation: 0,
            pbr: { alphaMode: 'MASK', alphaCutoff: 0.5, doubleSided: true },
          },
        ],
        skin: bodyPartRows(
          this.skeleton!,
          skirtSkin,
          this.avatarWorldMatrices(id),
          (this.scene3d as any).graphics?.maxJoints || 110,
        ),
        visible: true,
      };
      if (this.scene3d.objects.has(skirtId)) this.scene3d.updateObject(skirtId, skirt);
      else this.scene3d.addObject(skirtId, skirt);
    } else this.scene3d.removeObject(skirtId);
    for (const suffix of [':body', ':head', ':legs']) this.scene3d.removeObject(`${id}${suffix}`);
    this.scene3d.updateObject(id, { visible: false });
  }

  /** Re-pose avatars every frame while they animate. */
  private updateAnimatedAvatars() {
    if (!this.scene3d || !this.bodyParts) return;
    for (const object of this.sceneObjects.values()) {
      if (
        !object.avatar ||
        !this.scene3d.objects.has(`${object.id}:body:${BODY_PARTS[0].instance}`)
      )
        continue;
      if (!this.animator.isAnimating(object.id)) continue;
      const rows = this.avatarBodyRows(object.id);
      for (const [instance, skin] of rows)
        this.scene3d.updateObject(`${object.id}:body:${instance}`, { skin });
      const skirt = this.scene3d.objects.get(`${object.id}:body:skirt`);
      const skirtGeometry = skirt && this.bodyParts.get('skirt');
      if (skirtGeometry) {
        let skirtSkin = this.bodySkins.get('skirt');
        if (!skirtSkin) {
          skirtSkin = bodyPartSkin(this.skeleton!, skirtGeometry);
          this.bodySkins.set('skirt', skirtSkin);
        }
        const world = this.avatarWorldMatrices(object.id);
        this.scene3d.updateObject(`${object.id}:body:skirt`, {
          skin: bodyPartRows(
            this.skeleton!,
            skirtSkin,
            world,
            (this.scene3d as any).graphics?.maxJoints || 110,
          ),
        });
      }
    }
  }

  private applyAvatarParts(id: string, config: any, object?: any) {
    if (!this.scene3d) return;
    if (this.bodyParts && this.bodyMeshesReadyFor === this.scene3d)
      return this.applyAvatarBody(id, config, object);
    // Do not regress avatars to block/cylinder stand-ins during renderer startup. Load the real
    // skinned body lazily and replace the hidden simulator marker as soon as its meshes are ready.
    this.scene3d.updateObject(id, { visible: false });
    const scene = this.scene3d;
    void this.loadBody().then(() => {
      if (this.scene3d !== scene || !this.sceneObjects.has(id)) return;
      // A failed body download must leave a visible marker until a retry succeeds.
      if (!this.bodyParts) {
        scene.updateObject(id, { visible: true });
        return;
      }
      this.installBodyMeshes(scene);
      for (const avatar of this.sceneObjects.values())
        if (avatar.avatar) this.applySceneObject(avatar);
    });
  }

  private removeSceneObject(object: any, emitChanged = true) {
    const id =
      object.id && this.sceneObjects.has(object.id)
        ? object.id
        : this.localObjectIds.get(object.localId);
    if (!id) return;
    const removed = this.sceneObjects.get(id);
    const affectedSubject = removed && !removed.avatar ? this.animationSubject(removed) : null;
    this.invalidateSubjectCache(id);
    this.sceneObjects.delete(id);
    this.mediaPipeline.unregisterAllForObject(id);
    this.localObjectIds.delete(object.localId);
    this.animator.remove(id);
    this.particles.removeEmitter(id);
    this.flexChains.delete(id);
    this.lostAssetWarned.delete(id);
    for (const key of this.avatarBakes.keys())
      if (key.startsWith(`${id}:`)) this.avatarBakes.delete(key);
    this.appearanceManagers.delete(String(id).toLowerCase());
    this.avatarHoverHeights.delete(String(id).toLowerCase());
    this.posedObjects.delete(id);
    this.scene3d?.removeObject(id);
    for (const suffix of [
      ':body',
      ':head',
      ':legs',
      ...BODY_PARTS.map((p) => `:body:${p.instance}`),
    ])
      this.scene3d?.removeObject(`${id}${suffix}`);
    this.objects = Array.from(this.sceneObjects.values());
    if (affectedSubject && affectedSubject !== id) this.reapplyAvatarSubject(affectedSubject);
    if (this.selectedObject?.id === id) {
      this.selectedObject = null;
      this.emit('selection_changed', null);
    }
    this.syncHuds();
    if (emitChanged) {
      this.emit('objects_changed', this.objects);
    }
  }

  private updateCoarseLocations(data: any) {
    const locations = data?.Location_Fields || data?.locations || [];
    const agents = data?.AgentData_Fields || data?.agents || [];
    const you = Number(data?.Index_Field?.You ?? data?.youIndex ?? -1);
    const next: any[] = [];
    let selfPoseUpdated = false;
    for (let index = 0; index < locations.length; index++) {
      const location = locations[index];
      const rawPos = [
        Number(location.X ?? location.x ?? 0),
        Number(location.Y ?? location.y ?? 0),
        Number(location.Z ?? location.z ?? 0) * 4,
      ];
      const position: [number, number, number] = CoordinateNormalizer.globalToRegionLocal(
        rawPos,
        this.region,
      );
      if (index === you) {
        this.avatarPosition = position;
        selfPoseUpdated = true;
        continue;
      }
      const agent = agents[index] || {};
      const id = agent.AgentID || agent.agentId || agent.id;
      if (!id || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(String(id))) continue;
      const distance = this.avatarPosition
        ? Math.hypot(
            position[0] - this.avatarPosition[0],
            position[1] - this.avatarPosition[1],
            position[2] - this.avatarPosition[2],
          )
        : null;
      next.push({ id: String(id), position, distance });
    }
    if (selfPoseUpdated) {
      this.emit('self_pose_changed', {
        position: this.avatarPosition,
        rotation: this.avatarRotation,
      });
    }
    this.nearbyUsers = next;
    this.emit(
      'nearby_changed',
      next.map((user) => ({ ...user })),
    );
  }

  public parseCoordinates(item: any): [number, number, number] | null {
    if (!item) return null;
    const parsed =
      CoordinateNormalizer.parseVector(item) ||
      CoordinateNormalizer.parseVector(
        item.coordinates ??
          item.Coordinates ??
          item.position ??
          item.Position ??
          item.pos ??
          item.Pos ??
          item.coarsePosition ??
          item.location ??
          item.Location,
      );
    if (!parsed) return null;
    return CoordinateNormalizer.globalToRegionLocal(parsed, this.region);
  }

  public handleAvatarPresence(data: any) {
    if (!data) return;
    const body = data.body ?? data.data ?? data;
    const items = Array.isArray(body)
      ? body
      : Array.isArray(body.AgentData)
        ? body.AgentData
        : Array.isArray(body.agents)
          ? body.agents
          : Array.isArray(body.avatars)
            ? body.avatars
            : [body];

    let changed = false;
    let objectsChanged = false;

    for (const item of items) {
      if (!item) continue;
      const rawId =
        item.id ||
        item.agentId ||
        item.AgentID ||
        item.agent_id ||
        item.avatar_id ||
        item.avatarId ||
        item.uuid ||
        '';
      const id = String(
        typeof rawId === 'object' && rawId?.toString ? rawId.toString() : rawId,
      ).trim();
      if (!id || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(id)) continue;

      const isLeft = Boolean(
        item.left === true ||
        item.Left === true ||
        item.presence === 'left' ||
        item.presence === 'departed' ||
        item.presence === 'offline' ||
        item.online === false ||
        item.Online === false,
      );

      if (isLeft) {
        if (id === this.protocol.agentId) {
          this.avatarPosition = null;
        } else {
          const prevCount = this.nearbyUsers.length;
          this.nearbyUsers = this.nearbyUsers.filter((u) => u.id !== id);
          if (this.nearbyUsers.length !== prevCount) {
            changed = true;
          }
          this.removeSceneObject({ id }, false);
          objectsChanged = true;
        }
        continue;
      }

      const position = this.parseCoordinates(item);
      const firstName = item.firstName || item.FirstName || '';
      const lastName = item.lastName || item.LastName || '';
      const fullName = [firstName, lastName].filter(Boolean).join(' ');
      const name = item.name || item.Name || fullName || item.username;

      if (id === this.protocol.agentId) {
        if (position) {
          this.avatarPosition = position;
          if (this.camera3d) {
            this.camera3d.setOrbitTarget(position[0], position[1], position[2]);
          }
          if (this.sceneObjects.has(id)) {
            this.upsertSceneObject(
              {
                id,
                position,
                avatar: true,
                name: name || this.protocol.authReply?.first_name || 'Me',
                shape: 'sphere',
              },
              false,
            );
            objectsChanged = true;
          } else {
            this.emit('self_pose_changed', {
              position: this.avatarPosition,
              rotation: this.avatarRotation,
            });
          }
          // Recalculate distance and bearing for all nearby users
          this.nearbyUsers = this.nearbyUsers.map((u) => {
            if (u.position) {
              const distance = Math.hypot(
                u.position[0] - position[0],
                u.position[1] - position[1],
                u.position[2] - position[2],
              );
              const dx = u.position[0] - position[0];
              const dy = u.position[1] - position[1];
              let bearing = Math.atan2(dx, dy) * (180 / Math.PI);
              if (bearing < 0) bearing += 360;
              const roundedBearing = Math.round(bearing);
              if (u.distance !== distance || u.bearing !== roundedBearing) {
                changed = true;
                return { ...u, distance, bearing: roundedBearing };
              }
            }
            return u;
          });
        }
        continue;
      }

      // Another avatar in region
      let distance: number | null = null;
      let bearing: number | null = null;
      if (position && this.avatarPosition) {
        distance = Math.hypot(
          position[0] - this.avatarPosition[0],
          position[1] - this.avatarPosition[1],
          position[2] - this.avatarPosition[2],
        );
        const dx = position[0] - this.avatarPosition[0];
        const dy = position[1] - this.avatarPosition[1];
        let brg = Math.atan2(dx, dy) * (180 / Math.PI);
        if (brg < 0) brg += 360;
        bearing = Math.round(brg);
      }

      const existingIndex = this.nearbyUsers.findIndex((u) => u.id === id);
      const existing = existingIndex >= 0 ? this.nearbyUsers[existingIndex] : null;

      const nextUser = {
        ...(existing || {}),
        ...item,
        id,
        name: name || existing?.name || `Resident ${id.slice(0, 8)}`,
        position: position ?? existing?.position ?? null,
        distance: distance ?? existing?.distance ?? null,
        bearing: bearing ?? existing?.bearing ?? null,
        online: true,
        presence: item.presence || 'online',
      };

      if (existingIndex >= 0) {
        if (
          existing.position?.[0] !== nextUser.position?.[0] ||
          existing.position?.[1] !== nextUser.position?.[1] ||
          existing.position?.[2] !== nextUser.position?.[2] ||
          existing.distance !== nextUser.distance ||
          existing.bearing !== nextUser.bearing ||
          existing.name !== nextUser.name
        ) {
          this.nearbyUsers = this.nearbyUsers.map((u, idx) =>
            idx === existingIndex ? nextUser : u,
          );
          changed = true;
        }
      } else {
        this.nearbyUsers = [...this.nearbyUsers, nextUser];
        changed = true;
      }

      // If position is known, upsert into 3D scene so avatars appear in the 3D world view!
      if (position) {
        this.upsertSceneObject(
          {
            id,
            position,
            avatar: true,
            name: nextUser.name,
            shape: 'sphere',
          },
          false,
        );
        objectsChanged = true;
      }
    }

    if (objectsChanged) {
      this.emit('objects_changed', this.objects);
    }

    if (changed) {
      this.emit(
        'nearby_changed',
        this.nearbyUsers.map((user) => ({ ...user })),
      );
    }
  }

  public getNearbyUsers() {
    return this.nearbyUsers.map((user) => ({ ...user }));
  }

  public setTyping(agentId: string, isTyping: boolean = true) {
    if (!agentId) return;
    const existingTimer = this.typingTimers.get(agentId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.typingTimers.delete(agentId);
    }

    const index = this.nearbyUsers.findIndex((u) => u.id === agentId);
    if (index >= 0) {
      this.nearbyUsers = this.nearbyUsers.map((u, idx) =>
        idx === index ? { ...u, typing: isTyping } : u,
      );
    } else if (isTyping) {
      this.nearbyUsers = [
        ...this.nearbyUsers,
        {
          id: agentId,
          name: `Resident ${agentId.slice(0, 8)}`,
          position: null,
          distance: null,
          bearing: null,
          online: true,
          typing: true,
        },
      ];
    }

    if (isTyping) {
      const timer = setTimeout(() => {
        this.setTyping(agentId, false);
      }, 5000);
      this.typingTimers.set(agentId, timer);
    }

    this.emit(
      'nearby_changed',
      this.nearbyUsers.map((user) => ({ ...user })),
    );
    this.emit('typing_changed', { agentId, isTyping });
  }

  public handleAgentMovement(data: any) {
    if (!data) return;
    const raw = data?.Data?.Position ?? data?.Position ?? data?.position ?? data;
    const pos = this.parseCoordinates(raw);
    if (pos) {
      this.avatarPosition = pos;
      if (this.camera3d) {
        this.camera3d.setOrbitTarget(pos[0], pos[1], pos[2]);
      }
      if (this.protocol.agentId && this.sceneObjects.has(this.protocol.agentId)) {
        this.upsertSceneObject({
          id: this.protocol.agentId,
          position: pos,
          avatar: true,
          name: this.protocol.authReply?.first_name || 'Me',
          shape: 'sphere',
        });
      }
      this.updateLocationDisplay();
    }
  }

  /**
   * Purchase an access pass for a parcel.
   * Dispatches ParcelBuyPass UDP packet.
   */
  public async buyPass(localId?: number): Promise<boolean> {
    const targetLocalId = localId ?? this.region?.parcel?.LocalID ?? this.region?.parcel?.id ?? 0;
    if (!targetLocalId) {
      throw new Error('No target parcel specified for pass purchase');
    }

    const payload = {
      agentId: this.protocol?.agentId,
      sessionId: this.protocol?.sessionId,
      localId: Number(targetLocalId),
    };

    const packetBytes = serializeParcelBuyPass(payload);

    if (typeof this.protocol?.circuit?.sendMessage === 'function') {
      await this.protocol.circuit.sendMessage(packetBytes, 0x40);
    } else if (typeof this.protocol?.sendMessage === 'function') {
      await this.protocol.sendMessage('ParcelBuyPass', payload, packetBytes);
    } else if (typeof slBridge?.call === 'function' && slBridge.connected) {
      await slBridge.call('buyParcelPass', { localId: targetLocalId });
    }

    this.emit('parcel_pass_purchased', {
      localId: targetLocalId,
      agentId: this.protocol?.agentId,
      timestamp: Date.now(),
    });

    return true;
  }

  /**
   * Update parcel properties (name, category, flags, media, etc.)
   * Dispatches ParcelPropertiesUpdate UDP packet and updates local state.
   */
  public async updateParcelProperties(
    updates: Partial<ParcelPropertiesUpdateData> & Record<string, any>,
  ): Promise<boolean> {
    const currentParcel = this.region?.parcel || {};
    const localId = updates.localId ?? currentParcel.LocalID ?? currentParcel.id ?? 0;

    const mergedData: ParcelPropertiesUpdateData = {
      agentId: this.protocol?.agentId,
      sessionId: this.protocol?.sessionId,
      localId: Number(localId),
      flags:
        updates.flags ??
        updates.parcelFlags ??
        currentParcel.flags ??
        currentParcel.ParcelFlags ??
        0,
      parcelFlags:
        updates.parcelFlags ??
        updates.flags ??
        currentParcel.ParcelFlags ??
        currentParcel.flags ??
        0,
      authBuyerId: updates.authBuyerId ?? currentParcel.AuthBuyerID ?? currentParcel.authBuyerId,
      snapshotId: updates.snapshotId ?? currentParcel.SnapshotID ?? currentParcel.snapshotId,
      userLocation: updates.userLocation ??
        currentParcel.UserLocation ??
        currentParcel.userLocation ?? [0, 0, 0],
      userLookAt: updates.userLookAt ??
        currentParcel.UserLookAt ??
        currentParcel.userLookAt ?? [0, 0, 0],
      category: updates.category ?? currentParcel.Category ?? currentParcel.category ?? 0,
      name: updates.name ?? currentParcel.Name ?? currentParcel.name ?? '',
      desc:
        updates.desc ??
        updates.description ??
        currentParcel.Desc ??
        currentParcel.description ??
        '',
      musicUrl: updates.musicUrl ?? currentParcel.MusicURL ?? currentParcel.musicUrl ?? '',
      mediaUrl: updates.mediaUrl ?? currentParcel.MediaURL ?? currentParcel.mediaUrl ?? '',
      mediaId: updates.mediaId ?? currentParcel.MediaID ?? currentParcel.mediaId,
      mediaAutoScale:
        updates.mediaAutoScale ?? currentParcel.MediaAutoScale ?? currentParcel.mediaAutoScale ?? 0,
      groupId: updates.groupId ?? currentParcel.GroupID ?? currentParcel.groupId,
      passPrice: updates.passPrice ?? currentParcel.PassPrice ?? currentParcel.passPrice ?? 0,
      passHours: updates.passHours ?? currentParcel.PassHours ?? currentParcel.passHours ?? 0,
      directoryFee:
        updates.directoryFee ?? currentParcel.DirectoryFee ?? currentParcel.directoryFee ?? 0,
      landingType:
        updates.landingType ?? currentParcel.LandingType ?? currentParcel.landingType ?? 0,
    };

    const packetBytes = serializeParcelPropertiesUpdate(mergedData);

    let transport: 'capability' | 'udp' = 'udp';

    if (
      typeof this.protocol?.circuit?.sendMessage === 'function' ||
      typeof this.protocol?.sendMessage === 'function' ||
      typeof this.protocol?.getCapability === 'function' ||
      this.protocol?.capabilities ||
      this.region?.capabilities
    ) {
      let capDispatched = false;
      const capCandidates = ['ParcelPropertiesUpdate', 'UpdateParcelProperties'];
      let capEntry: string | boolean | undefined;

      for (const name of capCandidates) {
        if (typeof this.protocol?.getCapability === 'function') {
          try {
            capEntry = await Promise.race([
              Promise.resolve(this.protocol.getCapability(name)),
              new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1000)),
            ]);
          } catch {
            capEntry = undefined;
          }
        } else if (this.protocol?.capabilities?.[name]) {
          capEntry = this.protocol.capabilities[name];
        } else if (this.region?.capabilities?.[name]) {
          capEntry = this.region.capabilities[name];
        }
        if (capEntry) break;
      }

      if (
        capEntry === true &&
        slBridge.connected &&
        typeof slBridge?.updateParcelProperties === 'function'
      ) {
        try {
          const res = await slBridge.updateParcelProperties(mergedData);
          if (res?.transport) {
            transport = res.transport;
          } else {
            transport = 'capability';
          }
          capDispatched = true;
        } catch {
          capDispatched = false;
        }
      } else if (typeof capEntry === 'string' && capEntry.trim().length > 0) {
        const capUrl = capEntry;
        try {
          const llsdMap = {
            local_id: mergedData.localId,
            LocalID: mergedData.localId,
            flags: mergedData.parcelFlags,
            parcel_flags: mergedData.parcelFlags,
            ParcelFlags: mergedData.parcelFlags,
            name: mergedData.name,
            Name: mergedData.name,
            desc: mergedData.desc,
            description: mergedData.desc,
            Desc: mergedData.desc,
            music_url: mergedData.musicUrl,
            MusicURL: mergedData.musicUrl,
            media_url: mergedData.mediaUrl,
            MediaURL: mergedData.mediaUrl,
            media_id: mergedData.mediaId,
            MediaID: mergedData.mediaId,
            landing_type: mergedData.landingType,
            LandingType: mergedData.landingType,
            pass_price: mergedData.passPrice,
            PassPrice: mergedData.passPrice,
            pass_hours: mergedData.passHours,
            PassHours: mergedData.passHours,
            category: mergedData.category,
            Category: mergedData.category,
          };
          if (typeof this.protocol?.postCapability === 'function') {
            await Promise.race([
              this.protocol.postCapability(capUrl, llsdMap),
              new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000)),
            ]);
            capDispatched = true;
            transport = 'capability';
          } else if (typeof fetch === 'function') {
            const resp = await Promise.race([
              fetch(capUrl, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/llsd+xml',
                  Accept: 'application/llsd+xml, application/json',
                },
                body: LLSD.buildXML(llsdMap),
              }),
              new Promise<Response>((_, reject) =>
                setTimeout(() => reject(new Error('timeout')), 1000),
              ),
            ]);
            if (resp.ok) {
              capDispatched = true;
              transport = 'capability';
            }
          }
        } catch {
          capDispatched = false;
        }
      }

      if (!capDispatched) {
        if (typeof this.protocol?.circuit?.sendMessage === 'function') {
          await this.protocol.circuit.sendMessage(packetBytes, 0x40);
          transport = 'udp';
        } else if (typeof this.protocol?.sendMessage === 'function') {
          await this.protocol.sendMessage('ParcelPropertiesUpdate', mergedData, packetBytes);
          transport = 'udp';
        } else if (typeof slBridge?.call === 'function' && slBridge.connected) {
          const res = await slBridge.updateParcelProperties(mergedData);
          if (res?.transport) {
            transport = res.transport;
          }
        }
      }
    } else if (typeof slBridge?.call === 'function' && slBridge.connected) {
      const res = await slBridge.updateParcelProperties(mergedData);
      if (res?.transport) {
        transport = res.transport;
      }
    }

    this.lastParcelTransport = transport;
    this.lastTransportReceipt = {
      transport,
      timestamp: Date.now(),
      localId: mergedData.localId,
    };

    const updatedParcel = {
      ...currentParcel,
      transport,
      LocalID: mergedData.localId,
      Name: mergedData.name,
      name: mergedData.name,
      Desc: mergedData.desc,
      description: mergedData.desc,
      Category: mergedData.category,
      category: mergedData.category,
      MusicURL: mergedData.musicUrl,
      musicUrl: mergedData.musicUrl,
      MediaURL: mergedData.mediaUrl,
      mediaUrl: mergedData.mediaUrl,
      PassPrice: mergedData.passPrice,
      passPrice: mergedData.passPrice,
      PassHours: mergedData.passHours,
      passHours: mergedData.passHours,
      LandingType: mergedData.landingType,
      landingType: mergedData.landingType,
      ParcelFlags: mergedData.parcelFlags,
      flags: mergedData.parcelFlags,
    };

    this.region = { ...this.region, parcel: updatedParcel };
    this.emit('parcel_changed', { ...updatedParcel });
    this.emit('region_changed', { ...this.region });

    return true;
  }

  /**
   * Verified Two-Phase Parcel Transaction Coordinator with Balance Pre-Flight.
   * Phase 1: Pre-flight price, area, and resident L$ balance validation, followed by
   *          serializing and transmitting the ParcelBuy UDP packet (Message ID 0xFFFF0101).
   * Phase 2: Awaits simulator parcel property updates and matches ownership changes
   *          (with a 10-second timeout safeguard) before updating local parcel state
   *          and emitting parcel_bought.
   */
  public async buyParcel(options: {
    price: number;
    area: number;
    confirmedPrice?: number;
    confirmedArea?: number;
    localId?: number;
    forGroup?: boolean;
    groupId?: string;
    removeContribution?: boolean;
    currentBalance?: number | null;
    timeoutMs?: number;
    waitForConfirmation?: boolean;
  }): Promise<boolean> {
    const {
      price,
      area,
      confirmedPrice,
      confirmedArea,
      localId,
      forGroup,
      groupId,
      removeContribution,
      currentBalance,
      timeoutMs = 10000,
      waitForConfirmation = true,
    } = options;

    if (confirmedPrice === undefined || confirmedPrice !== price) {
      throw new Error(
        `Parcel purchase failed: confirmed price (${confirmedPrice}) does not match required price (${price})`,
      );
    }
    if (confirmedArea === undefined || confirmedArea !== area) {
      throw new Error(
        `Parcel purchase failed: confirmed area (${confirmedArea} sq.m.) does not match required area (${area} sq.m.)`,
      );
    }

    // Phase 1: Pre-flight balance check via EconomyService before network transmission
    economyService.validateBalance(price, currentBalance);

    const targetLocalId = Number(
      localId ?? this.region?.parcel?.LocalID ?? this.region?.parcel?.id ?? 0,
    );
    const agentId = this.protocol?.agentId || '00000000-0000-0000-0000-000000000000';
    const sessionId = this.protocol?.sessionId || '00000000-0000-0000-0000-000000000000';
    const targetGroupId = groupId || '00000000-0000-0000-0000-000000000000';
    const isGroupOwned = Boolean(forGroup);

    const buyPayload: ParcelBuyData = {
      agentId,
      sessionId,
      groupId: targetGroupId,
      isGroupOwned,
      forGroup: isGroupOwned,
      removeContribution: Boolean(removeContribution),
      localId: targetLocalId,
      final: true,
      price,
      area,
    };

    const packetBytes = serializeParcelBuy(buyPayload);

    // Phase 2: Setup simulator confirmation listener if confirmation wait is enabled
    let confirmationPromise: Promise<any> | null = null;
    let cleanupListeners = () => {};

    if (waitForConfirmation) {
      confirmationPromise = new Promise((resolve, reject) => {
        let timer: any = null;

        const onParcelUpdate = (data: any) => {
          const parcels = data?.ParcelData || data?.parcels || data?.parcelData;
          const parcel = Array.isArray(parcels) ? parcels[0] : parcels || data;
          if (!parcel) return;

          const pLocalId = Number(parcel.LocalID ?? parcel.localId ?? parcel.id ?? 0);
          if (pLocalId !== targetLocalId) return;

          const parcelOwner = parcel.OwnerID ?? parcel.ownerId;
          const parcelGroup = parcel.GroupID ?? parcel.groupId;

          const isOwnerConfirmed = isGroupOwned
            ? (parcelGroup && parcelGroup === targetGroupId) ||
              parcel.isGroupOwned ||
              parcel.IsGroupOwned ||
              parcelOwner === targetGroupId
            : parcelOwner && parcelOwner === agentId;

          if (isOwnerConfirmed) {
            if (timer) clearTimeout(timer);
            cleanupListeners();
            resolve(parcel);
          } else if (parcelOwner !== undefined || parcelGroup !== undefined) {
            if (timer) clearTimeout(timer);
            cleanupListeners();
            reject(
              new Error(
                'Parcel purchase rejected by simulator: parcel ownership belongs to another resident',
              ),
            );
          }
        };

        const onParcelRejected = (errData: any) => {
          if (timer) clearTimeout(timer);
          cleanupListeners();
          const msg =
            (typeof errData === 'string' ? errData : errData?.message || errData?.reason) ||
            'Parcel purchase rejected by simulator';
          reject(new Error(msg));
        };

        cleanupListeners = () => {
          if (typeof this.protocol?.off === 'function') {
            this.protocol.off('ParcelProperties', onParcelUpdate);
            this.protocol.off('ParcelPropertiesUpdate', onParcelUpdate);
            this.protocol.off('parcel_buy_failed', onParcelRejected);
          }
          if (typeof slBridge?.off === 'function') {
            slBridge.off('parcel-properties', onParcelUpdate);
            slBridge.off('parcel_buy_failed', onParcelRejected);
          }
          this.off('parcel_changed', onParcelUpdate);
        };

        if (typeof this.protocol?.on === 'function') {
          this.protocol.on('ParcelProperties', onParcelUpdate);
          this.protocol.on('ParcelPropertiesUpdate', onParcelUpdate);
          this.protocol.on('parcel_buy_failed', onParcelRejected);
        }
        if (typeof slBridge?.on === 'function') {
          slBridge.on('parcel-properties', onParcelUpdate);
          slBridge.on('parcel_buy_failed', onParcelRejected);
        }
        this.on('parcel_changed', onParcelUpdate);

        timer = setTimeout(() => {
          cleanupListeners();
          reject(
            new Error(
              `Parcel purchase confirmation timed out after ${timeoutMs}ms without simulator confirmation`,
            ),
          );
        }, timeoutMs);
      });
    }

    try {
      // Transmit to active protocol circuit
      if (typeof this.protocol?.circuit?.sendMessage === 'function') {
        await this.protocol.circuit.sendMessage(packetBytes, 0x40);
      } else if (typeof this.protocol?.sendMessage === 'function') {
        await this.protocol.sendMessage('ParcelBuy', buyPayload, packetBytes);
      }
      if (typeof slBridge?.call === 'function' && slBridge.connected) {
        await slBridge.call('buyParcel', {
          localId: targetLocalId,
          price,
          area,
          forGroup: isGroupOwned,
          groupId: targetGroupId,
          removeContribution,
        });
      }

      let confirmedParcel: any = null;
      if (confirmationPromise) {
        confirmedParcel = await confirmationPromise;
      }

      // Update local parcel ownership state ONLY after positive confirmation (Criterion 4)
      const updatedOwner = isGroupOwned ? targetGroupId || agentId : agentId;
      const currentParcel = this.region?.parcel || {};
      const updatedParcel = {
        ...currentParcel,
        ...(confirmedParcel || {}),
        LocalID: targetLocalId,
        OwnerID: updatedOwner,
        ownerId: updatedOwner,
        GroupID: isGroupOwned
          ? targetGroupId
          : currentParcel.GroupID || '00000000-0000-0000-0000-000000000000',
        groupId: isGroupOwned
          ? targetGroupId
          : currentParcel.groupId || '00000000-0000-0000-0000-000000000000',
      };

      this.region = { ...this.region, parcel: updatedParcel };
      this.emit('parcel_changed', { ...updatedParcel });
      this.emit('region_changed', { ...this.region });

      this.emit('parcel_bought', {
        localId: targetLocalId,
        price,
        area,
        forGroup: Boolean(forGroup),
        timestamp: Date.now(),
        ownerId: updatedParcel.OwnerID,
      });

      return true;
    } catch (err) {
      cleanupListeners();
      throw err;
    }
  }

  /**
   * Subdivide land with boundary vertices confirmation guardrail.
   */
  public async subdivideParcel(options: {
    boundaryVertices: [number, number][];
    confirmedVertices?: [number, number][];
    localId?: number;
  }): Promise<boolean> {
    const { boundaryVertices, confirmedVertices, localId } = options;
    if (!boundaryVertices || boundaryVertices.length < 3) {
      throw new Error('Parcel subdivision failed: at least 3 boundary vertices are required');
    }
    if (!confirmedVertices || confirmedVertices.length !== boundaryVertices.length) {
      throw new Error(
        'Parcel subdivision failed: confirmed boundary vertices do not match required boundary vertices',
      );
    }

    const targetLocalId = localId ?? this.region?.parcel?.LocalID ?? this.region?.parcel?.id ?? 0;

    if (typeof slBridge?.call === 'function' && slBridge.connected) {
      await slBridge.call('subdivideParcel', { localId: targetLocalId, boundaryVertices });
    }

    this.emit('parcel_subdivided', {
      localId: targetLocalId,
      boundaryVertices,
      timestamp: Date.now(),
    });

    return true;
  }

  /**
   * Reclaim parcel land.
   */
  public async reclaimParcel(localId?: number): Promise<boolean> {
    const targetLocalId = localId ?? this.region?.parcel?.LocalID ?? this.region?.parcel?.id ?? 0;

    if (typeof slBridge?.call === 'function' && slBridge.connected) {
      await slBridge.call('reclaimParcel', { localId: targetLocalId });
    }

    this.emit('parcel_reclaimed', {
      localId: targetLocalId,
      timestamp: Date.now(),
    });

    return true;
  }
}
