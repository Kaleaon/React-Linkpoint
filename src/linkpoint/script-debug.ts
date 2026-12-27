/**
 * Script Debug Console Store (`floater_script_debug`).
 *
 * Captures live `DEBUG_CHANNEL` (`ChatType.DebugChannel === 6` / channel `2147483647`)
 * messages emitted by `ChatManager` and isolates them per source object with timestamps
 * and metadata. Never fabricates entries.
 */

import { Utils } from './utils';

export interface ScriptDebugEntry {
  id: string;
  objectId: string;
  objectName: string;
  ownerName: string;
  channel: number;
  message: string;
  timestamp: number;
}

export interface ScriptDebugObjectGroup {
  objectId: string;
  objectName: string;
  ownerName: string;
  entries: ScriptDebugEntry[];
  lastTimestamp: number;
}

export const MAX_DEBUG_ENTRIES_PER_OBJECT = 200;
export const MAX_DEBUG_OBJECTS = 50;

export class ScriptDebugManager extends Utils.EventEmitter {
  private groups = new Map<string, ScriptDebugObjectGroup>();
  private counter = 0;

  constructor(chat?: { on?: (event: string, fn: (payload: any) => void) => void }) {
    super();
    if (chat && typeof chat.on === 'function') {
      chat.on('script_debug', (payload: any) => this.record(payload));
    }
  }

  record(payload: {
    objectId?: string | null;
    objectName?: string | null;
    ownerName?: string | null;
    channel?: number;
    message?: string;
    timestamp?: number;
  }): ScriptDebugEntry | null {
    const message = String(payload?.message || '').trim();
    if (!message) return null;
    const objectName = String(payload?.objectName || 'Scripted Object').trim() || 'Scripted Object';
    const objectId = String(payload?.objectId || objectName);
    const ownerName = String(payload?.ownerName || '').trim();
    const timestamp = Number.isFinite(payload?.timestamp) ? Number(payload.timestamp) : Date.now();
    const channel = Number.isFinite(payload?.channel) ? Number(payload.channel) : 0x7fffffff;

    const entry: ScriptDebugEntry = {
      id: `dbg-${timestamp}-${++this.counter}`,
      objectId,
      objectName,
      ownerName,
      channel,
      message,
      timestamp,
    };

    let group = this.groups.get(objectId);
    if (!group) {
      if (this.groups.size >= MAX_DEBUG_OBJECTS) {
        const oldestKey = this.groups.keys().next().value;
        if (oldestKey !== undefined) this.groups.delete(oldestKey);
      }
      group = {
        objectId,
        objectName,
        ownerName,
        entries: [],
        lastTimestamp: timestamp,
      };
      this.groups.set(objectId, group);
    }

    group.objectName = objectName;
    if (ownerName) group.ownerName = ownerName;
    group.lastTimestamp = timestamp;
    group.entries.push(entry);
    if (group.entries.length > MAX_DEBUG_ENTRIES_PER_OBJECT) {
      group.entries.shift();
    }

    this.emit('debug_entry', entry);
    this.emit('changed', this.getGroups());
    return entry;
  }

  getGroups(): ScriptDebugObjectGroup[] {
    return Array.from(this.groups.values())
      .map((g) => ({ ...g, entries: [...g.entries] }))
      .sort((a, b) => b.lastTimestamp - a.lastTimestamp);
  }

  getEntries(objectId?: string | null): ScriptDebugEntry[] {
    if (objectId) {
      const group = this.groups.get(objectId);
      return group ? [...group.entries] : [];
    }
    const all: ScriptDebugEntry[] = [];
    for (const group of this.groups.values()) {
      all.push(...group.entries);
    }
    return all.sort((a, b) => a.timestamp - b.timestamp);
  }

  get totalCount(): number {
    let total = 0;
    for (const group of this.groups.values()) {
      total += group.entries.length;
    }
    return total;
  }

  clear(objectId?: string | null): void {
    if (objectId) {
      if (this.groups.delete(objectId)) {
        this.emit('changed', this.getGroups());
      }
      return;
    }
    if (this.groups.size > 0) {
      this.groups.clear();
      this.emit('changed', this.getGroups());
    }
  }
}
