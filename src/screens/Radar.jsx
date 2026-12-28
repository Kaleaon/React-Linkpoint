import { useEffect, useMemo, useState, useRef } from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import { useApp } from '../context/AppContext.jsx';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion.js';
import { useRlvState, maskRlvName, RLV_STRINGS } from '../hooks/useRlvState.ts';
import { app } from '../linkpoint/app.ts';
import { slBridge } from '../linkpoint/sl-bridge.ts';
import Icon from '../components/Icon.jsx';
import FormField from '../components/FormField.jsx';
import SegmentedTabs from '../components/SegmentedTabs.jsx';
import TabPanel from '../components/TabPanel';
import { subView } from '../theme/constants.js';
import TouchTarget from '../components/TouchTarget.tsx';
import FocusRing from '../components/FocusRing.tsx';
import { COMPASS } from '../data/content.js';

export default function Radar() {
  const { V, t } = useTheme();
  const { state, actions } = useApp();
  const rlv = useRlvState();
  const prefersReducedMotion = usePrefersReducedMotion();

  // Mode: "person" (Avatars) vs "item" (Objects & Attachments)
  // Synchronized with state.rMode ("person" / "item" or "AV" / "OBJ")
  const activeMode = useMemo(() => {
    const m = state.rMode || 'person';
    if (m === 'OBJ' || m === 'item' || m === 'ITEM' || m === 'OBJECT') return 'item';
    return 'person';
  }, [state.rMode]);

  // Sub-filter for items: "all" | "in_sim" | "on_avatar"
  const [itemSubFilter, setItemSubFilter] = useState('all');

  // Search & Sorting
  const searchInputRef = useRef(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('distance'); // "distance" | "name" | "impact"
  const [groupByType, setGroupByType] = useState(false); // whether to group items into In Sim vs On Avatar sections
  const [showScope, setShowScope] = useState(true); // show/collapse radar sweep scope

  // Selection & Actions
  const [selectedId, setSelectedId] = useState(null);
  const [longPressMenuId, setLongPressMenuId] = useState(null);
  const holdTimerRef = useRef(null);
  const longPressFiredRef = useRef(false);
  const modToggleRefs = useRef(new Map());

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    };
  }, []);

  // Live simulator updates
  const [liveObjects, setLiveObjects] = useState(() => [...(app.world?.objects || [])]);
  const [liveNearby, setLiveNearby] = useState(() => [...(app.world?.nearbyUsers || [])]);
  const [activeSpeakers, setActiveSpeakers] = useState({});

  useEffect(() => {
    const handleObjectsChanged = (items) => setLiveObjects([...items]);
    const handleNearbyChanged = (items) => setLiveNearby([...items]);
    const handleTypingChanged = () => setLiveNearby([...(app.world?.nearbyUsers || [])]);
    const handleSpeaking = (data) => {
      const map = {};
      if (Array.isArray(data?.speakers)) {
        data.speakers.forEach((s) => {
          if (s.speaking) map[s.id] = s;
        });
      }
      setActiveSpeakers(map);
    };

    app.world?.on?.('objects_changed', handleObjectsChanged);
    app.world?.on?.('nearby_changed', handleNearbyChanged);
    app.world?.on?.('typing_changed', handleTypingChanged);
    app.voice?.on?.('speaking', handleSpeaking);

    return () => {
      app.world?.off?.('objects_changed', handleObjectsChanged);
      app.world?.off?.('nearby_changed', handleNearbyChanged);
      app.world?.off?.('typing_changed', handleTypingChanged);
      app.voice?.off?.('speaking', handleSpeaking);
    };
  }, []);

  // Distance range classifications (Firestorm style)
  const getBand = (dist) => {
    if (dist == null || !Number.isFinite(Number(dist)))
      return { name: 'RANGE UNKNOWN', tone: V.ink2, code: 'unknown' };
    const d = Number(dist);
    if (d <= 10) return { name: 'WHISPER (≤10m)', tone: V.pri, code: 'whisper' };
    if (d <= 20) return { name: 'CHAT (≤20m)', tone: V.ok, code: 'chat' };
    if (d <= 100) return { name: 'SHOUT (≤100m)', tone: V.info, code: 'shout' };
    return { name: 'BEYOND (>100m)', tone: V.ink2, code: 'beyond' };
  };

  const getCompass = (bearing) => {
    if (bearing == null || isNaN(bearing)) return 'N';
    const idx = Math.round(Number(bearing) / 22.5) % 16;
    return COMPASS[idx >= 0 ? idx : (idx + 16) % 16];
  };

  // 1. Process People (Avatars)
  const peopleList = useMemo(() => {
    if (!rlv.canShowNearbyAgents) return [];
    const seen = new Set();
    const result = [];

    // Live avatars from protocol
    liveNearby.forEach((u) => {
      if (!u.id || seen.has(u.id)) return;
      seen.add(u.id);
      const dist = u.distance != null ? Number(u.distance) : null;
      const brg = u.bearing ?? null;
      const isSpeaking = Boolean(
        activeSpeakers[u.id]?.speaking || activeSpeakers[u.name]?.speaking || u.speaking,
      );
      const rawName = u.name || `Resident ${String(u.id).slice(0, 8)}`;
      const displayName = maskRlvName(u.id, rawName);
      result.push({
        id: u.id,
        name: displayName,
        kind: 'person',
        distance: dist,
        bearing: brg,
        compass: getCompass(brg),
        meta: rlv.canShowLocation ? u.meta || '' : '',
        icon: 'user',
        isFriend: Boolean(app.friends?.isFriend?.(u.id) || app.friends?.isFriend?.(u.name)),
        typing: Boolean(u.typing),
        voice: Boolean(u.voice || isSpeaking),
        speaking: isSpeaking,
        payment: u.payment || null,
        age: u.age || null,
        position: rlv.canShowLocation && Array.isArray(u.position) ? u.position : null,
        altitude: rlv.canShowLocation && u.position?.[2] ? `${Math.round(u.position[2])}m` : null,
        coords:
          rlv.canShowLocation && u.position
            ? `<${Math.round(u.position[0])}, ${Math.round(u.position[1])}, ${Math.round(u.position[2])}>`
            : null,
      });
    });

    return result;
  }, [
    liveNearby,
    activeSpeakers,
    rlv.canShowNearbyAgents,
    rlv.canShowNames,
    rlv.canShowLocation,
    rlv.revision,
  ]);

  // 2. Process Items (Objects with IN SIM vs ON-AVATAR distinction)
  const itemsList = useMemo(() => {
    const seen = new Set();
    const result = [];

    // Live scene objects from simulator
    liveObjects.forEach((obj) => {
      if (!obj.id || obj.avatar || seen.has(obj.id)) return;
      seen.add(obj.id);

      const isAttachment = Boolean(
        obj.isAttachment ||
        obj.locationType === 'on_avatar' ||
        (obj.parentId && obj.parentId > 0) ||
        obj.attachmentPoint ||
        obj.attached,
      );

      const locationType = isAttachment ? 'on_avatar' : 'in_sim';
      const dist = obj.distance != null ? Number(obj.distance) : null;
      const brg = obj.bearing ?? null;

      result.push({
        id: obj.id,
        name: obj.name || `Object ${String(obj.id).slice(0, 8)}`,
        kind: 'item',
        locationType, // "in_sim" | "on_avatar"
        distance: dist,
        bearing: brg,
        compass: getCompass(brg),
        icon: isAttachment ? 'layers' : 'box',
        meta: obj.meta || '',
        attachedTo: obj.attachedTo || null,
        attachPoint: obj.attachmentPoint || null,
        parcel: obj.parcel || null,
        prims: obj.prims || obj.landImpact || null,
        scriptTime: obj.scriptTime || null,
        scripts: obj.scripts ?? null,
        memory: obj.memory || null,
        owner: obj.owner || null,
        coords: obj.position
          ? `<${Math.round(obj.position[0])}, ${Math.round(obj.position[1])}, ${Math.round(obj.position[2])}>`
          : null,
      });
    });

    return result;
  }, [liveObjects]);

  // Counts for tabs & filters
  const inSimCount = useMemo(
    () => itemsList.filter((it) => it.locationType === 'in_sim').length,
    [itemsList],
  );
  const onAvatarCount = useMemo(
    () => itemsList.filter((it) => it.locationType === 'on_avatar').length,
    [itemsList],
  );

  // Filtered & Sorted active list
  const activeEntries = useMemo(() => {
    let list = activeMode === 'person' ? peopleList : itemsList;

    // Filter items by In Sim vs On-Avatar sub-filter
    if (activeMode === 'item' && itemSubFilter !== 'all') {
      list = list.filter((item) => item.locationType === itemSubFilter);
    }

    // Filter by search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter((entry) => {
        const matchName = entry.name.toLowerCase().includes(q);
        const matchOwner = entry.owner?.toLowerCase().includes(q);
        const matchAttached = entry.attachedTo?.toLowerCase().includes(q);
        const matchParcel = entry.parcel?.toLowerCase().includes(q);
        const matchMeta = entry.meta?.toLowerCase().includes(q);
        const matchSlot = entry.attachPoint?.toLowerCase().includes(q);
        return matchName || matchOwner || matchAttached || matchParcel || matchMeta || matchSlot;
      });
    }

    // Sorting
    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'impact') {
        const primsA = a.prims || a.scripts || 0;
        const primsB = b.prims || b.scripts || 0;
        return primsB - primsA;
      }
      return Number(a.distance ?? 9999) - Number(b.distance ?? 9999);
    });
  }, [activeMode, peopleList, itemsList, itemSubFilter, searchQuery, sortBy]);

  // Touch, Long-press & Moderator disclosure handlers
  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    longPressFiredRef.current = false;
  };

  const handleItemTap = (id) => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    clearHoldTimer();
    setSelectedId((cur) => (cur === id ? null : id));
    setLongPressMenuId(null);
  };

  const handleModeratorToggle = (id) => {
    clearHoldTimer();
    setSelectedId(null);
    setLongPressMenuId((cur) => (cur === id ? null : id));
  };

  const closeModeratorMenu = (id) => {
    clearHoldTimer();
    setLongPressMenuId(null);
    modToggleRefs.current.get(id)?.focus();
  };

  const handleTouchStart = (id) => {
    clearHoldTimer();
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      longPressFiredRef.current = true;
      setLongPressMenuId(id);
      setSelectedId(null);
    }, 450);
  };

  const handleTouchEnd = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  // Actions
  const handleAction = (label, target) => {
    setSelectedId(null);
    setLongPressMenuId(null);

    if (label === 'IM') {
      actions.setTab('Chat', 'IM');
      actions.setChip(target.name);
      actions.setScreen('Chat');
      actions.notify(`Opened IM with ${target.name}`);
      return;
    }

    if (label === 'PROFILE' || label === 'VIEW PROFILE') {
      if (typeof actions.setTarget === 'function')
        actions.setTarget({ name: target.attachedTo || target.name, id: target.id });
      actions.setScreen('Profile');
      actions.notify(`Opened Profile for ${target.attachedTo || target.name}`);
      return;
    }

    if (label === 'FRIEND') {
      app.friends.sendFriendRequest(target.id).then(
        () => actions.notify(`Friendship offered to ${target.name}`),
        (err) => actions.notify(err instanceof Error ? err.message : 'Unable to offer friendship'),
      );
      return;
    }

    if (label === 'ZOOM') {
      const ok = app.world?.focusObjectById?.(target.id);
      actions.setScreen('3D View');
      actions.notify(
        ok
          ? `Zoomed in on ${target.name}`
          : `Showing 3D view (${target.name} position unavailable)`,
      );
      return;
    }

    if (label === 'TELEPORT TO' || label === 'OFFER TP') {
      const region = app.world?.region?.name;
      const position = target.position;
      if (
        label === 'TELEPORT TO' &&
        region &&
        Array.isArray(position) &&
        position.slice(0, 3).every(Number.isFinite)
      ) {
        app.protocol
          .teleportCoordinate({
            region,
            x: position[0],
            y: position[1],
            z: position[2] + 1,
          })
          .then(
            () => actions.notify(`Teleport to ${target.name} requested`),
            (err) => {
              if (!app.interactions.teleportSession) {
                actions.notify(err instanceof Error ? err.message : 'Teleport failed');
              }
            },
          );
      } else {
        if (label === 'OFFER TP') {
          slBridge.offerTeleport({ id: target.id }).then(
            () => actions.notify(`Teleport offered to ${target.name}`),
            (err) =>
              actions.notify(
                err instanceof Error ? err.message : `Could not offer a teleport to ${target.name}`,
              ),
          );
        } else {
          actions.notify(`Cannot teleport: the position of ${target.name} is unknown.`);
        }
      }
      return;
    }

    if (label === 'CAM TO' || label === 'TRACK' || label === 'INSPECT') {
      const ok = app.world?.focusObjectById?.(target.id);
      if (ok) actions.setScreen('3D View');
      actions.notify(
        ok
          ? `Camera focused on ${target.name}`
          : `${target.name} is not in view, so the camera cannot focus on it.`,
      );
      return;
    }

    if (label === 'TOUCH') {
      slBridge.touchObject({ id: target.id }).then(
        () => actions.notify(`Touched ${target.name}`),
        (err) =>
          actions.notify(err instanceof Error ? err.message : `Could not touch ${target.name}`),
      );
      return;
    }

    if (label === 'MUTE' || label === 'MUTE OBJECT') {
      if (target.kind === 'person') {
        app.chatExtended?.muteUser?.(target.name);
      } else {
        app.chatExtended?.muteObject?.(target.name);
      }
      actions.notify(`Muted on this device: ${target.name}`);
      return;
    }

    if (label === 'DETACH') {
      slBridge.detachAttachment({ id: target.id }).then(
        () => actions.notify(`Detached ${target.name}`),
        (err) =>
          actions.notify(err instanceof Error ? err.message : `Could not detach ${target.name}`),
      );
      return;
    }

    actions.notify(`${label} is not available yet.`);
  };

  const actionBtn = (primary) => ({
    padding: '9px 12px',
    minHeight: '36px',
    borderRadius: V.rs,
    border: '1px solid ' + (primary ? V.pri : V.outv),
    background: primary ? V.pri : V.surf,
    color: primary ? V.onpri : V.ink,
    font: '700 11px/1 ' + t.dfont,
    cursor: 'pointer',
  });

  // Render Scope Rings & Blips
  // Sqrt scale allows close range (10m) to stay clear while 150m still fits nicely
  const rPix = (dm) => Math.min(88, 76 * Math.sqrt(Math.min(Math.max(dm, 0), 160) / 100));

  const scopeBlips = useMemo(() => {
    return activeEntries
      .filter((entry) => entry.distance != null && entry.bearing != null)
      .slice(0, 24)
      .map((entry) => {
        const dm = Number(entry.distance || 0);
        const rad = (Number(entry.bearing || 0) - 90) * (Math.PI / 180);
        const distPx = rPix(dm);
        const x = Math.cos(rad) * distPx;
        const y = Math.sin(rad) * distPx;
        const isSelected = selectedId === entry.id;

        return {
          ...entry,
          x,
          y,
          isSelected,
        };
      });
  }, [activeEntries, selectedId]);

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: V.bg,
        color: V.ink,
        overflow: 'hidden',
      }}
    >
      <SegmentedTabs screen="Radar" />

      <TabPanel
        screen="Radar"
        label={subView(state, 'Radar') || 'AVATAR'}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* 2. SUB-FILTERS: WHEN IN ITEM MODE -> IN SIM VS ON-AVATAR DISTINCTION */}
        {activeMode === 'item' && (
          <div
            style={{
              flex: 'none',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              background: V.surf,
              borderBottom: '1px solid ' + V.outv,
              overflowX: 'auto',
            }}
          >
            <h2
              style={{
                font: '700 9.5px/1 ' + t.dfont,
                letterSpacing: '.12em',
                color: V.ink2,
                marginRight: '4px',
                flex: 'none',
                margin: 0,
                padding: 0,
              }}
            >
              DISTINCTION:
            </h2>

            {/* ALL ITEMS */}
            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius="999px">
              <TouchTarget
                type="button"
                minSize={24}
                padding="4px 10px"
                aria-pressed={itemSubFilter === 'all'}
                onClick={() => setItemSubFilter('all')}
                style={{
                  borderRadius: '999px',
                  border: '1px solid ' + (itemSubFilter === 'all' ? V.pri : V.outv),
                  background: itemSubFilter === 'all' ? V.priC : 'transparent',
                  color: itemSubFilter === 'all' ? V.onpriC : V.ink,
                  font: '600 10.5px/1 ' + t.font,
                  gap: '5px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>All Items</span>
                <span style={{ opacity: 0.8, fontSize: '9px' }}>({itemsList.length})</span>
              </TouchTarget>
            </FocusRing>

            {/* IN SIM DISTINCTION */}
            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius="999px">
              <TouchTarget
                type="button"
                minSize={24}
                padding="4px 10px"
                aria-pressed={itemSubFilter === 'in_sim'}
                onClick={() => setItemSubFilter('in_sim')}
                style={{
                  borderRadius: '999px',
                  border: '1px solid ' + (itemSubFilter === 'in_sim' ? V.ok : V.outv),
                  background:
                    itemSubFilter === 'in_sim' ? 'rgba(34, 197, 94, 0.18)' : 'transparent',
                  color: itemSubFilter === 'in_sim' ? V.ok : V.ink,
                  font: '700 10.5px/1 ' + t.font,
                  gap: '5px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    background: V.ok,
                    display: 'inline-block',
                  }}
                />
                <span>IN SIM (Rezzed)</span>
                <span style={{ opacity: 0.8, fontSize: '9px' }}>({inSimCount})</span>
              </TouchTarget>
            </FocusRing>

            {/* ON-AVATAR DISTINCTION */}
            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius="999px">
              <TouchTarget
                type="button"
                minSize={24}
                padding="4px 10px"
                aria-pressed={itemSubFilter === 'on_avatar'}
                onClick={() => setItemSubFilter('on_avatar')}
                style={{
                  borderRadius: '999px',
                  border: '1px solid ' + (itemSubFilter === 'on_avatar' ? V.sec2 : V.outv),
                  background:
                    itemSubFilter === 'on_avatar' ? 'rgba(168, 85, 247, 0.18)' : 'transparent',
                  color: itemSubFilter === 'on_avatar' ? V.sec2 : V.ink,
                  font: '700 10.5px/1 ' + t.font,
                  gap: '5px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    background: V.sec2,
                    display: 'inline-block',
                  }}
                />
                <span>ON-AVATAR (Worn / HUDs)</span>
                <span style={{ opacity: 0.8, fontSize: '9px' }}>({onAvatarCount})</span>
              </TouchTarget>
            </FocusRing>

            {/* Grouping toggle */}
            <div
              style={{
                marginLeft: 'auto',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                flex: 'none',
              }}
            >
              <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                <TouchTarget
                  type="button"
                  minSize={24}
                  padding="4px 8px"
                  aria-pressed={groupByType}
                  onClick={() => setGroupByType((g) => !g)}
                  title="Toggle Grouped View"
                  style={{
                    borderRadius: V.rs,
                    border: '1px solid ' + (groupByType ? V.pri : V.outv),
                    background: groupByType ? V.priC : 'transparent',
                    color: groupByType ? V.pri : V.ink2,
                    fontSize: '10px',
                    fontFamily: t.dfont,
                  }}
                >
                  {groupByType ? 'GROUPED' : 'FLAT'}
                </TouchTarget>
              </FocusRing>
            </div>
          </div>
        )}

        {/* 3. SEARCH & SORT BAR */}
        <div
          style={{
            flex: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px 12px',
            background: V.surf2,
            borderBottom: '1px solid ' + V.outv,
          }}
        >
          <div style={{ flex: 1 }}>
            <div
              className="search-container"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                background: V.surf,
                border: '1px solid ' + V.outv,
                borderRadius: V.rs,
                padding: '0 8px',
                minHeight: '28px',
              }}
            >
              <Icon name="search" size={13} style={{ color: V.ink2 }} />
              <FormField
                error={
                  searchQuery.length === 1 ? 'Filter query must be at least 2 characters.' : null
                }
                style={{ flex: 1 }}
              >
                <input
                  ref={searchInputRef}
                  aria-label={
                    activeMode === 'person'
                      ? 'Filter residents by name or status'
                      : 'Filter radar items by name, parcel, or avatar'
                  }
                  type="text"
                  className="search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={
                    activeMode === 'person'
                      ? 'Filter residents by name, status...'
                      : 'Filter items by name, parcel, avatar...'
                  }
                  style={{
                    width: '100%',
                    background: 'transparent',
                    border: 'none',
                    color: V.ink,
                    fontSize: '11px',
                    fontFamily: t.font,
                  }}
                />
              </FormField>
              {searchQuery ? (
                <TouchTarget
                  type="button"
                  aria-label="Clear search input"
                  minSize={24}
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: V.ink2,
                    padding: 0,
                  }}
                >
                  <Icon name="x" size={14} aria-hidden="true" />
                </TouchTarget>
              ) : null}
            </div>
          </div>

          {/* Sort selector */}
          <select
            aria-label="Sort radar entities"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            style={{
              height: '28px',
              background: V.surf,
              color: V.ink,
              border: '1px solid ' + V.outv,
              borderRadius: V.rs,
              padding: '0 6px',
              fontSize: '10px',
              fontFamily: t.dfont,
              cursor: 'pointer',
            }}
          >
            <option value="distance">SORT: DISTANCE</option>
            <option value="name">SORT: NAME</option>
            {activeMode === 'item' && <option value="impact">SORT: PRIMS / IMPACT</option>}
          </select>

          {/* Toggle Radar Scope Visibility */}
          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
            <TouchTarget
              type="button"
              minSize={24}
              padding={0}
              onClick={() => setShowScope((s) => !s)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setShowScope((s) => !s);
                }
              }}
              aria-label={showScope ? 'Collapse Radar Scope' : 'Expand Radar Scope'}
              aria-expanded={showScope}
              aria-controls="radar-scope-panel"
              title={showScope ? 'Collapse Radar Scope' : 'Expand Radar Scope'}
              style={{
                flex: 'none',
                width: '28px',
                height: '28px',
                border: '1px solid ' + V.outv,
                borderRadius: V.rs,
                background: showScope ? V.surf : 'transparent',
                color: showScope ? V.pri : V.ink2,
              }}
            >
              <Icon name="radar" size={15} aria-hidden="true" />
            </TouchTarget>
          </FocusRing>
        </div>

        {/* 4. CIRCULAR RADAR SCOPE (FIRESTORM CONCENTRIC RINGS & BLIPS) */}
        {showScope && (
          <div
            id="radar-scope-panel"
            style={{
              flex: 'none',
              height: '148px',
              position: 'relative',
              background: 'radial-gradient(circle, ' + V.surf + ' 0%, ' + V.bg + ' 100%)',
              borderBottom: '1px solid ' + V.outv,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
            }}
          >
            {/* Subtle Grid Backdrop */}
            <div
              style={{
                position: 'absolute',
                inset: 0,
                backgroundImage:
                  'linear-gradient(' +
                  V.outv +
                  ' 1px, transparent 1px), linear-gradient(90deg, ' +
                  V.outv +
                  ' 1px, transparent 1px)',
                backgroundSize: '20px 20px',
                opacity: 0.25,
              }}
            />

            {/* Compass Axis Lines */}
            <div
              style={{
                position: 'absolute',
                width: '100%',
                height: '1px',
                background: V.outv,
                opacity: 0.4,
              }}
            />
            <div
              style={{
                position: 'absolute',
                height: '100%',
                width: '1px',
                background: V.outv,
                opacity: 0.4,
              }}
            />

            {/* Compass Cardinal Indicators */}
            <span
              style={{
                position: 'absolute',
                top: '4px',
                font: '700 8.5px/1 ' + t.dfont,
                color: V.ink2,
                letterSpacing: '.1em',
              }}
            >
              N
            </span>
            <span
              style={{
                position: 'absolute',
                bottom: '4px',
                font: '700 8.5px/1 ' + t.dfont,
                color: V.ink2,
                letterSpacing: '.1em',
              }}
            >
              S
            </span>
            <span
              style={{
                position: 'absolute',
                right: '6px',
                font: '700 8.5px/1 ' + t.dfont,
                color: V.ink2,
                letterSpacing: '.1em',
              }}
            >
              E
            </span>
            <span
              style={{
                position: 'absolute',
                left: '6px',
                font: '700 8.5px/1 ' + t.dfont,
                color: V.ink2,
                letterSpacing: '.1em',
              }}
            >
              W
            </span>

            {/* Concentric Range Rings: Whisper (10m), Chat (20m), Shout (100m) */}
            {[
              { dm: 10, label: '10m', color: V.pri, opacity: 0.35 },
              { dm: 20, label: '20m', color: V.ok, opacity: 0.3 },
              { dm: 100, label: '100m', color: V.info, opacity: 0.2 },
            ].map((ring, idx) => {
              const r = rPix(ring.dm);
              return (
                <div
                  key={idx}
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: `${r * 2}px`,
                    height: `${r * 2}px`,
                    transform: 'translate(-50%, -50%)',
                    borderRadius: '50%',
                    border: `1px solid ${ring.color}`,
                    opacity: ring.opacity,
                    pointerEvents: 'none',
                  }}
                />
              );
            })}

            {/* Central Ping for "You" */}
            <div
              style={{
                position: 'absolute',
                left: '50%',
                top: '50%',
                width: '12px',
                height: '12px',
                transform: 'translate(-50%, -50%)',
                borderRadius: '50%',
                background: V.pri,
                opacity: 0.3,
                animation: prefersReducedMotion
                  ? 'none'
                  : 'ping 2.5s cubic-bezier(0, 0, 0.2, 1) infinite',
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: '50%',
                top: '50%',
                width: '6px',
                height: '6px',
                transform: 'translate(-50%, -50%)',
                borderRadius: '50%',
                background: V.pri,
                zIndex: 5,
              }}
              title="You (Center)"
            />

            {/* Interactive Radar Blips */}
            {scopeBlips.map((blip) => {
              const isAvatar = blip.kind === 'person';
              const isInSim = blip.locationType === 'in_sim';
              const blipColor = isAvatar ? V.pri : isInSim ? V.ok : V.sec2;
              const blipLabel = `${blip.name} (${Math.round(blip.distance)}m, ${blip.compass})`;

              return (
                <FocusRing key={blip.id} ringColor={V.pri} ringOffset={0} borderRadius="50%">
                  <TouchTarget
                    type="button"
                    minSize={24}
                    padding={0}
                    aria-label={blipLabel}
                    aria-pressed={blip.isSelected}
                    title={blipLabel}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleItemTap(blip.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleItemTap(blip.id);
                      }
                    }}
                    style={{
                      position: 'absolute',
                      left: `calc(50% + ${blip.x}px)`,
                      top: `calc(50% + ${blip.y}px)`,
                      transform: 'translate(-50%, -50%)',
                      width: '24px',
                      height: '24px',
                      background: 'transparent',
                      border: 'none',
                      borderRadius: '50%',
                      padding: 0,
                      zIndex: blip.isSelected ? 8 : 4,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: blip.isSelected ? '11px' : '7px',
                        height: blip.isSelected ? '11px' : '7px',
                        borderRadius: isInSim ? '1px' : '50%',
                        background: blipColor,
                        border: blip.isSelected ? '2px solid #fff' : '1px solid rgba(0,0,0,0.5)',
                        boxShadow: blip.isSelected ? `0 0 8px ${blipColor}` : 'none',
                        transition: 'all .15s ease',
                        display: 'block',
                        pointerEvents: 'none',
                      }}
                    />
                  </TouchTarget>
                </FocusRing>
              );
            })}

            {/* Legend Info */}
            <div
              style={{
                position: 'absolute',
                bottom: '4px',
                right: '8px',
                display: 'flex',
                gap: '8px',
                fontSize: '8.5px',
                fontFamily: t.dfont,
                color: V.ink2,
              }}
            >
              {activeMode === 'item' ? (
                <>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        background: V.ok,
                        display: 'inline-block',
                      }}
                    />
                    IN SIM
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        background: V.sec2,
                        display: 'inline-block',
                      }}
                    />
                    ON-AVATAR
                  </span>
                </>
              ) : (
                <>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        background: V.pri,
                        display: 'inline-block',
                      }}
                    />
                    WHISPER 10m
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        background: V.ok,
                        display: 'inline-block',
                      }}
                    />
                    CHAT 20m
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {/* 5. RADAR LIST ENTRIES */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '8px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          {activeEntries.length === 0 ? (
            <div style={{ padding: '32px 16px', textAlign: 'center', color: V.ink2 }}>
              <Icon name="radar" size={36} style={{ margin: '0 auto 12px', opacity: 0.6 }} />
              <h3 style={{ font: '700 14px/1.3 ' + t.dfont, color: V.ink, marginBottom: '4px' }}>
                {activeMode === 'person' && !rlv.canShowNearbyAgents
                  ? 'NEARBY RESIDENTS RESTRICTED'
                  : activeMode === 'person'
                    ? 'NO RESIDENTS IN RANGE'
                    : 'NO SIMULATOR ITEMS IN RANGE'}
              </h3>
              <p style={{ fontSize: '11px', maxWidth: '300px', margin: '0 auto' }}>
                {activeMode === 'person' && !rlv.canShowNearbyAgents
                  ? RLV_STRINGS.blockedNearby
                  : searchQuery
                    ? `No results matching "${searchQuery}". Try clearing search filter.`
                    : activeMode === 'person'
                      ? 'No other avatars within region draw distance.'
                      : 'No items matching selected location filter.'}
              </p>
            </div>
          ) : (
            activeEntries.map((entry) => {
              const isSelected = selectedId === entry.id;
              const isLongPressMenu = longPressMenuId === entry.id;
              const band = getBand(entry.distance);
              const isAvatar = entry.kind === 'person';
              const isInSim = entry.locationType === 'in_sim';
              const isOnAvatar = entry.locationType === 'on_avatar';
              const rowLabel =
                entry.distance != null
                  ? `${entry.name} (${Math.round(entry.distance)}m, ${entry.compass})`
                  : `${entry.name} (Nearby, ${entry.compass})`;
              const modPanelId = `radar-mod-panel-${String(entry.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;

              return (
                <div
                  key={entry.id}
                  style={{
                    flex: 'none',
                    border:
                      isSelected || isLongPressMenu
                        ? `1px solid ${band.tone}`
                        : `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                    background: isSelected ? V.surf2 : V.surf,
                    transition: 'all .12s ease',
                    overflow: 'hidden',
                  }}
                >
                  {/* Main Row Content + Sibling Moderator Disclosure Control */}
                  <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                    <FocusRing ringColor={V.pri} ringOffset={-2} borderRadius={V.rs}>
                      <div
                        className="radar-list-row"
                        role="button"
                        tabIndex={0}
                        aria-label={rowLabel}
                        aria-pressed={isSelected}
                        onClick={() => handleItemTap(entry.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleItemTap(entry.id);
                          } else if (e.key === 'Escape' && isLongPressMenu) {
                            e.preventDefault();
                            closeModeratorMenu(entry.id);
                          }
                        }}
                        onTouchStart={() => handleTouchStart(entry.id)}
                        onTouchEnd={handleTouchEnd}
                        onMouseDown={() => handleTouchStart(entry.id)}
                        onMouseUp={handleTouchEnd}
                        onMouseLeave={handleTouchEnd}
                        style={{
                          flex: 1,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: '10px',
                          padding: '9px 8px 9px 12px',
                          minWidth: '24px',
                          minHeight: '24px',
                          cursor: 'pointer',
                        }}
                      >
                        {/* Left Icon with Band Tone */}
                        <div
                          style={{
                            width: '32px',
                            height: '32px',
                            borderRadius: V.rs,
                            background: isAvatar
                              ? V.priC
                              : isInSim
                                ? 'rgba(34, 197, 94, 0.14)'
                                : 'rgba(168, 85, 247, 0.14)',
                            color: isAvatar ? V.pri : isInSim ? V.ok : V.sec2,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flex: 'none',
                            marginTop: '2px',
                          }}
                        >
                          <Icon name={entry.icon} size={16} />
                        </div>

                        {/* Center Details */}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <strong
                              style={{
                                font: '700 14px/1.3 ' + t.font,
                                color: V.ink,
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {entry.name}
                            </strong>

                            {/* ITEM LOCATION DISTINCTION BADGE */}
                            {!isAvatar && isInSim && (
                              <span
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: '4px',
                                  background: 'rgba(34, 197, 94, 0.18)',
                                  color: V.ok,
                                  fontSize: '9px',
                                  fontWeight: 800,
                                  fontFamily: t.dfont,
                                  letterSpacing: '.06em',
                                  border: '1px solid rgba(34, 197, 94, 0.35)',
                                }}
                              >
                                IN SIM
                              </span>
                            )}

                            {!isAvatar && isOnAvatar && (
                              <span
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: '4px',
                                  background: 'rgba(168, 85, 247, 0.18)',
                                  color: V.sec2,
                                  fontSize: '9px',
                                  fontWeight: 800,
                                  fontFamily: t.dfont,
                                  letterSpacing: '.06em',
                                  border: '1px solid rgba(168, 85, 247, 0.35)',
                                }}
                              >
                                ON AVATAR
                              </span>
                            )}

                            {/* Person Badges */}
                            {isAvatar && entry.isFriend && (
                              <span
                                style={{
                                  padding: '1px 5px',
                                  borderRadius: '4px',
                                  background: V.priC,
                                  color: V.pri,
                                  fontSize: '8.5px',
                                  fontWeight: 700,
                                }}
                              >
                                FRIEND
                              </span>
                            )}

                            {isAvatar && entry.typing && (
                              <span
                                style={{
                                  padding: '1px 5px',
                                  borderRadius: '4px',
                                  background: 'rgba(59, 130, 246, 0.15)',
                                  color: V.info,
                                  fontSize: '8.5px',
                                  fontWeight: 700,
                                }}
                              >
                                TYPING
                              </span>
                            )}
                          </div>

                          {/* Secondary Information Line */}
                          <div
                            style={{
                              font: '400 11px/1.3 ' + t.font,
                              color: V.ink2,
                              marginTop: '2px',
                            }}
                          >
                            {!isAvatar && isInSim && (
                              <span>
                                {entry.parcel ? `Parcel: ${entry.parcel} · ` : ''}
                                {entry.prims ? `${entry.prims} prims · ` : ''}
                                {entry.scriptTime ? `${entry.scriptTime} script` : ''}
                                {entry.owner ? ` · Owner: ${entry.owner}` : ''}
                              </span>
                            )}

                            {!isAvatar && isOnAvatar && (
                              <span>
                                <strong style={{ color: V.sec2 }}>
                                  {entry.attachedTo === 'you'
                                    ? 'Worn by you'
                                    : `Worn by ${entry.attachedTo}`}
                                </strong>
                                {entry.attachPoint ? ` · ${entry.attachPoint}` : ''}
                                {entry.scripts
                                  ? ` · ${entry.scripts} scripts${entry.memory ? ` (${entry.memory})` : ''}`
                                  : ''}
                              </span>
                            )}

                            {isAvatar && (
                              <span>
                                {entry.coords ? `${entry.coords} · ` : ''}
                                {entry.meta}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Right Distance & Bearing Pill */}
                        <div style={{ flex: 'none', textAlign: 'right' }}>
                          <div
                            style={{
                              padding: '3px 7px',
                              borderRadius: V.rs,
                              border: `1px solid ${band.tone}`,
                              color: band.tone,
                              font: '700 11px/1 ' + t.dfont,
                              background: 'transparent',
                              display: 'inline-block',
                            }}
                          >
                            {entry.distance != null ? `${Math.round(entry.distance)}m` : 'Nearby'}
                          </div>
                          <div
                            style={{
                              fontSize: '9px',
                              fontFamily: t.dfont,
                              color: V.ink2,
                              marginTop: '3px',
                            }}
                          >
                            {entry.compass} · {Math.round(entry.bearing || 0)}°
                          </div>
                        </div>
                      </div>
                    </FocusRing>

                    <FocusRing ringColor={V.pri} ringOffset={-2} borderRadius={V.rs}>
                      <TouchTarget
                        ref={(el) => {
                          if (el) {
                            modToggleRefs.current.set(entry.id, el);
                          } else {
                            modToggleRefs.current.delete(entry.id);
                          }
                        }}
                        type="button"
                        minSize={24}
                        padding={0}
                        aria-label={`Moderator actions for ${entry.name}`}
                        aria-expanded={isLongPressMenu}
                        aria-controls={modPanelId}
                        title={`Moderator actions for ${entry.name}`}
                        onClick={() => handleModeratorToggle(entry.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleModeratorToggle(entry.id);
                          } else if (e.key === 'Escape' && isLongPressMenu) {
                            e.preventDefault();
                            closeModeratorMenu(entry.id);
                          }
                        }}
                        style={{
                          width: '28px',
                          height: '28px',
                          marginRight: '6px',
                          borderRadius: V.rs,
                          border: '1px solid ' + (isLongPressMenu ? V.err : 'transparent'),
                          background: isLongPressMenu ? 'rgba(239, 68, 68, 0.14)' : 'transparent',
                          color: isLongPressMenu ? V.err : V.ink2,
                        }}
                      >
                        <Icon name="more-vertical" size={15} aria-hidden="true" />
                      </TouchTarget>
                    </FocusRing>
                  </div>

                  {/* 6. EXPANDED ACTIONS ON TAP */}
                  {isSelected && (
                    <div
                      style={{
                        borderTop: '1px solid ' + V.outv,
                        background: V.surf2,
                        padding: '8px 12px',
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '6px',
                      }}
                    >
                      {isAvatar ? (
                        <>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              onClick={() => handleAction('PROFILE', entry)}
                              style={actionBtn(false)}
                            >
                              PROFILE
                            </TouchTarget>
                          </FocusRing>
                          {!entry.isFriend && (
                            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                              <TouchTarget
                                type="button"
                                minSize={24}
                                onClick={() => handleAction('FRIEND', entry)}
                                style={actionBtn(false)}
                              >
                                ADD FRIEND
                              </TouchTarget>
                            </FocusRing>
                          )}
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              onClick={() => handleAction('ZOOM', entry)}
                              style={actionBtn(false)}
                            >
                              ZOOM TO
                            </TouchTarget>
                          </FocusRing>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              onClick={() => handleAction('IM', entry)}
                              style={actionBtn(true)}
                            >
                              MESSAGE
                            </TouchTarget>
                          </FocusRing>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('TELEPORT TO', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.outv,
                                background: V.surf,
                                color: V.ink,
                                font: '600 10.5px/1 ' + t.dfont,
                              }}
                            >
                              TELEPORT TO
                            </TouchTarget>
                          </FocusRing>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('MUTE', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.err,
                                background: 'transparent',
                                color: V.err,
                                font: '600 10.5px/1 ' + t.dfont,
                                marginLeft: 'auto',
                              }}
                            >
                              MUTE
                            </TouchTarget>
                          </FocusRing>
                        </>
                      ) : isInSim ? (
                        /* IN SIM OBJECT ACTIONS */
                        <>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('TOUCH', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.pri,
                                background: V.pri,
                                color: V.onpri,
                                font: '700 10.5px/1 ' + t.dfont,
                              }}
                            >
                              TOUCH
                            </TouchTarget>
                          </FocusRing>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('CAM TO', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.outv,
                                background: V.surf,
                                color: V.ink,
                                font: '600 10.5px/1 ' + t.dfont,
                              }}
                            >
                              CAM TO OBJECT
                            </TouchTarget>
                          </FocusRing>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('INSPECT', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.outv,
                                background: V.surf,
                                color: V.ink,
                                font: '600 10.5px/1 ' + t.dfont,
                              }}
                            >
                              INSPECT PRIMS
                            </TouchTarget>
                          </FocusRing>
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('MUTE OBJECT', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.err,
                                background: 'transparent',
                                color: V.err,
                                font: '600 10.5px/1 ' + t.dfont,
                                marginLeft: 'auto',
                              }}
                            >
                              MUTE OBJECT
                            </TouchTarget>
                          </FocusRing>
                        </>
                      ) : (
                        /* ON-AVATAR ATTACHMENT ACTIONS */
                        <>
                          {entry.attachedTo && (
                            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                              <TouchTarget
                                type="button"
                                minSize={24}
                                padding="6px 10px"
                                onClick={() => handleAction('VIEW PROFILE', entry)}
                                style={{
                                  borderRadius: V.rs,
                                  border: '1px solid ' + V.outv,
                                  background: V.surf,
                                  color: V.ink,
                                  font: '600 10.5px/1 ' + t.dfont,
                                }}
                              >
                                WEARER PROFILE
                              </TouchTarget>
                            </FocusRing>
                          )}
                          <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="6px 10px"
                              onClick={() => handleAction('CAM TO', entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.outv,
                                background: V.surf,
                                color: V.ink,
                                font: '600 10.5px/1 ' + t.dfont,
                              }}
                            >
                              FOCUS ATTACHMENT
                            </TouchTarget>
                          </FocusRing>
                          {entry.attachedTo === 'you' ? (
                            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                              <TouchTarget
                                type="button"
                                minSize={24}
                                padding="6px 10px"
                                onClick={() => handleAction('DETACH', entry)}
                                style={{
                                  borderRadius: V.rs,
                                  border: '1px solid ' + V.err,
                                  background: 'transparent',
                                  color: V.err,
                                  font: '700 10.5px/1 ' + t.dfont,
                                }}
                              >
                                DETACH FROM AVATAR
                              </TouchTarget>
                            </FocusRing>
                          ) : (
                            <FocusRing ringColor={V.pri} ringOffset={0} borderRadius={V.rs}>
                              <TouchTarget
                                type="button"
                                minSize={24}
                                padding="6px 10px"
                                onClick={() => handleAction('MUTE OBJECT', entry)}
                                style={{
                                  borderRadius: V.rs,
                                  border: '1px solid ' + V.err,
                                  background: 'transparent',
                                  color: V.err,
                                  font: '600 10.5px/1 ' + t.dfont,
                                  marginLeft: 'auto',
                                }}
                              >
                                MUTE SCRIPTS
                              </TouchTarget>
                            </FocusRing>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* 7. MODERATOR MENU (DISCLOSURE + OPTIONAL LONG-PRESS) */}
                  {isLongPressMenu && (
                    <div
                      id={modPanelId}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          closeModeratorMenu(entry.id);
                        }
                      }}
                      style={{
                        borderTop: '1px solid ' + V.err,
                        background: 'rgba(239, 68, 68, 0.08)',
                        padding: '8px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }}
                    >
                      <h3
                        style={{
                          font: '700 9px/1 ' + t.dfont,
                          letterSpacing: '.15em',
                          color: V.err,
                          margin: 0,
                        }}
                      >
                        {isAvatar ? 'MODERATOR / ESTATE ACTIONS' : 'OBJECT MODERATOR ACTIONS'}
                      </h3>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {(isAvatar
                          ? ['EJECT', 'FREEZE', 'BAN', 'REPORT ABUSE']
                          : isInSim
                            ? ['RETURN TO OWNER', 'DERENDER', 'BLOCK SOUND', 'REPORT PRIM']
                            : ['DERENDER ATTACHMENT', 'BLOCK SCRIPTS', 'REPORT ATTACHMENT']
                        ).map((label) => (
                          <FocusRing
                            key={label}
                            ringColor={V.pri}
                            ringOffset={0}
                            borderRadius={V.rs}
                          >
                            <TouchTarget
                              type="button"
                              minSize={24}
                              padding="5px 10px"
                              onClick={() => handleAction(label, entry)}
                              style={{
                                borderRadius: V.rs,
                                border: '1px solid ' + V.err,
                                background: 'transparent',
                                color: V.err,
                                font: '700 9.5px/1 ' + t.dfont,
                              }}
                            >
                              {label}
                            </TouchTarget>
                          </FocusRing>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* 8. FOOTER SUMMARY STATUS BAR */}
        <div
          style={{
            flex: 'none',
            padding: '5px 12px',
            background: V.surf,
            borderTop: '1px solid ' + V.outv,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '10px',
            fontFamily: t.dfont,
            color: V.ink2,
          }}
        >
          <span>
            RADAR:{' '}
            {activeMode === 'person'
              ? `${peopleList.length} RESIDENTS`
              : `${itemsList.length} ITEMS (${inSimCount} IN SIM, ${onAvatarCount} ON AVATAR)`}
          </span>
          <span>DRAW DISTANCE: 128m</span>
        </div>
      </TabPanel>
    </div>
  );
}
