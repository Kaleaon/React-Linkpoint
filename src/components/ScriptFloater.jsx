import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { app } from '../linkpoint/app';
import Icon from './Icon.jsx';
import CrystalLoader from './CrystalLoader.jsx';
import FloaterChrome from './FloaterChrome.tsx';
import { deskKind, deskGeometry } from '../theme/deskStyle.js';
import {
  MAX_SCRIPT_BYTES,
  buildScriptSyntaxTable,
  evaluateScriptPermissions,
  getScriptByteLength,
  inferScriptTarget,
  isScriptOversized,
  parseScriptCompileErrors,
  targetToLanguage,
  tokenizeScriptLine,
} from '../linkpoint/script-syntax';

const TOKEN_COLORS = {
  keyword: '#c792ea',
  type: '#ffcb6b',
  function: '#82aaff',
  event: '#89ddff',
  constant: '#f78c6c',
  module: '#c3e88d',
  string: '#c3e88d',
  comment: '#697098',
  number: '#f78c6c',
  plain: 'inherit',
};

/**
 * Jump to a 1-based line number inside a textarea and select that line.
 */
function selectLineInTextarea(textarea, lineNumber) {
  if (!textarea || !lineNumber || lineNumber < 1) return;
  const lines = textarea.value.split('\n');
  const clamped = Math.min(Math.max(1, lineNumber), lines.length);
  let start = 0;
  for (let i = 0; i < clamped - 1; i++) {
    start += lines[i].length + 1;
  }
  const end = start + (lines[clamped - 1]?.length || 0);
  textarea.focus();
  textarea.setSelectionRange(start, end);
}

/**
 * Extract the identifier under the cursor in a textarea.
 */
function wordAtOffset(text, offset) {
  if (!text || offset < 0) return '';
  let start = offset;
  let end = offset;
  const isIdent = (ch) => /[A-Za-z0-9_.]/.test(ch);
  while (start > 0 && isIdent(text[start - 1])) start--;
  while (end < text.length && isIdent(text[end])) end++;
  return text.slice(start, end);
}

/**
 * @param {{
 *   item?: any,
 *   readOnly?: boolean,
 *   onClose?: (() => void) | null,
 *   onSave?: ((payload: any) => Promise<any> | void) | null,
 *   onFetch?: ((item: any) => Promise<any>) | null,
 *   onOpenLayoutDialog?: ((floaterId: string, section?: string, triggerEl?: HTMLElement | null) => void) | null,
 * }} props
 */
export default function ScriptFloater({
  item: propItem = null,
  readOnly: propReadOnly = undefined,
  onClose: customClose = null,
  onSave: customSave = null,
  onFetch: customFetch = null,
  onOpenLayoutDialog = null,
}) {
  const { state, actions } = useApp();
  const { V, t } = useTheme();
  const kind = deskKind(t);
  const G = deskGeometry(kind);

  const currentItem = propItem || state.scriptItem;
  const itemId = currentItem?.id || currentItem?.itemId || '';
  const assetId = currentItem?.assetId || currentItem?.id || '';
  const taskId = currentItem?.taskId || currentItem?.objectId || null;

  const perms = useMemo(() => evaluateScriptPermissions(currentItem), [currentItem]);
  const effectiveReadOnly = Boolean(propReadOnly ?? state.scriptReadOnly) || !perms.canModify;

  const r = actions.flR ? actions.flR('ScriptEditor') : { x: 240, y: 56, w: 680, h: 540 };
  const isMaximized = Boolean(state.flMax?.['ScriptEditor']);
  const act = state.screen === 'ScriptEditor';
  const totalW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1440;
  const availW = Math.max(216, totalW - G.rail);

  const [status, setStatus] = useState('idle'); // 'idle' | 'loading' | 'loaded' | 'error'
  const [errorMessage, setErrorMessage] = useState('');
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('mono'); // 'mono' | 'lsl2' | 'luau'
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [compileErrors, setCompileErrors] = useState([]);
  const [compileStatus, setCompileStatus] = useState('');
  const [activeLine, setActiveLine] = useState(1);

  // Task script runtime state
  const [running, setRunning] = useState(true);
  const [isMonoRuntime, setIsMonoRuntime] = useState(true);
  const [runningBusy, setRunningBusy] = useState(false);

  // Lazy-loaded syntax table + signature lookup
  const [syntaxTable, setSyntaxTable] = useState(null);
  const [syntaxLoading, setSyntaxLoading] = useState(false);
  const [activeSymbol, setActiveSymbol] = useState(null);

  const textareaRef = useRef(null);
  const language = targetToLanguage(target);

  // Load syntax table lazily and overlay region LSLSyntax capability when available
  useEffect(() => {
    let cancelled = false;
    setSyntaxLoading(true);
    (async () => {
      let regionSyntax = null;
      try {
        if (app.protocol?.fetchLslSyntax) {
          const res = await app.protocol.fetchLslSyntax();
          if (res?.available && res?.syntax) {
            regionSyntax = res.syntax;
          }
        }
      } catch {
        // Region LSLSyntax capability is optional; fall back to mined definitions.
      }
      const table = await buildScriptSyntaxTable(language, regionSyntax);
      if (!cancelled) {
        setSyntaxTable(table);
        setSyntaxLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [language]);

  // Load script source
  const loadScript = useCallback(async () => {
    if (!currentItem) {
      setStatus('idle');
      return;
    }
    if (!perms.canView) {
      setSource('');
      setStatus('loaded');
      return;
    }

    if (state.scriptDrafts && itemId && state.scriptDrafts[itemId] !== undefined) {
      const draft = state.scriptDrafts[itemId];
      setSource(draft);
      setTarget(inferScriptTarget(draft));
      setIsDirty(true);
      setStatus('loaded');
      return;
    }

    if (typeof currentItem.source === 'string') {
      setSource(currentItem.source);
      setTarget(currentItem.target || inferScriptTarget(currentItem.source));
      setIsDirty(false);
      setStatus('loaded');
      return;
    }

    setStatus('loading');
    setErrorMessage('');
    try {
      let raw;
      if (customFetch) {
        raw = await customFetch(currentItem);
      } else if (app.protocol?.fetchScript) {
        raw = await app.protocol.fetchScript(assetId, itemId, taskId || undefined);
      } else {
        setSource('');
        setStatus('loaded');
        return;
      }
      const text = typeof raw === 'string' ? raw : raw?.source || raw?.data || '';
      setSource(text);
      setTarget(currentItem.target || inferScriptTarget(text));
      setIsDirty(false);
      setCompileErrors([]);
      setCompileStatus('');
      setStatus('loaded');
    } catch (err) {
      setErrorMessage(err?.message || 'Failed to download script from grid.');
      setStatus('error');
    }
  }, [currentItem, itemId, assetId, taskId, perms.canView, customFetch, state.scriptDrafts]);

  useEffect(() => {
    void loadScript();
  }, [loadScript]);

  // Query running state for task scripts and listen for ScriptRunningReply
  useEffect(() => {
    if (!taskId || !itemId) return;
    let active = true;
    if (app.protocol?.getScriptRunning) {
      app.protocol
        .getScriptRunning({ objectId: taskId, itemId })
        .then((res) => {
          if (!active || !res) return;
          if (typeof res.running === 'boolean') setRunning(res.running);
          if (typeof res.mono === 'boolean') setIsMonoRuntime(res.mono);
        })
        .catch(() => {
          // Leave existing running flag untouched if simulator did not reply
        });
    }
    const onReply = (reply) => {
      if (!active || !reply) return;
      if (reply.objectId === taskId && reply.itemId === itemId) {
        setRunning(Boolean(reply.running));
        if (typeof reply.mono === 'boolean') setIsMonoRuntime(reply.mono);
      }
    };
    app.protocol?.on?.('script_running_reply', onReply);
    return () => {
      active = false;
      app.protocol?.off?.('script_running_reply', onReply);
    };
  }, [taskId, itemId]);

  const byteCount = useMemo(() => getScriptByteLength(source), [source]);
  const oversized = useMemo(() => isScriptOversized(source), [source]);
  const lines = useMemo(() => source.split('\n'), [source]);
  const errorLineSet = useMemo(
    () => new Set(compileErrors.filter((e) => e.line != null).map((e) => e.line)),
    [compileErrors],
  );

  const handleSourceChange = (e) => {
    const next = e.target.value;
    setSource(next);
    setIsDirty(true);
    if (itemId && actions.setScriptDraft) {
      actions.setScriptDraft(itemId, next);
    }
  };

  const handleCursorMove = (e) => {
    const el = e.target;
    const pos = el.selectionStart || 0;
    const lineNum = el.value.slice(0, pos).split('\n').length;
    setActiveLine(lineNum);
    if (syntaxTable) {
      const word = wordAtOffset(el.value, pos);
      const sig = syntaxTable.lookupSignature(word);
      setActiveSymbol(sig);
    }
  };

  const handleSave = async () => {
    if (effectiveReadOnly || oversized || isSaving || !perms.canView) return;
    setIsSaving(true);
    setCompileErrors([]);
    setCompileStatus('Compiling and saving…');
    try {
      let res;
      if (customSave) {
        res = await customSave({
          itemId,
          taskId,
          source,
          target,
          isScriptRunning: running,
        });
      } else if (app.protocol?.saveScript) {
        res = await app.protocol.saveScript({
          itemId,
          source,
          target,
          taskId: taskId || undefined,
          isRunning: running,
        });
      } else {
        throw new Error('Grid connection is unavailable for script compilation.');
      }

      const parsed = parseScriptCompileErrors(res?.errors || []);
      setCompileErrors(parsed);

      if (res?.compiled === false || parsed.length > 0) {
        setCompileStatus(
          `Compilation failed (${parsed.length} ${parsed.length === 1 ? 'error' : 'errors'})`,
        );
        if (parsed[0]?.line) {
          selectLineInTextarea(textareaRef.current, parsed[0].line);
        }
      } else {
        setIsDirty(false);
        if (itemId && actions.setScriptDraft) {
          actions.setScriptDraft(itemId, undefined);
        }
        setCompileStatus(
          res?.newAssetId ? `Compiled & saved (${target.toUpperCase()})` : 'Saved to simulator',
        );
        actions.notify?.(`Script "${currentItem?.name || 'Script'}" compiled and saved.`);
      }
    } catch (err) {
      const msg = err?.message || 'Script save failed.';
      setCompileErrors([{ line: null, column: null, severity: 'error', message: msg }]);
      setCompileStatus(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleRunning = async (nextRunning) => {
    if (!taskId || !itemId || runningBusy) return;
    setRunningBusy(true);
    try {
      await app.protocol?.setScriptRunning?.({
        objectId: taskId,
        itemId,
        running: nextRunning,
      });
      setRunning(nextRunning);
    } catch (err) {
      setCompileStatus(err?.message || 'Failed to change script running state.');
    } finally {
      setRunningBusy(false);
    }
  };

  const handleResetScript = async () => {
    if (!taskId || !itemId || runningBusy) return;
    setRunningBusy(true);
    try {
      await app.protocol?.resetScript?.({ objectId: taskId, itemId });
      setCompileStatus('Script reset requested.');
      actions.notify?.(`Reset script "${currentItem?.name || 'Script'}".`);
    } catch (err) {
      setCompileStatus(err?.message || 'Failed to reset script.');
    } finally {
      setRunningBusy(false);
    }
  };

  const handleClose = () => {
    if (customClose) {
      customClose();
    } else {
      actions.closeScript?.();
    }
  };

  const title = `${currentItem?.name || 'Script Editor'}${isDirty ? ' *' : ''} [${language.toUpperCase()}]`;

  return (
    <FloaterChrome
      floaterId="ScriptEditor"
      title={title}
      icon="code"
      active={act}
      isMaximized={isMaximized}
      rect={r}
      availW={availW}
      minWidth={420}
      zIndex={act ? 64 : 16 + Math.max(0, (state.flZ || []).indexOf('ScriptEditor'))}
      resizeZIndex={16}
      onFocus={() => actions.flFocus?.('ScriptEditor')}
      onStartDrag={(e) => actions.flDrag?.('ScriptEditor', e, 'move')}
      onMove={(dx, dy) => actions.flMove?.('ScriptEditor', dx, dy)}
      onSnap={(mode) => actions.flSnap?.('ScriptEditor', mode)}
      onMinimize={() => actions.flToggle?.('ScriptEditor')}
      onClose={handleClose}
      onStartResize={(e) => actions.flDrag?.('ScriptEditor', e, 'size')}
      onResize={(dw, dh) => actions.flResize?.('ScriptEditor', dw, dh)}
      onOpenLayoutDialog={onOpenLayoutDialog}
    >
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          background: V.bg,
          color: V.ink,
          fontFamily: t.font,
        }}
      >
        {/* Toolbar */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            padding: '8px 10px',
            borderBottom: `1px solid ${V.outv}`,
            background: V.surf,
          }}
        >
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '11px',
              color: V.ink2,
            }}
          >
            <span>Target</span>
            <select
              aria-label="Compiler target"
              value={target}
              disabled={effectiveReadOnly || isSaving}
              onChange={(e) => setTarget(e.target.value)}
              style={{
                background: V.bg,
                color: V.ink,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                padding: '3px 6px',
                fontSize: '11px',
              }}
            >
              <option value="mono">LSL (Mono)</option>
              <option value="lsl2">LSL2 (Legacy)</option>
              <option value="luau">SLua (Luau)</option>
            </select>
          </label>

          {taskId ? (
            <>
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '11px',
                  color: V.ink,
                  cursor: runningBusy ? 'default' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={running}
                  disabled={runningBusy}
                  onChange={(e) => void handleToggleRunning(e.target.checked)}
                />
                <span>Running</span>
              </label>
              <button
                type="button"
                disabled={runningBusy}
                onClick={() => void handleResetScript()}
                style={{
                  padding: '4px 10px',
                  background: 'transparent',
                  color: V.ink,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  fontSize: '11px',
                  fontWeight: 600,
                  cursor: runningBusy ? 'default' : 'pointer',
                }}
              >
                Reset
              </button>
              <span style={{ fontSize: '10px', color: V.ink2 }}>
                VM: {isMonoRuntime ? 'Mono' : 'LSL2'}
              </span>
            </>
          ) : null}

          <div style={{ flex: 1 }} />

          <button
            type="button"
            onClick={() => actions.openScriptDebug?.()}
            style={{
              padding: '4px 10px',
              background: 'transparent',
              color: V.ink2,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              fontSize: '11px',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
            }}
          >
            <Icon name="terminal" size={12} />
            <span>Debug Console</span>
          </button>

          <button
            type="button"
            disabled={effectiveReadOnly || oversized || isSaving || !perms.canView}
            onClick={() => void handleSave()}
            style={{
              padding: '5px 12px',
              background: effectiveReadOnly || oversized ? V.outv : V.pri,
              color: effectiveReadOnly || oversized ? V.ink2 : V.onpri || V.bg,
              border: 'none',
              borderRadius: V.rs,
              fontSize: '11px',
              fontWeight: 700,
              cursor: effectiveReadOnly || oversized || isSaving ? 'default' : 'pointer',
            }}
          >
            {isSaving ? 'Saving…' : 'Save & Compile'}
          </button>
        </div>

        {/* TPV Permission Notice */}
        {!perms.canView ? (
          <div
            role="alert"
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '24px',
              textAlign: 'center',
              gap: '8px',
              color: V.ink2,
            }}
          >
            <Icon name="lock" size={28} style={{ color: V.err }} />
            <div style={{ fontSize: '14px', fontWeight: 700, color: V.ink }}>
              No-Modify Script Protected
            </div>
            <div style={{ fontSize: '12px', maxWidth: '380px', lineHeight: 1.5 }}>
              {perms.reason || 'You do not have permission to view this script source.'}
            </div>
          </div>
        ) : status === 'loading' ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
            }}
          >
            <CrystalLoader size={32} />
            <span style={{ fontSize: '12px', color: V.ink2 }}>Loading script asset…</span>
          </div>
        ) : status === 'error' ? (
          <div
            role="alert"
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              padding: '20px',
              textAlign: 'center',
            }}
          >
            <div style={{ color: V.err, fontWeight: 700, fontSize: '13px' }}>{errorMessage}</div>
            <button
              type="button"
              onClick={() => void loadScript()}
              style={{
                padding: '6px 14px',
                background: V.pri,
                color: V.onpri || V.bg,
                border: 'none',
                borderRadius: V.rs,
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Retry Download
            </button>
          </div>
        ) : (
          <>
            {/* Editor + Syntax-Highlighted Gutter */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'flex',
                overflow: 'hidden',
                position: 'relative',
              }}
            >
              {/* Line numbers */}
              <div
                aria-hidden="true"
                style={{
                  width: '44px',
                  flex: 'none',
                  overflow: 'hidden',
                  padding: '10px 6px',
                  background: V.surf,
                  borderRight: `1px solid ${V.outv}`,
                  fontFamily: 'monospace',
                  fontSize: '12px',
                  lineHeight: '1.5',
                  textAlign: 'right',
                  color: V.ink2,
                  userSelect: 'none',
                }}
              >
                {lines.map((_, idx) => {
                  const ln = idx + 1;
                  const hasErr = errorLineSet.has(ln);
                  return (
                    <div
                      key={ln}
                      style={{
                        color: hasErr ? V.err : ln === activeLine ? V.pri : V.ink2,
                        fontWeight: hasErr || ln === activeLine ? 700 : 400,
                      }}
                    >
                      {ln}
                    </div>
                  );
                })}
              </div>

              {/* Editable textarea */}
              <textarea
                ref={textareaRef}
                aria-label="Script source editor"
                value={source}
                readOnly={effectiveReadOnly}
                spellCheck={false}
                onChange={handleSourceChange}
                onClick={handleCursorMove}
                onKeyUp={handleCursorMove}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: '100%',
                  boxSizing: 'border-box',
                  padding: '10px',
                  background: V.bg,
                  color: V.ink,
                  border: 'none',
                  outline: 'none',
                  resize: 'none',
                  fontFamily: 'monospace',
                  fontSize: '12px',
                  lineHeight: '1.5',
                  whiteSpace: 'pre',
                  overflow: 'auto',
                }}
              />

              {/* Compact syntax-highlighted active-line inspector */}
              {syntaxTable ? (
                <div
                  aria-label="Syntax preview"
                  style={{
                    position: 'absolute',
                    right: '10px',
                    bottom: '8px',
                    maxWidth: '55%',
                    padding: '4px 8px',
                    borderRadius: V.rs,
                    background: 'rgba(10, 12, 18, 0.88)',
                    border: `1px solid ${V.outv}`,
                    fontFamily: 'monospace',
                    fontSize: '11px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    pointerEvents: 'none',
                  }}
                >
                  {tokenizeScriptLine(lines[activeLine - 1] || '', syntaxTable).map((tok, i) => (
                    <span key={i} style={{ color: TOKEN_COLORS[tok.type] || 'inherit' }}>
                      {tok.value}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Signature / Symbol Tooltip Bar */}
            {activeSymbol ? (
              <div
                style={{
                  padding: '5px 10px',
                  background: V.surf,
                  borderTop: `1px solid ${V.outv}`,
                  fontSize: '11px',
                  fontFamily: 'monospace',
                  color: V.ink,
                  display: 'flex',
                  gap: '10px',
                  alignItems: 'center',
                  overflow: 'hidden',
                }}
              >
                <span style={{ color: V.pri, fontWeight: 700, flex: 'none' }}>
                  {typeof activeSymbol === 'string' ? activeSymbol : activeSymbol.signature}
                </span>
                {activeSymbol.tooltip ? (
                  <span
                    style={{
                      color: V.ink2,
                      fontFamily: t.font,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {activeSymbol.tooltip}
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* Inline Compiler Diagnostics */}
            {compileErrors.length > 0 ? (
              <div
                role="region"
                aria-label="Compiler errors"
                style={{
                  maxHeight: '120px',
                  overflowY: 'auto',
                  background: 'rgba(220, 38, 38, 0.08)',
                  borderTop: `1px solid ${V.err}`,
                  padding: '6px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                {compileErrors.map((err, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      if (err.line) {
                        setActiveLine(err.line);
                        selectLineInTextarea(textareaRef.current, err.line);
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: '8px',
                      textAlign: 'left',
                      background: 'transparent',
                      border: 'none',
                      padding: '2px 0',
                      color: V.err,
                      fontSize: '11px',
                      fontFamily: 'monospace',
                      cursor: err.line ? 'pointer' : 'default',
                    }}
                  >
                    {err.line != null ? (
                      <span style={{ fontWeight: 700, flex: 'none' }}>
                        Line {err.line}
                        {err.column != null ? `:${err.column}` : ''}
                      </span>
                    ) : null}
                    <span>{err.message}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {/* Status Bar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                padding: '5px 10px',
                borderTop: `1px solid ${V.outv}`,
                background: V.surf,
                fontSize: '10.5px',
                color: V.ink2,
              }}
            >
              <span>Ln {activeLine}</span>
              <span
                style={{ color: oversized ? V.err : V.ink2, fontWeight: oversized ? 700 : 400 }}
              >
                {byteCount.toLocaleString()} / {MAX_SCRIPT_BYTES.toLocaleString()} bytes
              </span>
              {syntaxLoading ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <CrystalLoader size={12} variant="inline" />
                  <span>Loading syntax…</span>
                </span>
              ) : syntaxTable?.regionOverlayApplied ? (
                <span>Region syntax: {syntaxTable.regionName || 'active'}</span>
              ) : null}
              {effectiveReadOnly ? (
                <span style={{ color: V.err, fontWeight: 600 }}>Read-only</span>
              ) : null}
              <div style={{ flex: 1 }} />
              {compileStatus ? <span style={{ color: V.ink }}>{compileStatus}</span> : null}
            </div>
          </>
        )}
      </div>
    </FloaterChrome>
  );
}
