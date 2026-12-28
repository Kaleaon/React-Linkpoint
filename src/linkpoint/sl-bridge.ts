import { Utils } from './utils';
import { failureFromResponseBody } from './login-failure';
import { rateLimitedFetch } from './rate-limited-fetch';
import { XMLRPCClient } from './xmlrpc-client';

const READ_ONLY_CALLS = new Set([
  'fetchAnimation',
  'fetchSound',
  'fetchNotecard',
  'fetchGesture',
  'getBalance',
  'requestPayPrice',
  'getObjectPayQuote',
  'getDiagnostics',
  'getCapabilities',
  'getFriends',
  'getGroups',
  'getGroupDetails',
  'getInventory',
  'resolveAvatarNames',
  'getOutfit',
  'getShape',
  'getMapBlocks',
  'getSceneObjects',
  'getSceneSnapshot',
  'getTransactionHistory',
  'searchDir',
  'resolveDirectoryTarget',
]);

export interface SLBridgeConnectParams {
  loginUrl: string;
  username: string;
  password: string;
  start?: string;
  mfaToken?: string;
  mfaHash?: string;
  mac?: string;
  id0?: string;
}

export interface AddObjectParams {
  shape?: string;
  pathCurve?: number;
  profileCurve?: number;
  position?: number[] | { x: number; y: number; z: number };
  x?: number;
  y?: number;
  z?: number;
  scale?: number[] | { x: number; y: number; z: number };
  rotation?: number[] | { x: number; y: number; z: number; w: number };
  material?: number;
  groupId?: string;
  pCode?: number;
  addFlags?: number;
  pathBegin?: number;
  pathEnd?: number;
  pathScaleX?: number;
  pathScaleY?: number;
  pathShearX?: number;
  pathShearY?: number;
  pathTwist?: number;
  pathTwistBegin?: number;
  pathRadiusOffset?: number;
  pathTaperX?: number;
  pathTaperY?: number;
  pathRevolutions?: number;
  pathSkew?: number;
  profileBegin?: number;
  profileEnd?: number;
  profileHollow?: number;
  bypassRaycast?: number;
  rayTargetId?: string;
  rayEndIsIntersection?: number;
  state?: number;
  parcel?: any;
  [key: string]: unknown;
}

export interface AddObjectResult {
  created: boolean;
  shape: string;
  pathCurve: number;
  profileCurve: number;
  position: number[];
  scale: number[];
  rotation: number[];
}

export interface LinkObjectsParams {
  objectLocalIds?: number[];
  localIds?: number[];
  [key: string]: unknown;
}

export interface LinkObjectsResult {
  linked: boolean;
  rootLocalId: number;
  childLocalIds: number[];
  objectLocalIds: number[];
}

export interface DelinkObjectsParams {
  objectLocalIds?: number[];
  localIds?: number[];
  [key: string]: unknown;
}

export interface DelinkObjectsResult {
  delinked: boolean;
  objectLocalIds: number[];
}

export interface ParcelUpdateResult {
  success: boolean;
  transport: 'capability' | 'udp';
  endpoint?: string;
  messageId?: string;
  parcel?: any;
  response?: any;
  [key: string]: unknown;
}

export interface UpdatePrimParamsInput {
  localId?: number;
  objectLocalId?: number;
  objectLocalIds?: number[];
  localIds?: number[];
  shape?: string;
  pathCurve?: number;
  profileCurve?: number;
  pathBegin?: number;
  pathEnd?: number;
  pathScaleX?: number;
  pathScaleY?: number;
  pathShearX?: number;
  pathShearY?: number;
  pathTwist?: number;
  pathTwistBegin?: number;
  pathRadiusOffset?: number;
  pathTaperX?: number;
  pathTaperY?: number;
  pathRevolutions?: number;
  pathSkew?: number;
  profileBegin?: number;
  profileEnd?: number;
  profileHollow?: number;
  [key: string]: unknown;
}

export interface UpdatePrimParamsResult {
  updated: boolean;
  objectLocalIds: number[];
  shapeParams: any;
}

export interface DeleteObjectParams {
  localId?: number;
  objectLocalId?: number;
  objectLocalIds?: number[];
  localIds?: number[];
  destination?: number;
  destinationId?: string;
  groupId?: string;
  [key: string]: unknown;
}

export interface DeleteObjectResult {
  deleted: boolean;
  objectLocalIds: number[];
}

export interface CreateLandmarkParams {
  name?: string;
  description?: string;
  folderId?: string;
  position?: [number, number, number];
  regionId?: string;
  regionName?: string;
  parcelName?: string;
  parcelLocalId?: number;
  timeout?: number;
  [key: string]: unknown;
}

export interface CreateLandmarkResult {
  success: boolean;
  transport: 'capability' | 'udp';
  capability?: string;
  endpoint?: string;
  itemId: string;
  assetId?: string;
  folderId: string;
  item?: Record<string, any>;
}

/** The desktop app's preload API, when running inside it. */
const desktop = () => (typeof window !== 'undefined' ? window.linkpointDesktop : undefined);

/**
 * The single transport between the interface and the viewer session in core/. Inside the desktop
 * app calls go over IPC; in a browser (or the mobile shell) they go to the web server over HTTP and
 * server-sent events. Callers never see the difference: they `call(method, params)` and listen for
 * events, and the same methods run on the same `ViewerSession` either way.
 */
export class SLBridge extends Utils.EventEmitter {
  public sessionId: string | null = null;
  public connected: boolean = false;
  private eventSource: EventSource | null = null;
  private removeNativeListener: (() => void) | null = null;
  private pendingReads = new Map<string, Promise<any>>();
  private emittingAlt = false;

  override emit(event: string, ...args: any[]) {
    super.emit(event, ...args);
    if (!this.emittingAlt) {
      let alt: string | null = null;
      if (event.includes('-')) {
        alt = event.replace(/-/g, '_');
      } else if (event.includes('_')) {
        alt = event.replace(/_/g, '-');
      }
      if (alt && alt !== event) {
        this.emittingAlt = true;
        try {
          super.emit(alt, ...args);
        } finally {
          this.emittingAlt = false;
        }
      }
    }
  }

  private async failure(response: Response, fallback: string) {
    const err = await response.json().catch(() => ({ error: fallback }));
    return (
      failureFromResponseBody(err) ||
      new Error(err.error || err.message || `${fallback} (HTTP ${response.status})`)
    );
  }

  private begin(data: any) {
    this.sessionId = String(data.sessionId ?? data.session_id ?? '');
    this.connected = true;
    if (desktop()) {
      this.removeNativeListener?.();
      this.removeNativeListener = desktop()!.onViewerEvent(({ type, data: payload }) =>
        this.emit(type, payload),
      );
    } else {
      this.startEventStream(this.sessionId);
    }
    return data;
  }

  async connect(params: SLBridgeConnectParams) {
    this.disconnect();
    const deviceHashes = XMLRPCClient.getDeviceLoginHashes();
    const connectParams: SLBridgeConnectParams = {
      ...params,
      mac: params.mac || deviceHashes.mac,
      id0: params.id0 || deviceHashes.id0,
    };
    const native = desktop();
    if (native) {
      // Grid endpoints must be vetted by the main process before it will talk to them.
      await native.allowLoginEndpoint(connectParams.loginUrl);
      // Subscribe first: the session streams scene data while the login is still completing.
      this.removeNativeListener = native.onViewerEvent(({ type, data }) => this.emit(type, data));
      try {
        return this.begin(await native.connectViewer(connectParams));
      } catch (error) {
        this.removeNativeListener?.();
        this.removeNativeListener = null;
        throw error;
      }
    }

    const response = await fetch('/api/sl/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(connectParams),
    });
    if (!response.ok) throw await this.failure(response, 'Second Life connection failed');
    return this.begin(await response.json());
  }

  /** Server-held credentials; only the web server can have them. */
  async checkAutoLoginStatus(): Promise<{ available: boolean; username: string; grid: string }> {
    if (desktop()) return { available: false, username: '', grid: 'agni' };
    try {
      const response = await fetch('/api/sl/auto-login-status');
      if (!response.ok) return { available: false, username: '', grid: 'agni' };
      return await response.json();
    } catch {
      return { available: false, username: '', grid: 'agni' };
    }
  }

  async autoLogin(start?: string) {
    this.disconnect();
    const { mac, id0 } = XMLRPCClient.getDeviceLoginHashes();
    const response = await fetch('/api/sl/auto-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start, mac, id0 }),
    });
    if (!response.ok) throw await this.failure(response, 'Auto-login failed');
    return this.begin(await response.json());
  }

  private startEventStream(sessionId: string) {
    this.eventSource?.close();
    const es = new EventSource(`/api/sl/events?sessionId=${encodeURIComponent(sessionId)}`);
    this.eventSource = es;
    es.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.type) this.emit(payload.type, payload.data);
      } catch (err) {
        console.warn('[SL Bridge] Error parsing event:', err);
      }
    };
    es.onerror = () => {
      console.warn('[SL Bridge] EventSource disconnected');
    };
  }

  private policyInterceptor:
    ((method: string, params?: Record<string, unknown>) => string | null | undefined) | null = null;

  /**
   * Install or clear a synchronous outbound RPC policy interceptor (e.g. RLVa).
   * Cleared to null when disabled so normal RPC calls incur zero overhead.
   */
  setPolicyInterceptor(
    interceptor:
      ((method: string, params?: Record<string, unknown>) => string | null | undefined) | null,
  ) {
    this.policyInterceptor = interceptor;
  }

  /** Run one viewer-session method (see core/viewer-api.cjs) and return its result, or throw its message. */
  async call<T = any>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.policyInterceptor) {
      const blockedReason = this.policyInterceptor(method, params);
      if (blockedReason) throw new Error(blockedReason);
    }
    if (!this.connected) throw new Error('Not connected to Second Life');
    const native = desktop();
    if (native) return native.call(method, params) as Promise<T>;
    if (!this.sessionId) throw new Error('Not connected to Second Life');
    const request = async () => {
      const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId, method, params }),
      };
      // Never replay chat, payments, movement, or other mutations. Read calls can be throttled,
      // coalesced and retried without applying an action twice.
      const response = READ_ONLY_CALLS.has(method)
        ? await rateLimitedFetch('/api/sl/call', options)
        : await fetch('/api/sl/call', options);
      const data = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(data.error || data.message || `Request failed (HTTP ${response.status})`);
      return data as T;
    };
    if (!READ_ONLY_CALLS.has(method)) return request();
    const key = JSON.stringify([this.sessionId, method, params || null]);
    const existing = this.pendingReads.get(key);
    if (existing) return existing as Promise<T>;
    const pending = request().finally(() => this.pendingReads.delete(key));
    this.pendingReads.set(key, pending);
    return pending;
  }

  teleport(params: { destination?: string; region?: string; x?: number; y?: number; z?: number }) {
    return this.call<{
      requested: { region: string; x: number; y: number; z: number };
      message: string;
    }>('teleport', params);
  }
  teleportHome(params?: { timeout?: number }) {
    return this.call<{
      requested: string;
      arrived?: boolean;
      cancelled?: boolean;
      type?: 'finish' | 'local';
      regionName?: string;
      position?: [number, number, number] | null;
    }>('teleportHome', params);
  }
  teleportLandmark(params: { assetId: string; name?: string; timeout?: number }) {
    return this.call<{
      requested: string;
      assetId: string;
      arrived?: boolean;
      cancelled?: boolean;
      type?: 'finish' | 'local';
      regionName?: string;
      position?: [number, number, number] | null;
    }>('teleportLandmark', params);
  }
  cancelTeleport() {
    return this.call<{ cancelled: boolean; sent?: boolean }>('cancelTeleport');
  }
  resolveDirectoryTarget(params: {
    type: 'places' | 'events' | 'classifieds' | 'place' | 'event' | 'classified';
    id?: string | number;
    parcelId?: string;
    eventId?: number;
    classifiedId?: string;
    timeout?: number;
  }) {
    return this.call<{
      type: 'places' | 'events' | 'classifieds';
      region: string;
      x: number;
      y: number;
      z: number;
      name?: string;
      parcelId?: string;
      eventId?: number;
      classifiedId?: string;
      globalX?: number;
      globalY?: number;
      globalZ?: number;
    }>('resolveDirectoryTarget', params);
  }
  wearItem(params: { itemId: string }) {
    return this.call<{ worn: string; baked: boolean; reason?: string }>('wearItem', params);
  }
  removeWorn(params: { linkId: string }) {
    return this.call<{ removed: string; baked: boolean; reason?: string }>('removeWorn', params);
  }
  wearOutfit(params: { folderId: string }) {
    return this.call<{ worn: number; baked: boolean; reason?: string }>('wearOutfit', params);
  }
  saveOutfitAs(params: { name: string; itemIds?: string[] }) {
    return this.call<{
      folderId: string;
      itemCount: number;
      failedCount?: number;
      failedItemIds?: string[];
    }>('saveOutfitAs', params);
  }
  detachAttachment(params: { id: string }) {
    return this.call<{ detached: string }>('detachAttachment', params);
  }
  offerTeleport(params: { id: string; message?: string }) {
    return this.call<{ offered: string }>('offerTeleport', params);
  }
  fetchShape() {
    return this.call<{ itemId: string; name: string; values: Record<string, number> }>('getShape');
  }
  fetchCapabilities() {
    return this.call<{
      seedCapability: string | null;
      capabilities: Record<string, string>;
      regionName?: string | null;
    }>('getCapabilities');
  }
  saveShape(params: { values: Record<string, number>; name?: string }) {
    return this.call<{ saved: string; baked: boolean; reason?: string }>('saveShape', params);
  }
  setAppearance(params: {
    visualParams?: Record<string | number, number>;
    bakedTextures?: Record<string, string>;
  }) {
    return this.call<{
      dispatched: boolean;
      agentSetAppearanceSent: boolean;
      baked?: boolean;
      reason?: string;
    }>('setAppearance', params);
  }
  joinGroup(params: { groupId: string }) {
    return this.call<{ joined: boolean }>('joinGroup', params);
  }
  leaveGroup(params: { groupId: string }) {
    return this.call<{ success: boolean; left?: boolean; groupId: string }>('leaveGroup', params);
  }
  activateGroup(params: { groupId: string; roleId?: string }) {
    return this.call<{ success: boolean; groupId: string; roleId?: string }>(
      'activateGroup',
      params,
    );
  }
  inviteGroupMember(params: {
    groupId: string;
    avatarId?: string;
    inviteeId?: string;
    roleId?: string;
  }) {
    return this.call<{
      success: boolean;
      groupId: string;
      avatarId: string;
      roleId?: string;
    }>('inviteGroupMember', params);
  }
  ejectGroupMember(params: { groupId: string; memberId?: string; ejecteeId?: string }) {
    return this.call<{ success: boolean; groupId: string; memberId: string }>(
      'ejectGroupMember',
      params,
    );
  }
  modifyGroupRole(params: {
    groupId: string;
    roleId?: string;
    memberId?: string;
    change?: number | string;
    changes?: Array<{ roleId: string; memberId: string; change: number | string }>;
  }) {
    return this.call<{
      success: boolean;
      groupId: string;
      changes: Array<{ roleId: string; memberId: string; change: number }>;
    }>('modifyGroupRole', params);
  }
  updateGroupRole(params: {
    groupId: string;
    roleId?: string;
    name?: string;
    title?: string;
    description?: string;
    powers?: string | number | bigint;
    updateType?: number | string;
  }) {
    return this.call<{
      success: boolean;
      groupId: string;
      roleId: string;
      name: string;
      title: string;
      description: string;
      powers: string;
      updateType: number;
      messageId: string;
    }>('updateGroupRole', {
      ...params,
      ...(typeof params.powers === 'bigint' ? { powers: params.powers.toString() } : {}),
    });
  }
  getCapabilities() {
    return this.call<Record<string, boolean>>('getCapabilities');
  }
  respondScriptDialog(params: { id: string; buttonIndex?: number; text?: string }) {
    return this.call<{ answered: boolean }>('respondScriptDialog', params);
  }
  answerScriptQuestion(params: { id: string; grant?: boolean; questions?: number }) {
    return this.call<{
      answered: boolean;
      granted: boolean;
      questions: number;
      taskId: string;
      itemId: string;
    }>('answerScriptQuestion', params);
  }
  revokePermissions(params: { objectId: string; permissions?: number }) {
    return this.call<{ revoked: boolean; objectId: string; permissions: number }>(
      'revokePermissions',
      params,
    );
  }
  forceReleaseScriptControls() {
    return this.call<{ released: boolean }>('forceReleaseScriptControls', {});
  }
  confirmLoadURL(params: { id: string }) {
    return this.call<{ allowed: boolean; url: string }>('confirmLoadURL', params);
  }
  acceptScriptTeleport(params: { id: string }) {
    return this.call<{
      accepted: boolean;
      simName: string;
      simPosition: [number, number, number] | null;
    }>('acceptScriptTeleport', params);
  }
  acceptLure(params: { id: string }) {
    return this.call<{ accepted: boolean; message: string }>('acceptLure', params);
  }
  declineLure(params: { id: string; agentId?: string; sessionId?: string; packet?: any }) {
    return this.call<{ declined: boolean; packet?: any }>('declineLure', params).catch(
      () => this.dismissInteraction(params) as any,
    );
  }
  grantUserRights(params: {
    agentId?: string;
    sessionId?: string;
    targetId: string;
    rightsMask?: number;
    packet?: any;
  }) {
    return this.call<{
      success: boolean;
      targetId: string;
      rightsMask: number;
      packet?: any;
    }>('grantUserRights', params);
  }
  terminateFriendship(params: {
    targetId: string;
    otherId?: string;
    agentId?: string;
    sessionId?: string;
    packet?: unknown;
  }) {
    return this.call<{
      success: boolean;
      terminated: boolean;
      targetId: string;
      otherId?: string;
      agentId?: string;
      sessionId?: string;
      messageId?: string;
      packet?: unknown;
    }>('terminateFriendship', params);
  }
  acceptInventoryOffer(params: { id: string }) {
    return this.call<{ accepted: boolean }>('acceptInventoryOffer', params);
  }
  declineInventoryOffer(params: { id: string }) {
    return this.call<{ declined: boolean }>('declineInventoryOffer', params).catch(
      () => this.dismissInteraction(params) as any,
    );
  }
  acceptGroupInvite(params: { id: string }) {
    return this.call<{ accepted: boolean }>('acceptGroupInvite', params);
  }
  declineGroupInvite(params: { id: string }) {
    return this.call<{ declined: boolean }>('declineGroupInvite', params).catch(
      () => this.dismissInteraction(params) as any,
    );
  }
  acceptGroupNoticeAttachment(params: {
    id?: string;
    noticeId?: string;
    groupId?: string;
    attachmentItemId?: string;
    attachmentOwnerId?: string;
    folderId?: string;
  }) {
    return this.call<{
      accepted: boolean;
      groupId?: string | null;
      attachmentItemId?: string | null;
      assetId?: string | null;
    }>('acceptGroupNoticeAttachment', params);
  }
  dismissInteraction(params: { id: string }) {
    return this.call<{ dismissed: boolean }>('dismissInteraction', params);
  }
  touchObject(params: {
    id?: string;
    localId?: number;
    face?: number;
    uv?: number[];
    st?: number[];
    position?: number[];
  }) {
    return this.call<{ touched: string | number }>('touchObject', params);
  }
  addObject(params: AddObjectParams) {
    return this.call<AddObjectResult>('addObject', params);
  }
  linkObjects(params: LinkObjectsParams) {
    return this.call<LinkObjectsResult>('linkObjects', params);
  }
  delinkObjects(params: DelinkObjectsParams) {
    return this.call<DelinkObjectsResult>('delinkObjects', params);
  }
  updatePrimParams(params: UpdatePrimParamsInput) {
    return this.call<UpdatePrimParamsResult>('updatePrimParams', params);
  }
  deleteObject(params: DeleteObjectParams) {
    return this.call<DeleteObjectResult>('deleteObject', params);
  }
  sit(params: { id?: string } = {}) {
    return this.call<{ sitting: string }>('sit', params);
  }
  stand() {
    return this.call<{ standing: boolean }>('stand');
  }
  setMovement(params: {
    forward?: number;
    right?: number;
    up?: number;
    turn?: number;
    run?: boolean;
    controlFlags?: number;
  }) {
    return this.call<{ moving: boolean; flags?: number }>('setMovement', params);
  }
  getBalance() {
    return this.call<{
      balance: number;
      currencySymbol?: string;
      currency_symbol?: string;
      isZeroCurrency?: boolean;
      is_zero_currency?: boolean;
    }>('getBalance');
  }
  private objectPayManager: any = null;

  bindObjectPayManager(manager: any) {
    this.objectPayManager = manager;
  }

  requestPayPrice(params: { objectId: string; timeout?: number }) {
    return this.call<{
      objectId: string;
      defaultPrice: number;
      buttons: number[];
      hideCustom: boolean;
      timestamp: number;
    }>('requestPayPrice', params);
  }
  async getObjectPayQuote(
    objectId: string,
    options?: { forceRefresh?: boolean; timeout?: number },
  ) {
    if (this.objectPayManager && typeof this.objectPayManager.getQuote === 'function') {
      return this.objectPayManager.getQuote(objectId, options);
    }
    return this.requestPayPrice({ objectId, timeout: options?.timeout });
  }
  invalidateObjectPayQuote(objectId?: string) {
    if (this.objectPayManager && typeof this.objectPayManager.invalidateQuote === 'function') {
      this.objectPayManager.invalidateQuote(objectId);
    }
  }
  payObject(params: {
    targetId?: string;
    id?: string;
    objectId?: string;
    amount: number;
    description?: string;
    targetName?: string;
    currencySymbol?: string;
    isZeroCurrency?: boolean;
  }) {
    return this.call<{
      paid: boolean;
      targetId: string;
      amount: number;
      description: string;
      transaction?: any;
    }>('payObject', params);
  }
  payAvatar(params: {
    targetId?: string;
    id?: string;
    avatarId?: string;
    amount: number;
    description?: string;
    targetName?: string;
    currencySymbol?: string;
    isZeroCurrency?: boolean;
  }) {
    return this.call<{
      paid: boolean;
      targetId: string;
      amount: number;
      description: string;
      transaction?: any;
    }>('payAvatar', params);
  }
  getTransactionHistory(params?: { since?: number; limit?: number; offset?: number }) {
    return this.call<{
      balance?: number;
      currencySymbol?: string;
      currency_symbol?: string;
      isZeroCurrency?: boolean;
      is_zero_currency?: boolean;
      transactions: any[];
      hasMore?: boolean;
    }>('getTransactionHistory', params);
  }

  commitObjectTransaction(params: {
    objects?: any[];
    links?: any[];
    delinks?: any[];
    wholeLinkset?: boolean;
    agentId?: string;
    sessionId?: string;
  }) {
    return this.call<{
      committed: boolean;
      chunks: number;
      objectsUpdated: number;
      linksUpdated: number;
      error?: string;
    }>('commitObjectTransaction', params);
  }

  /**
   * Stream high-frequency throttled object transform delta updates to simulator.
   */
  async streamObjectDelta(params: {
    id: string;
    type?: 'ObjectPosition' | 'ObjectRotation' | 'ObjectScale' | string;
    position?: number[];
    rotation?: number[];
    scale?: number[];
    [key: string]: any;
  }) {
    return this.call('streamObjectDelta', params);
  }

  /**
   * Commit final unthrottled object transform to guarantee grid synchronization on release.
   */
  async commitObjectTransform(params: {
    id: string;
    position?: number[];
    rotation?: number[];
    scale?: number[];
    [key: string]: any;
  }) {
    return this.call('commitObjectTransform', params);
  }

  async sendChat(message: string, channel = 0, type = 1) {
    await this.call('sendChat', { message, channel, type });
  }
  async sendInstantMessage(recipientId: string, message: string) {
    await this.call('sendInstantMessage', { recipientId, message });
  }
  async sendIMTypingState(recipientId: string, isTyping: boolean) {
    await this.call('sendIMTypingState', { recipientId, isTyping });
  }
  async sendGroupMessage(groupId: string, message: string) {
    await this.call('sendGroupMessage', { groupId, message });
  }
  async sendFriendRequest(recipientId: string, message?: string) {
    await this.call('sendFriendRequest', { recipientId, message });
  }
  async buyParcelPass(localId: number) {
    return this.call('buyParcelPass', { localId });
  }
  async updateParcelProperties(data: any): Promise<ParcelUpdateResult> {
    return this.call('updateParcelProperties', data);
  }
  async buyParcel(data: { localId: number; price: number; area: number; forGroup?: boolean }) {
    return this.call('buyParcel', data);
  }
  async subdivideParcel(data: { localId: number; boundaryVertices: [number, number][] }) {
    return this.call('subdivideParcel', data);
  }
  async reclaimParcel(localId: number) {
    return this.call('reclaimParcel', { localId });
  }

  /** A resident's public profile picture as base64, or null when they have none. */
  async fetchProfilePhoto(
    name: string,
    full = false,
  ): Promise<{ photoBytes: string | null; contentType?: string }> {
    if (!this.connected) throw new Error('Not connected to Second Life');
    const native = desktop();
    if (native) return native.fetchProfilePhoto({ name, full });
    const query = `sessionId=${encodeURIComponent(this.sessionId || '')}&name=${encodeURIComponent(name)}${full ? '&size=full' : ''}`;
    const response = await rateLimitedFetch(`/api/sl/avatar/photo?${query}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (HTTP ${response.status})`);
    return data;
  }

  async fetchFriends() {
    return this.connected ? this.call<any[]>('getFriends') : [];
  }
  async fetchGroupDetails(groupId: string, section: string = 'profile') {
    if (!this.connected) throw new Error('Connect to a grid to load group details');
    return this.call<any>('getGroupDetails', { groupId, section });
  }
  async fetchGroupNotices(groupId: string) {
    if (!this.connected) throw new Error('Connect to a grid to load group notices');
    return this.call<any[]>('getGroupNotices', { groupId });
  }
  async fetchGroupNoticeDetail(noticeId: string, groupId?: string) {
    if (!this.connected) throw new Error('Connect to a grid to load notice details');
    return this.call<any>('getGroupNoticeDetail', { noticeId, groupId });
  }
  async sendGroupNotice(params: {
    groupId: string;
    subject: string;
    message: string;
    attachment?: any;
  }) {
    if (!this.connected) throw new Error('Connect to a grid to send group notices');
    return this.call<any>('sendGroupNotice', params);
  }

  async fetchOutfit() {
    return this.connected
      ? this.call<{ items: any[]; outfits: any[] }>('getOutfit')
      : { items: [], outfits: [] };
  }
  async fetchGroups() {
    return this.connected ? this.call<any[]>('getGroups') : [];
  }
  async fetchInventory(folderId?: string) {
    return this.connected
      ? this.call('getInventory', folderId ? { folderId } : {})
      : { folders: [], items: [] };
  }
  async createInventoryFolder(params: {
    parentId?: string;
    name: string;
    folderType?: number;
    folderId?: string;
  }) {
    if (!this.connected) throw new Error('Not connected to simulator');
    return this.call<{
      success: boolean;
      folderId: string;
      parentId: string;
      name: string;
      folderType?: number;
      folder?: any;
    }>('createInventoryFolder', params);
  }
  async purgeInventoryTrash(folderId?: string) {
    if (!this.connected) return { success: false };
    return this.call<{ success: boolean; folderId?: string; transport?: string }>(
      'purgeInventoryTrash',
      folderId ? { folderId } : {},
    );
  }
  async moveInventoryItem(itemId: string, targetFolderId: string, newName?: string) {
    if (!this.connected) throw new Error('Not connected to simulator');
    return this.call<{
      success: boolean;
      itemId: string;
      targetFolderId: string;
      transport?: string;
    }>('moveInventoryItem', {
      itemId,
      targetFolderId,
      ...(newName ? { newName } : {}),
    });
  }
  async moveInventoryFolder(folderId: string, targetFolderId: string) {
    if (!this.connected) throw new Error('Not connected to simulator');
    return this.call<{
      success: boolean;
      folderId: string;
      targetFolderId: string;
      transport?: string;
    }>('moveInventoryFolder', {
      folderId,
      targetFolderId,
    });
  }
  async selectObject(localId: number) {
    if (!this.connected) return { success: false };
    return this.call<{ success: boolean; localIds: number[] }>('selectObject', { localId });
  }
  async deselectObject(localId: number) {
    if (!this.connected) return { success: false };
    return this.call<{ success: boolean; localIds: number[] }>('deselectObject', { localId });
  }
  async removeInventoryItem(itemId: string) {
    if (!this.connected) return { success: false };
    return this.call<{ success: boolean; itemId: string }>('removeInventoryItem', { itemId });
  }
  async removeInventoryFolder(folderId: string) {
    if (!this.connected) return { success: false };
    return this.call<{ success: boolean; folderId: string }>('removeInventoryFolder', {
      folderId,
    });
  }
  async updateInventoryItems(
    updates: Array<{
      itemId: string;
      parentId?: string;
      name?: string;
      description?: string;
      assetId?: string;
      assetType?: number;
      inventoryType?: number;
      creatorId?: string;
      ownerId?: string;
      groupId?: string;
      groupOwned?: boolean;
      creationDate?: number;
      flags?: number;
      saleType?: number;
      salePrice?: number;
      permissions: {
        baseMask: number;
        ownerMask: number;
        groupMask: number;
        everyoneMask: number;
        nextOwnerMask: number;
        groupOwned?: boolean;
      };
    }>,
    timeout?: number,
  ) {
    if (!this.connected) {
      throw new Error('Not connected to Second Life');
    }
    return this.call<{
      success: boolean;
      transport: 'capability' | 'udp';
      chunkCount: number;
      updatedCount: number;
      items: Array<Record<string, unknown>>;
    }>('updateInventoryItems', timeout ? { updates, timeout } : { updates });
  }
  async resolveAvatarNames(ids: string[], timeout?: number) {
    if (!this.connected || !Array.isArray(ids) || ids.length === 0) {
      return { names: {} as Record<string, string> };
    }
    try {
      return await this.call<{ names: Record<string, string> }>(
        'resolveAvatarNames',
        timeout ? { ids, timeout } : { ids },
      );
    } catch {
      return { names: {} as Record<string, string> };
    }
  }
  async fetchScene() {
    if (!this.connected) return [];
    try {
      return await this.call<any[]>('getSceneObjects');
    } catch {
      return [];
    }
  }
  async fetchSceneSnapshot(
    options: { retryFailed?: boolean } = {},
  ): Promise<{ objects: any[]; assets: any[] }> {
    if (!this.connected) return { objects: [], assets: [] };
    try {
      const snapshot = await this.call<{ objects: any[]; assets: any[] }>(
        'getSceneSnapshot',
        options.retryFailed ? { retryFailed: true } : undefined,
      );
      return snapshot || { objects: [], assets: [] };
    } catch {
      return { objects: await this.fetchScene(), assets: [] };
    }
  }
  async fetchDiagnostics() {
    if (!this.connected) return null;
    try {
      return await this.call('getDiagnostics');
    } catch {
      return null;
    }
  }
  /** Directory search capabilities across grid categories ('people', 'events', 'classifieds', 'groups', 'places'). */
  async searchDir(params: {
    category: string;
    query: string;
    start?: number;
    categoryFilter?: number;
    timeFilter?: string;
  }): Promise<{
    results: Array<{
      id: string;
      name?: string;
      displayName?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      group?: string;
      online?: boolean;
      members?: number;
      description?: string;
      dwell?: number;
      forSale?: boolean;
      type: string;
      simName?: string;
      eventId?: number;
      ownerId?: string;
      date?: string;
      unixTime?: number;
      eventFlags?: number;
      classifiedId?: string;
      price?: number;
      creationDate?: number;
      expirationDate?: number;
      classifiedFlags?: number;
    }>;
    hasMore?: boolean;
  }> {
    if (!this.connected) {
      throw new Error('Not connected to Second Life');
    }
    return this.call('searchDir', params);
  }

  fetchAnimation(id: string): Promise<{ id: string; data: string }> {
    return this.call('fetchAnimation', { id });
  }
  sendAgentAnimations(
    animations: Array<{ id: string; start: boolean }>,
  ): Promise<{ sent: boolean; count: number }> {
    return this.call('sendAgentAnimations', { animations });
  }
  fetchSound(id: string): Promise<{ requested: boolean }> {
    return this.call('fetchSound', { id });
  }
  fetchNotecard(
    id: string,
    itemId?: string,
  ): Promise<{ id: string; itemId?: string; data: string; base64?: string; size: number }> {
    return this.call('fetchNotecard', { id, itemId });
  }
  saveNotecard(params: {
    itemId: string;
    data?: string;
    text?: string;
  }): Promise<{ success: boolean; itemId: string; newAssetId?: string }> {
    return this.call('saveNotecard', params);
  }
  fetchLslSyntax(): Promise<{ available: boolean; regionName?: string | null; syntax: any }> {
    return this.call('fetchLslSyntax', {});
  }
  fetchScript(
    id: string,
    itemId?: string,
    taskId?: string,
  ): Promise<{
    id: string;
    itemId?: string;
    taskId?: string;
    source: string;
    data: string;
    size: number;
  }> {
    return this.call('fetchScript', { id, itemId, taskId });
  }
  saveScript(params: {
    itemId: string;
    taskId?: string;
    source: string;
    target?: 'mono' | 'lsl2' | 'luau';
    isRunning?: boolean;
  }): Promise<{
    success: boolean;
    compiled: boolean;
    errors: string[];
    itemId: string;
    taskId?: string;
    newAssetId?: string | null;
    target: 'mono' | 'lsl2' | 'luau';
    capability?: string;
  }> {
    return this.call('saveScript', params);
  }
  getScriptRunning(params: {
    objectId: string;
    itemId: string;
  }): Promise<{ objectId: string; itemId: string; running: boolean | null }> {
    return this.call('getScriptRunning', params);
  }
  setScriptRunning(params: {
    objectId: string;
    itemId: string;
    running: boolean;
  }): Promise<{ objectId: string; itemId: string; running: boolean }> {
    return this.call('setScriptRunning', params);
  }
  resetScript(params: {
    objectId: string;
    itemId: string;
  }): Promise<{ reset: boolean; objectId: string; itemId: string }> {
    return this.call('resetScript', params);
  }
  createLandmark(params: CreateLandmarkParams): Promise<CreateLandmarkResult> {
    return this.call<CreateLandmarkResult>('createLandmark', params);
  }
  fetchGesture(
    id: string,
    itemId?: string,
  ): Promise<{ id: string; itemId?: string; data: string; size: number }> {
    return this.call('fetchGesture', { id, itemId });
  }
  activateGestures(params: {
    gestures?: Array<{ itemId: string; assetId?: string; gestureFlags?: number }>;
    itemId?: string;
    assetId?: string;
    flags?: number;
    gestureFlags?: number;
  }): Promise<{
    activated: boolean;
    count: number;
    gestures: Array<{ itemId: string; assetId: string; gestureFlags: number }>;
  }> {
    return this.call('activateGestures', params as Record<string, unknown>);
  }
  activateGesture(params: {
    itemId: string;
    assetId?: string;
    flags?: number;
    gestureFlags?: number;
  }) {
    return this.call<{
      activated: boolean;
      count: number;
      gestures: Array<{ itemId: string; assetId: string; gestureFlags: number }>;
    }>('activateGesture', params as Record<string, unknown>);
  }
  deactivateGestures(params: {
    gestures?: Array<{ itemId: string; gestureFlags?: number }>;
    itemIds?: string[];
    itemId?: string;
    flags?: number;
    gestureFlags?: number;
  }): Promise<{
    deactivated: boolean;
    count: number;
    gestures: Array<{ itemId: string; gestureFlags: number }>;
  }> {
    return this.call('deactivateGestures', params as Record<string, unknown>);
  }
  deactivateGesture(params: { itemId: string; flags?: number; gestureFlags?: number }) {
    return this.call<{
      deactivated: boolean;
      count: number;
      gestures: Array<{ itemId: string; gestureFlags: number }>;
    }>('deactivateGesture', params as Record<string, unknown>);
  }
  setAgentAnimation(params: {
    animations?: Array<{ animId: string; start?: boolean; stop?: boolean }>;
    animId?: string;
    start?: boolean;
    stop?: boolean;
  }): Promise<{ sent: boolean; animations: Array<{ animId: string; start: boolean }> }> {
    return this.call('setAgentAnimation', params as Record<string, unknown>);
  }
  triggerGestureSound(params: {
    soundId: string;
    gain?: number;
    position?: number[];
  }): Promise<{ triggered: boolean; soundId: string; gain: number }> {
    return this.call('triggerGestureSound', params as Record<string, unknown>);
  }
  /** `body` is built by `provisionBody` / `signalingBody` in voice-protocol.ts. */
  /** `regionHandle` provisions on a neighbouring region (cross-region voice) instead of the current one. */
  voiceProvision(body: Record<string, unknown>, regionHandle?: string) {
    return this.call<any>('voiceProvision', regionHandle ? { body, regionHandle } : { body });
  }
  voiceSignal(body: Record<string, unknown>) {
    return this.call('voiceSignal', { body });
  }
  voiceLogout(viewerSession: string) {
    return this.call('voiceLogout', { viewerSession });
  }
  requestMuteList() {
    return this.call<{ requested: boolean }>('requestMuteList');
  }
  updateMuteEntry(entry: { id: string; name: string; type: number; flags: number }) {
    return this.call<{ sent: boolean }>('updateMuteEntry', entry);
  }
  removeMuteEntry(entry: { id: string; name: string; type: number }) {
    return this.call<{ sent: boolean }>('removeMuteEntry', entry);
  }

  disconnect() {
    this.eventSource?.close();
    this.eventSource = null;
    this.removeNativeListener?.();
    this.removeNativeListener = null;

    const wasConnected = this.connected;
    const sid = this.sessionId;
    this.sessionId = null;
    this.connected = false;
    this.pendingReads.clear();
    if (wasConnected) {
      const native = desktop();
      if (native) void native.disconnectViewer().catch(() => {});
      else if (sid) {
        fetch('/api/sl/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: sid }),
        }).catch(() => {});
      }
    }
    this.emit('disconnected', { message: 'Disconnected' });
  }
}

export const slBridge = new SLBridge();
