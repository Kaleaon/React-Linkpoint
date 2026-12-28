/**
 * Linkpoint Directory Search Subsystem
 *
 * Implements packet serialization for DirEventsQuery and DirClassifiedQuery,
 * input string sanitization, and parsing of DirEventsReply and DirClassifiedReply
 * packet payloads into structured UI models.
 */

import { UUID, Utils, MessageFlags } from '@caspertech/node-metaverse';
import { DirFindFlags } from '@caspertech/node-metaverse/dist/lib/enums/DirFindFlags';
import { MessageIDs } from './sl-message-types';

// Canonical low-frequency message opcode for DirFindQuery (Low 31 = 0xFFFF001F)
export const MESSAGE_DIR_FIND_QUERY = MessageIDs.DIR_FIND_QUERY;
/** @deprecated Use MESSAGE_DIR_FIND_QUERY (Low 31 = 0xFFFF001F). */
export const MESSAGE_DIR_EVENTS_QUERY = MESSAGE_DIR_FIND_QUERY;

export interface DirEventsQueryOptions {
  agentId?: UUID | string;
  sessionId?: UUID | string;
  queryId?: UUID | string;
  queryText: string;
  queryFlags?: number;
  category?: number;
  dateText?: string;
  queryStart?: number;
}

export interface EventUIModel {
  id: string;
  eventId: number;
  ownerId: string;
  name: string;
  date: string;
  unixTime: number;
  eventFlags: number;
  type: 'events';
}

export interface ClassifiedUIModel {
  id: string;
  classifiedId: string;
  name: string;
  price: number;
  creationDate: number;
  expirationDate: number;
  classifiedFlags: number;
  type: 'classifieds';
}

/**
 * Sanitizes input query string before encoding to prevent invalid byte or control character sequences.
 */
export function sanitizeQueryString(input: string): string {
  if (!input) return '';
  // Remove control chars (0x00-0x1F except tab/LF, 0x7F), replace null bytes, trim whitespace
  const sanitized = String(input)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
  // Max 255 chars for Variable 1 encoding
  return sanitized.slice(0, 255);
}

/**
 * Formats pipe-delimited DirFindQuery DateEvents query text ("<date>|<category>|<searchText>")
 * encoded as a NUL-terminated Variable 1 UTF-8 buffer (<= 255 bytes total).
 */
export function buildDirFindEventsQueryText(
  queryText: string,
  dateText = 'u',
  category = 0,
): Buffer {
  const cleanDate = sanitizeQueryString(dateText || 'u').replace(/\|/g, '') || 'u';
  const cleanCategory = Number.isFinite(Number(category)) ? Math.trunc(Number(category)) : 0;
  const cleanQuery = sanitizeQueryString(queryText || '').replace(/\|/g, ' ');
  const combined = `${cleanDate}|${cleanCategory}|${cleanQuery}`;
  const raw = Buffer.from(combined, 'utf8');
  const maxPayload = Math.min(raw.length, 254);
  const out = Buffer.allocUnsafe(maxPayload + 1);
  raw.copy(out, 0, 0, maxPayload);
  out[maxPayload] = 0;
  return out;
}

/**
 * Canonical DirFindQuery (Low 31, 0xFFFF001F, Zerocoded) message for directory events search.
 * Uses DirFindFlags.DateEvents and pipe-delimited "<date>|<category>|<queryText>" in QueryData.QueryText.
 */
export class DirEventsQueryMessage {
  name = 'DirFindQuery';
  messageFlags = MessageFlags.Zerocoded | MessageFlags.FrequencyLow;
  id = MESSAGE_DIR_FIND_QUERY;

  AgentData: {
    AgentID: UUID;
    SessionID: UUID;
  };
  QueryData: {
    QueryID: UUID;
    QueryText: Buffer;
    QueryFlags: number;
    QueryStart: number;
  };

  constructor(options?: DirEventsQueryOptions) {
    const agentUuid = options?.agentId
      ? typeof options.agentId === 'string'
        ? new UUID(options.agentId)
        : options.agentId
      : UUID.zero();
    const sessionUuid = options?.sessionId
      ? typeof options.sessionId === 'string'
        ? new UUID(options.sessionId)
        : options.sessionId
      : UUID.zero();
    const queryUuid = options?.queryId
      ? typeof options.queryId === 'string'
        ? new UUID(options.queryId)
        : options.queryId
      : UUID.random();

    const dateTextStr = options?.dateText ?? 'u';
    const category = options?.category ?? 0;
    const queryTextBuf = buildDirFindEventsQueryText(
      options?.queryText || '',
      dateTextStr,
      category,
    );

    const baseFlags =
      options?.queryFlags ??
      DirFindFlags.DateEvents |
        DirFindFlags.IncludePG |
        DirFindFlags.IncludeMature |
        DirFindFlags.IncludeAdult;

    this.AgentData = {
      AgentID: agentUuid,
      SessionID: sessionUuid,
    };

    this.QueryData = {
      QueryID: queryUuid,
      QueryText: queryTextBuf,
      QueryFlags: (baseFlags | DirFindFlags.DateEvents) >>> 0,
      QueryStart: options?.queryStart ?? 0,
    };
  }

  getSize(): number {
    // AgentData: AgentID (16) + SessionID (16) = 32 bytes
    // QueryData: QueryID (16) + QueryText length (1) + QueryText bytes + QueryFlags (4) + QueryStart (4) = 25 + QueryText.length
    return 57 + this.QueryData.QueryText.length;
  }

  writeToBuffer(buf: Buffer, pos: number): number {
    const startPos = pos;
    this.AgentData.AgentID.writeToBuffer(buf, pos);
    pos += 16;
    this.AgentData.SessionID.writeToBuffer(buf, pos);
    pos += 16;
    this.QueryData.QueryID.writeToBuffer(buf, pos);
    pos += 16;

    buf.writeUInt8(this.QueryData.QueryText.length, pos++);
    this.QueryData.QueryText.copy(buf, pos);
    pos += this.QueryData.QueryText.length;

    buf.writeUInt32LE(this.QueryData.QueryFlags >>> 0, pos);
    pos += 4;

    buf.writeInt32LE(this.QueryData.QueryStart | 0, pos);
    pos += 4;

    return pos - startPos;
  }
}

/**
 * Serializes a canonical DirFindQuery (DateEvents) message into a raw Buffer UDP packet body.
 */
export function serializeDirEventsQuery(options: DirEventsQueryOptions): Buffer {
  const msg = new DirEventsQueryMessage(options);
  const size = msg.getSize();
  const buf = Buffer.allocUnsafe(size);
  msg.writeToBuffer(buf, 0);
  return buf;
}

/**
 * Parses DirEventsReply message or raw object into structured EventUIModel list.
 */
export function parseDirEventsReply(reply: any): EventUIModel[] {
  if (!reply) return [];
  const results: EventUIModel[] = [];
  const queryReplies = reply.QueryReplies || reply.queryReplies || [];
  for (const ev of queryReplies) {
    const eventId = ev.EventID ?? ev.eventId ?? 0;
    const nameBuf = ev.Name ?? ev.name;
    const nameStr = Buffer.isBuffer(nameBuf)
      ? Utils.BufferToStringSimple(nameBuf)
      : typeof nameBuf === 'string'
        ? nameBuf
        : '';
    const dateBuf = ev.Date ?? ev.date;
    const dateStr = Buffer.isBuffer(dateBuf)
      ? Utils.BufferToStringSimple(dateBuf)
      : typeof dateBuf === 'string'
        ? dateBuf
        : '';
    const ownerId = ev.OwnerID?.toString?.() || ev.ownerId || '';
    const unixTime = Number(ev.UnixTime ?? ev.unixTime) || 0;
    const eventFlags = Number(ev.EventFlags ?? ev.eventFlags) || 0;

    results.push({
      id: String(
        eventId || globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2),
      ),
      eventId,
      ownerId,
      name: nameStr,
      date: dateStr,
      unixTime,
      eventFlags,
      type: 'events',
    });
  }
  return results;
}

/**
 * Parses raw DirEventsReply UDP packet payload bytes directly into EventUIModel list.
 */
export function parseDirEventsReplyBuffer(buf: Buffer | Uint8Array, startPos = 0): EventUIModel[] {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let pos = startPos;
  if (b.length < pos + 33) return [];

  // Skip AgentData.AgentID (16) + QueryData.QueryID (16) = 32 bytes
  pos += 32;

  const count = b.readUInt8(pos++);
  const results: EventUIModel[] = [];

  for (let i = 0; i < count; i++) {
    if (pos + 16 > b.length) break;
    const ownerId = new UUID(b, pos).toString();
    pos += 16;

    if (pos >= b.length) break;
    const nameLen = b.readUInt8(pos++);
    if (pos + nameLen > b.length) break;
    const name = Utils.BufferToStringSimple(b.subarray(pos, pos + nameLen));
    pos += nameLen;

    if (pos + 4 > b.length) break;
    const eventId = b.readUInt32LE(pos);
    pos += 4;

    if (pos >= b.length) break;
    const dateLen = b.readUInt8(pos++);
    if (pos + dateLen > b.length) break;
    const date = Utils.BufferToStringSimple(b.subarray(pos, pos + dateLen));
    pos += dateLen;

    if (pos + 8 > b.length) break;
    const unixTime = b.readUInt32LE(pos);
    pos += 4;

    const eventFlags = b.readUInt32LE(pos);
    pos += 4;

    results.push({
      id: String(eventId),
      eventId,
      ownerId,
      name,
      date,
      unixTime,
      eventFlags,
      type: 'events',
    });
  }

  return results;
}

/**
 * Parses DirClassifiedReply message or raw object into structured ClassifiedUIModel list.
 */
export function parseDirClassifiedReply(reply: any): ClassifiedUIModel[] {
  if (!reply) return [];
  const results: ClassifiedUIModel[] = [];
  const queryReplies = reply.QueryReplies || reply.queryReplies || [];
  for (const cls of queryReplies) {
    const classifiedId =
      cls.ClassifiedID?.toString?.() ||
      cls.classifiedId ||
      globalThis.crypto?.randomUUID?.() ||
      Math.random().toString(36).slice(2);
    const nameBuf = cls.Name ?? cls.name;
    const nameStr = Buffer.isBuffer(nameBuf)
      ? Utils.BufferToStringSimple(nameBuf)
      : typeof nameBuf === 'string'
        ? nameBuf
        : '';

    results.push({
      id: classifiedId,
      classifiedId,
      name: nameStr,
      price: Number(cls.PriceForListing ?? cls.price) || 0,
      creationDate: Number(cls.CreationDate ?? cls.creationDate) || 0,
      expirationDate: Number(cls.ExpirationDate ?? cls.expirationDate) || 0,
      classifiedFlags: Number(cls.ClassifiedFlags ?? cls.classifiedFlags) || 0,
      type: 'classifieds',
    });
  }
  return results;
}
