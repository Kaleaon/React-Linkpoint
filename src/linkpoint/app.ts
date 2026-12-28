/**
 * Linkpoint PWA - Main Application
 */

import { purgeFabricatedStorage } from './fabricated-data';
import { migrationUtility } from './migration';
import { SLConnectionFull } from './sl-connection-full';
import { ChatType } from './sl-message-types';
import { AuthManager } from './auth';
import { WorldViewer } from './world';
import { ChatManager } from './chat';
import { InventoryManager } from './inventory';
import { PreferencesManager } from './preferences';
import { NotificationsManager } from './notifications';
import { InteractionsManager } from './interactions';
import { ScriptDebugManager } from './script-debug';
import { TeleportHistoryManager } from './teleport-history';
import { ContactsStore } from './contacts';
import { NoticeStore } from './notices';
import { Utils } from './utils';
import { slBridge } from './sl-bridge';
import { AudioManager } from './audio';
import { VoiceManager } from './voice';
import { RlvController } from './rlv';
import { createRlvTransportPolicy } from './rlv-transport-policy';
import { VoiceInput } from './voice-input';
import { getStoredKeyOverrides } from './key-bindings';
import { MuteFlag, MuteList, MuteType } from './mute-list';
import { ParcelSoundMap } from './parcel-sound';
import { chooseSpatialChannel, regionHandleFor } from './voice-protocol';
import { RLV_STRINGS } from './rlv-data';
import { moneySoundFor } from './sound-standards';
import { CoordinateNormalizer } from './coordinate-normalizer';
import { economyManager, EconomyManager } from './economy-manager';
import { economyService } from '../services/EconomyService';
import { localCache } from './local-cache';
import { ObjectPayManager } from './object-pay-manager';
import { AOEngine } from './ao-engine';

import { ChatProtocolAdapter } from './chat-protocol-adapter';

// Phase 2 Modules
import { EventQueueManager } from './phase2/event-queue';
import { CapabilitiesManager } from './phase2/capabilities';
import { AvatarManager } from './phase2/avatar';
import { ObjectManagerExtended } from './phase2/objects-extended';
import { ObjectEditPipeline } from './phase2/object-edit-pipeline';
import { InventoryCore } from './phase2/inventory-core';
import { InventoryOperations } from './phase2/inventory-ops';
import { InventorySpecialTypes } from './phase2/inventory-types';
import { ChatExtended } from './phase2/chat-extended';
import { GroupsManager } from './phase2/groups';
import { FriendsExtended } from './phase2/friends-extended';
import { GroupNoticeSyncEngine } from './group-notice-sync-engine';
import { EconomySyncEngine } from './phase2/economy-sync-engine';
import { GroupAdminCapabilityService } from './services/group-admin-capability-service';
import { GestureRuntimeEngine } from './gesture-runtime-engine';

export class LinkpointApp {
  private balanceTimer: ReturnType<typeof setInterval> | null = null;
  private initialization: Promise<void> | null = null;
  public protocol: SLConnectionFull;
  public auth: AuthManager;
  public world: WorldViewer;
  public chat: ChatManager;
  public inventory: InventoryManager;
  public preferences: PreferencesManager;
  public notifications: NotificationsManager;
  public interactions: InteractionsManager;
  public scriptDebug: ScriptDebugManager;
  public teleportHistory: TeleportHistoryManager;
  public contacts: ContactsStore;
  public notices: NoticeStore;
  public audio: AudioManager;
  public voice: VoiceManager;
  public economy: EconomyManager;
  public objectPay: ObjectPayManager;
  public ao: AOEngine;
  public economySyncEngine: EconomySyncEngine;
  public chatAdapter: ChatProtocolAdapter;

  // Phase 2 Managers
  public eventQueue: EventQueueManager;
  public capabilities: CapabilitiesManager;
  public avatar: AvatarManager;
  public objects: ObjectManagerExtended;
  public objectEditPipeline: ObjectEditPipeline;
  public editPipeline: ObjectEditPipeline;
  public inventoryCore: InventoryCore;
  public inventoryOps: InventoryOperations;
  public inventoryTypes: InventorySpecialTypes;
  public gestures: GestureRuntimeEngine;
  public gestureRuntime: GestureRuntimeEngine;
  public chatExtended: ChatExtended;
  public groups: GroupsManager;
  public groupAdmin: GroupAdminCapabilityService;
  public friends: FriendsExtended;
  public groupNoticeSyncEngine: GroupNoticeSyncEngine;
  public syncEngine: GroupNoticeSyncEngine;
  /** RLV (off until the user turns it on). `rlv.handler` holds the restrictions. */
  public rlv: RlvController;
  private rlvReplyDepth = 0;
  private voiceInput: VoiceInput | null = null;
  /** The account's mute list, kept on the grid. */
  public muteList: MuteList;
  /** Which parcels only hear their own sounds. */
  public parcelSound = new ParcelSoundMap();
  private regionOriginMeters: [number, number] = [0, 0];

  constructor() {
    this.protocol = new SLConnectionFull();
    this.chatAdapter = new ChatProtocolAdapter(this.protocol);
    this.preferences = new PreferencesManager();
    this.auth = new AuthManager(this.protocol);
    this.world = new WorldViewer(this.protocol);
    this.chat = new ChatManager(this.chatAdapter, this.auth);
    this.inventory = new InventoryManager(this.protocol, this.auth);
    localCache.bindInventory(this.inventory);
    this.ao = new AOEngine({
      world: this.world,
      protocol: this.protocol,
      inventory: this.inventory,
    });
    this.world.setAnimationInterceptor(this.ao.interceptAnimations);
    this.notifications = new NotificationsManager(this.protocol);
    this.interactions = new InteractionsManager(this.protocol);
    this.scriptDebug = new ScriptDebugManager(this.chat);
    this.teleportHistory = new TeleportHistoryManager({
      protocol: this.protocol,
      world: this.world,
      auth: this.auth,
      interactions: this.interactions,
      inventory: this.inventory,
    });
    this.contacts = new ContactsStore();
    this.notices = new NoticeStore(this.protocol);
    this.audio = new AudioManager(this.protocol);
    this.audio.setObjectPoseResolver((id) => this.world.getSoundObjectPose(id));
    this.voice = new VoiceManager();
    this.economy = economyManager;
    this.economySyncEngine = this.economy.syncEngine;
    this.economy.on('balance_updated', (data: any) => {
      const b = typeof data === 'number' ? data : data?.balance;
      if (typeof b === 'number' || b === null) economyService.setCurrentBalance(b);
    });

    // Initialize Phase 2 Managers
    this.eventQueue = new EventQueueManager(this.protocol as any); // Type cast for now
    this.capabilities = new CapabilitiesManager();
    this.economySyncEngine.setCapabilitiesManager(this.capabilities);
    this.objectPay = new ObjectPayManager(slBridge, this.capabilities, this.world);
    this.avatar = new AvatarManager();
    this.objects = new ObjectManagerExtended();
    this.objectEditPipeline = new ObjectEditPipeline({
      world: this.world,
      objectsManager: this.objects,
      bridge: slBridge,
      protocol: this.protocol,
    });
    this.editPipeline = this.objectEditPipeline;
    this.world.setEditPipeline(this.objectEditPipeline);
    this.world.setObjectsManager(this.objects);
    this.inventoryCore = this.inventory as any;
    this.inventoryOps = new InventoryOperations(this.inventory as any);
    this.inventoryTypes = new InventorySpecialTypes();
    this.gestures = new GestureRuntimeEngine({
      bridge: slBridge,
      handlers: {
        onSound: (step) => {
          if (step.assetId) {
            this.inventoryTypes.playSound(step.assetId);
          }
        },
        onChat: (step) => {
          if (step.text.trim() && this.auth.isLoggedIn()) {
            return this.chat.sendMessage(step.text, step.channel, step.chatType as ChatType, {
              skipGestureTriggers: true,
            });
          }
        },
        resolveAnimationDurationMs: (animId) => {
          const anim = this.inventoryTypes.getAnimation(animId);
          return typeof anim?.duration === 'number' && anim.duration > 0
            ? Math.round(anim.duration * 1000)
            : undefined;
        },
      },
    });
    this.gestureRuntime = this.gestures;
    this.inventoryTypes.setGestureRuntime(this.gestures);
    this.chatExtended = new ChatExtended(this.chatAdapter);
    this.chat.setGestureEngine(this.gestures);
    this.chatExtended.setGestureEngine(this.gestures);
    this.chat.setMessageFilter((message) => this.chatExtended.shouldDisplayMessage(message));
    this.groups = new GroupsManager(this.chatAdapter, this.capabilities, this.notices);
    this.groupAdmin = new GroupAdminCapabilityService(this.capabilities, this.groups);
    this.groups.bindCapabilityService(this.groupAdmin);
    slBridge.on('active_group_changed', (payload: any) => {
      if (payload?.groupId) {
        this.groups.setActiveGroupId(payload.groupId, payload.roleId);
      }
    });
    slBridge.on('group_left', (payload: any) => {
      if (payload?.groupId) {
        this.groupNoticeSyncEngine?.dequeueGroup(payload.groupId);
        this.groups.removeGroup(payload.groupId);
      }
    });
    this.groupNoticeSyncEngine = new GroupNoticeSyncEngine(this.groups, this.notices);
    this.syncEngine = this.groupNoticeSyncEngine;
    this.friends = new FriendsExtended(this.protocol);
    this.rlv = new RlvController(false, this.rlvEnvironment());
    this.chat.setRlv(this.rlv.handler);
    this.economy.setRlv(this.rlv.handler);
    this.gestures.setCanPlayGestures(
      () => !this.rlv.isEnabled() || this.rlv.handler.canPlayGestures(),
    );
    this.muteList = new MuteList({
      update: (entry) =>
        slBridge.connected ? slBridge.updateMuteEntry(entry) : Promise.resolve({ sent: false }),
      remove: (entry) =>
        slBridge.connected ? slBridge.removeMuteEntry(entry) : Promise.resolve({ sent: false }),
      request: () =>
        slBridge.connected ? slBridge.requestMuteList() : Promise.resolve({ requested: false }),
    });
    this.chatExtended.attachGridMuteList(this.muteList, (id) => this.nameOfObjectOrAvatar(id));
    this.interactions.setMuteChecker(
      (id, name = '') =>
        this.muteList.isMuted(id, name) || (name ? this.muteList.isMutedByName(name) : false),
    );
    this.audio.setPolicy({
      // LLViewerParcelMgr::canHearSound; a position outside the current region is in a parcel we know nothing about
      canHearAt: (global) => {
        const x = global[0] - this.regionOriginMeters[0],
          y = global[1] - this.regionOriginMeters[1];
        const inside =
          x >= 0 && y >= 0 && x < this.parcelSound.regionWidth && y < this.parcelSound.regionWidth;
        return this.parcelSound.canHear(inside ? [x, y, global[2]] : null);
      },
      isMuted: (id) => this.muteList.isMuted(id),
      ownerSoundsMuted: (ownerId) => this.muteList.isMuted(ownerId, '', MuteFlag.OBJECT_SOUNDS),
    });
    this.voice.setVoiceMuteChecker((id) => this.muteList.isMuted(id, '', MuteFlag.VOICE_CHAT));
    this.muteList.on(
      'entry_changed',
      ({
        entry,
        removed,
      }: {
        entry: { id: string; type: number; flags: number };
        removed: boolean;
      }) => {
        // LLWebRTCVoiceClient::onChangeDetailed: an agent's voice mute follows the mute list at once
        if (entry.type === MuteType.AGENT)
          this.voice.setUserMuted(entry.id, !removed && (entry.flags & MuteFlag.VOICE_CHAT) === 0);
      },
    );
    this.wireRlv();
    this.setupEventListeners();
    this.teleportHistory.init();
  }

  /** `voiceConnectionStateMachine`: pick the spatial voice channel from the avatar's parcel and apply it. */
  private updateVoiceChannel() {
    const parcel = this.parcelSound.agentParcel;
    if (!parcel) return;
    void this.voice.setSpatialChoice(
      chooseSpatialChannel(parcel),
      regionHandleFor(this.regionOriginMeters),
    );
  }

  /** A name for the mute list entry of an avatar or object we can see. */
  private nameOfObjectOrAvatar(id: string): string | undefined {
    const wanted = id.toLowerCase();
    return (
      this.world.objectName(id) ??
      this.world.nearbyUsers.find((u: any) => String(u.id).toLowerCase() === wanted)?.name
    );
  }

  /** What RLV needs from the viewer. All 18 environment hooks wired to live viewer state. */
  private rlvEnvironment() {
    return {
      selfId: () => String(this.protocol.agentId || ''),
      sendChat: (text: string, channel: number, type: number) => {
        this.rlvReplyDepth += 1;
        try {
          void this.protocol
            .sendChat(text, channel, type)
            .catch((error: unknown) => console.warn('[RLV] reply not sent:', error));
        } finally {
          this.rlvReplyDepth -= 1;
        }
      },
      sendInstantMessage: (recipientId: string, text: string) => {
        void this.protocol.sendInstantMessage(recipientId, text).catch(() => {});
      },
      avatarDistanceSquared: (id: string) => {
        const me = this.world.avatarPosition;
        const other = this.world.nearbyUsers.find(
          (user: any) => String(user.id).toLowerCase() === id.toLowerCase(),
        )?.position;
        if (!me || !other) return null;
        return (me[0] - other[0]) ** 2 + (me[1] - other[1]) ** 2 + (me[2] - other[2]) ** 2;
      },
      agentPositionGlobal: (): readonly [number, number, number] | null => {
        const me = this.world.avatarPosition;
        if (!Array.isArray(me) || me.length < 3 || !me.every(Number.isFinite)) return null;
        return [this.regionOriginMeters[0] + me[0], this.regionOriginMeters[1] + me[1], me[2]];
      },
      activeGroupName: () => this.groups.getActiveGroup()?.name || null,
      sitObjectId: () => this.world.getSitObjectId(),
      isSitting: () => this.world.isSitting(),
      stand: () => {
        void this.protocol.stand().catch(() => {});
      },
      sit: (objectId: string) => {
        if (!this.protocol.connected && !slBridge.connected) return false;
        void this.protocol.sit(objectId).catch(() => {});
        return true;
      },
      sitOnGround: () => {
        void this.protocol.sit().catch(() => {});
      },
      setFlying: (fly: boolean) => {
        this.world.setFlying(fly);
      },
      isFlying: () => this.world.isFlying(),
      teleportToGlobal: (position: readonly [number, number, number]) => {
        const [gx, gy, gz] = position;
        const [ox, oy] = this.regionOriginMeters;
        const regionName = this.world.region?.name || (this.world as any).regionName;
        if (regionName && gx >= ox && gx < ox + 256 && gy >= oy && gy < oy + 256) {
          void this.protocol.teleportCoordinate(regionName, gx - ox, gy - oy, gz).catch(() => {});
          return;
        }
        const lx = ((gx % 256) + 256) % 256;
        const ly = ((gy % 256) + 256) % 256;
        void slBridge
          .call('teleport', { globalX: gx, globalY: gy, x: lx, y: ly, z: gz })
          .catch(() => {});
      },
      teleportToRegion: (region: string, position: readonly [number, number, number]) => {
        void this.protocol
          .teleportCoordinate(region, position[0], position[1], position[2])
          .catch(() => {});
      },
      nearbyAvatars: () =>
        this.world.nearbyUsers
          .filter((user: any) => user.id && user.name)
          .map((user: any) => ({
            id: String(user.id),
            displayName: String(user.name),
            legacyName: String(user.name),
          })),
      locationNames: () => ({
        regions: [this.world.region?.name].filter(Boolean) as string[],
        parcel: this.world.region?.parcel?.Name ?? this.world.region?.parcel?.name ?? null,
      }),
      isOwnAttachment: (objectId: string) => this.world.isOwnAttachment(objectId),
    };
  }

  private wireRlv() {
    const rlv = this.rlv.handler;
    const transportPolicy = createRlvTransportPolicy({
      rlv: this.rlv,
      resolveObjectInfo: (idOrLocalId) => this.world.getRlvObjectInfo(idOrLocalId),
      getAgentPositionGlobal: () => {
        const me = this.world.avatarPosition;
        if (!Array.isArray(me) || me.length < 3 || !me.every(Number.isFinite)) return null;
        return [this.regionOriginMeters[0] + me[0], this.regionOriginMeters[1] + me[1], me[2]];
      },
      getCurrentRegionName: () => this.world.region?.name || (this.world as any).regionName || null,
      getRegionOriginMeters: () => this.regionOriginMeters,
      isInternalRlvReply: () => this.rlvReplyDepth > 0,
    });
    const syncTransportPolicy = (enabled: boolean) => {
      slBridge.setPolicyInterceptor(enabled ? transportPolicy : null);
    };
    syncTransportPolicy(rlv.isEnabled());
    rlv.on('enabled', syncTransportPolicy);

    this.world.movementRestrictions = {
      canFly: () => !rlv.isEnabled() || rlv.canFly(),
      canJump: () => !rlv.isEnabled() || rlv.canJump(),
      canAlwaysRun: () => !rlv.isEnabled() || !rlv.hasBehaviour('alwaysrun'),
      canTempRun: () => !rlv.isEnabled() || !rlv.hasBehaviour('temprun'),
    };
    this.protocol.actionGuard = (action, detail) => {
      if (!rlv.isEnabled()) return null;
      const currentObject = rlv.getCurrentObject();
      switch (action) {
        case 'teleport':
          return rlv.canTeleportToLocation(currentObject) ? null : RLV_STRINGS.blockedTeleport;
        case 'acceptLure':
          return detail?.senderId
            ? rlv.canAcceptTpOffer(detail.senderId)
              ? null
              : RLV_STRINGS.blockedTeleport
            : !rlv.hasBehaviour('tplure') && rlv.canStand(currentObject)
              ? null
              : RLV_STRINGS.blockedTeleport;
        case 'sit': {
          if (detail?.objectId) {
            const info = this.world.getRlvObjectInfo(detail.objectId) ?? {
              id: detail.objectId,
              rootId: detail.objectId,
              isAttachment: false,
              isHud: false,
              isOwnedByYou: false,
              isVolume: true,
              distanceSquared: 0,
            };
            return rlv.canSit(info) ? null : RLV_STRINGS.blockedGeneric;
          }
          return rlv.canGroundSit(currentObject) ? null : RLV_STRINGS.blockedGeneric;
        }
        case 'stand':
          return rlv.canStand(currentObject) ? null : RLV_STRINGS.blockedGeneric;
        default:
          return null;
      }
    };
    // Restrictions belong to the session: forget them on logout.
    this.auth.on('logout', () => {
      rlv.reset();
      this.muteList.clear();
    });
  }

  async init() {
    if (this.initialization) return this.initialization;
    this.initialization = this.initialize();
    return this.initialization;
  }

  private async initialize() {
    console.log('🔗 Linkpoint PWA Starting...');

    // Remove invented data left in storage by earlier builds before anything reads it.
    purgeFabricatedStorage();
    await migrationUtility.migrateLegacyStorage().catch(() => {});
    this.preferences.init();
    this.auth.init();
    // Wired before anything that can fail or wait: a script dialog must never be dropped for want of a listener.
    this.interactions.init();
    this.teleportHistory.init();
    if (this.teleportHistory.getActiveAgentId()) {
      void this.teleportHistory.getHistory().catch(() => {});
    }
    this.notices.init();
    await this.world.init();
    this.chat.init();
    await this.inventory.init();
    this.notifications.init(this.chat);
    this.audio.init();
    this.wireSoundListener();
    // Push-to-talk keys (middle mouse toggles the mic; voice_follow_key holds it open)
    if (typeof window !== 'undefined') {
      this.voiceInput ??= new VoiceInput(this.voice, {
        mode: () => this.world.keyMode(),
        overrides: () => getStoredKeyOverrides(),
        enabled: () => this.voice.state === 'connected',
      });
      this.gestures.attachKeyListener(window);
    }

    this.setupEventListeners();

    console.log('✅ Linkpoint PWA Ready');
  }

  private eventListenersSet = false;

  private setupEventListeners() {
    if (this.eventListenersSet) return;
    this.eventListenersSet = true;
    this.protocol.on('scene:parcel-sound', (data: any) => this.parcelSound.accept(data));
    this.protocol.on('scene:voice-neighbors', (data: any) =>
      this.voice.setNeighborRegions(data?.neighbors ?? []),
    );
    this.protocol.on('scene:mute-list', (data: any) => {
      this.muteList.load(data);
      this.chatExtended.reconcileGridMutes(data);
    });
    this.protocol.on('connected', () => {
      const agentId = this.protocol.agentId || '';
      this.muteList.setSelfId(agentId);
      if (this.muteList.state === 'unloaded' && slBridge.connected) {
        void slBridge.requestMuteList().catch(() => {});
      }
      void this.muteList.flushPendingQueue();
    });
    this.protocol.on('friends_loaded', (friends: any[]) => {
      console.log('Real friends loaded from Second Life:', friends.length);
      if (Array.isArray(friends) && friends.length) {
        try {
          this.contacts.saveFriends(friends);
        } catch (err) {
          console.warn('[LinkpointApp] Auto-sync friends on friends_loaded failed:', err);
        }
      }
      this.friends.replaceFriends(
        friends.map((f) => ({
          id: f.id,
          name: f.name,
          onlineStatus: f.onlineStatus ?? f.online,
          permissions: {
            canSeeOnline:
              typeof f.rightsHasMask === 'number'
                ? Boolean(f.rightsHasMask & 1)
                : Boolean(f.rightsHas),
            canSeeOnMap:
              typeof f.rightsHasMask === 'number'
                ? Boolean(f.rightsHasMask & 2)
                : Boolean(f.rightsHas),
            canModifyObjects:
              typeof f.rightsGivenMask === 'number'
                ? Boolean(f.rightsGivenMask & 4)
                : Boolean(f.rightsGiven),
          },
        })),
      );
    });

    this.friends.on('friend_added', (friend: any) => {
      if (friend?.id && friend?.name) {
        try {
          this.contacts.saveFriends([friend]);
        } catch (err) {
          console.warn('[LinkpointApp] Auto-sync friend on friend_added failed:', err);
        }
      }
    });

    this.protocol.on('friend_status', (data: any) => {
      if (data?.id) {
        const known = this.friends
          .getFriends()
          .some((f: any) => String(f.id).toLowerCase() === String(data.id).toLowerCase());
        this.friends.updateFriendStatus(data.id, data.online ? 'online' : 'offline', data);
        // Presence for someone not in the list yet: fetch the list so they appear with their name.
        if (!known && !data.name) void this.loadFriends();
      }
    });

    // Accepting an offer adds a friend; the list (with names and rights) comes from the session.
    this.protocol.on('friend_response', (data: any) => {
      if (data?.accepted) void this.loadFriends();
    });

    this.protocol.on('friend_request', (data: any) => {
      this.notifications.handleNotification({
        id: data.requestId || String(Date.now()),
        title: 'Friend Request',
        message: `${data.fromName} offered friendship: "${data.message || ''}"`,
        type: 'friend_request',
        data,
      });
    });

    this.protocol.on('friend_remove', (data: any) => {
      const id = data?.id || data?.friendId;
      if (id) this.friends.removeFriend(String(id));
    });

    // The L$ balance is whatever the grid reports. It is requested after login and
    // refreshed periodically; until then it is null and shown as unknown.
    this.protocol.on('connected', () => {
      this.voice.setSelfId(this.protocol.agentId || '');
      this.audio.setSelfId(this.protocol.agentId || '');
      void this.protocol.refreshBalance();
      if (this.balanceTimer) clearInterval(this.balanceTimer);
      this.balanceTimer = setInterval(() => {
        void this.protocol.refreshBalance();
      }, 60000);
    });
    this.protocol.on('disconnected', () => {
      this.rlv.handler.reset();
      void this.voice.disconnect();
      if (this.balanceTimer) clearInterval(this.balanceTimer);
      this.balanceTimer = null;
      this.protocol.balance = null;
      this.protocol.emit('balance_updated', null);
    });

    this.auth.on('login_success', async (user: any) => {
      console.log('User logged in:', user);
      const agentId = user?.agent_id || user?.agentId || this.protocol.agentId || 'local_user';
      this.notices.setAgentId(agentId);
      this.groupNoticeSyncEngine.setAgentId(agentId);
      await this.economy.init(agentId);
      if (user?.agent_id) {
        this.muteList.setSelfId(user.agent_id);
      }
      if (this.muteList.state === 'unloaded' && slBridge.connected) {
        void slBridge.requestMuteList().catch(() => {});
      }
      void this.muteList.flushPendingQueue();
      void this.economy.fetchHistory();
      await this.inventory.load();
      await this.loadFriends();
      try {
        const groups = await this.loadGroups();
        if (groups && groups.length) {
          this.groupNoticeSyncEngine.startSync(groups, { agentId });
        }
      } catch (err) {
        console.warn('[LinkpointApp] Group loading failed:', err);
      }
    });

    this.protocol.on('capabilities_ready', async (caps: any) => {
      if (caps && typeof caps === 'object') {
        try {
          await this.capabilities.parseSeedCapability(caps);
          void this.economy.fetchHistory();
        } catch (err) {
          console.warn('[LinkpointApp] Capabilities parseSeedCapability failed:', err);
        }
      }
      if (
        !slBridge.connected &&
        typeof caps?.EventQueueGet === 'string' &&
        caps.EventQueueGet.trim().length > 0 &&
        !this.eventQueue.isPolling
      ) {
        this.eventQueue.startPolling(caps.EventQueueGet).catch((err) => {
          console.warn('[LinkpointApp] EventQueue startPolling failed:', err);
        });
      }
    });

    this.inventory.on('inventory_loaded', () => this.syncInventoryGestures());
    this.inventory.on('inventory_updated', () => this.syncInventoryGestures());

    this.auth.on('logout', () => {
      void this.voice.disconnect();
      console.log('User logged out');
      this.rlv.handler.reset();
      this.gestures.stopAll();
      this.eventQueue.stopPolling();
      this.capabilities.clearCache();
      this.capabilities.seedUrl = null;
      this.protocol.capabilities = {};
      this.protocol.seedCapability = null;
      this.groupNoticeSyncEngine.stop();
      this.chat.clearHistory();
      this.friends.clear();
      if (this.friendsRetryTimer) {
        clearTimeout(this.friendsRetryTimer);
        this.friendsRetryTimer = null;
      }
      this.friendsError = null;
      this.groups.replaceGroups([]);
    });

    // Automated WebRTC voice re-provisioning on region teleports & parcel transitions
    this.world.on('region_changed', (region: any) => {
      this.capabilities.clearCache();
      this.capabilities.seedUrl = null;
      this.protocol.capabilities = {};
      this.protocol.seedCapability = null;
      this.protocol.emit('capabilities_ready', this.protocol.capabilities);
      if (region && Number.isFinite(Number(region.x)) && Number.isFinite(Number(region.y))) {
        const origin = CoordinateNormalizer.getRegionOriginMeters(region);
        this.voice.setRegionOrigin(origin);
        this.audio.setRegionOrigin(origin);
        this.regionOriginMeters = [origin[0], origin[1]];
      }
      // A new region: its parcel is not known yet, so the voice channel is decided when the parcel arrives.
      this.parcelSound.reset();
      this.objectPay.onRegionChange();
    });

    // The voice channel follows the avatar's parcel: its own channel, the estate channel, or none (parcel flags).
    this.parcelSound.on('agent_parcel', () => this.updateVoiceChannel());

    const forwardSelfPose = (
      position = this.world.avatarPosition,
      rotation = this.world.avatarRotation,
    ) => {
      if (!position) return;
      this.voice.updateSpatial({
        avatarPosition: position,
        avatarRotation: rotation ?? [0, 0, 0, 1],
      });
    };

    this.world.on('self_pose_changed', (pose?: any) => {
      forwardSelfPose(
        pose?.position ?? this.world.avatarPosition,
        pose?.rotation ?? this.world.avatarRotation,
      );
    });

    this.world.on('nearby_changed', (users: any[]) => {
      if (Array.isArray(users)) {
        users.forEach((u) => {
          if (u.id && Array.isArray(u.position)) {
            this.voice.setSpeakerPosition(u.id, u.position, u.name);
          }
        });
      }
      forwardSelfPose();
    });
  }

  /** The ear follows the camera, the viewer's default (`MediaSoundsEarLocation` / `VoiceEarLocation` 0). */
  private wireSoundListener() {
    this.world.on('camera_changed', () => {
      const camera = this.world.camera3d;
      if (camera) {
        const position = camera.position as [number, number, number];
        this.audio.setListener({
          position,
          forward: camera.viewDirection(),
        });
        this.voice.updateSpatial({
          cameraPosition: position,
          cameraRotation: camera.slQuaternion(),
        });
      }
    });
    // UI sounds the viewer plays for L$ changes, with its threshold (UISndMoneyChangeThreshold).
    let lastBalance: number | null = null;
    this.protocol.on('balance_updated', (balance: number | null) => {
      economyService.setCurrentBalance(typeof balance === 'number' ? balance : null);
      if (typeof balance === 'number' && lastBalance !== null) {
        const sound = moneySoundFor(balance - lastBalance);
        if (sound) this.audio.playUi(sound);
      }
      lastBalance = typeof balance === 'number' ? balance : null;
    });
  }

  /** What the avatar is wearing and its saved outfits, straight from the session. Throws when it cannot be read. */
  async loadOutfit() {
    if (!this.auth.isLoggedIn() || !slBridge.connected) return { items: [], outfits: [] };
    return slBridge.fetchOutfit();
  }

  async saveOutfitAs(params: { name: string; itemIds?: string[] }) {
    if (!this.auth.isLoggedIn() || !slBridge.connected) {
      throw new Error('Not connected to Second Life');
    }
    return slBridge.saveOutfitAs(params);
  }

  private syncInventoryGestures() {
    for (const item of this.inventory.items.values()) {
      if (Number(item?.assetType) !== 21 || !item?.id) continue;
      if (this.gestures.getGesture(item.id)) continue;
      try {
        this.inventoryTypes.registerGesture(item.id, {
          itemId: item.id,
          assetId: item.assetId || '',
          name: item.name || 'Gesture',
          active: false,
        });
      } catch (err) {
        console.warn('[LinkpointApp] Skipping gesture registration:', err);
      }
    }
  }

  private async ensureInventoryGestureCompiled(itemId: string): Promise<void> {
    const cleanId = String(itemId || '').trim();
    if (!cleanId) return;
    const invItem: any = this.inventory.items.get(cleanId);
    const existing = this.gestures.getGesture(cleanId);
    const needsAssetHydration =
      !existing ||
      (existing.compiled.steps.length === 0 &&
        !existing.compiled.trigger &&
        !existing.compiled.hotkey);

    if (needsAssetHydration && slBridge.connected) {
      try {
        const assetId = invItem?.assetId || existing?.compiled.assetId || '';
        const fetched = await slBridge.fetchGesture(assetId, cleanId);
        if (fetched?.data) {
          this.inventoryTypes.registerGesture(cleanId, {
            itemId: cleanId,
            assetId: fetched.id || assetId,
            name: invItem?.name || existing?.compiled.name || 'Gesture',
            assetData: fetched.data,
            active: existing?.active ?? false,
          });
          return;
        }
      } catch (err) {
        console.warn(`[LinkpointApp] Could not download gesture asset for ${cleanId}:`, err);
      }
    }

    if (!existing && invItem) {
      this.inventoryTypes.registerGesture(cleanId, {
        itemId: cleanId,
        assetId: invItem.assetId || '',
        name: invItem.name || 'Gesture',
        active: false,
      });
    }
  }

  async activateInventoryGesture(itemId: string) {
    await this.ensureInventoryGestureCompiled(itemId);
    this.inventoryTypes.setGestureActive(itemId, true);
    return this.gestures.getGesture(itemId);
  }

  async deactivateInventoryGesture(itemId: string) {
    this.inventoryTypes.setGestureActive(itemId, false);
    return this.gestures.getGesture(itemId);
  }

  async playInventoryGesture(itemId: string) {
    await this.ensureInventoryGestureCompiled(itemId);
    return this.gestures.executeGesture(itemId);
  }

  async activateGroup(groupId: string, roleId?: string) {
    const targetGroupId = groupId ? groupId.trim() : '00000000-0000-0000-0000-000000000000';
    const targetRoleId = roleId ? roleId.trim() : '00000000-0000-0000-0000-000000000000';

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }
    if (!uuidRegex.test(targetRoleId)) {
      throw new Error(`Invalid role ID format: ${targetRoleId}`);
    }

    if (slBridge.connected) {
      await slBridge.activateGroup({ groupId: targetGroupId, roleId: targetRoleId });
    }
    this.groups.setActiveGroupId(targetGroupId, targetRoleId);
    return { success: true, groupId: targetGroupId, roleId: targetRoleId };
  }

  async clearActiveGroup() {
    return this.activateGroup('00000000-0000-0000-0000-000000000000');
  }

  async leaveGroup(groupId: string) {
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const targetGroupId = groupId ? groupId.trim().toLowerCase() : '';

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId) || targetGroupId === ZERO_UUID) {
      throw new Error(`Invalid group ID format: ${groupId}`);
    }

    const wasActive = this.groups.getActiveGroupId().toLowerCase() === targetGroupId;

    if (slBridge.connected) {
      await slBridge.leaveGroup({ groupId: targetGroupId });
      if (wasActive && slBridge.sessionId) {
        await slBridge.activateGroup({ groupId: ZERO_UUID, roleId: ZERO_UUID }).catch(() => {});
      }
    }

    if (wasActive) {
      this.groups.clearActiveGroup();
    }

    this.groupNoticeSyncEngine?.dequeueGroup(targetGroupId);
    this.notices.purgeGroup(targetGroupId);
    this.groups.removeGroup(targetGroupId);

    return { success: true, left: true, groupId: targetGroupId };
  }

  async inviteGroupMember(groupId: string, avatarId: string, roleId?: string) {
    const targetGroupId = groupId ? groupId.trim() : '';
    const targetAvatarId = avatarId ? avatarId.trim() : '';
    const targetRoleId = roleId ? roleId.trim() : '00000000-0000-0000-0000-000000000000';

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

    if (slBridge.connected) {
      await slBridge.inviteGroupMember({
        groupId: targetGroupId,
        avatarId: targetAvatarId,
        roleId: targetRoleId,
      });
    }
    await this.groups.inviteGroupMember(targetGroupId, targetAvatarId, targetRoleId);
    return {
      success: true,
      groupId: targetGroupId,
      avatarId: targetAvatarId,
      roleId: targetRoleId,
    };
  }

  async ejectGroupMember(groupId: string, memberId: string) {
    const targetGroupId = groupId ? groupId.trim() : '';
    const targetMemberId = memberId ? memberId.trim() : '';

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }
    if (!uuidRegex.test(targetMemberId)) {
      throw new Error(`Invalid member ID format: ${targetMemberId}`);
    }

    if (slBridge.connected) {
      await slBridge.ejectGroupMember({
        groupId: targetGroupId,
        memberId: targetMemberId,
      });
    }
    this.groups.removeGroupMember(targetGroupId, targetMemberId);
    return { success: true, groupId: targetGroupId, memberId: targetMemberId };
  }

  async sendGroupNotice(
    groupId: string,
    noticeData: {
      subject: string;
      message: string;
      attachment?: any;
      [key: string]: any;
    },
  ) {
    return this.groups.sendGroupNotice(groupId, noticeData);
  }

  async modifyGroupRole(
    groupId: string,
    roleIdOrChanges:
      string | Array<{ roleId: string; memberId: string; change?: number | 'add' | 'remove' }>,
    memberId?: string,
    change: number | 'add' | 'remove' = 0,
  ) {
    const targetGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetGroupId)) {
      throw new Error(`Invalid group ID format: ${targetGroupId}`);
    }

    const isBatched = Array.isArray(roleIdOrChanges);
    const rawChanges = isBatched
      ? roleIdOrChanges
      : [{ roleId: roleIdOrChanges, memberId: memberId ?? '', change }];

    if (rawChanges.length === 0) {
      throw new Error('At least one role change required');
    }

    const normalizedChanges = rawChanges.map((entry) => {
      const targetRoleId = typeof entry?.roleId === 'string' ? entry.roleId.trim() : '';
      const targetMemberId = typeof entry?.memberId === 'string' ? entry.memberId.trim() : '';
      if (!uuidRegex.test(targetRoleId)) {
        throw new Error(`Invalid role ID format: ${targetRoleId}`);
      }
      if (!uuidRegex.test(targetMemberId)) {
        throw new Error(`Invalid member ID format: ${targetMemberId}`);
      }
      const entryChange = entry?.change ?? 0;
      return {
        roleId: targetRoleId,
        memberId: targetMemberId,
        change: entryChange,
      };
    });

    if (slBridge.connected) {
      if (isBatched) {
        await slBridge.modifyGroupRole({
          groupId: targetGroupId,
          changes: normalizedChanges,
        });
      } else {
        const first = normalizedChanges[0];
        await slBridge.modifyGroupRole({
          groupId: targetGroupId,
          roleId: first.roleId,
          memberId: first.memberId,
          change: first.change,
        });
      }
    }

    for (const entry of normalizedChanges) {
      await this.groups.modifyGroupRole(targetGroupId, entry.roleId, entry.memberId, entry.change);
    }

    if (isBatched) {
      return {
        success: true,
        groupId: targetGroupId,
        changes: normalizedChanges,
      };
    }

    const first = normalizedChanges[0];
    return {
      success: true,
      groupId: targetGroupId,
      roleId: first.roleId,
      memberId: first.memberId,
      change: first.change,
    };
  }

  async loadGroups() {
    this.groups.emit('groups_loading_start');
    try {
      if (!this.auth.isLoggedIn()) {
        this.groups.emit('groups_loading_end', { itemCount: 0, status: 'empty' });
        return [];
      }
      if (!slBridge.connected) {
        const local = this.groups.getGroups();
        this.groups.emit('groups_loading_end', {
          itemCount: local.length,
          status: local.length > 0 ? 'ready' : 'empty',
        });
        return local;
      }
      const sessionId = slBridge.sessionId;
      const groups = await slBridge.fetchGroups();
      if (!slBridge.connected || !this.auth.isLoggedIn() || slBridge.sessionId !== sessionId) {
        const err = new Error('Session changed while loading groups');
        this.groups.emit('groups_loading_error', { error: err.message });
        throw err;
      }
      if (!Array.isArray(groups)) {
        const err = new Error('Group list response was invalid');
        this.groups.emit('groups_loading_error', { error: err.message });
        throw err;
      }
      this.groups.replaceGroups(groups);
      const agentId = this.protocol.agentId || 'local_user';
      this.groupNoticeSyncEngine.startSync(groups, { agentId });
      return groups;
    } catch (err) {
      this.groups.emit('groups_loading_error', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async loadGroupDetails(groupId: string, section: string) {
    const sessionId = slBridge.sessionId;
    let data;
    if (slBridge.connected) {
      data = await slBridge.fetchGroupDetails(groupId, section);
      if (!slBridge.connected || !this.auth.isLoggedIn() || slBridge.sessionId !== sessionId)
        throw new Error('Session changed while loading group details');
    } else if (section === 'notices') {
      data = await this.groups.fetchGroupNotices(groupId);
    } else if (section === 'members') {
      data = Array.from(this.groups.getGroupMembers(groupId).values());
    } else if (section === 'roles') {
      data = Array.from(this.groups.getGroupRoles(groupId).values());
    } else {
      data = this.groups.getGroupInfo(groupId) || {};
    }

    if (section === 'members') this.groups.replaceMembers(groupId, data);
    else if (section === 'roles') this.groups.replaceRoles(groupId, data);
    else if (section === 'notices') {
      if (Array.isArray(data)) {
        this.notices.receiveAll(data);
        this.groups.replaceNotices(groupId, data);
      }
    } else this.groups.setGroupInfo(groupId, { ...this.groups.getGroupInfo(groupId), ...data });
    return data;
  }

  /** Why the last friends fetch failed, or null; shown by the Friends screen. */
  public friendsError: string | null = null;
  private friendsLoad: Promise<any[]> | null = null;
  private friendsRetryTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Fetch the friends list. The session's buddy list can still be empty or the request can fail right after
   * login, so an empty or failed answer is retried with a growing delay (5 attempts) instead of leaving the
   * list blank. A manual sync starts a fresh round.
   */
  async loadFriends({ attempts = 5 }: { attempts?: number } = {}) {
    if (!this.auth.isLoggedIn()) return [];
    if (this.friendsLoad) return this.friendsLoad;
    if (this.friendsRetryTimer) {
      clearTimeout(this.friendsRetryTimer);
      this.friendsRetryTimer = null;
    }
    this.friends.emit('friends_loading_start');
    const run = async () => {
      try {
        if (typeof this.protocol.fetchFriends === 'function') {
          const friends = await this.protocol.fetchFriends();
          if (Array.isArray(friends)) {
            this.friendsError = null;
            if (friends.length) this.protocol.emit('friends_loaded', friends);
            else if (attempts > 1) this.scheduleFriendsRetry(attempts - 1);
            const res = friends.length ? friends : this.friends.getFriends();
            const count = res.length;
            this.friends.emit('friends_loaded', res);
            this.friends.emit('friends_loading_end', {
              itemCount: count,
              status: count > 0 ? 'ready' : 'empty',
            });
            return res;
          }
        }
        this.friendsError = 'The friends list response was invalid.';
        this.friends.emit('friends_loading_error', { error: this.friendsError });
      } catch (err) {
        console.warn('[LinkpointApp] loadFriends warning:', err);
        this.friendsError = err instanceof Error ? err.message : 'Friends could not be loaded.';
        this.friends.emit('friends_loading_error', { error: this.friendsError });
        if (attempts > 1) this.scheduleFriendsRetry(attempts - 1);
      }
      const finalFriends = this.friends.getFriends();
      const count = finalFriends.length;
      this.friends.emit('friends_loading_end', {
        itemCount: count,
        status: this.friendsError ? 'error' : count > 0 ? 'ready' : 'empty',
        error: this.friendsError,
      });
      return finalFriends;
    };
    this.friendsLoad = run().finally(() => {
      this.friendsLoad = null;
    });
    return this.friendsLoad;
  }

  private scheduleFriendsRetry(attemptsLeft: number) {
    const delay = Math.min(30000, 2000 * 2 ** (4 - attemptsLeft));
    this.friendsRetryTimer = setTimeout(() => {
      this.friendsRetryTimer = null;
      void this.loadFriends({ attempts: attemptsLeft });
    }, delay);
  }
}

export const app = new LinkpointApp();
