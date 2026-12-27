import React, { useEffect, useState } from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import { useApp } from '../context/AppContext.jsx';
import { app } from '../linkpoint/app';
import Icon from './Icon.jsx';

/**
 * Persistent control-release pill shown whenever a simulator script has
 * taken avatar controls via `ScriptControlChange` (189). Clicking it
 * dispatches `ForceScriptControlRelease` (192).
 */
export default function ScriptControlPill() {
  const { V, t } = useTheme();
  const { actions } = useApp();
  const [controls, setControls] = useState(() => app.interactions.capturedControls);
  const [releasing, setReleasing] = useState(false);

  useEffect(() => {
    const manager = app.interactions;
    const sync = () => {
      setControls(manager.capturedControls ? { ...manager.capturedControls } : null);
    };
    manager.on('script_controls_changed', sync);
    manager.on('interactions_changed', sync);
    sync();
    return () => {
      manager.off('script_controls_changed', sync);
      manager.off('interactions_changed', sync);
    };
  }, []);

  if (!controls || !controls.taking) return null;

  const handleRelease = async () => {
    if (releasing) return;
    setReleasing(true);
    try {
      await app.interactions.forceReleaseControls();
      actions.notify?.('Released scripted control capture.');
    } catch (err) {
      actions.notify?.(err?.message || 'Failed to release controls.');
    } finally {
      setReleasing(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'absolute',
        top: '12px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 68,
        display: 'inline-flex',
        alignItems: 'center',
        gap: '10px',
        padding: '6px 12px',
        borderRadius: '999px',
        background: V.surf,
        border: `1px solid ${V.pri}`,
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
        fontFamily: t.font,
        fontSize: '11.5px',
        color: V.ink,
      }}
    >
      <Icon name="sliders" size={14} style={{ color: V.pri }} />
      <span>
        Controls captured by script
        {controls.passToAgent ? ' (pass-through)' : ''}
      </span>
      <button
        type="button"
        disabled={releasing}
        onClick={() => void handleRelease()}
        style={{
          padding: '4px 10px',
          borderRadius: '999px',
          border: 'none',
          background: V.err,
          color: V.onpri || '#fff',
          fontSize: '10.5px',
          fontWeight: 700,
          letterSpacing: '.06em',
          cursor: releasing ? 'default' : 'pointer',
        }}
      >
        {releasing ? 'RELEASING…' : 'RELEASE CONTROLS'}
      </button>
    </div>
  );
}
