import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { app } from '../linkpoint/app';
import Icon from './Icon.jsx';
import FloaterChrome from './FloaterChrome.tsx';
import { deskKind, deskGeometry } from '../theme/deskStyle.js';

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Script Debug Console (`floater_script_debug`) capturing `DEBUG_CHANNEL`
 * (`2147483647` / `ChatType` 6) script errors isolated per object.
 *
 * @param {{
 *   onClose?: (() => void) | null,
 *   onOpenLayoutDialog?: ((floaterId: string, section?: string, triggerEl?: HTMLElement | null) => void) | null,
 * }} props
 */
export default function ScriptDebugFloater({
  onClose: customClose = null,
  onOpenLayoutDialog = null,
}) {
  const { state, actions } = useApp();
  const { V, t } = useTheme();
  const kind = deskKind(t);
  const G = deskGeometry(kind);

  const r = actions.flR ? actions.flR('ScriptDebug') : { x: 300, y: 120, w: 560, h: 360 };
  const isMaximized = Boolean(state.flMax?.['ScriptDebug']);
  const act = state.screen === 'ScriptDebug';
  const totalW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1440;
  const availW = Math.max(216, totalW - G.rail);

  const [entries, setEntries] = useState(() => app.scriptDebug?.getEntries?.() || []);
  const [selectedObjectId, setSelectedObjectId] = useState('ALL');

  useEffect(() => {
    const manager = app.scriptDebug;
    if (!manager) return;
    const onChanged = () => {
      setEntries([...manager.getEntries()]);
    };
    manager.on('changed', onChanged);
    setEntries([...manager.getEntries()]);
    return () => {
      manager.off('changed', onChanged);
    };
  }, []);

  const objectGroups = useMemo(() => {
    const map = new Map();
    for (const entry of entries) {
      const existing = map.get(entry.objectId);
      if (existing) {
        existing.count += 1;
        existing.lastTimestamp = entry.timestamp;
      } else {
        map.set(entry.objectId, {
          objectId: entry.objectId,
          objectName: entry.objectName,
          count: 1,
          lastTimestamp: entry.timestamp,
        });
      }
    }
    return Array.from(map.values());
  }, [entries]);

  const filteredEntries = useMemo(() => {
    if (selectedObjectId === 'ALL') return entries;
    return entries.filter((entry) => entry.objectId === selectedObjectId);
  }, [entries, selectedObjectId]);

  const handleClose = () => {
    if (customClose) customClose();
    else actions.closeScriptDebug?.();
  };

  return (
    <FloaterChrome
      floaterId="ScriptDebug"
      title={`Script Warning / Error (${entries.length})`}
      icon="terminal"
      active={act}
      isMaximized={isMaximized}
      rect={r}
      availW={availW}
      minWidth={360}
      zIndex={act ? 65 : 17 + Math.max(0, (state.flZ || []).indexOf('ScriptDebug'))}
      resizeZIndex={17}
      onFocus={() => actions.flFocus?.('ScriptDebug')}
      onStartDrag={(e) => actions.flDrag?.('ScriptDebug', e, 'move')}
      onMove={(dx, dy) => actions.flMove?.('ScriptDebug', dx, dy)}
      onSnap={(mode) => actions.flSnap?.('ScriptDebug', mode)}
      onMinimize={() => actions.flToggle?.('ScriptDebug')}
      onClose={handleClose}
      onStartResize={(e) => actions.flDrag?.('ScriptDebug', e, 'size')}
      onResize={(dw, dh) => actions.flResize?.('ScriptDebug', dw, dh)}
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
        {/* Object Filter Tabs & Clear Actions */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 10px',
            borderBottom: `1px solid ${V.outv}`,
            background: V.surf,
            overflowX: 'auto',
          }}
        >
          <button
            type="button"
            aria-pressed={selectedObjectId === 'ALL'}
            onClick={() => setSelectedObjectId('ALL')}
            style={{
              padding: '3px 8px',
              background: selectedObjectId === 'ALL' ? V.pri : 'transparent',
              color: selectedObjectId === 'ALL' ? V.onpri || V.bg : V.ink,
              border: `1px solid ${selectedObjectId === 'ALL' ? V.pri : V.outv}`,
              borderRadius: V.rs,
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            All ({entries.length})
          </button>

          {objectGroups.map((group) => {
            const activeTab = selectedObjectId === group.objectId;
            return (
              <button
                key={group.objectId}
                type="button"
                aria-pressed={activeTab}
                onClick={() => setSelectedObjectId(group.objectId)}
                style={{
                  padding: '3px 8px',
                  background: activeTab ? V.pri : 'transparent',
                  color: activeTab ? V.onpri || V.bg : V.ink,
                  border: `1px solid ${activeTab ? V.pri : V.outv}`,
                  borderRadius: V.rs,
                  fontSize: '11px',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {group.objectName} ({group.count})
              </button>
            );
          })}

          <div style={{ flex: 1 }} />

          {selectedObjectId !== 'ALL' ? (
            <button
              type="button"
              onClick={() => {
                app.scriptDebug?.clear?.(selectedObjectId);
                setSelectedObjectId('ALL');
              }}
              style={{
                padding: '3px 8px',
                background: 'transparent',
                color: V.ink2,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                fontSize: '10.5px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Clear Object
            </button>
          ) : null}

          <button
            type="button"
            disabled={entries.length === 0}
            onClick={() => app.scriptDebug?.clear?.()}
            style={{
              padding: '3px 8px',
              background: 'transparent',
              color: entries.length === 0 ? V.outv : V.ink2,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              fontSize: '10.5px',
              cursor: entries.length === 0 ? 'default' : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Clear All
          </button>
        </div>

        {/* Entries List */}
        <div
          role="log"
          aria-live="polite"
          aria-label="Script debug channel log"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          {filteredEntries.length === 0 ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                color: V.ink2,
                gap: '6px',
                padding: '20px',
                textAlign: 'center',
              }}
            >
              <Icon name="terminal" size={22} />
              <div style={{ fontSize: '12px' }}>No DEBUG_CHANNEL messages received.</div>
            </div>
          ) : (
            filteredEntries.map((entry) => (
              <div
                key={entry.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: V.rs,
                  background: V.surf,
                  borderLeft: `3px solid ${V.err}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '3px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    fontSize: '10.5px',
                    color: V.ink2,
                  }}
                >
                  <strong style={{ color: V.ink }}>{entry.objectName}</strong>
                  {entry.ownerName ? <span>Owner: {entry.ownerName}</span> : null}
                  <span>ch {entry.channel}</span>
                  <div style={{ flex: 1 }} />
                  <time>{formatTime(entry.timestamp)}</time>
                </div>
                <div
                  style={{
                    fontFamily: 'monospace',
                    fontSize: '11.5px',
                    color: V.ink,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                  }}
                >
                  {entry.message}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </FloaterChrome>
  );
}
