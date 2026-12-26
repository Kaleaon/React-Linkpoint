import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import { useRlvState } from '../hooks/useRlvState.ts';
import { app } from '../linkpoint/app.ts';
import Icon from '../components/Icon.jsx';
import SecondaryViewLoader from '../components/SecondaryViewLoader.tsx';
import SyncActionButton from '../components/SyncActionButton.tsx';
import { slBridge } from '../linkpoint/sl-bridge.ts';
import SHAPE_PARAMS from '../linkpoint/avatar-data/shape-params.json';
import TouchTarget from '../components/TouchTarget.tsx';
import FocusTrap from '../components/FocusTrap.jsx';
import CrystalLoader from '../components/CrystalLoader.jsx';
import { isTypingTarget } from '../linkpoint/keyboard-motion.ts';

const CAMERA_PRESETS = [
  ['front', 'Front'],
  ['back', 'Back'],
  ['face', 'Face'],
  ['side', 'Side'],
  ['full', 'Full'],
];

/**
 * Outfit viewer: your own avatar in the real 3D renderer, and what you are wearing right now.
 * Everything shown comes from the grid. Wearing, removing and shape editing are not done here yet,
 * so the screen offers no control that pretends to do them.
 */
export default function OutfitViewer() {
  const { V } = useTheme();
  const rlv = useRlvState();
  const [activePanel, setActivePanel] = useState('viewport'); // "viewport" | "outfit" | "shape" | "mesh"
  const [autoRotate, setAutoRotate] = useState(false);
  const [cameraPreset, setCameraPreset] = useState('front');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  // What the avatar is really wearing, from the Current Outfit folder. Empty until it loads.
  const [wornItems, setWornItems] = useState([]);
  const [outfitState, setOutfitState] = useState({
    loading: false,
    error: '',
    loaded: false,
    outfits: [],
  });
  const [viewportError, setViewportError] = useState('');
  const [hasAvatar, setHasAvatar] = useState(false);

  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [wearQuery, setWearQuery] = useState('');
  // Shape: the real values of the worn Shape (parameter id -> weight), and the edited copy.
  const [shape, setShape] = useState({
    state: 'idle',
    error: '',
    name: '',
    original: {},
    edited: {},
  });
  const [shapeGroup, setShapeGroup] = useState('shape_body');
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveOutfitName, setSaveOutfitName] = useState('');
  const [saveCategories, setSaveCategories] = useState({
    clothing: true,
    body: true,
    attachment: true,
    other: true,
  });
  const [saveError, setSaveError] = useState('');
  const [focusedOutfitId, setFocusedOutfitId] = useState(null);

  const canvasRef = useRef(null);

  const loadOutfit = useCallback(async () => {
    setOutfitState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const result = await app.loadOutfit();
      setWornItems(Array.isArray(result?.items) ? result.items : []);
      setOutfitState({
        loading: false,
        error: '',
        loaded: true,
        outfits: Array.isArray(result?.outfits) ? result.outfits : [],
      });
    } catch (error) {
      setOutfitState((prev) => ({
        ...prev,
        loading: false,
        error: error instanceof Error ? error.message : 'The outfit could not be loaded.',
      }));
    }
  }, []);

  const say = useCallback((text) => {
    setStatusMessage(text);
    setTimeout(() => setStatusMessage(''), 6000);
  }, []);

  // Run a change on the grid, then read the outfit again. `baked: false` means the grid did not confirm the rebuild.
  const change = useCallback(
    async (action, success) => {
      setBusy(true);
      try {
        const result = await action();
        say(
          result?.baked === false
            ? `${success} The appearance rebuild was not confirmed${result.reason ? `: ${result.reason}` : '.'}`
            : success,
        );
      } catch (error) {
        say(error instanceof Error ? error.message : 'The change failed.');
      } finally {
        setBusy(false);
        void loadOutfit();
      }
    },
    [loadOutfit, say],
  );

  useEffect(() => {
    void loadOutfit();
    // The session may not be ready when the screen opens; read the outfit again once it is.
    const reload = () => {
      void loadOutfit();
    };
    app.protocol.on('connected', reload);
    app.inventory.on('inventory_loaded', reload);
    return () => {
      app.protocol.off('connected', reload);
      app.inventory.off('inventory_loaded', reload);
    };
  }, [loadOutfit]);

  const focusSelf = useCallback(() => {
    const id = app.protocol.agentId;
    const focused = Boolean(id) && app.world.focusObjectById(id);
    setHasAvatar(Boolean(focused));
    return Boolean(focused);
  }, []);

  // Camera presets act on the real world camera, orbiting your own avatar.
  const applyCameraPreset = useCallback(
    (preset) => {
      setCameraPreset(preset);
      const world = app.world;
      if (!world.camera3d) return;
      focusSelf();
      switch (preset) {
        case 'back':
          world.setCameraPreset('rear');
          break;
        case 'face':
          world.setCameraPreset('front');
          world.camera3d.orbitDistance = 1.4;
          break;
        case 'side':
          world.setCameraPreset('rear');
          world.rotateCamera(0, 90);
          break;
        case 'full':
          world.setCameraPreset('front');
          world.camera3d.orbitDistance = 7;
          break;
        default:
          world.setCameraPreset('front');
          world.camera3d.orbitDistance = 4;
      }
      world.camera3d.updateMatrices();
    },
    [focusSelf],
  );

  // Auto rotation turns the real camera around the avatar.
  useEffect(() => {
    if (!autoRotate) return;
    let animId;
    let lastTime = performance.now();
    const animate = (now) => {
      const delta = (now - lastTime) / 1000;
      lastTime = now;
      app.world.rotateCamera(0, delta * 30);
      animId = requestAnimationFrame(animate);
    };
    animId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animId);
  }, [autoRotate]);

  // The viewport is the real world renderer, framed on your own avatar with its baked textures and attachments.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let active = true;
    let framed = false;
    const frameOnce = () => {
      if (!active || framed) return;
      framed = focusSelf();
    };
    app.world.on('objects_changed', frameOnce);
    app.world
      .init(canvas)
      .then(() => {
        if (!active) return;
        if (!app.world.graphics3d)
          setViewportError('3D rendering is not available on this device.');
        frameOnce();
      })
      .catch((reason) => {
        if (active)
          setViewportError(reason instanceof Error ? reason.message : '3D initialization failed.');
      });
    return () => {
      active = false;
      app.world.off('objects_changed', frameOnce);
      app.world.destroyRenderer(canvas);
    };
  }, [focusSelf]);

  const loadShape = useCallback(async () => {
    setShape((prev) => ({ ...prev, state: 'loading', error: '' }));
    try {
      const result = await slBridge.fetchShape();
      const values = Object.fromEntries(
        Object.entries(result.values || {}).map(([id, weight]) => [id, Number(weight)]),
      );
      app.world.setVisualParams(values);
      setShape({
        state: 'ready',
        error: '',
        name: result.name || '',
        original: values,
        edited: { ...values },
      });
    } catch (error) {
      setShape((prev) => ({
        ...prev,
        state: 'error',
        error: error instanceof Error ? error.message : 'Your shape could not be read.',
      }));
    }
  }, []);

  useEffect(() => {
    if (activePanel === 'shape' && shape.state === 'idle' && app.auth.isLoggedIn())
      void loadShape();
  }, [activePanel, shape.state, loadShape]);

  // Pointer drag for 3D rotation
  const isDragging = useRef(false);
  const dragStart = useRef({ x: 0, y: 0 });

  const handlePointerDown = (e) => {
    isDragging.current = true;
    dragStart.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e) => {
    if (!isDragging.current) return;
    const dx = e.clientX - dragStart.current.x;
    const dy = e.clientY - dragStart.current.y;
    dragStart.current = { x: e.clientX, y: e.clientY };
    app.world.rotateCamera(dy * 0.5, dx * 0.5);
  };

  const handlePointerUp = () => {
    isDragging.current = false;
  };

  const handleWheel = (e) => {
    app.world.camera3d?.zoom(-e.deltaY * 0.002);
  };

  const handleKeyDown = (e) => {
    if (isTypingTarget(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const { key, code } = e;
    let handled = false;

    if (key === 'ArrowUp' || code === 'ArrowUp') {
      app.world.rotateCamera(8, 0);
      handled = true;
    } else if (key === 'ArrowDown' || code === 'ArrowDown') {
      app.world.rotateCamera(-8, 0);
      handled = true;
    } else if (key === 'ArrowLeft' || code === 'ArrowLeft') {
      app.world.rotateCamera(0, -10);
      handled = true;
    } else if (key === 'ArrowRight' || code === 'ArrowRight') {
      app.world.rotateCamera(0, 10);
      handled = true;
    } else if (key === '+' || key === '=' || code === 'NumpadAdd') {
      app.world.camera3d?.zoom(0.2);
      handled = true;
    } else if (key === '-' || key === '_' || code === 'NumpadSubtract') {
      app.world.camera3d?.zoom(-0.2);
      handled = true;
    } else if (key === 'Home' || code === 'Home') {
      applyCameraPreset('front');
      handled = true;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return wornItems.filter((item) => {
      const matchQ =
        !q || item.name.toLowerCase().includes(q) || item.typeName.toLowerCase().includes(q);
      const matchCat = categoryFilter === 'all' || item.category === categoryFilter;
      return matchQ && matchCat;
    });
  }, [wornItems, searchQuery, categoryFilter]);

  const counts = useMemo(
    () => ({
      body: wornItems.filter((i) => i.category === 'body').length,
      clothing: wornItems.filter((i) => i.category === 'clothing').length,
      attachment: wornItems.filter((i) => i.category === 'attachment').length,
    }),
    [wornItems],
  );

  // Inventory items that can be worn and are not already: clothing and body parts (5, 13) and objects (6).
  const wearCandidates = useMemo(() => {
    const q = wearQuery.toLowerCase().trim();
    if (q.length < 2) return [];
    const worn = new Set(wornItems.map((item) => String(item.linkedId || '').toLowerCase()));
    return Array.from(app.inventory.items.values())
      .filter(
        (it) =>
          [5, 6, 13].includes(Number(it.assetType)) &&
          !worn.has(String(it.id).toLowerCase()) &&
          String(it.name || '')
            .toLowerCase()
            .includes(q),
      )
      .slice(0, 20);
  }, [wearQuery, wornItems]);

  const meshStats =
    activePanel === 'mesh'
      ? app.world.getAttachmentMeshStats()
      : { attachments: 0, meshes: 0, vertices: 0, triangles: 0 };
  const loggedIn = app.auth.isLoggedIn();
  const small = (extra) => ({ fontSize: 11, color: V.ink2, ...extra });
  const note = (text) => (
    <div style={{ padding: 16, textAlign: 'center', color: V.ink2, fontSize: 11 }}>{text}</div>
  );

  const emptyText = !loggedIn
    ? 'Connect to a grid to see what you are wearing.'
    : outfitState.error
      ? `Your outfit could not be loaded: ${outfitState.error}`
      : outfitState.loading && !outfitState.loaded
        ? 'Loading your outfit…'
        : wornItems.length
          ? 'No outfit items match the current filter.'
          : 'The grid reports nothing worn.';

  const categoryCounts = useMemo(() => {
    const counts = { clothing: 0, body: 0, attachment: 0, other: 0 };
    for (const item of wornItems) {
      const cat = item.category || 'other';
      if (counts[cat] !== undefined) counts[cat]++;
      else counts.other++;
    }
    return counts;
  }, [wornItems]);

  const itemsToSave = useMemo(() => {
    return wornItems.filter((item) => {
      const cat = item.category || 'other';
      return saveCategories[cat] !== false;
    });
  }, [wornItems, saveCategories]);

  const trimmedSaveName = saveOutfitName.trim();
  const isNameEmpty = trimmedSaveName.length === 0;
  const isNameDuplicate = useMemo(() => {
    if (isNameEmpty) return false;
    return (outfitState.outfits || []).some(
      (o) => (o.name || '').trim().toLowerCase() === trimmedSaveName.toLowerCase(),
    );
  }, [isNameEmpty, trimmedSaveName, outfitState.outfits]);

  const validationError = useMemo(() => {
    if (isNameEmpty) return 'Outfit name is required.';
    if (isNameDuplicate) return 'An outfit with that name already exists.';
    return '';
  }, [isNameEmpty, isNameDuplicate]);

  const openSaveModal = useCallback(() => {
    setSaveOutfitName('');
    setSaveError('');
    setSaveCategories({
      clothing: true,
      body: true,
      attachment: true,
      other: true,
    });
    setSaveModalOpen(true);
  }, []);

  const closeSaveModal = useCallback(() => {
    if (busy) return;
    setSaveModalOpen(false);
    setSaveOutfitName('');
    setSaveError('');
  }, [busy]);

  const handleSaveOutfit = useCallback(
    async (e) => {
      if (e) e.preventDefault();
      const finalName = saveOutfitName.trim().slice(0, 63);
      if (!finalName || isNameDuplicate || itemsToSave.length === 0 || busy) return;
      setBusy(true);
      setSaveError('');
      try {
        const itemIds = itemsToSave.map((item) => item.id);
        const res = await slBridge.saveOutfitAs({ name: finalName, itemIds });
        setSaveModalOpen(false);
        setSaveOutfitName('');

        const savedCount = res?.itemCount ?? itemsToSave.length;
        const failedCount = res?.failedCount ?? 0;
        if (failedCount > 0) {
          say(
            `Saved outfit "${finalName}" with ${savedCount} item(s) (${failedCount} item(s) could not be linked).`,
          );
        } else {
          say(`Saved outfit "${finalName}".`);
        }

        const updated = await app.loadOutfit();
        setWornItems(Array.isArray(updated?.items) ? updated.items : []);
        setOutfitState({
          loading: false,
          error: '',
          loaded: true,
          outfits: Array.isArray(updated?.outfits) ? updated.outfits : [],
        });

        if (res?.folderId) {
          setFocusedOutfitId(res.folderId);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to save outfit.';
        setSaveError(msg);
        say(msg);
      } finally {
        setBusy(false);
      }
    },
    [saveOutfitName, isNameDuplicate, itemsToSave, busy, say],
  );

  useEffect(() => {
    if (!focusedOutfitId) return;
    const targetElement =
      document.getElementById(`outfit-${focusedOutfitId}`) ||
      document.getElementById(`wear-outfit-${focusedOutfitId}`);
    if (targetElement) {
      targetElement.focus();
      targetElement.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, [focusedOutfitId, outfitState.outfits]);

  return (
    <section
      className="live-screen outfit-viewer-screen"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 12,
        height: '100%',
        overflowY: 'auto',
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: `1px solid ${V.outv}`,
          paddingBottom: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="shirt" size={20} style={{ color: V.pri }} />
          <div>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: V.ink }}>
              FULL OUTFIT VIEWER
            </h2>
            <span style={small()}>Your avatar in 3D and what you are wearing</span>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            gap: 4,
            background: V.surf,
            padding: 3,
            borderRadius: V.rs,
            border: `1px solid ${V.outv}`,
          }}
        >
          {[
            ['viewport', '3D View', 'eye'],
            ['outfit', 'Outfit Items', 'package'],
            ['shape', 'Shape', 'sliders'],
            ['mesh', 'Mesh View', 'box'],
          ].map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActivePanel(id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 12px',
                fontSize: 11,
                fontWeight: 600,
                border: 'none',
                borderRadius: V.rs,
                background: activePanel === id ? V.pri : 'transparent',
                color: activePanel === id ? V.onpri || '#fff' : V.ink,
                cursor: 'pointer',
              }}
            >
              <Icon name={icon} size={14} />
              {label}
            </button>
          ))}
        </div>
      </header>

      {statusMessage ? (
        <div
          role="status"
          style={{
            padding: '6px 12px',
            background: 'rgba(56, 189, 248, 0.15)',
            border: `1px solid ${V.pri}`,
            borderRadius: V.rs,
            fontSize: 12,
            color: V.pri,
            fontWeight: 600,
          }}
        >
          {statusMessage}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 12, flex: 1, minHeight: 420 }}>
        {/* 3D Viewport Panel */}
        <div
          style={{
            flex: 1.2,
            display: 'flex',
            flexDirection: 'column',
            background: V.bg,
            border: `1px solid ${V.outv}`,
            borderRadius: V.rs,
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <canvas
            ref={canvasRef}
            role="img"
            tabIndex={0}
            aria-label="3D Avatar Viewport"
            onKeyDown={handleKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onWheel={handleWheel}
            style={{ width: '100%', height: '100%', cursor: 'grab', touchAction: 'none' }}
          >
            <p>
              Interactive 3D avatar viewport displaying your currently worn outfit and attachments.
              Use the camera preset buttons or keyboard shortcuts (Arrow keys to rotate, + and - to
              zoom, Home to reset) to inspect your avatar.
            </p>
          </canvas>

          {(viewportError || !loggedIn || !hasAvatar) && (
            <div
              role="status"
              style={{
                position: 'absolute',
                top: 12,
                left: 12,
                right: 12,
                padding: '6px 10px',
                background: V.surf,
                color: V.ink,
                fontSize: 11,
                borderRadius: V.rs,
                border: `1px solid ${V.outv}`,
              }}
            >
              {viewportError
                ? viewportError
                : !loggedIn
                  ? 'Connect to a grid to see your avatar.'
                  : 'Waiting for the simulator to send your avatar…'}
            </div>
          )}

          <div
            style={{
              position: 'absolute',
              bottom: 10,
              left: 10,
              right: 10,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: V.surf,
              backdropFilter: 'blur(6px)',
              padding: '6px 10px',
              borderRadius: V.rs,
              border: `1px solid ${V.outv}`,
            }}
          >
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <span style={{ fontSize: 10, color: V.ink2, fontWeight: 700, marginRight: 4 }}>
                CAMERA:
              </span>
              {CAMERA_PRESETS.map(([p, label]) => (
                <TouchTarget
                  key={p}
                  minSize={24}
                  aria-pressed={cameraPreset === p}
                  aria-label={`View ${label} camera angle`}
                  onClick={() => applyCameraPreset(p)}
                  style={{
                    padding: '3px 7px',
                    fontSize: 10,
                    fontWeight: 600,
                    border: `1px solid ${cameraPreset === p ? V.pri : V.outv}`,
                    borderRadius: V.rs,
                    background: cameraPreset === p ? V.pri : 'transparent',
                    color: cameraPreset === p ? V.onpri || '#fff' : V.ink,
                    cursor: 'pointer',
                  }}
                >
                  {label}
                </TouchTarget>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setAutoRotate(!autoRotate)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 8px',
                  fontSize: 10,
                  fontWeight: 600,
                  borderRadius: V.rs,
                  border: `1px solid ${autoRotate ? V.sec2 : V.outv}`,
                  background: autoRotate ? `${V.sec2}33` : 'transparent',
                  color: autoRotate ? V.sec2 : V.ink,
                  cursor: 'pointer',
                }}
              >
                <Icon name="rotate-cw" size={12} />
                {autoRotate ? 'SPINNING' : 'AUTO-SPIN'}
              </button>

              <TouchTarget
                minSize={24}
                aria-label="Reset Camera View"
                title="Reset Camera View"
                onClick={() => applyCameraPreset('front')}
                style={{
                  padding: '3px 6px',
                  fontSize: 10,
                  background: 'transparent',
                  color: V.ink,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  cursor: 'pointer',
                }}
              >
                RESET
              </TouchTarget>
            </div>
          </div>
        </div>

        {/* Right Details Panel */}
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            background: V.surf,
            border: `1px solid ${V.outv}`,
            borderRadius: V.rs,
            padding: 12,
            overflowY: 'auto',
          }}
        >
          {(activePanel === 'outfit' || activePanel === 'viewport') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <h2
                  style={{
                    margin: 0,
                    fontSize: 13,
                    fontWeight: 700,
                    color: V.pri,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Icon name="package" size={16} /> WORN OUTFIT ITEMS ({wornItems.length})
                </h2>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    disabled={busy || !loggedIn || wornItems.length === 0}
                    onClick={openSaveModal}
                    title="Save currently worn items as a new outfit"
                    style={{
                      padding: '4px 8px',
                      fontSize: 10,
                      fontWeight: 700,
                      background: V.pri,
                      color: V.onpri || '#fff',
                      border: 'none',
                      borderRadius: V.rs,
                      cursor:
                        busy || !loggedIn || wornItems.length === 0 ? 'not-allowed' : 'pointer',
                      opacity: busy || !loggedIn || wornItems.length === 0 ? 0.6 : 1,
                    }}
                  >
                    SAVE OUTFIT AS
                  </button>
                  <SyncActionButton
                    type="button"
                    variant="primary"
                    loading={outfitState.loading}
                    disabled={!loggedIn}
                    onClick={() => void loadOutfit()}
                    iconName="rotate-cw"
                    size={13}
                    idleText="REFRESH"
                    loadingText="LOADING…"
                    title="Read what you are wearing from Second Life again"
                    style={{
                      padding: '4px 10px',
                      fontSize: 10,
                      fontWeight: 700,
                      background: V.bg,
                      color: V.pri,
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                      opacity: outfitState.loading || !loggedIn ? 0.6 : 1,
                    }}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter outfit items..."
                  aria-label="Filter outfit items"
                  style={{
                    flex: 1,
                    padding: '5px 8px',
                    fontSize: 11,
                    background: V.bg,
                    color: V.ink,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                  }}
                />
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  aria-label="Filter by category"
                  style={{
                    padding: '5px 8px',
                    fontSize: 11,
                    background: V.bg,
                    color: V.ink,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                  }}
                >
                  <option value="all">All Items</option>
                  <option value="clothing">Clothing</option>
                  <option value="body">Body Parts</option>
                  <option value="attachment">Attachments</option>
                </select>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  maxHeight: 280,
                  overflowY: 'auto',
                }}
              >
                {outfitState.loading && !outfitState.loaded ? (
                  <SecondaryViewLoader label="Loading your outfit…" layout="block" />
                ) : filteredItems.length ? (
                  filteredItems.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 10px',
                        background: 'rgba(56, 189, 248, 0.08)',
                        border: `1px solid ${V.pri}`,
                        borderRadius: V.rs,
                      }}
                    >
                      <Icon
                        name={
                          item.category === 'attachment'
                            ? 'paperclip'
                            : item.category === 'body'
                              ? 'user'
                              : 'shirt'
                        }
                        size={15}
                        style={{ color: V.pri }}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: V.ink }}>
                          {item.name}
                        </div>
                        <div style={small({ fontSize: 10 })}>
                          {item.typeName} · {item.category}
                        </div>
                      </div>
                      {item.category !== 'body' &&
                        (() => {
                          const removeBlocked =
                            rlv.enabled &&
                            (item.category === 'attachment'
                              ? !app.rlv.canDetach(item.name, item.id) || !rlv.canDetach
                              : !rlv.canRemoveOutfit);
                          return (
                            <button
                              type="button"
                              disabled={busy || removeBlocked}
                              onClick={() =>
                                void change(
                                  () => slBridge.removeWorn({ linkId: item.id }),
                                  `Took off ${item.name}.`,
                                )
                              }
                              title={
                                removeBlocked
                                  ? 'Locked by RLV restrictions'
                                  : item.category === 'attachment'
                                    ? 'Detach and take off'
                                    : 'Take off'
                              }
                              style={{
                                padding: '3px 8px',
                                fontSize: 10,
                                fontWeight: 700,
                                borderRadius: V.rs,
                                border: `1px solid ${V.err || V.outv}`,
                                background: 'transparent',
                                color: V.err || V.ink,
                                cursor: busy || removeBlocked ? 'not-allowed' : 'pointer',
                                opacity: busy || removeBlocked ? 0.45 : 1,
                              }}
                            >
                              TAKE OFF
                            </button>
                          );
                        })()}
                    </div>
                  ))
                ) : (
                  note(emptyText)
                )}
              </div>
              <h2 style={{ margin: '6px 0 0', fontSize: 13, fontWeight: 700, color: V.pri }}>
                WEAR FROM INVENTORY
              </h2>
              <input
                type="text"
                value={wearQuery}
                onChange={(e) => setWearQuery(e.target.value)}
                placeholder="Search your inventory (2+ letters)..."
                aria-label="Search inventory to wear"
                style={{
                  padding: '5px 8px',
                  fontSize: 11,
                  background: V.bg,
                  color: V.ink,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                }}
              />
              {wearCandidates.length ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    maxHeight: 160,
                    overflowY: 'auto',
                  }}
                >
                  {wearCandidates.map((it) => (
                    <div
                      key={it.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '4px 10px',
                        background: V.bg,
                        border: `1px solid ${V.outv}`,
                        borderRadius: V.rs,
                      }}
                    >
                      <span style={{ flex: 1, fontSize: 12, color: V.ink }}>{it.name}</span>
                      <button
                        type="button"
                        disabled={busy || !loggedIn || !rlv.canAddOutfit}
                        onClick={() =>
                          void change(
                            () => slBridge.wearItem({ itemId: it.id }),
                            `Now wearing ${it.name}.`,
                          )
                        }
                        title={!rlv.canAddOutfit ? 'Locked by RLV restrictions' : undefined}
                        style={{
                          padding: '3px 8px',
                          fontSize: 10,
                          fontWeight: 700,
                          borderRadius: V.rs,
                          border: `1px solid ${V.pri}`,
                          background: V.pri,
                          color: V.onpri || '#fff',
                          cursor:
                            busy || !loggedIn || !rlv.canAddOutfit ? 'not-allowed' : 'pointer',
                          opacity: busy || !loggedIn || !rlv.canAddOutfit ? 0.5 : 1,
                        }}
                      >
                        WEAR
                      </button>
                    </div>
                  ))}
                </div>
              ) : wearQuery.trim().length >= 2 ? (
                note(
                  'Nothing wearable matches. Open the folder in Inventory first if it has not loaded.',
                )
              ) : null}

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  margin: '6px 0 0',
                }}
              >
                <h2 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: V.pri }}>
                  SAVED OUTFITS ({outfitState.outfits.length})
                </h2>
                <button
                  type="button"
                  disabled={busy || !loggedIn || wornItems.length === 0}
                  onClick={openSaveModal}
                  title="Save currently worn items as a new outfit"
                  style={{
                    padding: '4px 8px',
                    fontSize: 10,
                    fontWeight: 700,
                    background: V.pri,
                    color: V.onpri || '#fff',
                    border: 'none',
                    borderRadius: V.rs,
                    cursor: busy || !loggedIn || wornItems.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: busy || !loggedIn || wornItems.length === 0 ? 0.6 : 1,
                  }}
                >
                  SAVE OUTFIT AS
                </button>
              </div>
              {outfitState.outfits.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {outfitState.outfits.map((outfit) => {
                    const isFocused = focusedOutfitId === outfit.id;
                    return (
                      <div
                        key={outfit.id}
                        id={`outfit-${outfit.id}`}
                        tabIndex={isFocused ? 0 : -1}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '5px 10px',
                          fontSize: 12,
                          color: V.ink,
                          background: isFocused ? `${V.pri}1f` : V.bg,
                          border: `1px solid ${isFocused ? V.pri : V.outv}`,
                          borderRadius: V.rs,
                          outline: isFocused ? `2px solid ${V.pri}` : 'none',
                        }}
                      >
                        <span style={{ flex: 1, fontWeight: isFocused ? 700 : 400 }}>
                          {outfit.name}
                        </span>
                        <button
                          id={`wear-outfit-${outfit.id}`}
                          type="button"
                          disabled={
                            busy ||
                            !loggedIn ||
                            !rlv.canRemoveOutfit ||
                            !rlv.canAddOutfit ||
                            !rlv.canDetach
                          }
                          onClick={() =>
                            void change(
                              () => slBridge.wearOutfit({ folderId: outfit.id }),
                              `Now wearing the outfit ${outfit.name}.`,
                            )
                          }
                          title={
                            !rlv.canRemoveOutfit || !rlv.canAddOutfit || !rlv.canDetach
                              ? 'Locked by RLV restrictions'
                              : undefined
                          }
                          style={{
                            padding: '3px 8px',
                            fontSize: 10,
                            fontWeight: 700,
                            borderRadius: V.rs,
                            border: `1px solid ${V.pri}`,
                            background: V.pri,
                            color: V.onpri || '#fff',
                            cursor:
                              busy ||
                              !loggedIn ||
                              !rlv.canRemoveOutfit ||
                              !rlv.canAddOutfit ||
                              !rlv.canDetach
                                ? 'not-allowed'
                                : 'pointer',
                            opacity:
                              busy ||
                              !loggedIn ||
                              !rlv.canRemoveOutfit ||
                              !rlv.canAddOutfit ||
                              !rlv.canDetach
                                ? 0.5
                                : 1,
                          }}
                        >
                          WEAR OUTFIT
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                note(outfitState.loaded ? 'No saved outfits in My Outfits.' : '—')
              )}
            </div>
          )}

          {activePanel === 'shape' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h2
                style={{
                  margin: 0,
                  fontSize: 13,
                  fontWeight: 700,
                  color: V.pri,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Icon name="sliders" size={16} /> AVATAR SHAPE{shape.name ? ` — ${shape.name}` : ''}
              </h2>
              {!loggedIn ? (
                note('Connect to a grid to see your shape.')
              ) : shape.state === 'loading' || shape.state === 'idle' ? (
                <SecondaryViewLoader label="Reading your shape…" layout="block" />
              ) : shape.state === 'error' ? (
                <>
                  {note(`Your shape could not be read: ${shape.error}`)}
                  <button
                    type="button"
                    onClick={() => void loadShape()}
                    style={{
                      alignSelf: 'center',
                      padding: '4px 10px',
                      fontSize: 11,
                      fontWeight: 700,
                      background: V.pri,
                      color: V.onpri || '#fff',
                      border: 'none',
                      borderRadius: V.rs,
                      cursor: 'pointer',
                    }}
                  >
                    TRY AGAIN
                  </button>
                </>
              ) : (
                <>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {[...new Set(SHAPE_PARAMS.map((param) => param.group))].map((group) => (
                      <button
                        key={group}
                        type="button"
                        onClick={() => setShapeGroup(group)}
                        style={{
                          padding: '3px 8px',
                          fontSize: 10,
                          fontWeight: 700,
                          borderRadius: V.rs,
                          border: `1px solid ${shapeGroup === group ? V.pri : V.outv}`,
                          background: shapeGroup === group ? V.pri : 'transparent',
                          color: shapeGroup === group ? V.onpri || '#fff' : V.ink,
                          cursor: 'pointer',
                        }}
                      >
                        {group.replace('shape_', '').toUpperCase()}
                      </button>
                    ))}
                  </div>
                  {SHAPE_PARAMS.filter((param) => param.group === shapeGroup).map((param) => {
                    const value = shape.edited[param.id] ?? param.default;
                    return (
                      <label
                        key={param.id}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr auto',
                          gap: 2,
                          fontSize: 11,
                          color: V.ink,
                        }}
                      >
                        <span>{param.label}</span>
                        <span style={small()}>{Number(value).toFixed(2)}</span>
                        <input
                          type="range"
                          aria-label={param.label}
                          min={param.min}
                          max={param.max}
                          step={(param.max - param.min) / 100}
                          value={value}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setShape((prev) => ({
                              ...prev,
                              edited: { ...prev.edited, [param.id]: val },
                            }));
                            app.world.setVisualParam(param.id, val);
                          }}
                          style={{ gridColumn: '1 / span 2' }}
                        />
                        <span style={small({ fontSize: 9 })}>{param.labelMin}</span>
                        <span style={small({ fontSize: 9, textAlign: 'right' })}>
                          {param.labelMax}
                        </span>
                      </label>
                    );
                  })}
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setShape((prev) => ({ ...prev, edited: { ...prev.original } }));
                        app.world.setVisualParams(shape.original);
                      }}
                      style={{
                        padding: '4px 10px',
                        fontSize: 11,
                        fontWeight: 700,
                        background: 'transparent',
                        color: V.ink,
                        border: `1px solid ${V.outv}`,
                        borderRadius: V.rs,
                        cursor: 'pointer',
                      }}
                    >
                      REVERT
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void change(async () => {
                          const result = await slBridge.saveShape({ values: shape.edited });
                          await loadShape();
                          return result;
                        }, 'Saved as a new shape and put it on.')
                      }
                      style={{
                        padding: '4px 10px',
                        fontSize: 11,
                        fontWeight: 700,
                        background: V.pri,
                        color: V.onpri || '#fff',
                        border: 'none',
                        borderRadius: V.rs,
                        cursor: 'pointer',
                      }}
                    >
                      SAVE AS NEW SHAPE &amp; WEAR
                    </button>
                  </div>
                  <div style={small({ fontSize: 10 })}>
                    Your current shape is never overwritten; wear it again to undo.
                  </div>
                </>
              )}
            </div>
          )}

          {activePanel === 'mesh' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h2
                style={{
                  margin: 0,
                  fontSize: 13,
                  fontWeight: 700,
                  color: V.pri,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Icon name="box" size={16} /> MESH & SKELETON INSPECTION
              </h2>
              <div
                style={{
                  background: V.bg,
                  padding: 10,
                  borderRadius: V.rs,
                  border: `1px solid ${V.outv}`,
                  fontSize: 11,
                  color: V.ink2,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <strong style={{ color: V.pri }}>WHAT YOU ARE WEARING</strong>
                <div>Body parts: {outfitState.loaded ? counts.body : '—'}</div>
                <div>Clothing layers: {outfitState.loaded ? counts.clothing : '—'}</div>
                <div>Attachments: {outfitState.loaded ? counts.attachment : '—'}</div>
                <div>
                  Attachment meshes decoded so far: {meshStats.meshes} of {meshStats.attachments}{' '}
                  attachments
                </div>
                <div>
                  Vertices: {meshStats.meshes ? meshStats.vertices.toLocaleString() : '—'} ·
                  Triangles: {meshStats.meshes ? meshStats.triangles.toLocaleString() : '—'}
                </div>
                <div style={small({ fontSize: 10 })}>
                  Counts cover attachments only; the base avatar body is built by the viewer and not
                  counted. Joint counts are not reported.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {saveModalOpen && (
        <FocusTrap
          active={saveModalOpen}
          onEscape={closeSaveModal}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16,
            boxSizing: 'border-box',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-outfit-title"
            aria-describedby="save-outfit-desc"
            style={{
              background: V.surf,
              color: V.ink,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rm || '8px',
              padding: 20,
              width: '100%',
              maxWidth: 420,
              boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
              boxSizing: 'border-box',
            }}
          >
            <form onSubmit={handleSaveOutfit}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 4,
                }}
              >
                <h3
                  id="save-outfit-title"
                  style={{ margin: 0, fontSize: 14, fontWeight: 700, color: V.pri }}
                >
                  SAVE OUTFIT AS
                </h3>
                <button
                  type="button"
                  onClick={closeSaveModal}
                  aria-label="Close dialog"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: V.ink2,
                    cursor: 'pointer',
                    fontSize: 16,
                    padding: 4,
                  }}
                >
                  ✕
                </button>
              </div>
              <p id="save-outfit-desc" style={{ margin: '0 0 14px', fontSize: 11, color: V.ink2 }}>
                Snapshot currently worn items into a new outfit folder under My Outfits.
              </p>

              <label
                htmlFor="save-outfit-name-input"
                style={{
                  display: 'block',
                  fontSize: 11,
                  fontWeight: 700,
                  color: V.ink,
                  marginBottom: 4,
                }}
              >
                OUTFIT NAME
              </label>
              <input
                id="save-outfit-name-input"
                type="text"
                maxLength={63}
                value={saveOutfitName}
                onChange={(e) => setSaveOutfitName(e.target.value)}
                placeholder="e.g. Evening Casual"
                autoFocus
                aria-invalid={Boolean(validationError)}
                aria-describedby={validationError ? 'save-outfit-error' : undefined}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '6px 8px',
                  fontSize: 12,
                  background: V.bg,
                  color: V.ink,
                  border: `1px solid ${validationError ? V.err || '#ef4444' : V.outv}`,
                  borderRadius: V.rs,
                  outline: 'none',
                }}
              />
              <div
                id="save-outfit-error"
                role="alert"
                style={{
                  minHeight: 18,
                  marginTop: 3,
                  fontSize: 11,
                  color: V.err || '#ef4444',
                }}
              >
                {validationError || saveError}
              </div>

              <div style={{ margin: '10px 0 14px' }}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: V.ink,
                    marginBottom: 6,
                  }}
                >
                  INCLUDE WORN CATEGORIES
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {[
                    { key: 'clothing', label: 'Clothing' },
                    { key: 'body', label: 'Body Parts' },
                    { key: 'attachment', label: 'Attachments' },
                  ].map(({ key, label }) => {
                    const count = categoryCounts[key] || 0;
                    return (
                      <label
                        key={key}
                        htmlFor={`save-cat-${key}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          fontSize: 12,
                          color: V.ink,
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          id={`save-cat-${key}`}
                          type="checkbox"
                          checked={Boolean(saveCategories[key])}
                          onChange={(e) =>
                            setSaveCategories((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }))
                          }
                          style={{ cursor: 'pointer' }}
                        />
                        <span>
                          {label} ({count})
                        </span>
                      </label>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11, color: V.ink2, marginTop: 8 }}>
                  {itemsToSave.length} worn item(s) selected to link.
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 8,
                  marginTop: 16,
                }}
              >
                <button
                  type="button"
                  onClick={closeSaveModal}
                  disabled={busy}
                  style={{
                    padding: '5px 12px',
                    fontSize: 11,
                    fontWeight: 600,
                    background: 'transparent',
                    color: V.ink,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                    cursor: busy ? 'not-allowed' : 'pointer',
                  }}
                >
                  CANCEL
                </button>
                <button
                  type="submit"
                  disabled={Boolean(validationError) || itemsToSave.length === 0 || busy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    padding: '5px 14px',
                    fontSize: 11,
                    fontWeight: 700,
                    background: V.pri,
                    color: V.onpri || '#fff',
                    border: 'none',
                    borderRadius: V.rs,
                    cursor:
                      Boolean(validationError) || itemsToSave.length === 0 || busy
                        ? 'not-allowed'
                        : 'pointer',
                    opacity: Boolean(validationError) || itemsToSave.length === 0 || busy ? 0.6 : 1,
                  }}
                >
                  {busy ? (
                    <>
                      <CrystalLoader size={14} variant="inline" />
                      <span>SAVING…</span>
                    </>
                  ) : (
                    'SAVE'
                  )}
                </button>
              </div>
            </form>
          </div>
        </FocusTrap>
      )}
    </section>
  );
}
