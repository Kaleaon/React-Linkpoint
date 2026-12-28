/**
 * Linkpoint PWA - Complete SL Connection Implementation
 */

import { toLoginFailure } from './login-failure';
import { Utils } from './utils';
import { SLProtocol } from './sl-protocol-real';
import { LLSD } from './llsd';
import { corsHandler } from './cors-handler';
import { slBridge } from './sl-bridge';
import { CircuitContextManager } from './circuit-context';

export class SLConnectionFull extends Utils.EventEmitter {
  public circuitContext = new CircuitContextManager();
  public state: string = 'IDLE'; // IDLE, AUTHENTICATING, CONNECTING, CONNECTED
  public connected: boolean = false;
  public authReply: any = null;
  public agentId: string | null = null;
  public sessionId: string | null = null;
  public circuitCode: number | null = null;
  public simAddress: string | null = null;
  public simPort: number | null = null;
  public seedCapability: string | null = null;
  public capabilities: Record<string, string | boolean> = {};

  public inventoryRoot: string | null = null;
  public eventQueueRunning: boolean = false;
  private lastEventId: number | null = null;
  private eventQueueTimer: ReturnType<typeof setTimeout> | null = null;
  private eventQueueFailures = 0;

  // Real-Time Second Life Telemetry & Diagnostics. Every figure is unknown
  // (null / empty) until the simulator or login reply supplies it; nothing here
  // is a placeholder that could be mistaken for a measurement.
  private diagnostics = {
    connected: false,
    latencyMs: null as number | null,
    packetLossPct: null as number | null,
    packetsIn: null as number | null,
    packetsOut: null as number | null,
    lastPacketTimestamp: null as number | null,
    simName: '',
    simAddress: '',
    simPort: null as number | null,
    circuitCode: null as number | null,
    agentId: '',
  };

  public getDiagnostics() {
    const isConn = this.connected || slBridge.connected;
    return {
      ...this.diagnostics,
      connected: isConn,
      agentId:
        this.agentId ||
        this.diagnostics.agentId ||
        (typeof window !== 'undefined' && (window as any).app?.auth?.user?.id) ||
        '',
      simName:
        this.authReply?.sim_name ||
        (typeof window !== 'undefined' && (window as any).app?.world?.regionName) ||
        this.diagnostics.simName,
      // Prefer what the login reply actually told us over the last polled snapshot.
      simAddress: this.simAddress || this.diagnostics.simAddress,
      simPort: this.simPort || this.diagnostics.simPort,
      circuitCode: this.circuitCode || this.diagnostics.circuitCode,
    };
  }

  public async fetchDiagnostics() {
    if (slBridge.connected) {
      try {
        const live = await slBridge.fetchDiagnostics();
        if (live) {
          this.diagnostics = { ...this.diagnostics, ...live };
          this.emit('diagnostics_updated', this.getDiagnostics());
          return this.getDiagnostics();
        }
      } catch (err) {
        console.warn('[SL Connection] fetchDiagnostics warning:', err);
      }
    }
    return this.getDiagnostics();
  }

  constructor() {
    super();
    this.attachBridge();
  }

  private resetConnectionState() {
    this.circuitContext.handleNetworkDisconnect();
    this.connected = false;
    this.balance = null;
    this.authReply = null;
    this.agentId = null;
    this.sessionId = null;
    this.circuitCode = null;
    this.simAddress = null;
    this.simPort = null;
    this.seedCapability = null;
    this.capabilities = {};
    this.inventoryRoot = null;
    this.eventQueueRunning = false;
    this.lastEventId = null;
    if (this.eventQueueTimer) clearTimeout(this.eventQueueTimer);
    this.eventQueueTimer = null;
    this.eventQueueFailures = 0;
  }

  private bridgeAttached = false;

  /** Route every viewer-session event to the interface. The one mapping for desktop, web and mobile. */
  private attachBridge() {
    if (this.bridgeAttached) return;
    this.bridgeAttached = true;
    const forward = (from: string, to: string, wrap: (data: any) => any = (data) => data) =>
      slBridge.on(from, (data: any) => this.emit(to, wrap(data)));
    forward('chat', 'ChatFromSimulator');
    forward('im', 'ChatFromSimulator', (data) => ({ ...data, chatType: 'im' }));
    forward('typing', 'typing');
    forward('im_typing', 'im_typing');
    forward('group-chat', 'ChatFromSimulator', (data) => ({
      ...data,
      chatType: 'group',
      type: 'group',
    }));

    for (const name of ['group_notice', 'group-notice']) {
      slBridge.on(name, (data: any) => {
        this.emit('group_notice', data);
        this.emit('group-notice', data);
      });
    }
    forward('friend-status', 'friend_status');
    forward('friend-request', 'friend_request');
    forward('friend-response', 'friend_response');
    forward('friend-remove', 'friend_remove');
    for (const name of ['script_dialog', 'script-dialog']) {
      slBridge.on(name, (data: any) => {
        this.emit('script_dialog', data);
        this.emit('script-dialog', data);
      });
    }
    for (const name of ['script_question', 'script-question']) {
      slBridge.on(name, (data: any) => {
        this.emit('script_question', data);
        this.emit('script-question', data);
      });
    }
    for (const name of ['load_url', 'load-url']) {
      slBridge.on(name, (data: any) => {
        this.emit('load_url', data);
        this.emit('load-url', data);
      });
    }
    for (const name of ['script_teleport', 'script-teleport']) {
      slBridge.on(name, (data: any) => {
        this.emit('script_teleport', data);
        this.emit('script-teleport', data);
      });
    }
    for (const name of ['script_control_change', 'script-control-change']) {
      slBridge.on(name, (data: any) => {
        this.emit('script_control_change', data);
        this.emit('script-control-change', data);
      });
    }
    for (const name of ['script_running_reply', 'script-running-reply']) {
      slBridge.on(name, (data: any) => {
        this.emit('script_running_reply', data);
        this.emit('script-running-reply', data);
      });
    }
    forward('lure', 'lure');
    for (const name of ['inventory_offer', 'inventory-offer']) {
      slBridge.on(name, (data: any) => {
        this.emit('inventory_offer', data);
        this.emit('inventory-offer', data);
      });
    }
    for (const name of ['inventory_update', 'inventory-update']) {
      slBridge.on(name, (data: any) => {
        this.emit('inventory_update', data);
      });
    }
    for (const name of ['group_invite', 'group-invite']) {
      slBridge.on(name, (data: any) => {
        this.emit('group_invite', data);
        this.emit('group-invite', data);
      });
    }
    forward('parcel-properties', 'ParcelProperties', (data) => ({ parcelData: data }));
    forward('coarse-avatar', 'CoarseAvatarUpdate');
    for (const name of ['avatar_presence', 'avatar-presence']) {
      slBridge.on(name, (data: any) => {
        this.emit('avatar_presence', data);
        this.emit('avatar-presence', data);
      });
    }
    forward('gestures-activated', 'gestures_activated');
    forward('gestures-deactivated', 'gestures_deactivated');
    slBridge.on('capabilities', (caps: any) => {
      this.applyCapabilitiesMap(caps, true);
    });
    // Everything else the session announces is scene data: objects, assets, textures, terrain, environment...
    for (const type of [
      'object-add',
      'object-update',
      'object-remove',
      'asset-ready',
      'asset-error',
      'animations',
      'texture-ready',
      'material-ready',
      'sound-event',
      'sound-asset',
      'wind-layer',
      'parcel-sound',
      'voice-neighbors',
      'mute-list',
      'world-data',
      'environment',
      'terrain',
    ]) {
      forward(type, `scene:${type}`);
    }
    slBridge.on('teleport-start', (data: any) => {
      if (!this.activeTeleportSession) return;
      this.emit('teleport_progress', {
        phase: 'contacting',
        percent: Number.isFinite(Number(data?.percent)) ? Number(data.percent) : 40,
        statusText: data?.statusText || 'Contacting destination region...',
        regionName: data?.regionName || this.activeTeleportSession.regionName,
      });
    });
    slBridge.on('teleport-progress', (data: any) => {
      if (!this.activeTeleportSession) return;
      this.emit('teleport_progress', {
        phase: 'preparing',
        percent: Number.isFinite(Number(data?.percent)) ? Number(data.percent) : 65,
        statusText: data?.statusText || data?.message || 'Preparing avatar transfer...',
        regionName: data?.regionName || this.activeTeleportSession.regionName,
      });
    });
    slBridge.on('teleport-finish', (data: any) => {
      if (!this.activeTeleportSession) return;
      this.activeTeleportSession.sawArriving = true;
      if (data?.regionName) this.activeTeleportSession.regionName = data.regionName;
      this.emit('teleport_progress', {
        phase: 'arriving',
        percent: Number.isFinite(Number(data?.percent)) ? Number(data.percent) : 90,
        statusText: data?.statusText || 'Arriving at destination...',
        regionName: data?.regionName || this.activeTeleportSession.regionName,
      });
    });
    slBridge.on('teleport-local', (data: any) => {
      if (!this.activeTeleportSession) return;
      this.activeTeleportSession.sawArriving = true;
      if (data?.regionName) this.activeTeleportSession.regionName = data.regionName;
      if (Array.isArray(data?.position) && data.position.length === 3) {
        this.activeTeleportSession.position = data.position as [number, number, number];
      }
      this.emit('teleport_progress', {
        phase: 'arriving',
        percent: Number.isFinite(Number(data?.percent)) ? Number(data.percent) : 90,
        statusText: data?.statusText || 'Arriving at destination...',
        regionName: data?.regionName || this.activeTeleportSession.regionName,
      });
    });
    slBridge.on('teleport-failed', (data: any) => {
      if (!this.activeTeleportSession) return;
      const message = data?.reason || data?.message || 'Teleport failed';
      this.activeTeleportSession.failedEmitted = true;
      this.emit('teleport_failed', { message, error: new Error(message) });
    });
    slBridge.on('region-changed', (data: any) => {
      this.clearRegionCapabilities(data);
    });
    slBridge.on('capabilities-updated', (data: any) => {
      if (data?.seed_capability !== undefined || data?.seedCapability !== undefined) {
        this.seedCapability = data.seed_capability || data.seedCapability || null;
      }
      if (data?.capabilities && typeof data.capabilities === 'object') {
        this.capabilities = { ...data.capabilities };
        this.emit('capabilities_ready', this.capabilities);
      }
    });
    slBridge.on('disconnected', (data: any) => {
      this.connected = false;
      this.activeTeleportSession = null;
      this.setState('IDLE');
      this.emit('disconnected', data);
    });
  }

  /**
   * Clears region-scoped capability caches on teleport or region crossing, optionally
   * populating the new region's seed capability and capability map when provided.
   */
  public clearRegionCapabilities(regionInfo?: {
    seed_capability?: string | null;
    seedCapability?: string | null;
    capabilities?: Record<string, string | boolean> | null;
    regionName?: string | null;
  }) {
    this.capabilities =
      regionInfo?.capabilities && typeof regionInfo.capabilities === 'object'
        ? { ...regionInfo.capabilities }
        : {};
    this.seedCapability = regionInfo?.seed_capability ?? regionInfo?.seedCapability ?? null;
    this.circuitContext.updateCircuit({
      seedCapability: this.seedCapability,
      ...(regionInfo?.regionName ? { regionName: regionInfo.regionName } : {}),
    });
    this.emit('capabilities_cleared', {
      seedCapability: this.seedCapability,
      capabilities: this.capabilities,
      regionName: regionInfo?.regionName ?? null,
    });
    if (Object.keys(this.capabilities).length > 0) {
      this.emit('capabilities_ready', this.capabilities);
    }
  }

  private async finishLogin(loginResult: any) {
    this.authReply = loginResult;
    this.agentId = String(loginResult.agent_id);
    // The session runs the circuit for us, so the interface learns only what the login reply says.
    this.sessionId = String(loginResult.sessionId ?? loginResult.session_id);
    this.circuitCode = Number(loginResult.circuit_code) || null;
    this.seedCapability = loginResult.seed_capability || loginResult.seedCapability || null;
    this.capabilities = {};
    this.circuitContext.updateCircuit({
      agentId: this.agentId,
      sessionId: this.sessionId,
      circuitCode: this.circuitCode,
      seedCapability: this.seedCapability,
    });
    this.inventoryRoot = loginResult.inventory_root || null;
    this.simAddress = null;
    this.simPort = null;
    this.setState('CONNECTED');
    this.connected = true;

    if (
      loginResult?.capabilities &&
      typeof loginResult.capabilities === 'object' &&
      Object.keys(loginResult.capabilities).length > 0
    ) {
      this.applyCapabilitiesMap(loginResult.capabilities, true);
    } else if (slBridge.connected) {
      void slBridge
        .getCapabilities()
        .then((caps) => {
          if (caps && typeof caps === 'object' && Object.keys(caps).length > 0) {
            this.applyCapabilitiesMap(caps, true);
          }
        })
        .catch(() => {});
    }

    try {
      const friendsList = await slBridge.fetchFriends();
      if (Array.isArray(friendsList) && friendsList.length > 0)
        this.emit('friends_loaded', friendsList);
    } catch (fErr) {
      console.warn('[SL Connection] fetchFriends warning:', fErr);
    }

    this.emit('connected', loginResult);
    return loginResult;
  }

  async connect(
    gridId: string,
    username: string,
    password: string,
    startLocation: string = 'last',
    mfa: { token?: string; hash?: string } = {},
  ) {
    this.resetConnectionState();
    this.setState('AUTHENTICATING');

    try {
      if (gridId === 'gemini' || gridId === 'offline' || gridId === 'local') {
        throw new Error(
          'Synthetic grid sessions have been removed; select a live Second Life or OpenSim endpoint',
        );
      }
      const loginUrl = SLProtocol.getLoginUrl(gridId);
      if (!loginUrl) throw new Error('Invalid or insecure grid selected');
      this.attachBridge();
      const loginResult = await slBridge.connect({
        loginUrl,
        username,
        password,
        start: startLocation,
        mfaToken: mfa.token,
        mfaHash: mfa.hash,
      });
      return await this.finishLogin(loginResult);
    } catch (error) {
      this.resetConnectionState();
      this.setState('IDLE');
      const failure = toLoginFailure(error);
      this.emit('connection_failed', failure);
      throw failure;
    }
  }

  /** Log in with credentials held by the web server. */
  async autoLogin(startLocation: string = 'last') {
    try {
      this.setState('AUTHENTICATING');
      this.attachBridge();
      return await this.finishLogin(await slBridge.autoLogin(startLocation));
    } catch (error) {
      this.resetConnectionState();
      this.setState('IDLE');
      this.emit('connection_failed', error);
      throw error;
    }
  }

  async fetchCapabilities() {
    try {
      if (slBridge.connected && !this.seedCapability) {
        const bridged: any = await slBridge.fetchCapabilities();
        if (bridged && typeof bridged === 'object') {
          if (bridged.seedCapability) {
            this.seedCapability = bridged.seedCapability;
          }
          const capMap =
            bridged.capabilities && typeof bridged.capabilities === 'object'
              ? bridged.capabilities
              : bridged;
          this.applyCapabilitiesMap(capMap, false);
          return;
        }
      }
      if (!this.seedCapability) return;
      const capsToRequest = [
        'EventQueueGet',
        'ExtEnvironment',
        'FetchInventoryDescendents2',
        'UpdateInventoryItem',
        'ChatSessionRequest',
        'GetDisplayNames',
        'ViewerAsset',
        'ParcelPropertiesUpdate',
      ];
      const response = await corsHandler.makeRequest(this.seedCapability, {
        method: 'POST',
        headers: { 'Content-Type': 'application/llsd+xml' },
        body: LLSD.buildXML(capsToRequest),
      });

      if (response && response.ok) {
        const text = await response.text();
        this.capabilities = LLSD.parseXML(text);
        this.emit('capabilities_ready', this.capabilities);
      }
    } catch (error) {
      console.error('Failed to fetch capabilities:', error);
    }
  }

  private applyCapabilitiesMap(caps: any, sanitizeToBoolean = false) {
    if (!caps || typeof caps !== 'object') return;
    const next: Record<string, string | boolean> = {};
    for (const [name, value] of Object.entries(caps)) {
      if (sanitizeToBoolean) {
        if (value === true || (typeof value === 'string' && value.trim().length > 0)) {
          next[name] = true;
        }
      } else if (typeof value === 'string' || typeof value === 'boolean') {
        next[name] = value;
      }
    }
    this.capabilities = next;
    this.emit('capabilities_ready', this.capabilities);
  }

  startEventQueue() {
    if (slBridge.connected) return;
    if (typeof this.capabilities.EventQueueGet !== 'string' || !this.capabilities.EventQueueGet) {
      return;
    }
    if (this.eventQueueRunning) return;
    this.eventQueueRunning = true;
    this.pollEventQueue();
  }

  async pollEventQueue() {
    if (!this.eventQueueRunning) return;
    if (slBridge.connected) {
      this.eventQueueRunning = false;
      return;
    }

    try {
      const url = this.capabilities.EventQueueGet;
      if (typeof url !== 'string' || !url) {
        this.eventQueueRunning = false;
        return;
      }
      const body = this.lastEventId
        ? LLSD.buildXML({ ack: this.lastEventId, done: false })
        : LLSD.buildXML({ done: false });

      const response = await corsHandler.makeRequest(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/llsd+xml' },
        body,
      });

      if (response && response.ok) {
        const text = await response.text();
        const data = LLSD.parseXML(text);

        if (data && data.events) {
          data.events.forEach((event: any) => this.handleEvent(event));
          if (data.id) this.lastEventId = data.id;
        }
        this.eventQueueFailures = 0;
      } else {
        this.eventQueueFailures++;
      }
    } catch (error) {
      console.error('Event queue error:', error);
      this.eventQueueFailures++;
    }

    if (this.eventQueueRunning) {
      if (this.eventQueueFailures >= 5) {
        this.eventQueueRunning = false;
        this.emit('event_queue_failed');
        return;
      }
      const delay = Math.min(30_000, 1_000 * 2 ** this.eventQueueFailures);
      this.eventQueueTimer = setTimeout(() => this.pollEventQueue(), delay);
    }
  }

  handleEvent(event: any) {
    console.log('Event:', event.message, event.body);
    const body = event.body ?? event.data ?? event;
    this.emit(event.message, body);
    if (event.message?.includes('_')) {
      this.emit(event.message.replace(/_/g, '-'), body);
    } else if (event.message?.includes('-')) {
      this.emit(event.message.replace(/-/g, '_'), body);
    }
    const lower = String(event.message || '').toLowerCase();
    if (lower === 'avatar_presence' || lower === 'avatarpresence' || lower === 'avatar-presence') {
      this.emit('avatar_presence', body);
      this.emit('avatar-presence', body);
    }
  }

  // ---- viewer actions -----------------------------------------------------
  // Both the desktop app and the web server run the same validated actions.
  private requireConnected() {
    if (!this.connected && !slBridge.connected) throw new Error('Not connected to a grid');
  }

  /**
   * Refuses an action before it is sent: returns the reason to show, or null to allow. RLV installs one
   * (teleport, accepting a lure, sitting and standing can all be restricted).
   */
  actionGuard:
    | ((
        action: 'teleport' | 'acceptLure' | 'sit' | 'stand',
        detail?: { senderId?: string; objectId?: string; destination?: string },
      ) => string | null)
    | null = null;

  private guardAction(
    action: 'teleport' | 'acceptLure' | 'sit' | 'stand',
    detail?: { senderId?: string; objectId?: string; destination?: string },
  ) {
    const reason = this.actionGuard?.(action, detail);
    if (reason) throw new Error(reason);
  }

  private teleportSeq = 0;
  private activeTeleportSession: {
    seq: number;
    regionName: string;
    position: [number, number, number] | null;
    sawArriving: boolean;
    failedEmitted: boolean;
  } | null = null;

  cancelActiveTeleport() {
    const hadActive = this.activeTeleportSession !== null;
    this.teleportSeq += 1;
    this.activeTeleportSession = null;
    if (hadActive || this.connected || slBridge.connected) {
      void slBridge.cancelTeleport().catch(() => {});
    }
  }

  private async runTeleportSession<T>(options: {
    destination: string;
    regionName?: string;
    landmarkAssetId?: string | null;
    position?: [number, number, number] | null;
    guard: 'teleport' | 'acceptLure';
    guardDetail?: { senderId?: string; objectId?: string; destination?: string };
    execute: () => Promise<T>;
    resolveRegionName?: (result: T) => string | undefined;
  }): Promise<T> {
    this.requireConnected();
    const { destination } = options;
    this.guardAction(
      options.guard,
      options.guard === 'teleport' ? (options.guardDetail ?? { destination }) : options.guardDetail,
    );
    const seq = ++this.teleportSeq;
    const initialRegionName = options.regionName ?? destination;
    const sessionState = {
      seq,
      regionName: initialRegionName,
      position: options.position ?? null,
      sawArriving: false,
      failedEmitted: false,
    };
    this.activeTeleportSession = sessionState;

    this.emit('teleport_started', {
      destination,
      percent: 15,
      ...(options.landmarkAssetId ? { landmarkAssetId: options.landmarkAssetId } : {}),
    });
    this.emit('teleport_progress', {
      phase: 'initiating',
      percent: 15,
      statusText: `Resolving ${destination}...`,
      regionName: initialRegionName,
    });

    try {
      const result = await options.execute();
      if (seq !== this.teleportSeq) {
        return result;
      }
      if ((result as any)?.cancelled) {
        if (this.activeTeleportSession === sessionState) {
          this.activeTeleportSession = null;
        }
        return result;
      }
      const regionName =
        options.resolveRegionName?.(result) || sessionState.regionName || initialRegionName;
      this.emit('teleport_requested', result);
      await new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => resolve());
        } else {
          setTimeout(resolve, 0);
        }
      });
      if (seq !== this.teleportSeq) {
        return result;
      }
      if (this.activeTeleportSession === sessionState) {
        this.activeTeleportSession = null;
      }
      const requested = (result as any)?.requested;
      const resultPosition = Array.isArray((result as any)?.position)
        ? ((result as any).position as [number, number, number])
        : null;
      const position: [number, number, number] | null =
        requested &&
        typeof requested === 'object' &&
        Number.isFinite(Number(requested.x)) &&
        Number.isFinite(Number(requested.y)) &&
        Number.isFinite(Number(requested.z))
          ? [Number(requested.x), Number(requested.y), Number(requested.z)]
          : (resultPosition ?? sessionState.position ?? options.position ?? null);
      this.clearRegionCapabilities({
        seed_capability:
          (result as any)?.seed_capability ?? (result as any)?.seedCapability ?? null,
        capabilities: (result as any)?.capabilities ?? null,
        regionName,
      });
      this.emit('teleport_completed', {
        regionName,
        destination,
        position,
        guard: options.guard,
        result,
      });
      return result;
    } catch (error: any) {
      if (this.activeTeleportSession === sessionState) {
        this.activeTeleportSession = null;
      }
      if (seq === this.teleportSeq && !sessionState.failedEmitted) {
        const message = error instanceof Error ? error.message : String(error || 'Teleport failed');
        this.emit('teleport_failed', { message, error });
      }
      throw error;
    }
  }

  /** Teleport to "secondlife://Region/x/y/z", a map URL, or "Region/x/y/z". */
  async teleportTo(destination: string) {
    return this.runTeleportSession({
      destination,
      guard: 'teleport',
      execute: () => slBridge.teleport({ destination }),
      resolveRegionName: (result) => result?.requested?.region || destination,
    });
  }

  /** Teleport to explicit region coordinates. */
  async teleportCoordinate(params: {
    region: string;
    x: number;
    y: number;
    z: number;
    destination?: string;
  }): Promise<{
    requested: { region: string; x: number; y: number; z: number };
    message: string;
  }>;
  async teleportCoordinate(
    region: string,
    x: number,
    y: number,
    z: number,
    destination?: string,
  ): Promise<{
    requested: { region: string; x: number; y: number; z: number };
    message: string;
  }>;
  async teleportCoordinate(
    regionOrParams:
      string | { region: string; x: number; y: number; z: number; destination?: string },
    x?: number,
    y?: number,
    z?: number,
    destinationLabel?: string,
  ) {
    const params =
      typeof regionOrParams === 'string'
        ? {
            region: regionOrParams,
            x: x ?? 128,
            y: y ?? 128,
            z: z ?? 30,
            destination: destinationLabel,
          }
        : regionOrParams;
    const { region } = params;
    const rx = params.x;
    const ry = params.y;
    const rz = params.z;
    const destination =
      params.destination?.trim() ||
      `${region}/${Math.round(rx)}/${Math.round(ry)}/${Math.round(rz)}`;
    return this.runTeleportSession({
      destination,
      regionName: params.destination?.trim() || region,
      position: [rx, ry, rz],
      guard: 'teleport',
      execute: () => slBridge.teleport({ region, x: rx, y: ry, z: rz }),
      resolveRegionName: (result) => result?.requested?.region || region,
    });
  }

  /** Teleport to the resident's home parcel. */
  async teleportHome() {
    return this.runTeleportSession({
      destination: 'Home',
      regionName: 'Home',
      guard: 'teleport',
      execute: () => slBridge.teleportHome(),
      resolveRegionName: (result: any) => result?.regionName || 'Home',
    });
  }

  /** Teleport to a landmark asset via TeleportLandmarkRequest (Low 65). */
  async teleportLandmark(
    assetIdOrParams: string | { assetId: string; name?: string },
    name?: string,
  ) {
    const assetId =
      typeof assetIdOrParams === 'string'
        ? assetIdOrParams.trim()
        : String(assetIdOrParams?.assetId || '').trim();
    const label =
      (typeof assetIdOrParams === 'string' ? name : assetIdOrParams?.name)?.trim() || 'Landmark';
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    if (!assetId || !UUID_RE.test(assetId) || assetId === ZERO_UUID) {
      throw new Error('A valid non-zero landmark assetId is required');
    }
    return this.runTeleportSession({
      destination: label,
      regionName: label,
      landmarkAssetId: assetId,
      guard: 'teleport',
      execute: () => slBridge.teleportLandmark({ assetId, name: label }),
      resolveRegionName: (result: any) => result?.regionName || label,
    });
  }

  /** Resolve a directory listing (place, event, or classified) to region + local coordinates. */
  async resolveDirectoryTarget(params: {
    type: 'places' | 'events' | 'classifieds' | 'place' | 'event' | 'classified';
    id?: string | number;
    parcelId?: string;
    eventId?: number;
    classifiedId?: string;
    timeout?: number;
  }) {
    this.requireConnected();
    return slBridge.resolveDirectoryTarget(params);
  }

  /** A resident's public profile picture (base64), or null when they have none. */
  async fetchProfilePhoto(name: string, full = false) {
    this.requireConnected();
    return slBridge.fetchProfilePhoto(name, full);
  }

  /** Answer a script dialog: pass a button index, or `text` for a text box. */
  async respondScriptDialog(request: { id: string; buttonIndex?: number; text?: string }) {
    this.requireConnected();
    return slBridge.respondScriptDialog(request);
  }

  /** Answer a ScriptQuestion (Low 188) by sending ScriptAnswerYes (Low 132). */
  async answerScriptQuestion(request: { id: string; grant?: boolean; questions?: number }) {
    this.requireConnected();
    return slBridge.answerScriptQuestion(request);
  }

  /** Revoke script permissions on an object via RevokePermissions (Low 193). */
  async revokePermissions(request: { objectId: string; permissions?: number }) {
    this.requireConnected();
    return slBridge.revokePermissions(request);
  }

  /** Release all script-captured avatar controls via ForceScriptControlRelease (Low 192). */
  async forceReleaseScriptControls() {
    this.requireConnected();
    return slBridge.forceReleaseScriptControls();
  }

  /** Confirm an HTTPS-only LoadURL (Low 194) prompt. */
  async confirmLoadURL(request: { id: string }) {
    this.requireConnected();
    return slBridge.confirmLoadURL(request);
  }

  /** Accept a ScriptTeleportRequest (Low 195) prompt. */
  async acceptScriptTeleport(request: { id: string }) {
    this.requireConnected();
    return slBridge.acceptScriptTeleport(request);
  }

  /** Accept a teleport lure. Resolves when the grid reports the teleport result. */
  async acceptLure(id: string, senderId?: string, senderName?: string) {
    const destination = senderName?.trim() || 'Destination';
    return this.runTeleportSession({
      destination,
      regionName: destination,
      guard: 'acceptLure',
      guardDetail: { senderId },
      execute: () => slBridge.acceptLure({ id }),
      resolveRegionName: (result: any) => result?.requested?.region || destination,
    });
  }

  /** Decline a teleport lure and notify the sender. */
  async declineLure(request: { id: string; agentId?: string; sessionId?: string; packet?: any }) {
    this.requireConnected();
    return slBridge.declineLure(request);
  }

  /** Grant user rights to a friend. */
  async grantUserRights(request: {
    agentId?: string;
    sessionId?: string;
    targetId: string;
    rightsMask: number;
    packet?: any;
  }) {
    this.requireConnected();
    return slBridge.grantUserRights(request);
  }

  /** Terminate Second Life friendship with a resident via reliable UDP packet. */
  async terminateFriendship(
    request:
      | string
      | {
          targetId: string;
          otherId?: string;
          agentId?: string;
          sessionId?: string;
          packet?: unknown;
        },
  ) {
    this.requireConnected();
    const params =
      typeof request === 'string'
        ? {
            targetId: request,
            otherId: request,
            ...(this.agentId ? { agentId: this.agentId } : {}),
            ...(this.sessionId ? { sessionId: this.sessionId } : {}),
          }
        : {
            ...request,
            targetId: request.targetId || request.otherId || '',
            ...(request.agentId || !this.agentId ? {} : { agentId: this.agentId }),
            ...(request.sessionId || !this.sessionId ? {} : { sessionId: this.sessionId }),
          };
    return slBridge.terminateFriendship(params);
  }

  /** Accept an inventory offer. */
  async acceptInventoryOffer(request: { id: string }) {
    this.requireConnected();
    return slBridge.acceptInventoryOffer(request);
  }

  /** Decline an inventory offer. */
  async declineInventoryOffer(request: { id: string }) {
    this.requireConnected();
    return slBridge.declineInventoryOffer(request);
  }

  /** Accept a group invite. */
  async acceptGroupInvite(request: { id: string }) {
    this.requireConnected();
    return slBridge.acceptGroupInvite(request);
  }

  /** Decline a group invite. */
  async declineGroupInvite(request: { id: string }) {
    this.requireConnected();
    return slBridge.declineGroupInvite(request);
  }

  /** Accept a group notice attachment. */
  async acceptGroupNoticeAttachment(request: {
    id?: string;
    noticeId?: string;
    groupId?: string;
    attachmentItemId?: string;
    attachmentOwnerId?: string;
    folderId?: string;
  }) {
    this.requireConnected();
    return slBridge.acceptGroupNoticeAttachment(request);
  }

  async sendGroupNotice(params: {
    groupId: string;
    subject: string;
    message: string;
    attachment?: any;
  }) {
    this.requireConnected();
    return slBridge.sendGroupNotice(params);
  }

  /** Forget an interaction on the server. Nothing is sent to the grid. */
  async dismissInteraction(id: string) {
    this.requireConnected();
    return slBridge.dismissInteraction({ id });
  }

  /** Touch an object by id. Face and texture coordinates are sent only when known. */
  async touchObject(target: {
    id?: string;
    localId?: number;
    face?: number;
    uv?: number[];
    st?: number[];
    position?: number[];
  }) {
    this.requireConnected();
    return slBridge.touchObject(target);
  }

  async sit(id?: string) {
    this.requireConnected();
    this.guardAction('sit', { objectId: id });
    return slBridge.sit({ id });
  }

  async stand() {
    this.requireConnected();
    this.guardAction('stand');
    return slBridge.stand();
  }

  /** Update the logged-in avatar's directional control flags. */
  async setMovement(movement: {
    forward?: number;
    right?: number;
    up?: number;
    turn?: number;
    run?: boolean;
    controlFlags?: number;
  }) {
    this.requireConnected();
    return slBridge.setMovement(movement);
  }

  /** L$ balance, or null when the grid has not answered. Never a guess. */
  public balance: number | null = null;

  async refreshBalance(): Promise<number | null> {
    if (!this.connected && !slBridge.connected) {
      this.balance = null;
      return null;
    }
    try {
      const { balance } = await slBridge.getBalance();
      this.balance = Number.isFinite(balance) ? balance : null;
    } catch (error) {
      console.warn('[SL Connection] balance unavailable:', error);
      this.balance = null;
    }
    this.emit('balance_updated', this.balance);
    return this.balance;
  }

  async commitObjectTransaction(params: {
    objects?: any[];
    links?: any[];
    delinks?: any[];
    wholeLinkset?: boolean;
    agentId?: string;
    sessionId?: string;
  }) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return slBridge.commitObjectTransaction(params);
  }

  async sendChat(message: string, channel: number = 0, type: number = 1) {
    if (!this.connected) throw new Error('Not connected to a grid');
    await slBridge.sendChat(message, channel, type);
  }

  async sendInstantMessage(recipientId: string, message: string) {
    if (!this.connected) throw new Error('Not connected to a grid');
    await slBridge.sendInstantMessage(recipientId, message);
  }

  async sendIMTypingState(recipientId: string, isTyping: boolean) {
    if (!this.connected) throw new Error('Not connected to a grid');
    await slBridge.sendIMTypingState(recipientId, isTyping);
  }

  /** Download an animation asset (custom/uploaded animations) as raw bytes. */
  /** Request a sound asset; it arrives later as a `sound-asset` event. */
  async fetchSound(id: string): Promise<void> {
    this.requireConnected();
    await slBridge.fetchSound(id);
  }

  async fetchAnimation(id: string): Promise<Uint8Array> {
    if (!this.connected) throw new Error('Not connected to a grid');
    const reply = await slBridge.fetchAnimation(id);
    if (!reply?.data) throw new Error('Animation downloads are unavailable on this connection');
    const binary = atob(reply.data);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }

  async sendAgentAnimations(
    animations: Array<{ id: string; start: boolean }>,
  ): Promise<{ sent: boolean; count: number }> {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.sendAgentAnimations(animations);
  }

  async fetchNotecard(id: string, itemId?: string) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.fetchNotecard(id, itemId);
  }

  async saveNotecard(params: { itemId: string; data?: string; text?: string }) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.saveNotecard(params);
  }

  async fetchLslSyntax() {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.fetchLslSyntax();
  }

  async fetchScript(id: string, itemId?: string, taskId?: string) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.fetchScript(id, itemId, taskId);
  }

  async saveScript(params: {
    itemId: string;
    taskId?: string;
    source: string;
    target?: 'mono' | 'lsl2' | 'luau';
    isRunning?: boolean;
  }) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.saveScript(params);
  }

  async getScriptRunning(params: { objectId: string; itemId: string }) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.getScriptRunning(params);
  }

  async setScriptRunning(params: { objectId: string; itemId: string; running: boolean }) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.setScriptRunning(params);
  }

  async resetScript(params: { objectId: string; itemId: string }) {
    if (!this.connected) throw new Error('Not connected to a grid');
    return await slBridge.resetScript(params);
  }

  async createLandmark(params: {
    name?: string;
    description?: string;
    folderId?: string;
    position?: [number, number, number];
    regionId?: string;
    regionName?: string;
    parcelName?: string;
    parcelLocalId?: number;
    timeout?: number;
  }) {
    if (!this.connected && !slBridge.connected) throw new Error('Not connected to a grid');
    return await slBridge.createLandmark(params);
  }

  async fetchGesture(id: string, itemId?: string) {
    this.requireConnected();
    return await slBridge.fetchGesture(id, itemId);
  }

  async activateGestures(params: {
    gestures?: Array<{ itemId: string; assetId?: string; gestureFlags?: number }>;
    itemId?: string;
    assetId?: string;
    flags?: number;
    gestureFlags?: number;
  }) {
    this.requireConnected();
    return await slBridge.activateGestures(params);
  }

  async deactivateGestures(params: {
    gestures?: Array<{ itemId: string; gestureFlags?: number }>;
    itemIds?: string[];
    itemId?: string;
    flags?: number;
    gestureFlags?: number;
  }) {
    this.requireConnected();
    return await slBridge.deactivateGestures(params);
  }

  async setAgentAnimation(params: {
    animations?: Array<{ animId: string; start?: boolean; stop?: boolean }>;
    animId?: string;
    start?: boolean;
    stop?: boolean;
  }) {
    this.requireConnected();
    return await slBridge.setAgentAnimation(params);
  }

  async triggerGestureSound(params: { soundId: string; gain?: number; position?: number[] }) {
    this.requireConnected();
    return await slBridge.triggerGestureSound(params);
  }

  // A group message is never spoken in the region: it goes to the group's chat session or fails.
  async sendGroupMessage(groupId: string, message: string) {
    if (!this.connected) throw new Error('Not connected to a grid');
    await slBridge.sendGroupMessage(groupId, message);
  }

  async sendFriendRequest(recipientId: string, message?: string) {
    if (!this.connected) throw new Error('Not connected to a grid');
    await slBridge.sendFriendRequest(recipientId, message);
  }

  async fetchFriends() {
    if (!this.connected) return [];
    return slBridge.fetchFriends();
  }

  getCapability(name: string): string | undefined {
    const entry = this.capabilities[name];
    return typeof entry === 'string' && entry.trim().length > 0 ? entry : undefined;
  }
  hasCapability(name: string): boolean {
    const entry = this.capabilities[name];
    return entry === true || (typeof entry === 'string' && entry.trim().length > 0);
  }
  private setState(newState: string) {
    this.state = newState;
    this.emit('state_changed', newState);
  }

  async logout() {
    this.teleportSeq += 1;
    this.eventQueueRunning = false;
    if (this.eventQueueTimer) clearTimeout(this.eventQueueTimer);
    this.eventQueueTimer = null;
    slBridge.disconnect();
    this.connected = false;
    this.setState('IDLE');
    this.emit('disconnected');
  }
}
