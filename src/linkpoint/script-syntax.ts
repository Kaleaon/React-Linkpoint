/**
 * LSL & SLua Syntax Engine, Region `LSLSyntax` Overlay, Compile Error Parser,
 * and TPV Script Permission Guardrails.
 *
 * Dynamically imports `secondlife/lsl-definitions-data.ts` so the static ~190 KB
 * canonical definition tables are code-split out of the initial application bundle.
 */

import { getUtf8ByteLength, MAX_NOTECARD_BYTES } from './notecard';

/** Canonical 65,536-byte simulator script source upload ceiling. */
export const MAX_SCRIPT_BYTES = MAX_NOTECARD_BYTES;
export const getScriptByteLength = getUtf8ByteLength;

export type ScriptCompilerTarget = 'mono' | 'lsl2' | 'luau';
export type ScriptLanguage = 'lsl' | 'slua';

export interface ScriptSyntaxToken {
  type:
    | 'plain'
    | 'comment'
    | 'string'
    | 'number'
    | 'keyword'
    | 'type'
    | 'event'
    | 'function'
    | 'constant';
  value: string;
}

export interface ScriptCompileDiagnostic {
  line: number | null;
  column: number | null;
  message: string;
  raw: string;
}

export interface ScriptSyntaxTable {
  language: ScriptLanguage;
  keywords: ReadonlySet<string>;
  types: ReadonlySet<string>;
  events: ReadonlySet<string>;
  functions: ReadonlySet<string>;
  constants: ReadonlySet<string>;
  regionOverlayApplied: boolean;
  regionName: string | null;
  lookupSignature: (symbol: string) => string | null;
}

export interface RegionLslSyntaxPayload {
  functions?: Record<string, any> | string[];
  events?: Record<string, any> | string[];
  constants?: Record<string, any> | string[];
  types?: Record<string, any> | string[];
  controls?: Record<string, any> | string[];
  keywords?: Record<string, any> | string[];
}

const LSL_KEYWORDS = [
  'default',
  'state',
  'if',
  'else',
  'for',
  'do',
  'while',
  'jump',
  'return',
] as const;

const LSL_TYPES = ['integer', 'float', 'string', 'key', 'vector', 'rotation', 'list'] as const;

const PERM_MODIFY = 0x4000;
const PERM_COPY = 0x8000;

let cachedDefsPromise: Promise<typeof import('./secondlife/lsl-definitions-data')> | null = null;

/** Lazy-load canonical LSL & SLua definitions from `secondlife/lsl-definitions`. */
export function loadCanonicalScriptDefinitions(): Promise<
  typeof import('./secondlife/lsl-definitions-data')
> {
  if (!cachedDefsPromise) {
    cachedDefsPromise = import('./secondlife/lsl-definitions-data');
  }
  return cachedDefsPromise;
}

function collectKeys(source: Record<string, any> | string[] | undefined): string[] {
  if (!source) return [];
  if (Array.isArray(source)) return source.map(String).filter(Boolean);
  if (typeof source === 'object') return Object.keys(source).filter(Boolean);
  return [];
}

/**
 * Build a syntax table for LSL or SLua, optionally overlaying live region tokens
 * returned by the simulator's `LSLSyntax` HTTP capability.
 */
export async function buildScriptSyntaxTable(
  language: ScriptLanguage,
  regionOverlay?: RegionLslSyntaxPayload | null,
  regionName?: string | null,
): Promise<ScriptSyntaxTable> {
  const defs = await loadCanonicalScriptDefinitions();

  const keywords = new Set<string>(
    language === 'slua' ? defs.SLUA_KEYWORDS.map((k) => k.keyword) : LSL_KEYWORDS,
  );
  const types = new Set<string>(
    language === 'slua' ? defs.SLUA_BUILTIN_TYPES.map((t) => t.type) : LSL_TYPES,
  );
  const events = new Set<string>(Object.keys(defs.LSL_EVENT_SIGNATURES));
  const functions = new Set<string>(Object.keys(defs.LSL_BUILTIN_FUNCTIONS));
  const constants = new Set<string>(Object.keys(defs.LSL_CONSTANTS));

  if (language === 'slua') {
    for (const fn of defs.SLUA_GLOBAL_FUNCTIONS) functions.add(fn);
    for (const mod of Object.values(defs.SLUA_GLOBAL_MODULES)) {
      keywords.add(mod.name);
      for (const member of mod.members) {
        functions.add(`${mod.name}.${member}`);
      }
    }
    for (const fnName of Object.keys(defs.LSL_BUILTIN_FUNCTIONS)) {
      if (fnName.startsWith('ll')) {
        functions.add(`ll.${fnName.slice(2)}`);
      }
    }
  }

  let regionOverlayApplied = false;
  if (regionOverlay && typeof regionOverlay === 'object') {
    regionOverlayApplied = true;
    for (const k of collectKeys(regionOverlay.keywords || regionOverlay.controls)) keywords.add(k);
    for (const t of collectKeys(regionOverlay.types)) types.add(t);
    for (const e of collectKeys(regionOverlay.events)) events.add(e);
    for (const f of collectKeys(regionOverlay.functions)) {
      functions.add(f);
      if (language === 'slua' && f.startsWith('ll')) {
        functions.add(`ll.${f.slice(2)}`);
      }
    }
    for (const c of collectKeys(regionOverlay.constants)) constants.add(c);
  }

  const lookupSignature = (symbol: string): string | null => {
    const clean = symbol.trim();
    if (!clean) return null;
    const fn = defs.getLSLFunctionSignature(clean);
    if (fn) {
      const params = fn.parameters.map((p) => `${p.type} ${p.name}`).join(', ');
      return `${fn.returnType} ${fn.name}(${params})`;
    }
    const ev = defs.getLSLEventSignature(clean);
    if (ev) {
      const params = ev.parameters.map((p) => `${p.type} ${p.name}`).join(', ');
      return `event ${ev.name}(${params})`;
    }
    const val = defs.getLSLConstantValue(clean);
    if (val !== undefined) {
      return `${clean} = ${Array.isArray(val) ? `<${val.join(', ')}>` : JSON.stringify(val)}`;
    }
    return null;
  };

  return {
    language,
    keywords,
    types,
    events,
    functions,
    constants,
    regionOverlayApplied,
    regionName: regionName || null,
    lookupSignature,
  };
}

/**
 * Tokenize a single line of LSL or SLua source code for syntax highlighting.
 */
export function tokenizeScriptLine(line: string, table: ScriptSyntaxTable): ScriptSyntaxToken[] {
  const tokens: ScriptSyntaxToken[] = [];
  const isSlua = table.language === 'slua';
  let i = 0;

  const push = (type: ScriptSyntaxToken['type'], value: string) => {
    if (!value) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) prev.value += value;
    else tokens.push({ type, value });
  };

  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];

    // Comments: `--` in SLua, `//` or `/* ... */` in LSL
    if ((isSlua && ch === '-' && next === '-') || (!isSlua && ch === '/' && next === '/')) {
      push('comment', line.slice(i));
      break;
    }
    if (!isSlua && ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        push('comment', line.slice(i));
        break;
      }
      push('comment', line.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    // String literals
    if (ch === '"' || (isSlua && ch === "'")) {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      push('string', line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers (hex or decimal)
    if (/[0-9]/.test(ch)) {
      const match = line.slice(i).match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
      if (match) {
        push('number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    // Identifiers (including SLua `ll.Say` dotted forms)
    if (/[A-Za-z_]/.test(ch)) {
      const match = isSlua
        ? line.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?/)
        : line.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      if (match) {
        const word = match[0];
        if (table.functions.has(word)) push('function', word);
        else if (table.events.has(word)) push('event', word);
        else if (table.constants.has(word)) push('constant', word);
        else if (table.types.has(word)) push('type', word);
        else if (table.keywords.has(word)) push('keyword', word);
        else push('plain', word);
        i += word.length;
        continue;
      }
    }

    push('plain', ch);
    i += 1;
  }

  return tokens;
}

/** Check whether script UTF-8 source exceeds the 65,536-byte simulator upload limit. */
export function isScriptOversized(source: string): boolean {
  return getUtf8ByteLength(source) > MAX_SCRIPT_BYTES;
}

/**
 * Parse simulator compile error lines from LSL (`(line, col) : ERROR : msg`),
 * OpenSim, and Luau (`[string "..."]:line: msg`) into exact line diagnostics.
 */
export function parseScriptCompileErrors(errors: readonly string[]): ScriptCompileDiagnostic[] {
  return errors
    .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    .map((raw) => {
      const trimmed = raw.trim();
      // Standard Linden LSL compiler format: "(12, 4) : ERROR : Syntax error"
      const lslMatch = trimmed.match(/^\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*:\s*(.*)$/);
      if (lslMatch) {
        return {
          line: Number(lslMatch[1]),
          column: Number(lslMatch[2]),
          message: lslMatch[3].trim() || trimmed,
          raw: trimmed,
        };
      }
      // Luau / SLua format: "[string \"script\"]:14: Expected 'end'" or "script:14: ..."
      const luauMatch = trimmed.match(/^(?:\[[^\]]+\]|[^:]+):(\d+):(?:\s*(\d+):)?\s*(.*)$/);
      if (luauMatch) {
        return {
          line: Number(luauMatch[1]),
          column: luauMatch[2] ? Number(luauMatch[2]) : null,
          message: luauMatch[3].trim() || trimmed,
          raw: trimmed,
        };
      }
      // Generic "Line 12: ..." format
      const lineMatch = trimmed.match(/\bline\s+(\d+)\b/i);
      return {
        line: lineMatch ? Number(lineMatch[1]) : null,
        column: null,
        message: trimmed,
        raw: trimmed,
      };
    });
}

/** Infer default compiler target from script source or explicit metadata. */
export function inferScriptTarget(
  source: string,
  explicitTarget?: string | null,
): ScriptCompilerTarget {
  const norm = String(explicitTarget || '').toLowerCase();
  if (norm === 'mono' || norm === 'lsl2' || norm === 'luau') return norm;
  if (/\b(?:local\s+\w+|ll\.\w+\(|LLEvents\b|LLTimers\b)/.test(source)) {
    return 'luau';
  }
  return 'mono';
}

export function targetToLanguage(target: ScriptCompilerTarget): ScriptLanguage {
  return target === 'luau' ? 'slua' : 'lsl';
}

/**
 * TPV compliance permission checks for script items (`TPV_COMPLIANCE.md` §3).
 * Viewing a script requires Modify; copying/exporting requires Copy + Modify + original creator.
 */
export function evaluateScriptPermissions(
  item: {
    ownerMask?: number;
    permissions?: { ownerMask?: number; modify?: boolean; copy?: boolean };
    creatorId?: string;
    ownerId?: string;
  } | null,
  currentAgentId?: string | null,
): {
  canView: boolean;
  canModify: boolean;
  canCopy: boolean;
  canExport: boolean;
} {
  if (!item) {
    return { canView: true, canModify: true, canCopy: true, canExport: false };
  }
  const mask =
    typeof item.ownerMask === 'number'
      ? item.ownerMask
      : typeof item.permissions?.ownerMask === 'number'
        ? item.permissions.ownerMask
        : null;

  const canModify =
    mask !== null
      ? (mask & PERM_MODIFY) !== 0
      : item.permissions?.modify !== undefined
        ? Boolean(item.permissions.modify)
        : true;

  const canCopy =
    mask !== null
      ? (mask & PERM_COPY) !== 0
      : item.permissions?.copy !== undefined
        ? Boolean(item.permissions.copy)
        : true;

  const isCreator =
    Boolean(currentAgentId && item.creatorId) &&
    String(currentAgentId).toLowerCase() === String(item.creatorId).toLowerCase();

  return {
    // In Second Life, no-modify scripts cannot have their source viewed or edited.
    canView: canModify,
    canModify,
    canCopy,
    // TPV §3: Never allow exporting scripts unless Copy+Modify AND verified original Creator.
    canExport: canCopy && canModify && isCreator,
  };
}
