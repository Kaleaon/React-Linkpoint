import { Suspense, lazy, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { FLOATERS, CBTN } from '../theme/constants.js';
import { sideBorder, fullBorder } from '../theme/look.js';
import { app } from '../linkpoint/app';
import Icon from './Icon.jsx';
import ScreenBody from './ScreenBody.jsx';
import DesktopChrome from './DesktopChrome.jsx';
import World3D from '../screens/World3D.jsx';
import { formatHeading, useCameraState } from './cameraReadout.js';
import { deskKind, deskGeometry, floaterStyle, chipStyle } from '../theme/deskStyle.js';
import FormField from './FormField.jsx';
import WindowLayoutDialog from './WindowLayoutDialog.jsx';
import NotecardFloater from './NotecardFloater.jsx';
import ItemPropertiesFloater from './ItemPropertiesFloater.tsx';
import LandmarkFloater from './LandmarkFloater.jsx';
import TeleportHistoryFloater from './TeleportHistoryFloater.jsx';
import FloaterChrome from './FloaterChrome.tsx';
import CrystalLoader from './CrystalLoader.jsx';

const ScriptFloater = lazy(() => import('./ScriptFloater.jsx'));
const ScriptDebugFloater = lazy(() => import('./ScriptDebugFloater.jsx'));

// Ported from the `isFloat` block: desktop SL isn't a screen stack, it's N
// resizable windows over one scene (the `FLOATERS` window model — position,
// size, z-order and minimise all live in state). The currently-focused
// floater's real interactive screen content is overlaid on top of its
// window chrome via `shellStyle`; every other open floater just shows a
// read-only preview list built from the same data (`FBODY` in the source).
export default function FloatersDesktop() {
  const { state, actions } = useApp();
  const { V, t, ink } = useTheme();
  const kind = deskKind(t);
  const G = deskGeometry(kind);
  const DESKTOP_TOP = G.top;
  const DESKTOP_RAIL = G.rail;
  // Sweep floaters have a 10px cap down the left edge; Metro ones a 3px accent line on top.
  const btnRadius = kind === 'default' ? V.rs : 0;
  const bodyInsetX = kind === 'sweep' ? 10 : 0;
  const bodyInsetTop = kind === 'metro' ? 3 : 0;
  const [quickMsg, setQuickMsg] = useState('');
  const [showCamHud, setShowCamHud] = useState(true);
  const [voice, setVoice] = useState({
    state: app.voice.state,
    muted: app.voice.muted,
    message: '',
  });
  const [, setRuntimeRevision] = useState(0);
  const [layoutDialog, setLayoutDialog] = useState({
    isOpen: false,
    floaterId: '',
    section: 'all',
    triggerEl: null,
  });

  const openLayoutDialog = (floaterId, section = 'all', triggerEl = null) => {
    setLayoutDialog({
      isOpen: true,
      floaterId,
      section,
      triggerEl,
    });
  };

  const closeLayoutDialog = () => {
    setLayoutDialog((prev) => ({ ...prev, isOpen: false }));
  };

  useEffect(() => {
    const updateVoice = (next) => setVoice((current) => ({ ...current, ...next }));
    app.voice.on('state', updateVoice);
    return () => app.voice.off('state', updateVoice);
  }, []);

  useEffect(() => {
    const refresh = () => setRuntimeRevision((value) => value + 1);
    const worldEvents = ['region_changed', 'objects_changed', 'nearby_changed'];
    const protocolEvents = ['friends_loaded', 'friend_status', 'connected', 'disconnected'];
    worldEvents.forEach((event) => app.world.on(event, refresh));
    protocolEvents.forEach((event) => app.protocol.on(event, refresh));
    app.inventory.on('inventory_loaded', refresh);
    app.inventory.on('inventory_updated', refresh);
    app.notifications.on('notification_received', refresh);
    app.teleportHistory?.on?.('history_updated', refresh);
    app.ao?.on?.('change', refresh);
    return () => {
      worldEvents.forEach((event) => app.world.off(event, refresh));
      protocolEvents.forEach((event) => app.protocol.off(event, refresh));
      app.inventory.off('inventory_loaded', refresh);
      app.inventory.off('inventory_updated', refresh);
      app.notifications.off('notification_received', refresh);
      app.teleportHistory?.off?.('history_updated', refresh);
      app.ao?.off?.('change', refresh);
    };
  }, []);

  const fBody = buildFBody(state);

  const flScene = {
    position: 'absolute',
    inset: 0,
    overflow: 'hidden',
    cursor: 'grab',
    background:
      'linear-gradient(180deg,' +
      V.sky1 +
      ' 0%,' +
      V.sky2 +
      ' 52%,' +
      V.gnd +
      ' 52%,' +
      V.gnd2 +
      ' 100%)',
  };
  const currentRegion = (app.world?.region?.name || 'NO REGION DATA').toUpperCase();
  const avatarPos = app.world?.avatarPosition;
  const camera = useCameraState();
  const heading = formatHeading(camera);
  const regionRead = `${currentRegion}${avatarPos ? ` · ${Math.round(avatarPos[0])},${Math.round(avatarPos[1])},${Math.round(avatarPos[2])}` : ''}${heading ? ` · ${heading}` : ''}`;

  const openFloaters = FLOATERS.filter((f) => state.flOpen[f.id] && !state.flMin[f.id]);
  const extraPropertyWindows = Object.values(state.itemPropertiesWindows || {}).filter(
    (win) => win && win.windowId !== 'ItemPropertiesFloater' && state.flOpen[win.windowId],
  );
  const isCustomFloater =
    state.screen === 'Notecard' ||
    state.screen === 'ScriptEditor' ||
    state.screen === 'ScriptDebug' ||
    state.screen === 'CreateLandmark' ||
    state.screen === 'Teleport History' ||
    String(state.screen || '').startsWith('ItemPropertiesFloater');
  const flFocused =
    !isCustomFloater && state.flOpen[state.screen] && !state.flMin[state.screen]
      ? actions.flR(state.screen)
      : null;

  const sendQuickChat = async (e) => {
    e?.preventDefault();
    const text = quickMsg.trim();
    if (!text) return;
    try {
      if (app.auth.isLoggedIn()) {
        await app.chat.sendMessage(text, 0, 1);
      } else {
        actions.notify('Connect to a grid to chat.');
      }
    } catch (err) {
      actions.notify('Chat error: ' + (err.message || String(err)));
    }
    setQuickMsg('');
  };

  const voiceActionLabel =
    voice.state === 'connected'
      ? voice.muted
        ? 'Unmute Microphone'
        : 'Mute Microphone'
      : 'Connect Voice Microphone';

  const handleVoiceToggle = () => {
    if (voice.state === 'connected') {
      app.voice.setMuted(!voice.muted);
    } else {
      void app.voice.connect({ grid: app.auth.user?.grid }).catch(() => {});
    }
  };

  return (
    <div
      data-layout={kind === 'sweep' ? 'sweep' : state.layout}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: V.bg }}
    >
      <div onClick={() => state.menu && actions.setMenu(null)} style={flScene}>
        {/* Desktop uses the same live WebGL scene and simulator object stream as
            mobile. Floaters and desktop chrome remain layered above it. */}
        <World3D desktopBackdrop />
        <div
          style={{
            position: 'absolute',
            left: '14px',
            bottom: '52px',
            display: 'flex',
            alignItems: 'center',
            height: '24px',
            padding: '0 11px',
            background: V.surf,
            color: V.ink2,
            font: '500 10px/1 ' + t.font,
            letterSpacing: '.08em',
            borderLeft: '5px solid ' + V.sec2,
          }}
        >
          {regionRead}
        </div>

        {/* Firestorm Camera & Orbit HUD Overlay */}
        {showCamHud && (
          <div
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              right: '16px',
              bottom: G.dock + 12 + 'px',
              padding: '8px',
              background: V.surf,
              ...(kind === 'sweep'
                ? {
                    ...sideBorder('Left', '10px', V.pri),
                    borderRadius: 0,
                    boxShadow: 'none',
                  }
                : kind === 'metro'
                  ? { ...sideBorder('Top', '3px', V.pri), borderRadius: 0, boxShadow: 'none' }
                  : {
                      ...fullBorder('1px', V.outv),
                      borderRadius: V.rp,
                      boxShadow: '0 12px 32px rgba(0,0,0,0.5)',
                    }),
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              zIndex: 20,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                borderBottom: '1px solid ' + V.outv,
                paddingBottom: '4px',
              }}
            >
              <span style={{ font: '600 9px/1 ' + t.dfont, color: V.ink2, letterSpacing: '.08em' }}>
                CAMERA CONTROLS
              </span>
              <button
                type="button"
                onClick={() => setShowCamHud(false)}
                aria-label="Close Camera Controls"
                style={{
                  cursor: 'pointer',
                  color: V.ink2,
                  fontSize: '12px',
                  lineHeight: 1,
                  minWidth: '24px',
                  minHeight: '24px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'none',
                  border: 'none',
                  padding: 0,
                }}
              >
                &times;
              </button>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 24px)',
                gap: '3px',
                justifyContent: 'center',
              }}
            >
              <button
                type="button"
                onClick={() => app.world.rotateCamera(8, 0)}
                style={{
                  height: '24px',
                  background: V.surf2,
                  border: '1px solid ' + V.outv,
                  color: V.ink,
                  borderRadius: btnRadius,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Orbit Up"
              >
                <Icon name="chevron-up" size={12} />
              </button>
              <button
                type="button"
                onClick={() => app.world.toggleCameraMode()}
                style={{
                  height: '24px',
                  background: V.pri,
                  border: '1px solid ' + V.pri,
                  color: ink(V.pri, [V.bg, V.onpri, V.ink]),
                  borderRadius: btnRadius,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  font: '600 8px/1 ' + t.dfont,
                }}
                aria-label="Toggle Mode"
              >
                {camera?.mode === 'first-person' ? 'LOOK' : 'ORB'}
              </button>
              <button
                type="button"
                onClick={() => app.world.rotateCamera(-8, 0)}
                style={{
                  height: '24px',
                  background: V.surf2,
                  border: '1px solid ' + V.outv,
                  color: V.ink,
                  borderRadius: btnRadius,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Orbit Down"
              >
                <Icon name="chevron-down" size={12} />
              </button>
              <button
                type="button"
                onClick={() => app.world.rotateCamera(0, -10)}
                style={{
                  height: '24px',
                  background: V.surf2,
                  border: '1px solid ' + V.outv,
                  color: V.ink,
                  borderRadius: btnRadius,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Orbit Left"
              >
                <Icon name="chevron-left" size={12} />
              </button>
              <button
                type="button"
                onClick={() => {
                  app.world.setCameraPreset(
                    camera?.mode === 'first-person' ? 'first-person' : 'rear',
                  );
                }}
                style={{
                  height: '24px',
                  background: V.surf2,
                  border: '1px solid ' + V.outv,
                  color: V.ink,
                  borderRadius: btnRadius,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Reset View"
              >
                <Icon name="rotate-ccw" size={11} />
              </button>
              <button
                type="button"
                onClick={() => app.world.rotateCamera(0, 10)}
                style={{
                  height: '24px',
                  background: V.surf2,
                  border: '1px solid ' + V.outv,
                  color: V.ink,
                  borderRadius: btnRadius,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Orbit Right"
              >
                <Icon name="chevron-right" size={12} />
              </button>
            </div>
          </div>
        )}
      </div>

      <DesktopChrome />

      {openFloaters.map((f) => {
        if (f.id === 'Notecard') {
          return <NotecardFloater key={f.id} onOpenLayoutDialog={openLayoutDialog} />;
        }
        if (f.id === 'CreateLandmark') {
          return <LandmarkFloater key={f.id} onOpenLayoutDialog={openLayoutDialog} />;
        }
        if (f.id === 'Teleport History') {
          return <TeleportHistoryFloater key={f.id} onOpenLayoutDialog={openLayoutDialog} />;
        }
        if (f.id === 'ScriptEditor') {
          return (
            <Suspense key={f.id} fallback={<CrystalLoader size={28} />}>
              <ScriptFloater onOpenLayoutDialog={openLayoutDialog} />
            </Suspense>
          );
        }
        if (f.id === 'ScriptDebug') {
          return (
            <Suspense key={f.id} fallback={<CrystalLoader size={28} />}>
              <ScriptDebugFloater onOpenLayoutDialog={openLayoutDialog} />
            </Suspense>
          );
        }
        if (f.id === 'ItemPropertiesFloater') {
          return (
            <ItemPropertiesFloater
              key={f.id}
              windowId={f.id}
              onOpenLayoutDialog={openLayoutDialog}
            />
          );
        }
        const r = actions.flR(f.id);
        const act = f.id === state.screen;
        const rows = act ? null : fBody[f.id] || [];
        const isMaximized = !!state.flMax?.[f.id];
        const totalW =
          typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1440;
        const availW = Math.max(216, totalW - G.rail);
        return (
          <FloaterChrome
            key={f.id}
            floaterId={f.id}
            title={f.title}
            icon={f.icon}
            active={act}
            isMaximized={isMaximized}
            rect={r}
            availW={availW}
            minWidth={f.minW || 216}
            zIndex={act ? 60 : 10 + Math.max(0, state.flZ.indexOf(f.id))}
            resizeZIndex={10}
            includeSrOnlyResizeButton
            onFocus={() => actions.flFocus(f.id)}
            onStartDrag={(e) => actions.flDrag(f.id, e, 'move')}
            onMove={(dx, dy) => actions.flMove(f.id, dx, dy)}
            onSnap={(mode) => actions.flSnap(f.id, mode)}
            onMinimize={() => actions.flToggle(f.id)}
            onClose={() => actions.flClose(f.id)}
            onStartResize={(e) => actions.flDrag(f.id, e, 'size')}
            onResize={(dw, dh) => actions.flResize(f.id, dw, dh)}
            onOpenLayoutDialog={openLayoutDialog}
          >
            {rows ? (
              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1px',
                  background: V.bg,
                }}
              >
                {rows.map((row, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      minHeight: '26px',
                      padding: '0 10px',
                      background: V.surf,
                    }}
                  >
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        font: '400 11.5px/1.2 ' + t.font,
                        color: V.ink,
                        overflow: 'hidden',
                        whiteSpace: 'nowrap',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {row.a}
                    </span>
                    <span style={{ flex: 'none', font: '400 10px/1 ' + t.font, color: V.ink2 }}>
                      {row.b}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ flex: 1, minHeight: 0, background: 'transparent' }} />
            )}
          </FloaterChrome>
        );
      })}

      {extraPropertyWindows
        .filter((win) => !state.flMin[win.windowId])
        .map((win) => (
          <ItemPropertiesFloater
            key={win.windowId}
            windowId={win.windowId}
            onOpenLayoutDialog={openLayoutDialog}
          />
        ))}

      {flFocused ? (
        <div
          style={{
            position: 'absolute',
            left: flFocused.x + DESKTOP_RAIL + bodyInsetX + 'px',
            top: flFocused.y + DESKTOP_TOP + G.bar + bodyInsetTop + 'px',
            width: flFocused.w - bodyInsetX + 'px',
            height: flFocused.h - G.bar - bodyInsetTop + 'px',
            display: 'flex',
            minWidth: 0,
            overflow: 'hidden',
            background: V.surf,
            ...floaterStyle(kind, { V, t, act: true, ink }).bodyBorder,
            borderBottomLeftRadius: kind === 'default' ? V.rp : 0,
            borderBottomRightRadius: kind === 'default' ? V.rp : 0,
            boxSizing: 'border-box',
            zIndex: 50,
          }}
        >
          <ScreenBody />
        </div>
      ) : null}

      {/* Firestorm Desktop Taskbar & Nearby Quick-Chat Dock */}
      <div
        className="quick-chat-dock"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: G.dock + 'px',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          padding: '0 8px',
          background:
            'var(--chat-bg-scrim, ' +
            (kind === 'default' || kind === 'sweep' ? V.surf : V.bg) +
            ')',
          borderTop:
            kind === 'sweep'
              ? '6px solid ' + V.pri
              : kind === 'metro'
                ? 'none'
                : '1px solid ' + V.outv,
          borderTopRightRadius: 0,
          zIndex: 60,
        }}
      >
        {/* Persistent Firestorm Nearby Quick Chat Input Bar */}
        <form
          onSubmit={sendQuickChat}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            minWidth: '260px',
            maxWidth: '340px',
          }}
        >
          <FormField label="Nearby Chat" style={{ flex: 1 }}>
            <input
              type="text"
              value={quickMsg}
              onChange={(e) => setQuickMsg(e.target.value)}
              placeholder="Nearby Chat..."
              aria-label="Nearby Chat"
              className="chat-input-field search-input"
              style={{
                width: '100%',
                height: '26px',
                padding: '0 8px',
                background: 'var(--chat-bg-scrim, ' + V.bg + ')',
                color: 'var(--chat-text, ' + V.ink + ')',
                border: '1px solid ' + V.outv,
                borderRadius: kind === 'default' ? V.rs : 0,
                font: '400 11px/1 ' + t.font,
              }}
            />
          </FormField>
          <button
            type="submit"
            style={{
              height: '26px',
              padding: '0 10px',
              background: V.pri,
              color: ink(V.pri, [V.bg, V.onpri, V.ink]),
              border: 'none',
              borderRadius: kind === 'default' ? V.rs : 0,
              font: kind === 'metro' ? '300 12px/1 ' + t.dfont : '700 9.5px/1 ' + t.dfont,
              letterSpacing: kind === 'metro' ? '0' : '.12em',
              textTransform: kind === 'metro' ? 'lowercase' : 'none',
              cursor: 'pointer',
              flex: 'none',
            }}
          >
            SAY
          </button>
        </form>

        <div style={{ width: '1px', height: '20px', background: V.outv, margin: '0 2px' }} />

        {FLOATERS.filter((f) => state.flOpen[f.id]).map((f) => {
          const min = !!state.flMin[f.id];
          const act = f.id === state.screen && !min;
          const chipLabel =
            f.id === 'ItemPropertiesFloater' &&
            state.itemPropertiesWindows?.ItemPropertiesFloater?.title
              ? state.itemPropertiesWindows.ItemPropertiesFloater.title
              : f.title;
          return (
            <button
              key={f.id}
              type="button"
              data-floater-chip={f.id}
              aria-pressed={act}
              onClick={() => actions.flToggle(f.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  actions.flToggle(f.id);
                }
              }}
              style={{
                flex: 'none',
                whiteSpace: 'nowrap',
                ...chipStyle(kind, { V, t, on: act, ink, dim: min }),
              }}
            >
              {chipLabel}
            </button>
          );
        })}

        {extraPropertyWindows.map((win) => {
          const min = !!state.flMin[win.windowId];
          const act = win.windowId === state.screen && !min;
          return (
            <button
              key={win.windowId}
              type="button"
              data-floater-chip={win.windowId}
              aria-pressed={act}
              onClick={() => actions.flToggle(win.windowId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  actions.flToggle(win.windowId);
                }
              }}
              style={{
                flex: 'none',
                whiteSpace: 'nowrap',
                ...chipStyle(kind, { V, t, on: act, ink, dim: min }),
              }}
            >
              {win.title || 'Item Properties'}
            </button>
          );
        })}

        <div style={{ flex: 1, minWidth: '8px' }} />

        {/* Microphone / Voice Control */}
        <button
          type="button"
          aria-label={voiceActionLabel}
          aria-pressed={voice.state === 'connected' && !voice.muted}
          title={voiceActionLabel}
          onClick={handleVoiceToggle}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleVoiceToggle();
            }
          }}
          style={{
            flex: 'none',
            whiteSpace: 'nowrap',
            cursor: 'pointer',
            ...chipStyle(kind, { V, t, on: voice.state === 'connected' && !voice.muted, ink }),
          }}
        >
          <Icon
            name={voice.state === 'connected' && voice.muted ? 'mic-off' : 'mic'}
            size={13}
            aria-hidden="true"
          />
          {voice.state === 'connected' ? (voice.muted ? 'MIC MUTED' : 'MIC LIVE') : 'JOIN VOICE'}
        </button>

        {/* Toggle Camera HUD Button */}
        <button
          type="button"
          aria-pressed={showCamHud}
          onClick={() => setShowCamHud((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setShowCamHud((v) => !v);
            }
          }}
          style={{
            flex: 'none',
            whiteSpace: 'nowrap',
            ...chipStyle(kind, { V, t, on: showCamHud, ink }),
          }}
          title="Toggle Camera HUD"
        >
          <Icon name="video" size={12} aria-hidden="true" />
          CAM HUD
        </button>

        {state.cDock.map((k) => {
          const b = CBTN[k],
            lit =
              k === 'ao'
                ? Boolean(app.ao?.enabled || (state.flOpen.AO && !state.flMin.AO))
                : !!state.cTog[k],
            dis = !!b.off;
          return (
            <button
              key={k}
              type="button"
              disabled={dis}
              aria-pressed={lit}
              onClick={() => {
                if (!dis) actions.cPress(k);
              }}
              onKeyDown={(e) => {
                if (dis) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  actions.cPress(k);
                }
              }}
              style={{
                flex: 'none',
                whiteSpace: 'nowrap',
                ...chipStyle(kind, { V, t, on: lit, ink, dim: dis }),
                cursor: dis ? 'not-allowed' : 'pointer',
              }}
            >
              <Icon name={b.icon} size={13} aria-hidden="true" />
              {b.label}
            </button>
          );
        })}
      </div>

      <WindowLayoutDialog
        isOpen={layoutDialog.isOpen}
        onClose={closeLayoutDialog}
        floaterId={layoutDialog.floaterId}
        initialSection={layoutDialog.section}
        triggerEl={layoutDialog.triggerEl}
      />
    </div>
  );
}

// Ported from `FBODY` — unfocused floaters keep ticking with real data, not
// placeholders.
function buildFBody(state) {
  const friends = app.friends?.getFriends?.() || [];
  const groups = app.groups?.getGroups?.() || [];
  const invFolders = Array.from(app.inventory?.folders?.values() || []);
  const chatMessages = app.chat?.messages || [];
  const nearby = app.world?.nearbyUsers || [];
  const rlv = app.rlv?.handler;
  const rlvOn = Boolean(rlv?.isEnabled());
  const hideLoc = rlvOn && !rlv.canShowLocation();
  const hideMap = rlvOn && (!rlv.canShowWorldMap() || !rlv.canShowLocation());
  const hideNearby = rlvOn && !rlv.canShowNearbyAgents();
  const hideInv = rlvOn && !rlv.canShowInventory();
  const maskName = (id, name) =>
    rlvOn && !rlv.canShowName(id || '') ? rlv.anonym(name || id || 'Resident') : name;

  return {
    Chat: chatMessages.slice(-6).map((m) => ({
      a: `${m.sender || 'Resident'}: ${m.text || ''}`,
      b: new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    })),
    Radar: hideNearby
      ? []
      : nearby.slice(0, 8).map((r) => ({
          a: maskName(r.id, r.name || `Resident ${r.id.slice(0, 8)}`),
          b: `${Math.round(r.distance || 0)}m`,
        })),
    Friends: friends.slice(0, 12).map((r) => ({
      a: maskName(r.id, r.name),
      b: r.onlineStatus || 'offline',
    })),
    Inventory: hideInv
      ? []
      : invFolders.slice(0, 10).map((n) => ({
          a: n.name,
          b: `${(n.children || []).length} items`,
        })),
    Map: hideMap
      ? []
      : app.world?.region
        ? [
            {
              a: app.world.region.name || 'Current region',
              b: Number.isFinite(app.world.region.x)
                ? `${app.world.region.x}, ${app.world.region.y}`
                : 'coordinates unavailable',
            },
          ]
        : [],
    Profile: [
      {
        a: app.auth.user?.fullName || 'Not connected',
        b: app.auth.isLoggedIn() ? 'online' : 'offline',
      },
      { a: 'Region', b: hideLoc ? '(Hidden region)' : app.world?.region?.name || 'not supplied' },
      { a: 'Grid', b: app.auth.user?.grid || 'not connected' },
      { a: 'Groups', b: String(groups.length) },
    ],
    Groups: groups.map((g) => ({ a: g.name, b: g.title || 'Member' })),
    Notices: (app.notifications?.items || []).map((item) => ({
      a: item.title || item.message,
      b: item.type || '',
    })),
    Teleport: (app.teleportHistory?.entries || []).slice(0, 8).map((entry) => ({
      a: hideLoc
        ? '(Hidden region)'
        : entry.parcelName
          ? `${entry.regionName} · ${entry.parcelName}`
          : entry.regionName,
      b: hideLoc
        ? '(Hidden)'
        : entry.position
          ? `${Math.round(entry.position[0])},${Math.round(entry.position[1])},${Math.round(entry.position[2])}`
          : '—',
    })),
    Settings: [
      { a: 'Connection', b: app.protocol.connected ? 'connected' : 'disconnected' },
      { a: 'Resident', b: app.auth.user?.fullName || 'not connected' },
      { a: 'Region', b: hideLoc ? '(Hidden region)' : app.world?.region?.name || 'not supplied' },
    ],
    Diagnostics: [
      { a: 'Connection', b: app.protocol.connected ? 'connected' : 'disconnected' },
      { a: 'Capabilities', b: String(Object.keys(app.protocol.capabilities || {}).length) },
    ],
    AO: [
      { a: 'Overrider', b: app.ao?.enabled ? 'enabled' : 'disabled' },
      { a: 'Profile', b: app.ao?.getActiveProfile?.()?.name || '—' },
      { a: 'Locomotion', b: app.ao?.getSnapshot?.()?.currentStateLabel || 'Standing' },
      { a: 'Active Pose', b: app.ao?.getSnapshot?.()?.activeAnimationName || 'Default Linden' },
    ],
  };
}
