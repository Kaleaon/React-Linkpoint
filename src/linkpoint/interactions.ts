/**
 * Requests the simulator wants the user to answer: script dialogs (llDialog,
 * llTextBox) and teleport lures. The backend keeps the original events and
 * sends a plain description with an opaque id; answers go back by that id.
 *
 * Nothing here is invented: an entry exists only because the grid sent it, and
 * it leaves the list only when answered, dismissed, or the session ends.
 */

import { Utils } from './utils';
import type { SLConnectionFull } from './sl-connection-full';
import { InstantMessageDialog } from './sl-message-types';

export interface ScriptDialogRequest {
  kind: 'script-dialog';
  id: string;
  receivedAt: number;
  objectId: string | null;
  objectName: string;
  ownerName: string;
  message: string;
  channel: number;
  imageId: string | null;
  buttons: string[];
  /** True when a button was the `!!llTextBox!!` marker: the dialog asks for typed text. */
  textBox: boolean;
  textBoxIndex: number;
}

export interface LureRequest {
  kind: 'lure';
  id: string;
  receivedAt: number;
  fromId: string | null;
  fromName: string;
  message: string;
  regionId: string | null;
  position: [number, number, number] | null;
  gridX: number | null;
  gridY: number | null;
  sessionId?: string | null;
  status?: 'pending' | 'accepted' | 'declined';
}

export interface InventoryOfferRequest {
  kind: 'inventory-offer';
  id: string;
  receivedAt: number;
  fromId: string | null;
  fromName: string;
  requestId: string | null;
  message: string;
  type: number;
}

export interface GroupInviteRequest {
  kind: 'group-invite';
  id: string;
  receivedAt: number;
  fromId: string | null;
  fromName: string;
  message: string;
  inviteId: string | null;
}

export interface ScriptQuestionRequest {
  kind: 'script-question';
  id: string;
  receivedAt: number;
  taskId: string | null;
  itemId: string | null;
  objectName: string;
  ownerName: string;
  questions: number;
  experienceId: string | null;
}

export interface LoadURLRequest {
  kind: 'load-url';
  id: string;
  receivedAt: number;
  objectId: string | null;
  objectName: string;
  ownerId: string | null;
  ownerIsGroup: boolean;
  message: string;
  url: string;
  httpsAllowed: boolean;
}

export interface ScriptTeleportPromptRequest {
  kind: 'script-teleport';
  id: string;
  receivedAt: number;
  objectName: string;
  simName: string;
  simPosition: [number, number, number] | null;
  lookAt: [number, number, number] | null;
}

export interface ScriptControlState {
  taking: boolean;
  controls: number;
  passToAgent: boolean;
  updatedAt: number;
}

export interface GrantedScriptPermission {
  objectId: string;
  itemId: string | null;
  objectName: string;
  ownerName: string;
  permissions: number;
  grantedAt: number;
}

export type TeleportPhase =
  'initiating' | 'contacting' | 'preparing' | 'arriving' | 'completed' | 'failed' | 'cancelled';

export interface TeleportSession {
  active: boolean;
  destination: string;
  regionName?: string;
  landmarkAssetId?: string | null;
  phase: TeleportPhase;
  stepPercent: number;
  statusText: string;
  error?: string | null;
  startedAt: number;
  completedAt?: number;
}

export type Interaction =
  | ScriptDialogRequest
  | LureRequest
  | InventoryOfferRequest
  | GroupInviteRequest
  | ScriptQuestionRequest
  | LoadURLRequest
  | ScriptTeleportPromptRequest;

/** The button label a script uses (llTextBox) to ask for typed text instead of a choice. */
export const TEXT_BOX_MARKER = '!!llTextBox!!';

/** Pending requests kept in the UI; the oldest are dropped past this. */
export const MAX_INTERACTIONS = 25;

/** Duration to hold 100% crystal convergence before closing SystemDialog. */
export const TELEPORT_COMPLETION_HOLD_MS = 500;

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error || 'Request failed');

export class InteractionsManager extends Utils.EventEmitter {
  private list: Interaction[] = [];
  private busyIds = new Set<string>();
  private activeTeleport: TeleportSession | null = null;
  private lastCompletedTeleportSession: TeleportSession | null = null;
  private completionTimer: ReturnType<typeof setTimeout> | null = null;
  private capturedControlState: ScriptControlState | null = null;
  private grantsByObject = new Map<string, GrantedScriptPermission>();
  private muteChecker: ((id: string, name?: string) => boolean) | null = null;
  private initialized = false;

  constructor(private protocol: SLConnectionFull) {
    super();
  }

  /** Attach a MuteList predicate so muted objects/owners are filtered out before queueing. */
  setMuteChecker(checker: ((id: string, name?: string) => boolean) | null) {
    this.muteChecker = checker;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    this.protocol.on('script_dialog', (data: any) => this.add('script-dialog', data));
    this.protocol.on('script-dialog', (data: any) => this.add('script-dialog', data));
    this.protocol.on('script_question', (data: any) => this.add('script-question', data));
    this.protocol.on('script-question', (data: any) => this.add('script-question', data));
    this.protocol.on('load_url', (data: any) => this.add('load-url', data));
    this.protocol.on('load-url', (data: any) => this.add('load-url', data));
    this.protocol.on('script_teleport', (data: any) => this.add('script-teleport', data));
    this.protocol.on('script-teleport', (data: any) => this.add('script-teleport', data));
    this.protocol.on('script_control_change', (data: any) => this.handleControlChange(data));
    this.protocol.on('script-control-change', (data: any) => this.handleControlChange(data));
    this.protocol.on('lure', (data: any) => this.add('lure', data));
    this.protocol.on('inventory-offer', (data: any) => this.add('inventory-offer', data));
    this.protocol.on('inventory_offer', (data: any) => this.add('inventory-offer', data));
    this.protocol.on('group-invite', (data: any) => this.add('group-invite', data));
    this.protocol.on('group_invite', (data: any) => this.add('group-invite', data));
    this.protocol.on('disconnected', () => this.clear());
    this.protocol.on('connection_failed', () => this.clear());

    this.protocol.on('teleport_started', (data: any) =>
      this.startTeleportSession(
        data?.destination || 'Destination',
        data?.landmarkAssetId ?? null,
        data?.percent,
      ),
    );
    this.protocol.on('teleport_progress', (data: any) =>
      this.updateTeleportProgress(
        data?.phase,
        data?.percent ?? data?.stepPercent ?? 0,
        data?.statusText,
        data?.regionName,
      ),
    );
    this.protocol.on('teleport_completed', (data: any) =>
      this.completeTeleportSession(data?.regionName),
    );
    this.protocol.on('teleport_failed', (data: any) =>
      this.failTeleportSession(data?.message || data?.error || 'Teleport failed'),
    );
  }

  /** Current active teleport session moment, or null when idle. */
  get teleportSession(): TeleportSession | null {
    return this.activeTeleport;
  }

  /** Most recently completed teleport session metadata before activeTeleport was cleared. */
  get lastCompletedTeleport(): TeleportSession | null {
    return this.lastCompletedTeleportSession;
  }

  /** Pending requests, oldest first. */
  get items(): readonly Interaction[] {
    return this.list;
  }

  /** The request to show now: the oldest unanswered one. */
  get current(): Interaction | null {
    return this.list[0] || null;
  }

  /** Active script-captured controls reported by ScriptControlChange (Low 189), or null. */
  get capturedControls(): ScriptControlState | null {
    return this.capturedControlState;
  }

  /** Active runtime permission grants approved in this session. */
  get grantedPermissions(): GrantedScriptPermission[] {
    return Array.from(this.grantsByObject.values());
  }

  private handleControlChange(data: any) {
    if (!data) return;
    const controls = (Number(data.controls) || 0) >>> 0;
    const taking = Boolean(data.taking ?? controls !== 0);
    if (!taking || controls === 0) {
      this.capturedControlState = null;
    } else {
      this.capturedControlState = {
        taking: true,
        controls,
        passToAgent: Boolean(data.passToAgent),
        updatedAt: Number.isFinite(data.receivedAt) ? data.receivedAt : Date.now(),
      };
    }
    this.emit('script_controls_changed', this.capturedControlState);
    this.changed();
  }

  private isSourceMuted(kind: Interaction['kind'], data: any): boolean {
    if (!this.muteChecker) return false;
    if (kind === 'script-dialog') {
      const objectId = String(data?.objectId || '');
      const objectName = String(data?.objectName || '');
      const ownerName = String(data?.ownerName || '');
      return (
        this.muteChecker(objectId, objectName) ||
        (ownerName ? this.muteChecker('', ownerName) : false)
      );
    }
    if (kind === 'load-url') {
      const objectId = String(data?.objectId || '');
      const objectName = String(data?.objectName || '');
      const ownerId = String(data?.ownerId || '');
      return (
        this.muteChecker(objectId, objectName) || (ownerId ? this.muteChecker(ownerId, '') : false)
      );
    }
    if (kind === 'script-teleport') {
      const objectName = String(data?.objectName || '');
      return objectName ? this.muteChecker('', objectName) : false;
    }
    return false;
  }

  private clearCompletionTimer() {
    if (this.completionTimer !== null) {
      clearTimeout(this.completionTimer);
      this.completionTimer = null;
    }
  }

  private prefersReducedMotion(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    try {
      return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  }

  startTeleportSession(
    destination: string,
    landmarkAssetId: string | null = null,
    initialPercent?: number,
  ): TeleportSession {
    const wasActive = this.activeTeleport !== null;
    this.clearCompletionTimer();
    const stepPercent = Number.isFinite(Number(initialPercent))
      ? Math.min(100, Math.max(0, Number(initialPercent)))
      : 10;
    this.activeTeleport = {
      active: true,
      destination,
      ...(landmarkAssetId ? { landmarkAssetId } : {}),
      phase: 'initiating',
      stepPercent,
      statusText: `Resolving ${destination}...`,
      error: null,
      startedAt: Date.now(),
    };
    if (wasActive) {
      const payload = {
        phase: this.activeTeleport.phase,
        stepPercent: this.activeTeleport.stepPercent,
        statusText: this.activeTeleport.statusText,
        regionName: this.activeTeleport.regionName,
        destination: this.activeTeleport.destination,
      };
      this.emit('teleport_tick', payload);
      this.emit('teleport_progress_tick', payload);
    }
    this.changed();
    return this.activeTeleport;
  }

  updateTeleportProgress(
    phase: TeleportPhase,
    stepPercent: number,
    statusText: string,
    regionName?: string,
  ) {
    this.clearCompletionTimer();
    const percent = Math.min(100, Math.max(0, stepPercent ?? 0));
    const isPhaseChange = !this.activeTeleport || this.activeTeleport.phase !== phase;

    if (!this.activeTeleport) {
      this.activeTeleport = {
        active: true,
        destination: regionName || 'Destination',
        phase,
        stepPercent: percent,
        statusText: statusText || '',
        regionName,
        startedAt: Date.now(),
      };
    } else {
      this.activeTeleport = {
        ...this.activeTeleport,
        phase,
        stepPercent: percent,
        statusText: statusText || this.activeTeleport.statusText,
        regionName: regionName || this.activeTeleport.regionName,
      };
    }

    const payload = {
      phase: this.activeTeleport.phase,
      stepPercent: percent,
      statusText: this.activeTeleport.statusText,
      regionName: this.activeTeleport.regionName,
      destination: this.activeTeleport.destination,
    };

    this.emit('teleport_tick', payload);
    this.emit('teleport_progress_tick', payload);

    if (isPhaseChange) {
      this.changed();
    }
  }

  failTeleportSession(error: string) {
    this.clearCompletionTimer();
    if (!this.activeTeleport) {
      this.activeTeleport = {
        active: true,
        destination: 'Destination',
        phase: 'failed',
        stepPercent: 0,
        statusText: error,
        error,
        startedAt: Date.now(),
      };
    } else {
      this.activeTeleport = {
        ...this.activeTeleport,
        phase: 'failed',
        error,
        statusText: error,
      };
    }
    this.changed();
  }

  completeTeleportSession(regionName?: string) {
    if (!this.activeTeleport) return;
    this.clearCompletionTimer();
    const completed: TeleportSession = {
      ...this.activeTeleport,
      phase: 'completed',
      stepPercent: 100,
      statusText: 'Arrived at destination',
      regionName: regionName || this.activeTeleport.regionName,
      completedAt: Date.now(),
    };
    this.activeTeleport = completed;
    this.lastCompletedTeleportSession = { ...completed };
    const payload = {
      phase: this.activeTeleport.phase,
      stepPercent: 100,
      statusText: this.activeTeleport.statusText,
      regionName: this.activeTeleport.regionName,
      destination: this.activeTeleport.destination,
    };
    this.emit('teleport_tick', payload);
    this.emit('teleport_progress_tick', payload);
    this.emit('teleport_session_completed', { ...completed });
    this.changed();

    if (this.prefersReducedMotion()) {
      this.clearTeleportSession();
      return;
    }

    this.completionTimer = setTimeout(() => {
      this.completionTimer = null;
      this.clearTeleportSession();
    }, TELEPORT_COMPLETION_HOLD_MS);
  }

  cancelTeleportSession() {
    this.clearCompletionTimer();
    (this.protocol as any).cancelActiveTeleport?.();
    if (this.activeTeleport) {
      this.activeTeleport.phase = 'cancelled';
      this.activeTeleport.active = false;
      this.activeTeleport = null;
      this.changed();
    }
  }

  clearTeleportSession() {
    this.clearCompletionTimer();
    if (this.activeTeleport) {
      this.activeTeleport = null;
      this.changed();
    }
  }

  retryHomeTeleport() {
    void this.protocol.teleportHome().catch((err) => {
      this.failTeleportSession(
        err instanceof Error ? err.message : String(err || 'Failed to teleport home'),
      );
    });
  }

  isBusy(id: string) {
    return this.busyIds.has(id);
  }

  private add(kind: Interaction['kind'], data: any) {
    if (!data || typeof data.id !== 'string' || !data.id) return;
    if (this.list.some((item) => item.id === data.id)) return;
    if (this.isSourceMuted(kind, data)) {
      this.emit('interaction_muted', { kind, id: data.id });
      return;
    }
    const base = {
      id: data.id,
      receivedAt: Number.isFinite(data.receivedAt) ? data.receivedAt : Date.now(),
    };
    let item: Interaction;
    if (kind === 'script-dialog') {
      item = {
        ...base,
        kind,
        objectId: data.objectId ?? null,
        objectName: String(data.objectName || ''),
        ownerName: String(data.ownerName || ''),
        message: String(data.message || ''),
        channel: Number.isFinite(data.channel) ? data.channel : 0,
        imageId: data.imageId ?? null,
        buttons: Array.isArray(data.buttons) ? data.buttons.map(String) : [],
        textBox: Boolean(data.textBox),
        textBoxIndex: Number.isInteger(data.textBoxIndex) ? data.textBoxIndex : -1,
      };
    } else if (kind === 'script-question') {
      item = {
        ...base,
        kind,
        taskId: data.taskId ?? null,
        itemId: data.itemId ?? null,
        objectName: String(data.objectName || 'Scripted Object'),
        ownerName: String(data.ownerName || ''),
        questions: (Number(data.questions) || 0) >>> 0,
        experienceId: data.experienceId ?? null,
      };
    } else if (kind === 'load-url') {
      const url = String(data.url || '').trim();
      let httpsAllowed = Boolean(data.httpsAllowed);
      if (data.httpsAllowed === undefined) {
        try {
          httpsAllowed = new URL(url).protocol === 'https:';
        } catch {
          httpsAllowed = false;
        }
      }
      item = {
        ...base,
        kind,
        objectId: data.objectId ?? null,
        objectName: String(data.objectName || 'Scripted Object'),
        ownerId: data.ownerId ?? null,
        ownerIsGroup: Boolean(data.ownerIsGroup),
        message: String(data.message || ''),
        url,
        httpsAllowed,
      };
    } else if (kind === 'script-teleport') {
      item = {
        ...base,
        kind,
        objectName: String(data.objectName || 'Scripted Object'),
        simName: String(data.simName || ''),
        simPosition:
          Array.isArray(data.simPosition) && data.simPosition.length === 3
            ? (data.simPosition as [number, number, number])
            : null,
        lookAt:
          Array.isArray(data.lookAt) && data.lookAt.length === 3
            ? (data.lookAt as [number, number, number])
            : null,
      };
    } else if (kind === 'lure') {
      item = {
        ...base,
        kind,
        fromId: data.fromId ?? null,
        fromName: String(data.fromName || ''),
        message: String(data.message || ''),
        regionId: data.regionId ?? null,
        sessionId: data.sessionId ?? null,
        status: data.status ?? 'pending',
        position:
          Array.isArray(data.position) && data.position.length === 3
            ? (data.position as [number, number, number])
            : null,
        gridX: Number.isFinite(data.gridX) ? data.gridX : null,
        gridY: Number.isFinite(data.gridY) ? data.gridY : null,
      };
    } else if (kind === 'inventory-offer') {
      item = {
        ...base,
        kind,
        fromId: data.fromId ?? null,
        fromName: String(data.fromName || ''),
        requestId: data.requestId ?? null,
        message: String(data.message || ''),
        type: Number.isFinite(data.type) ? data.type : 0,
      };
    } else {
      item = {
        ...base,
        kind,
        fromId: data.fromId ?? null,
        fromName: String(data.fromName || ''),
        message: String(data.message || ''),
        inviteId: data.inviteId ?? null,
      };
    }
    this.list.push(item);
    while (this.list.length > MAX_INTERACTIONS) this.list.shift();
    this.changed();
    this.emit('interaction_received', item);
  }

  private remove(id: string) {
    const before = this.list.length;
    this.list = this.list.filter((item) => item.id !== id);
    if (this.list.length !== before) this.changed();
  }

  private changed() {
    this.emit('interactions_changed', this.list);
    this.emit('interaction_changed', { list: this.list, teleportSession: this.activeTeleport });
  }

  clear() {
    this.clearCompletionTimer();
    (this.protocol as any).cancelActiveTeleport?.();
    this.busyIds.clear();
    const hadTeleport = this.activeTeleport !== null;
    const hadControls = this.capturedControlState !== null;
    const hadGrants = this.grantsByObject.size > 0;
    this.activeTeleport = null;
    this.capturedControlState = null;
    this.grantsByObject.clear();
    if (!this.list.length && !hadTeleport && !hadControls && !hadGrants) return;
    this.list = [];
    if (hadControls) this.emit('script_controls_changed', null);
    if (hadGrants) this.emit('script_permissions_changed', []);
    this.changed();
  }

  /**
   * Run a server call for one request. The request stays in the list on failure so the
   * user can retry, and the failure is reported through `interaction_failed`.
   */
  private async run<T>(id: string, call: () => Promise<T>): Promise<T | null> {
    if (this.busyIds.has(id)) return null;
    this.busyIds.add(id);
    this.changed();
    try {
      const result = await call();
      this.busyIds.delete(id);
      this.remove(id);
      return result;
    } catch (error) {
      this.busyIds.delete(id);
      this.changed();
      this.emit('interaction_failed', { id, message: errorMessage(error) });
      return null;
    }
  }

  /** Answer a button dialog. Returns whether the grid acknowledged. */
  async answerButton(id: string, buttonIndex: number) {
    const result = await this.run(id, () => this.protocol.respondScriptDialog({ id, buttonIndex }));
    return Boolean(result);
  }

  /** Answer a text box dialog with the typed text. */
  async answerText(id: string, text: string) {
    const result = await this.run(id, () => this.protocol.respondScriptDialog({ id, text }));
    return Boolean(result);
  }

  /** Answer a ScriptQuestion (Low 188) by dispatching ScriptAnswerYes (Low 132). */
  async answerScriptQuestion(id: string, grant: boolean, questions?: number) {
    const req = this.list.find((item) => item.id === id && item.kind === 'script-question') as
      ScriptQuestionRequest | undefined;
    const mask = grant ? (questions ?? req?.questions ?? 0) >>> 0 : 0;
    const result = await this.run(id, () =>
      (this.protocol as any).answerScriptQuestion({ id, grant, questions: mask }),
    );
    if (result && req && grant && mask !== 0 && req.taskId) {
      const existing = this.grantsByObject.get(req.taskId);
      const mergedMask = ((existing?.permissions ?? 0) | mask) >>> 0;
      this.grantsByObject.set(req.taskId, {
        objectId: req.taskId,
        itemId: req.itemId,
        objectName: req.objectName,
        ownerName: req.ownerName,
        permissions: mergedMask,
        grantedAt: Date.now(),
      });
      this.emit('script_permissions_changed', this.grantedPermissions);
    }
    return Boolean(result);
  }

  /** Revoke script permissions for one object via RevokePermissions (Low 193). */
  async revokePermissions(objectId: string, permissions = 0): Promise<boolean> {
    if (!objectId) return false;
    await (this.protocol as any).revokePermissions({ objectId, permissions });
    if (permissions === 0) {
      this.grantsByObject.delete(objectId);
    } else {
      const existing = this.grantsByObject.get(objectId);
      if (existing) {
        existing.permissions = (existing.permissions & ~permissions) >>> 0;
        if (existing.permissions === 0) this.grantsByObject.delete(objectId);
      }
    }
    this.emit('script_permissions_changed', this.grantedPermissions);
    return true;
  }

  /** Revoke all granted script permissions tracked in this session (or a target fallback object). */
  async revokeAllPermissions(fallbackObjectId?: string): Promise<number> {
    const targets = Array.from(this.grantsByObject.keys());
    if (targets.length === 0 && fallbackObjectId) {
      targets.push(fallbackObjectId);
    }
    let count = 0;
    for (const objectId of targets) {
      await (this.protocol as any).revokePermissions({ objectId, permissions: 0 });
      this.grantsByObject.delete(objectId);
      count += 1;
    }
    this.emit('script_permissions_changed', this.grantedPermissions);
    return count;
  }

  /** Immediately release all script-captured avatar controls via ForceScriptControlRelease (Low 192). */
  async forceReleaseControls(): Promise<boolean> {
    await (this.protocol as any).forceReleaseScriptControls();
    this.capturedControlState = null;
    this.emit('script_controls_changed', null);
    this.changed();
    return true;
  }

  /** Confirm an HTTPS-only LoadURL (Low 194) prompt. Rejects non-HTTPS URLs. */
  async confirmLoadURL(id: string): Promise<{ allowed: boolean; url: string } | null> {
    const req = this.list.find((item) => item.id === id && item.kind === 'load-url') as
      LoadURLRequest | undefined;
    if (req && !req.httpsAllowed) {
      this.emit('interaction_failed', {
        id,
        message: 'Blocked non-HTTPS URL: only https:// links are permitted.',
      });
      return null;
    }
    return await this.run(id, () => (this.protocol as any).confirmLoadURL({ id }));
  }

  /** Accept a ScriptTeleportRequest (Low 195) prompt. */
  async acceptScriptTeleport(id: string): Promise<boolean> {
    const result = await this.run(id, () => (this.protocol as any).acceptScriptTeleport({ id }));
    return Boolean(result);
  }

  /** Accept a teleport lure. Emits `lure_accepted` with destination metadata once teleported. */
  async acceptLure(id: string) {
    const lure = this.list.find((item) => item.id === id && item.kind === 'lure') as
      LureRequest | undefined;
    const senderName = lure?.fromName?.trim() || undefined;
    const result = await this.run(id, () =>
      this.protocol.acceptLure(id, lure?.fromId ?? undefined, senderName),
    );
    if (result && lure) {
      const resolvedRegion =
        (result as any)?.requested?.region ||
        (result as any)?.regionName ||
        (result as any)?.region ||
        (lure as any)?.regionName;
      const acceptedLure = resolvedRegion
        ? { ...lure, status: 'accepted' as const, regionName: String(resolvedRegion) }
        : { ...lure, status: 'accepted' as const };
      this.emit('lure_accepted', {
        lure: acceptedLure,
        message: result.message,
      });
    }
    return Boolean(result);
  }

  /** Decline a teleport lure. Sends ImprovedInstantMessage dialog 24 (LURE_DECLINED) to the inviter. */
  async declineLure(id: string) {
    const lure = this.list.find((item) => item.id === id && item.kind === 'lure') as
      LureRequest | undefined;
    if (!lure || lure.status === 'declined') {
      return false;
    }

    lure.status = 'declined';
    const inviterId = lure.fromId || '';
    const sessionId = lure.sessionId || '';
    const dialog = InstantMessageDialog.LURE_DECLINED; // 24

    const result = await this.run(id, async () => {
      if (typeof (this.protocol as any).declineLure === 'function') {
        return (this.protocol as any).declineLure({
          id,
          agentId: inviterId,
          sessionId,
          dialog,
        });
      }
      if (typeof (this.protocol as any).sendImprovedInstantMessage === 'function' && inviterId) {
        try {
          await (this.protocol as any).sendImprovedInstantMessage({
            to: inviterId,
            recipientId: inviterId,
            toAgentId: inviterId,
            dialog,
            id: sessionId,
            sessionId,
            message: 'Teleport offer declined',
          });
        } catch (err) {
          console.warn('[interactions] Failed to send lure decline IM:', err);
        }
      }
      return this.protocol.dismissInteraction(id);
    });

    if (result) {
      this.emit('lure_declined', { lure, dialog });
    }
    return Boolean(result);
  }

  /** Accept an inventory offer. */
  async acceptInventoryOffer(id: string) {
    const result = await this.run(id, () => (this.protocol as any).acceptInventoryOffer({ id }));
    return Boolean(result);
  }

  /** Decline an inventory offer using dialog 6 (InventoryDeclined) or 11 (TaskInventoryDeclined). */
  async declineInventoryOffer(id: string) {
    const offer = this.list.find((item) => item.id === id && item.kind === 'inventory-offer') as
      | (InventoryOfferRequest & {
          fromObject?: boolean;
          fromTask?: boolean;
          isTask?: boolean;
          dialog?: number;
        })
      | undefined;
    const isTaskOffer = Boolean(
      offer?.fromObject ||
      offer?.fromTask ||
      offer?.isTask ||
      offer?.dialog === InstantMessageDialog.TASK_INVENTORY_OFFERED ||
      offer?.type === InstantMessageDialog.TASK_INVENTORY_OFFERED,
    );
    const declineDialog = isTaskOffer
      ? InstantMessageDialog.TASK_INVENTORY_DECLINED
      : InstantMessageDialog.INVENTORY_DECLINED;

    const result = await this.run(id, async () => {
      if (typeof (this.protocol as any).declineInventoryOffer === 'function') {
        return (this.protocol as any).declineInventoryOffer({ id });
      }
      if (
        typeof (this.protocol as any).sendImprovedInstantMessage === 'function' &&
        offer?.fromId
      ) {
        try {
          await (this.protocol as any).sendImprovedInstantMessage({
            to: offer.fromId,
            recipientId: offer.fromId,
            toAgentId: offer.fromId,
            dialog: declineDialog,
            id: offer.requestId || '',
            message: offer.message || '',
          });
        } catch (err) {
          console.warn('[interactions] Failed to send inventory decline packet:', err);
        }
      }
      return this.protocol.dismissInteraction(id);
    });
    return Boolean(result);
  }

  /** Accept a group invite. */
  async acceptGroupInvite(id: string) {
    const result = await this.run(id, () => (this.protocol as any).acceptGroupInvite({ id }));
    return Boolean(result);
  }

  /** Decline a group invite. */
  async declineGroupInvite(id: string) {
    const result = await this.run(id, () =>
      typeof (this.protocol as any).declineGroupInvite === 'function'
        ? (this.protocol as any).declineGroupInvite({ id })
        : this.protocol.dismissInteraction(id),
    );
    return Boolean(result);
  }

  /** Dismiss locally. If dismissing a teleport lure popup, dispatches DeclineTeleport packet. */
  async dismiss(id: string) {
    const item = this.list.find((x) => x.id === id);
    if (item && item.kind === 'lure') {
      await this.declineLure(id);
    }
    this.remove(id);
    this.busyIds.delete(id);
    try {
      await this.protocol.dismissInteraction(id);
    } catch {
      /* the server may already have dropped it */
    }
  }

  /** Dismiss an interaction. Alias for dismiss(id). */
  async dismissInteraction(id: string) {
    return this.dismiss(id);
  }
}
