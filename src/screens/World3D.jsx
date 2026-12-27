import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import { app } from '../linkpoint/app';
import { slBridge } from '../linkpoint/sl-bridge';
import { Utils } from '../linkpoint/utils';
import { isTypingTarget } from '../linkpoint/keyboard-motion';
import { useKeybindings } from '../context/KeybindingsContext.tsx';
import ViewportCanvas from '../components/ViewportCanvas';
import HudControls from './HudControls.jsx';
import TouchTarget from '../components/TouchTarget.tsx';
import FocusRing from '../components/FocusRing.tsx';
import SyncActionButton from '../components/SyncActionButton.tsx';
import SecondaryViewLoader from '../components/SecondaryViewLoader.tsx';
import MobileOverlayControls from '../components/MobileOverlayControls.tsx';
import OutfitCarouselDrawer from '../components/OutfitCarouselDrawer.tsx';
import AccessibleChatLog from '../components/AccessibleChatLog.jsx';
import MediaControlsOverlay from '../components/MediaControlsOverlay.jsx';
import Icon from '../components/Icon.jsx';
import { useCameraState } from '../components/cameraReadout';
import { useSpatialAnnouncer } from '../hooks/useSpatialAnnouncer';
import { useRlvState, maskRlvName, RLV_STRINGS } from '../hooks/useRlvState.ts';
import { liveRegionAnnouncer } from '../services/LiveRegionAnnouncer';

export default function World3D({ desktopBackdrop = false }) {
  const { V, t } = useTheme();
  const rlv = useRlvState();
  const { matchesBinding } = useKeybindings();
  const canvasRef = useRef(null);
  const sectionRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [position, setPosition] = useState([0, 0, 0]);
  const [objectCount, setObjectCount] = useState(app.world.objects.length);
  const [cameraPreset, setCameraPreset] = useState('rear');
  const [selection, setSelection] = useState(app.world.selectedObject);
  const [interactionMode, setInteractionModeState] = useState(() => app.world.getInteractionMode());
  const [chatMessages, setChatMessages] = useState(() => app.chat.messages);
  const [voice, setVoice] = useState({
    state: app.voice.state,
    muted: app.voice.muted,
    message: '',
  });
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1024,
  );
  const [showOutfitDrawer, setShowOutfitDrawer] = useState(false);
  const [drawerOutfits, setDrawerOutfits] = useState({
    outfits: [],
    message: 'Loading your outfits…',
  });

  // The outfit drawer lists what the grid says you wear plus your saved outfits; it is read when the drawer opens.
  useEffect(() => {
    if (!showOutfitDrawer) return;
    let active = true;
    if (!app.auth.isLoggedIn()) {
      setDrawerOutfits({ outfits: [], message: 'Connect to a grid to see your outfits.' });
      return;
    }
    setDrawerOutfits({ outfits: [], message: 'Loading your outfits…' });
    app
      .loadOutfit()
      .then((result) => {
        if (!active) return;
        const saved = (result?.outfits || []).map((outfit) => ({
          id: outfit.id,
          name: outfit.name,
          category: 'Saved Outfit',
          worn: false,
        }));
        setDrawerOutfits({
          outfits: [
            {
              id: 'current-outfit',
              name: 'Current outfit',
              category: 'Active Outfit',
              worn: true,
              itemCount: (result?.items || []).length,
            },
            ...saved,
          ],
          message: '',
        });
      })
      .catch((error) => {
        if (active)
          setDrawerOutfits({
            outfits: [],
            message: `Your outfits could not be loaded: ${error instanceof Error ? error.message : 'unknown error'}`,
          });
      });
    return () => {
      active = false;
    };
  }, [showOutfitDrawer]);

  useEffect(() => {
    const handleResize = () =>
      setViewportWidth(sectionRef.current?.clientWidth || window.innerWidth);
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    if (sectionRef.current) observer?.observe(sectionRef.current);
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    const updateRenderer = ({ ready, message }) => {
      setReady(ready);
      setError(message || '');
    };
    app.world.on('renderer_state', updateRenderer);
    return () => app.world.off('renderer_state', updateRenderer);
  }, []);

  const isSmallViewport = viewportWidth < 480;
  const isCompactViewport = viewportWidth < 1000;
  const isDesktopViewport = viewportWidth >= 768;

  useEffect(() => {
    const updateVoice = (next) => setVoice((current) => ({ ...current, ...next }));
    app.voice.on('state', updateVoice);
    return () => app.voice.off('state', updateVoice);
  }, []);

  // Overlay visibility controls
  const [showOverlays, setShowOverlays] = useState(true);
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(true);
  const [showChatOverlay, setShowChatOverlay] = useState(false);
  const [showDpad, setShowDpad] = useState(true);
  const [panMode, setPanModeState] = useState(() => app.world.getPanMode?.() || false);

  const refresh = useCallback(
    () => setPosition(app.world.camera3d?.position.map(Math.round) || [0, 0, 0]),
    [],
  );

  const toggleOverlays = useCallback(() => {
    setShowOverlays((prev) => !prev);
  }, []);

  const handleResetView = useCallback(() => {
    app.world.resetCamera?.();
    refresh();
    const camera = app.world.getCameraState?.();
    const posStr = camera?.position ? camera.position.map(Math.round).join(', ') : '128, 128, 25';
    liveRegionAnnouncer.announce(`Camera reset to default view at position ${posStr}`, 'polite');
  }, [refresh]);

  const handleTogglePan = useCallback(() => {
    const next = app.world.togglePanMode?.();
    setPanModeState(!!next);
  }, []);

  useEffect(() => {
    const onPanMode = (enabled) => setPanModeState(enabled);
    app.world.on('pan_mode_changed', onPanMode);
    return () => {
      app.world.off('pan_mode_changed', onPanMode);
    };
  }, []);

  // Listen to keyboard shortcut (H/h or custom binding to toggle overlays, Escape to deselect/toggle) and custom events
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (isTypingTarget(event.target) || event.defaultPrevented) return;

      if (matchesBinding(event, 'toggleOverlays')) {
        event.preventDefault();
        toggleOverlays();
      } else if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (selection) {
          event.preventDefault();
          app.world.selectObject(null);
          setSelection(null);
        } else if (!showOverlays) {
          setShowOverlays(true);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    app.world.on('toggle_overlays', toggleOverlays);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      app.world.off('toggle_overlays', toggleOverlays);
    };
  }, [toggleOverlays, selection, showOverlays, matchesBinding]);

  useEffect(() => {
    const updateChat = () => setChatMessages([...app.chat.messages]);
    app.chat.on('message_received', updateChat);
    app.chat.on('message_sent', updateChat);
    return () => {
      app.chat.off('message_received', updateChat);
      app.chat.off('message_sent', updateChat);
    };
  }, []);

  const spatialMessages = useMemo(() => {
    return chatMessages.filter((m) => m.type !== 'im' && m.type !== 'group').slice(-10);
  }, [chatMessages]);

  const [nearbyTypingUsers, setNearbyTypingUsers] = useState([]);
  useEffect(() => {
    const updateTyping = () => {
      const typing = (app.world?.nearbyUsers || []).filter((u) => u.typing);
      setNearbyTypingUsers(typing);
    };
    app.world?.on?.('nearby_changed', updateTyping);
    app.world?.on?.('typing_changed', updateTyping);
    updateTyping();
    return () => {
      app.world?.off?.('nearby_changed', updateTyping);
      app.world?.off?.('typing_changed', updateTyping);
    };
  }, []);

  const [, setAssetRevision] = useState(0);
  useEffect(() => {
    const bump = () => setAssetRevision((n) => n + 1);
    app.world.on('asset_error', bump);
    app.world.on('asset_errors_cleared', bump);
    return () => {
      app.world.off('asset_error', bump);
      app.world.off('asset_errors_cleared', bump);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const canvas = canvasRef.current;
    const updateObjects = (objects) => {
      if (active) setObjectCount(objects.length);
    };
    const updateCamera = (camera) => {
      if (active && camera) {
        setPosition(camera.position.map(Math.round));
        setCameraPreset(camera.preset);
      }
    };
    app.world.on('objects_changed', updateObjects);
    app.world.on('camera_changed', updateCamera);
    const updateSelection = (object) => {
      if (active) setSelection(object);
    };
    app.world.on('selection_changed', updateSelection);
    const updateInteractionMode = (mode) => {
      if (active) setInteractionModeState(mode);
    };
    app.world.on('interaction_mode_changed', updateInteractionMode);
    app.world
      .init(canvas)
      .then(() => {
        if (active) {
          setReady(!!app.world.graphics3d);
          refresh();
        }
      })
      .catch((reason) => {
        if (active)
          setError(reason instanceof Error ? reason.message : 'WebGL initialization failed');
      });
    return () => {
      active = false;
      app.world.off('objects_changed', updateObjects);
      app.world.off('camera_changed', updateCamera);
      app.world.off('selection_changed', updateSelection);
      app.world.off('interaction_mode_changed', updateInteractionMode);
      app.world.destroyRenderer(canvas);
    };
  }, []);

  const move = (forward, right, up = 0) => {
    app.world.moveCamera(right, forward, up);
    refresh();
  };
  const region =
    app.protocol.authReply?.sim_name ||
    app.protocol.authReply?.region_name ||
    app.world.region?.name ||
    'Region unavailable';

  const cameraState = useCameraState();
  useSpatialAnnouncer(cameraState, region);
  const dataStatus = app.world.getDataStatus();
  const button = {
    minWidth: 44,
    minHeight: 44,
    border: `1px solid ${V.outv}`,
    borderRadius: V.rs,
    background: V.surf,
    color: V.pri,
    cursor: 'pointer',
  };

  const handleRefreshScene = async () => {
    setIsSyncing(true);
    try {
      await app.world.retryFailedAssets();
      setObjectCount(app.world.objects.length);
      refresh();
    } catch (err) {
      console.warn('Refresh scene error:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  const sceneStyle = desktopBackdrop
    ? {
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: '#000',
      }
    : { flex: 1, minHeight: 0, position: 'relative', background: '#000' };

  return (
    <section ref={sectionRef} aria-label="3D world view" style={sceneStyle}>
      <ViewportCanvas
        ref={canvasRef}
        id={desktopBackdrop ? 'world-canvas-backdrop' : 'world-canvas'}
        regionName={rlv.canShowLocation ? region : RLV_STRINGS.hiddenRegion}
        position={rlv.canShowLocation ? position : [0, 0, 0]}
        onCameraMove={(forward, right, up) => move(forward, right, up)}
        onZoom={(delta) => {
          app.world.camera3d?.zoom(delta);
          refresh();
        }}
        onResetView={handleResetView}
        manageMovementKeys={false}
        onPan={(dx, dy) => {
          app.world.camera3d?.pan(-dx * 0.02, dy * 0.02);
          refresh();
        }}
        showOverlayControls={false}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          touchAction: 'none',
        }}
      />

      {/* Floating buttons when overlays are hidden to easily restore them */}
      {!desktopBackdrop && !showOverlays && (
        <div
          style={{ position: 'absolute', top: 14, right: 14, zIndex: 40, display: 'flex', gap: 8 }}
        >
          <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
            <TouchTarget
              minSize={44}
              aria-label="Reset Camera View"
              title="Reset Camera View"
              onClick={handleResetView}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                background: V.scrimBg,
                color: V.scrimInk,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                fontSize: 11,
                fontWeight: 700,
                backdropFilter: 'blur(6px)',
                cursor: 'pointer',
              }}
            >
              <Icon name="home" size={14} />
              <span>RESET</span>
            </TouchTarget>
          </FocusRing>
          <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
            <TouchTarget
              minSize={44}
              aria-label="Show 3D overlays"
              title="Show overlays (Shortcut: H)"
              onClick={toggleOverlays}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                background: V.scrimBg,
                color: V.scrimPri,
                border: `1px solid ${V.scrimPri}`,
                borderRadius: V.rs,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.5px',
                backdropFilter: 'blur(6px)',
                boxShadow: '0 4px 16px rgba(0, 0, 0, 0.6)',
                cursor: 'pointer',
              }}
            >
              <Icon name="eye" size={16} />
              <span>SHOW OVERLAYS (H)</span>
            </TouchTarget>
          </FocusRing>
        </div>
      )}

      {/* Overlays when enabled */}
      {!desktopBackdrop && showOverlays && (
        <>
          {/* Overhead Typing Status Banner */}
          {rlv.canShowNearbyAgents && nearbyTypingUsers.length > 0 && (
            <div
              role="status"
              aria-live="polite"
              style={{
                position: 'absolute',
                top: isCompactViewport ? 54 : 14,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 30,
                background: V.scrimBg,
                color: V.scrimInfo,
                border: `1px solid ${V.scrimInfo}`,
                borderRadius: V.rs || 6,
                padding: '4px 12px',
                fontSize: '11px',
                fontWeight: 600,
                backdropFilter: 'blur(4px)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                pointerEvents: 'none',
              }}
            >
              <span
                style={{
                  display: 'inline-block',
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: V.scrimInfo,
                }}
              />
              <span>
                {nearbyTypingUsers.length === 1
                  ? `${maskRlvName(nearbyTypingUsers[0].id, nearbyTypingUsers[0].name || 'Resident')} is typing…`
                  : `${nearbyTypingUsers.length} residents are typing…`}
              </span>
            </div>
          )}

          {/* Top-Right Quick Action Buttons */}
          <div
            style={{
              position: 'absolute',
              top: 12,
              right: 12,
              zIndex: 35,
              display: 'flex',
              gap: 6,
            }}
          >
            <FocusRing ringColor={V.pri} borderRadius={V.rs}>
              <TouchTarget
                minSize={44}
                aria-label="Reset Camera View"
                title="Reset View"
                onClick={handleResetView}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 8px',
                  background: V.scrimBg,
                  color: V.scrimInk,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  fontSize: 10,
                  fontWeight: 700,
                  backdropFilter: 'blur(4px)',
                  cursor: 'pointer',
                }}
              >
                <Icon name="home" size={13} />
                <span>RESET</span>
              </TouchTarget>
            </FocusRing>
            <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
              <TouchTarget
                minSize={44}
                aria-label="Hide 3D overlays"
                title="Hide all overlays (Shortcut: H)"
                onClick={toggleOverlays}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 8px',
                  background: V.scrimBg,
                  color: V.scrimPri,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  fontSize: 10,
                  fontWeight: 700,
                  backdropFilter: 'blur(4px)',
                  cursor: 'pointer',
                }}
              >
                <Icon name="eye-off" size={13} />
                <span>HIDE UI (H)</span>
              </TouchTarget>
            </FocusRing>
          </div>

          {/* Diagnostics Widget in Top-Left */}
          {showDiagnostics ? (
            diagnosticsExpanded ? (
              <output
                style={{
                  position: 'absolute',
                  left: 12,
                  top: isCompactViewport ? 280 : 66,
                  padding: 8,
                  maxWidth: 'min(280px, calc(100% - 24px))',
                  maxHeight: '38%',
                  overflowY: 'auto',
                  background: V.surf,
                  color: V.ink,
                  font: `400 10px/1.5 ${t.font}`,
                  borderRadius: V.rs,
                  border: `1px solid ${V.outv}`,
                  backdropFilter: 'blur(4px)',
                  zIndex: 25,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 4,
                  }}
                >
                  <strong>{region}</strong>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                      <TouchTarget
                        minSize={24}
                        padding="1px 4px"
                        aria-label="Collapse scene statistics"
                        title="Collapse details"
                        onClick={() => setDiagnosticsExpanded(false)}
                        style={{
                          background: 'transparent',
                          border: 0,
                          color: V.pri,
                          borderRadius: V.rs,
                          fontSize: 11,
                          fontWeight: 700,
                        }}
                      >
                        [−]
                      </TouchTarget>
                    </FocusRing>
                    <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                      <TouchTarget
                        minSize={24}
                        padding="1px 4px"
                        aria-label="Close scene statistics"
                        title="Close info"
                        onClick={() => setShowDiagnostics(false)}
                        style={{
                          background: 'transparent',
                          border: 0,
                          color: V.ink2,
                          borderRadius: V.rs,
                          fontSize: 11,
                        }}
                      >
                        ✕
                      </TouchTarget>
                    </FocusRing>
                  </div>
                </div>
                Pos: {position.join(', ')}
                <br />
                {dataStatus}
                {app.world.getAssetErrors().length > 0 && (
                  <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                    <TouchTarget
                      minSize={24}
                      padding="1px 6px"
                      onClick={handleRefreshScene}
                      title="Download the failed meshes and textures again"
                      style={{
                        marginLeft: 6,
                        fontSize: 11,
                        fontWeight: 700,
                        color: V.pri,
                        background: 'transparent',
                        border: `1px solid ${V.outv}`,
                        borderRadius: V.rs,
                      }}
                    >
                      RETRY
                    </TouchTarget>
                  </FocusRing>
                )}
                <br />
                {objectCount} simulator objects
                <br />
                <span
                  style={{ fontWeight: 700, color: interactionMode === 'navigate' ? V.pri : V.ink }}
                >
                  MODE: {interactionMode.toUpperCase()} (
                  {interactionMode === 'navigate' ? 'Raycast Disabled' : 'Raycast Active'}) ·{' '}
                  {panMode ? 'PAN' : 'ORBIT'}
                </span>
                <div style={{ marginTop: 6, opacity: 0.75 }}>
                  Mobile: 2-finger pan & pinch-zoom (spread: zoom in, pinch: zoom out) · 1-finger
                  orbit or pan
                  {isDesktopViewport && (
                    <>
                      <br />
                      Desktop: Drag: orbit · Shift-drag: pan · Wheel: zoom · WASD: move
                    </>
                  )}
                </div>
                <div style={{ marginTop: 4, opacity: 0.9 }}>
                  {interactionMode === 'navigate'
                    ? 'Switch to INTERACT mode to tap objects'
                    : 'Tap an object to inspect it'}
                </div>
                <div style={{ marginTop: 4 }}>
                  <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                    <SyncActionButton
                      type="button"
                      enhanced={false}
                      minSize={24}
                      padding="2px 8px"
                      onClick={handleRefreshScene}
                      loading={isSyncing}
                      disabled={!app.auth.isLoggedIn()}
                      iconName="rotate-cw"
                      size={14}
                      idleText="SYNC SCENE"
                      loadingText="SYNCING…"
                      title="Synchronize scene assets"
                      style={{
                        fontSize: '10px',
                        fontWeight: 700,
                        background: V.pri,
                        color: V.onpri,
                        border: 0,
                        borderRadius: V.rs,
                      }}
                    />
                  </FocusRing>
                </div>
                {!ready && !error ? (
                  <div style={{ marginTop: 4 }}>
                    <SecondaryViewLoader
                      as="span"
                      role="status"
                      layout="inline"
                      size={14}
                      label="Starting renderer…"
                      style={{ padding: 0 }}
                    />
                  </div>
                ) : null}
                {error ? (
                  <>
                    <br />
                    <span style={{ color: V.err }}>{error}</span>
                  </>
                ) : null}
              </output>
            ) : (
              <output
                style={{
                  position: 'absolute',
                  left: 12,
                  top: isCompactViewport ? 66 : 12,
                  maxWidth: isCompactViewport ? 'calc(100% - 24px)' : 'calc(50% - 220px)',
                  minHeight: 44,
                  boxSizing: 'border-box',
                  padding: '4px 8px',
                  background: V.scrimBg,
                  color: V.scrimInk,
                  font: `400 10px/1.4 ${t.font}`,
                  borderRadius: V.rs,
                  border: `1px solid ${V.outv}`,
                  backdropFilter: 'blur(4px)',
                  zIndex: 25,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <strong>{region}</strong> · {position.join(', ')}
                </span>
                {!ready && !error ? (
                  <SecondaryViewLoader
                    as="span"
                    role="status"
                    layout="inline"
                    size={12}
                    label="Starting renderer…"
                    style={{ padding: 0, gap: 4, fontSize: 10 }}
                  />
                ) : null}
                <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
                  <TouchTarget
                    minSize={24}
                    padding="2px 4px"
                    aria-label="Expand scene statistics"
                    title="Expand details"
                    onClick={() => setDiagnosticsExpanded(true)}
                    style={{
                      background: 'transparent',
                      border: 0,
                      color: V.scrimPri,
                      borderRadius: V.rs,
                      fontSize: 10,
                      fontWeight: 700,
                    }}
                  >
                    [+]
                  </TouchTarget>
                </FocusRing>
                <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
                  <TouchTarget
                    minSize={24}
                    padding="2px 4px"
                    aria-label="Hide scene statistics"
                    title="Hide"
                    onClick={() => setShowDiagnostics(false)}
                    style={{
                      background: 'transparent',
                      border: 0,
                      color: V.scrimInk2,
                      borderRadius: V.rs,
                      fontSize: 10,
                    }}
                  >
                    ✕
                  </TouchTarget>
                </FocusRing>
              </output>
            )
          ) : (
            <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
              <TouchTarget
                minSize={44}
                aria-label="Show scene information"
                title="Show scene info"
                onClick={() => setShowDiagnostics(true)}
                style={{
                  position: 'absolute',
                  left: 12,
                  top: isCompactViewport ? 66 : 12,
                  zIndex: 22,
                  background: V.scrimBg,
                  color: V.scrimPri,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  padding: '4px 6px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 10,
                  cursor: 'pointer',
                }}
              >
                <Icon name="info" size={13} />
                <span>INFO</span>
              </TouchTarget>
            </FocusRing>
          )}

          {/* Mode Selector Top-Center */}
          <div
            aria-label="Viewport interaction mode"
            data-testid="interaction-mode-selector"
            style={{
              position: 'absolute',
              left: isCompactViewport ? 12 : '50%',
              right: isCompactViewport ? 12 : undefined,
              transform: isCompactViewport ? undefined : 'translateX(-50%)',
              top: isCompactViewport ? 118 : 12,
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 4,
              background: V.scrimBg,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              padding: 3,
              backdropFilter: 'blur(4px)',
              zIndex: 24,
            }}
          >
            <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
              <TouchTarget
                minSize={24}
                padding="4px 8px"
                aria-pressed={interactionMode === 'navigate'}
                aria-label="Navigate Mode"
                onClick={() => app.world.setInteractionMode('navigate')}
                style={{
                  ...button,
                  minWidth: 24,
                  background: interactionMode === 'navigate' ? V.pri : 'transparent',
                  color: interactionMode === 'navigate' ? V.onpri : V.scrimInk,
                  fontSize: 10,
                  fontWeight: 700,
                  borderRadius: V.rs,
                  border: 0,
                }}
              >
                NAVIGATE
              </TouchTarget>
            </FocusRing>
            <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
              <TouchTarget
                minSize={24}
                padding="4px 8px"
                aria-pressed={interactionMode === 'interact'}
                aria-label="Interact Mode"
                onClick={() => app.world.setInteractionMode('interact')}
                style={{
                  ...button,
                  minWidth: 24,
                  background: interactionMode === 'interact' ? V.pri : 'transparent',
                  color: interactionMode === 'interact' ? V.onpri : V.scrimInk,
                  fontSize: 10,
                  fontWeight: 700,
                  borderRadius: V.rs,
                  border: 0,
                }}
              >
                INTERACT
              </TouchTarget>
            </FocusRing>
            <div style={{ width: 1, height: 16, background: V.outv, margin: '0 2px' }} />
            <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
              <TouchTarget
                minSize={24}
                padding="4px 6px"
                aria-pressed={!panMode}
                aria-label="Orbit View Mode"
                title="1-finger drag orbits view"
                onClick={() => app.world.setPanMode?.(false)}
                style={{
                  ...button,
                  minWidth: 24,
                  background: !panMode ? V.pri : 'transparent',
                  color: !panMode ? V.onpri : V.scrimInk,
                  fontSize: 10,
                  fontWeight: 700,
                  borderRadius: V.rs,
                  border: 0,
                }}
              >
                ORBIT
              </TouchTarget>
            </FocusRing>
            <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
              <TouchTarget
                minSize={24}
                padding="4px 6px"
                aria-pressed={panMode}
                aria-label="Pan View Mode"
                title="1-finger drag pans view"
                onClick={() => app.world.setPanMode?.(true)}
                style={{
                  ...button,
                  minWidth: 24,
                  background: panMode ? V.pri : 'transparent',
                  color: panMode ? V.onpri : V.scrimInk,
                  fontSize: 10,
                  fontWeight: 700,
                  borderRadius: V.rs,
                  border: 0,
                }}
              >
                PAN
              </TouchTarget>
            </FocusRing>
          </div>

          {/* Selected Object Inspector */}
          {selection && (
            <aside
              aria-label="Selected object"
              style={{
                position: 'absolute',
                right: 14,
                top: 50,
                width: 220,
                padding: 10,
                color: V.ink,
                background: V.surf,
                border: `1px solid ${V.pri}`,
                borderRadius: V.rs,
                boxShadow: '0 8px 24px #0008',
                font: `400 11px/1.4 ${t.font}`,
                zIndex: 28,
              }}
            >
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span
                  style={{ color: V.pri, fontWeight: 800, letterSpacing: '.08em', fontSize: 9 }}
                >
                  SELECTED
                </span>
                <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                  <TouchTarget
                    minSize={24}
                    padding="2px 4px"
                    aria-label="Deselect object"
                    title="Deselect (Escape)"
                    onClick={() => {
                      setSelection(null);
                      app.world.selectObject(null);
                    }}
                    style={{
                      background: 'transparent',
                      border: 0,
                      color: V.ink2,
                      borderRadius: V.rs,
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    ✕
                  </TouchTarget>
                </FocusRing>
              </div>
              <strong style={{ display: 'block', marginTop: 3 }}>
                {selection.name || selection.id || 'Simulator object'}
              </strong>
              <span style={{ opacity: 0.7 }}>
                {selection.shape || (selection.avatar ? 'Avatar' : 'Object')} ·{' '}
                {selection.distance?.toFixed?.(1) || '—'} m
              </span>
              <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                <TouchTarget
                  minSize={24}
                  onClick={() => app.world.focusSelectedObject()}
                  style={{
                    ...button,
                    width: '100%',
                    minHeight: 32,
                    marginTop: 8,
                    background: V.pri,
                    color: V.onpri,
                    fontSize: 10,
                  }}
                >
                  FOCUS CAMERA
                </TouchTarget>
              </FocusRing>
              {!selection.avatar && app.auth.isLoggedIn() ? (
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                    <TouchTarget
                      minSize={24}
                      onClick={() => void app.world.touchSelected()}
                      style={{ ...button, flex: 1, minHeight: 32, fontSize: 10 }}
                    >
                      TOUCH
                    </TouchTarget>
                  </FocusRing>
                  <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                    <TouchTarget
                      minSize={24}
                      onClick={() =>
                        void app.protocol.sit(selection.id).catch((error) =>
                          app.world.emit('action_failed', {
                            action: 'sit',
                            message: error instanceof Error ? error.message : 'Sit failed',
                          }),
                        )
                      }
                      style={{ ...button, flex: 1, minHeight: 32, fontSize: 10 }}
                    >
                      SIT
                    </TouchTarget>
                  </FocusRing>
                </div>
              ) : null}
            </aside>
          )}

          {/* Mobile Overlay Controls (D-pad, camera presets, side toolbars) */}
          <MobileOverlayControls
            style={{ paddingTop: isCompactViewport ? 174 : 70 }}
            cameraPreset={cameraPreset}
            onCameraChange={(preset) => {
              app.world.setCameraPreset(preset);
              setCameraPreset(preset);
              refresh();
            }}
            onMove={move}
            onRefreshScene={handleRefreshScene}
            showDpad={showDpad}
            onToggleDpad={() => setShowDpad((prev) => !prev)}
            panMode={panMode}
            onTogglePan={handleTogglePan}
            onResetView={handleResetView}
            onOpenChat={() => setShowChatOverlay((prev) => !prev)}
            chatOpen={showChatOverlay}
            onOpenOutfits={() => setShowOutfitDrawer((prev) => !prev)}
            outfitsOpen={showOutfitDrawer}
            voiceState={voice.state}
            voiceMuted={voice.muted}
            onToggleMic={() => app.voice.setMuted(!voice.muted)}
            onJoinVoice={() =>
              void app.voice.connect({ grid: app.auth.user?.grid }).catch(() => {})
            }
            onZoomIn={() => {
              app.world.camera3d?.zoom(0.2);
              refresh();
            }}
            onZoomOut={() => {
              app.world.camera3d?.zoom(-0.2);
              refresh();
            }}
          />

          {/* 3D World View Microphone & Voice Widget */}
          <div
            style={{
              position: 'absolute',
              left: 14,
              bottom: showDpad ? 160 : 14,
              maxWidth: 'calc(100% - 28px)',
              flexWrap: 'wrap',
              zIndex: 25,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 10px',
              background: V.scrimBg,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              backdropFilter: 'blur(6px)',
              color: V.scrimInk,
            }}
          >
            <Icon
              name={voice.muted ? 'mic-off' : 'mic'}
              size={14}
              style={{
                color:
                  voice.state === 'connected' ? (voice.muted ? V.err : V.scrimPri) : V.scrimInk2,
              }}
            />
            <span style={{ fontSize: '10px', fontWeight: 700 }}>
              VOICE: {voice.state.toUpperCase()}
              {voice.state === 'connected' ? (voice.muted ? ' (MUTED)' : ' (LIVE)') : ''}
            </span>
            {voice.state === 'connected' ? (
              <>
                <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
                  <TouchTarget
                    minSize={24}
                    padding="2px 8px"
                    onClick={() => app.voice.setMuted(!voice.muted)}
                    style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      background: voice.muted ? V.pri : 'rgba(255, 255, 255, 0.12)',
                      color: voice.muted ? V.onpri : V.scrimInk,
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                    }}
                  >
                    {voice.muted ? 'UNMUTE MIC' : 'MUTE MIC'}
                  </TouchTarget>
                </FocusRing>
                <FocusRing ringColor={V.err} borderRadius={V.rs}>
                  <TouchTarget
                    minSize={24}
                    padding="2px 6px"
                    onClick={() => void app.voice.disconnect()}
                    style={{
                      fontSize: '10px',
                      background: V.err,
                      color: V.onerr,
                      border: `1px solid ${V.err}`,
                      borderRadius: V.rs,
                    }}
                  >
                    LEAVE
                  </TouchTarget>
                </FocusRing>
              </>
            ) : (
              <FocusRing ringColor={V.focusRing} borderRadius={V.rs}>
                <TouchTarget
                  minSize={24}
                  padding="2px 8px"
                  disabled={!app.auth.isLoggedIn()}
                  onClick={() =>
                    void app.voice.connect({ grid: app.auth.user?.grid }).catch(() => {})
                  }
                  style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    background: V.pri,
                    color: V.onpri,
                    border: 0,
                    borderRadius: V.rs,
                  }}
                >
                  JOIN VOICE
                </TouchTarget>
              </FocusRing>
            )}
          </div>

          {/* Spatial Chat Overlay (Collapsible & dismissible) */}
          {showChatOverlay && (
            <div
              style={{
                position: 'absolute',
                left: 14,
                bottom: showDpad ? 160 : 60,
                width: 320,
                maxWidth: 'calc(100% - 28px)',
                maxHeight: 180,
                zIndex: 26,
                display: 'flex',
                flexDirection: 'column',
                background: V.scrimBg,
                borderRadius: V.rs,
                border: `1px solid ${V.outv}`,
                backdropFilter: 'blur(6px)',
                overflow: 'hidden',
                boxShadow: '0 4px 16px rgba(0, 0, 0, 0.5)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '4px 8px',
                  background: V.surf,
                  borderBottom: `1px solid ${V.outv}`,
                  fontSize: 10,
                  fontWeight: 700,
                  color: V.pri,
                }}
              >
                <span>SPATIAL CHAT</span>
                <FocusRing ringColor={V.pri} borderRadius={V.rs}>
                  <TouchTarget
                    minSize={24}
                    padding="2px 4px"
                    aria-label="Close spatial chat overlay"
                    title="Close chat overlay"
                    onClick={() => setShowChatOverlay(false)}
                    style={{
                      background: 'transparent',
                      border: 0,
                      color: V.ink2,
                      borderRadius: V.rs,
                      fontSize: 11,
                      fontWeight: 700,
                    }}
                  >
                    ✕
                  </TouchTarget>
                </FocusRing>
              </div>
              <AccessibleChatLog
                messages={spatialMessages}
                variant="overlay"
                ariaLabel="Spatial chat overlay log"
                emptyStateMessage="No recent spatial chat."
                maxHeight={140}
              />
            </div>
          )}

          {/* HUD Controls */}
          <MediaControlsOverlay />
          <HudControls
            bottomOffset={isSmallViewport && showDpad ? 110 : 14}
            outfitDrawerOpen={showOutfitDrawer}
          />

          {/* Outfit Carousel Drawer */}
          <OutfitCarouselDrawer
            isOpen={showOutfitDrawer}
            onClose={() => setShowOutfitDrawer(false)}
            outfits={drawerOutfits.outfits}
            emptyMessage={drawerOutfits.message}
            onSelectOutfit={(outfit) => {
              if (outfit.worn) return;
              slBridge.wearOutfit({ folderId: outfit.id }).then(
                (result) => {
                  Utils.showToast(
                    result?.baked === false
                      ? 'Outfit changed; the appearance rebuild was not confirmed.'
                      : `Now wearing ${outfit.name}`,
                    'info',
                  );
                  setShowOutfitDrawer(false);
                },
                (error) =>
                  Utils.showToast(
                    error instanceof Error ? error.message : 'Could not wear that outfit',
                    'error',
                  ),
              );
            }}
          />
        </>
      )}
    </section>
  );
}

export function World3DActionBar() {
  const { V } = useTheme();
  const connected = app.auth.isLoggedIn();
  const count = app.world.objects.length;
  const [overlaysVisible, setOverlaysVisible] = useState(true);

  useEffect(() => {
    const onToggle = () => setOverlaysVisible((prev) => !prev);
    app.world.on('toggle_overlays', onToggle);
    return () => {
      app.world.off('toggle_overlays', onToggle);
    };
  }, []);

  const handleToggle = () => {
    app.world.emit('toggle_overlays');
  };

  return (
    <div
      role="status"
      style={{
        padding: '6px 12px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: V.surf,
        borderTop: `1px solid ${V.outv}`,
        fontSize: '11px',
        fontWeight: 700,
        letterSpacing: '0.5px',
        flexWrap: 'wrap',
        gap: 6,
      }}
    >
      <span style={{ color: connected ? V.pri : V.err }}>
        {connected ? `CONNECTED — LIVE SECOND LIFE SCENE (${count} OBJECTS)` : 'DISCONNECTED'}
      </span>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <FocusRing ringColor={V.pri} borderRadius={V.rs}>
          <TouchTarget
            minSize={24}
            padding="4px 8px"
            aria-label="Reset camera view to avatar"
            title="Reset Camera View (Shortcut: Home)"
            onClick={() => {
              app.world.resetCamera?.();
            }}
            style={{
              gap: 5,
              background: 'transparent',
              color: V.ink,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              fontSize: '10px',
              fontWeight: 700,
            }}
          >
            <Icon name="home" size={13} />
            <span>RESET VIEW</span>
          </TouchTarget>
        </FocusRing>
        <FocusRing ringColor={V.pri} borderRadius={V.rs}>
          <TouchTarget
            minSize={24}
            padding="4px 10px"
            aria-label={overlaysVisible ? 'Hide 3D view overlays' : 'Show 3D view overlays'}
            title="Toggle overlays (Shortcut: H)"
            onClick={handleToggle}
            style={{
              gap: 5,
              background: overlaysVisible ? 'transparent' : V.pri,
              color: overlaysVisible ? V.pri : V.onpri,
              border: `1px solid ${V.pri}`,
              borderRadius: V.rs,
              fontSize: '10px',
              fontWeight: 700,
            }}
          >
            <Icon name={overlaysVisible ? 'eye-off' : 'eye'} size={13} />
            <span>{overlaysVisible ? 'HIDE OVERLAYS (H)' : 'SHOW OVERLAYS (H)'}</span>
          </TouchTarget>
        </FocusRing>
      </div>
    </div>
  );
}
