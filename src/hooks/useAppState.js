import { useCallback, useEffect, useRef, useState } from 'react';
import { LAYOUTS, PALETTES, lcarsGeometry } from '@linkpoint/design-system/tokens';
import { DEVICES, FLOATERS, HUD_DEFAULT, HUDS, CBTN, GRIDS } from '../theme/constants.js';
import {
  decodeSharedTheme,
  encodeSharedTheme,
  readSavedTheme,
  sanitizeTheme,
  themeFromPalette,
  THEME_STORAGE_KEY,
} from '../theme/customTheme.js';
import { readViewerSettings, saveViewerSettings } from './viewerSettings.js';
import { persistAndSyncKeybindings } from '../context/KeybindingsContext';
import { downloadSettingsBackupFile, validateSettingsBackup } from '../services/settingsBackup';
import { Utils } from '../linkpoint/utils';
import { localCache } from '../linkpoint/local-cache';
import { app } from '../linkpoint/app';
import { liveRegionAnnouncer } from '../services/LiveRegionAnnouncer';
import { deskKind, deskGeometry } from '../theme/deskStyle.js';
import { matchesKeyBinding } from '../linkpoint/key-bindings';
import { canModifyItem } from '../linkpoint/permissions';

export const FLOATER_STATE_STORAGE_KEY = 'linkpoint_floater_state';

function sanitizeRectMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, r] of Object.entries(raw)) {
    if (!r || typeof r !== 'object') continue;
    const x = Number(r.x);
    const y = Number(r.y);
    const w = Number(r.w);
    const h = Number(r.h);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
      out[id] = {
        x: Math.max(0, Math.round(x)),
        y: Math.max(0, Math.round(y)),
        w: Math.max(216, Math.round(w)),
        h: Math.max(96, Math.round(h)),
      };
    }
  }
  return out;
}

function sanitizeBoolMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, val] of Object.entries(raw)) {
    if (typeof val === 'boolean') out[id] = val;
  }
  return out;
}

export function readSavedFloaterState() {
  try {
    const raw = localStorage.getItem(FLOATER_STATE_STORAGE_KEY);
    if (!raw) return { rect: {}, min: {}, max: {}, prevRect: {}, open: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { rect: {}, min: {}, max: {}, prevRect: {}, open: {} };
    }
    return {
      rect: sanitizeRectMap(parsed.rect),
      min: sanitizeBoolMap(parsed.min),
      max: sanitizeBoolMap(parsed.max),
      prevRect: sanitizeRectMap(parsed.prevRect),
      open: sanitizeBoolMap(parsed.open),
    };
  } catch {
    return { rect: {}, min: {}, max: {}, prevRect: {}, open: {} };
  }
}

// Ported from the mockup's `state = {...}` initializer and its instance
// methods (flR/flDrag/flFocus/flToggle/flClose, hudDrag/toggleHud, T/D/navMode,
// set/setTab/dismiss/toggleSetting/pin/cycle, cf/cTap/cHold/cPress, and the
// tick interval in componentDidMount). This hook is the state + actions layer;
// theme/viewModel.js is the "renderVals()" computation layer that consumes it.
export function useAppState() {
  const [savedSettings] = useState(readViewerSettings);
  const [layout, setLayout] = useState(() =>
    LAYOUTS[savedSettings.layout] ? savedSettings.layout : 'terminal',
  );
  const [palette, setPalette] = useState(() =>
    PALETTES[savedSettings.palette] ? savedSettings.palette : 'ink',
  );
  const [customTheme, setCustomTheme] = useState(() => {
    const shared = decodeSharedTheme(
      new URLSearchParams(window.location.search).get('theme') || '',
    );
    const base =
      readSavedTheme() || themeFromPalette(PALETTES[savedSettings.palette] || PALETTES.ink);
    return (
      shared || {
        ...base,
        density: savedSettings.density || (savedSettings.dense ? 'compact' : base.density),
      }
    );
  });
  const [viewMode, setViewModeState] = useState(() => {
    try {
      return localStorage.getItem('linkpoint_view_mode') || 'auto';
    } catch {
      return 'auto';
    }
  });

  const deviceForViewport = useCallback(() => {
    const width = window.innerWidth;
    if (width >= 1280) return 'desk';
    if (width >= 900) return 'tab';
    if (width >= 600) return 'fold';
    return width >= 400 ? 'and' : 'ios';
  }, []);

  const resolveDevice = useCallback(
    (mode) => {
      if (mode === 'desktop') return 'desk';
      if (mode === 'mobile') return 'and';
      return deviceForViewport();
    },
    [deviceForViewport],
  );

  const [device, setDevice] = useState(() => resolveDevice(viewMode));

  useEffect(() => {
    if (viewMode !== 'auto') return;
    const onResize = () => setDevice(deviceForViewport());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [viewMode, deviceForViewport]);
  const [screen, setScreen] = useState(() => {
    try {
      const param = new URLSearchParams(window.location.search).get('screen');
      if (param) return param;
    } catch {}
    return 'Login';
  });
  const [dialog, setDialog] = useState(/** @type {string | null} */ (null));
  const [dense, setDense] = useState(customTheme.density === 'compact');
  const [tabs, setTabs] = useState({ Chat: 'LOCAL', Friends: 'ALL', Diagnostics: 'TELEMETRY' });
  const [chip, setChip] = useState('');
  const [tileOk, setTileOk] = useState(true);
  const [invOpen, setInvOpen] = useState({ Objects: true });
  const [dismissed, setDismissed] = useState({});
  const [pinned, setPinned] = useState({});
  const [toggles, setToggles] = useState(() => ({
    largeType: false,
    push: true,
    voice: true,
    chatCmds: true,
    pttUse: true,
    pttToggle: false,
    gamepad: false,
    rlv: false,
    shadows: false,
    battery: true,
    timestamps: true,
    imLogs: true,
    mediaAuto: false,
    showOnline: true,
    typingSent: true,
    cacheOnExit: false,
    notifyLocal: true,
    notifyIM: true,
    notifyGroup: true,
    devMode: false,
    ...savedSettings.toggles,
    autoresponse:
      typeof Utils.storage.get('linkpoint_auto_reply_config')?.enabled === 'boolean'
        ? Utils.storage.get('linkpoint_auto_reply_config').enabled
        : (savedSettings.toggles?.autoresponse ?? app.chat.isAutoReplyEnabled()),
  }));
  // Everything the preferences screens expose as a <select>: one flat bag so a
  // new preference is one entry here plus one card, not a new state key each time.
  const [prefs, setPrefs] = useState(() => ({
    draw: '96 m',
    quality: 'Balanced',
    fps: '60 fps',
    complexity: '80 000',
    volume: '70%',
    voiceVolume: '50%',
    sfxVolume: '50%',
    uiVolume: '50%',
    ambientVolume: '50%',
    translate: 'Off',
    maturity: 'Moderate',
    bandwidth: '1 500 kbps',
    cacheLimit: 512,
    cacheLoc: 'Internal storage',
    fov: 60,
    ...savedSettings.prefs,
  }));
  const [cacheCleared, setCacheCleared] = useState({});
  const [camPreset, setCamPreset] = useState('ORBIT');
  const [cond, setCond] = useState('normal');
  const [hudOn, setHudOn] = useState({ ...HUD_DEFAULT });
  const [hudPos, setHudPos] = useState({});
  const [hudPicker, setHudPicker] = useState(false);
  const [target, setTarget] = useState(null);
  const [targetPicker, setTargetPicker] = useState(false);
  const [navPeek, setNavPeek] = useState(false);
  const [cPad, setCPad] = useState(true);
  const [cHeld, setCHeld] = useState('');
  const [cRun, setCRun] = useState(false);
  const [cEdit, setCEdit] = useState(false);
  const [cFlash, setCFlash] = useState('');
  const [cReason, setCReason] = useState('');
  const [cTog, setCTog] = useState({});
  const [rMode, setRMode] = useState('AV');
  const [rOpen, setROpen] = useState(null);
  const [rMenu, setRMenu] = useState(null);
  const [cDock, setCDock] = useState(['fly', 'sit', 'snap', 'mini', 'inv', 'home', 'ao', 'sun']);
  const [savedFloaterState] = useState(readSavedFloaterState);
  const [flOpen, setFlOpen] = useState({
    Chat: true,
    Radar: true,
    Friends: true,
    Inventory: true,
    Map: true,
    Settings: false,
    AO: false,
    Notecard: false,
    ScriptEditor: false,
    ScriptDebug: false,
    ItemPropertiesFloater: false,
    CreateLandmark: Boolean(
      savedFloaterState.open?.CreateLandmark && savedFloaterState.min?.CreateLandmark,
    ),
  });
  const [notecardItem, setNotecardItem] = useState(null);
  const [notecardReadOnly, setNotecardReadOnly] = useState(false);
  const [notecardDrafts, setNotecardDrafts] = useState({});
  const [scriptItem, setScriptItem] = useState(null);
  const [scriptReadOnly, setScriptReadOnly] = useState(false);
  const [scriptDrafts, setScriptDrafts] = useState({});
  const [itemPropertiesWindows, setItemPropertiesWindows] = useState(
    /** @type {Record<string, { windowId: string; itemIds: string[]; fallbackItems?: Record<string, any>; title?: string }>} */ ({}),
  );
  const itemPropsSeqRef = useRef(1);
  const [flMin, setFlMin] = useState(
    () => /** @type {Record<string, boolean>} */ (savedFloaterState.min),
  );
  const [flRect, setFlRect] = useState(
    () => /** @type {Record<string, any>} */ (savedFloaterState.rect),
  );
  const [flMax, setFlMax] = useState(
    () => /** @type {Record<string, boolean>} */ (savedFloaterState.max),
  );
  const [flPrevRect, setFlPrevRect] = useState(
    () => /** @type {Record<string, any>} */ (savedFloaterState.prevRect),
  );
  const [flZ, setFlZ] = useState(['Map', 'Inventory', 'Friends', 'Radar', 'Chat']);
  const [menu, setMenu] = useState(null);
  const [loginMode, setLoginModeState] = useState('grid');
  const [loginGrid, setLoginGrid] = useState('agni');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState(null);
  const [customGrids, setCustomGrids] = useState([]);
  const [addGrid, setAddGrid] = useState(false);
  const [addGridName, setAddGridName] = useState('');
  const [addGridHost, setAddGridHost] = useState('');
  const [searchFrom, setSearchFrom] = useState('Friends');
  const [searchTab, setSearchTab] = useState('FRIENDS');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchState, setSearchState] = useState({});
  const [reconnecting, setReconnecting] = useState(false);
  const [toast, setToast] = useState('');

  // ---- Centralized async data state store for resource domains --------------
  const [asyncDataState, setAsyncDataState] = useState({
    groups: { status: 'idle', error: null, itemCount: 0 },
    inventory: { status: 'idle', error: null, itemCount: 0 },
    friends: { status: 'idle', error: null, itemCount: 0 },
    chat: { status: 'idle', error: null, itemCount: 0 },
  });

  const setAsyncDataDomainState = useCallback((domain, updates) => {
    setAsyncDataState((prev) => {
      const current = prev[domain] || { status: 'idle', error: null, itemCount: 0 };
      const nextDomainState =
        typeof updates === 'string' ? { ...current, status: updates } : { ...current, ...updates };
      if (
        current.status === nextDomainState.status &&
        current.error === nextDomainState.error &&
        current.itemCount === nextDomainState.itemCount
      ) {
        return prev;
      }
      return {
        ...prev,
        [domain]: nextDomainState,
      };
    });
  }, []);

  useEffect(() => {
    const setupDomainListeners = (emitter, domain, events) => {
      if (!emitter || typeof emitter.on !== 'function') return () => {};

      const onStart = () => setAsyncDataDomainState(domain, { status: 'loading', error: null });
      const onEnd = (payload) => {
        const itemCount = payload?.itemCount ?? 0;
        const status = payload?.status || (itemCount > 0 ? 'ready' : 'empty');
        setAsyncDataDomainState(domain, { status, itemCount, error: payload?.error || null });
      };
      const onError = (payload) => {
        const error = payload?.error || 'Failed to load data';
        setAsyncDataDomainState(domain, { status: 'error', error });
      };
      const onUpdated = (data) => {
        const count = Array.isArray(data) ? data.length : data ? 1 : 0;
        setAsyncDataDomainState(domain, (prev) => {
          if (prev.status === 'loading') return prev;
          return { ...prev, status: count > 0 ? 'ready' : 'empty', itemCount: count };
        });
      };

      if (events.start) emitter.on(events.start, onStart);
      if (events.end) emitter.on(events.end, onEnd);
      if (events.error) emitter.on(events.error, onError);
      if (events.updated) emitter.on(events.updated, onUpdated);

      return () => {
        if (events.start) emitter.off(events.start, onStart);
        if (events.end) emitter.off(events.end, onEnd);
        if (events.error) emitter.off(events.error, onError);
        if (events.updated) emitter.off(events.updated, onUpdated);
      };
    };

    const unsubInventory = setupDomainListeners(app.inventory, 'inventory', {
      start: 'inventory_loading_start',
      end: 'inventory_loading_end',
      error: 'inventory_loading_error',
      updated: 'inventory_updated',
    });

    const unsubGroups = setupDomainListeners(app.groups, 'groups', {
      start: 'groups_loading_start',
      end: 'groups_loading_end',
      error: 'groups_loading_error',
      updated: 'groups_updated',
    });

    const unsubFriends = setupDomainListeners(app.friends, 'friends', {
      start: 'friends_loading_start',
      end: 'friends_loading_end',
      error: 'friends_loading_error',
      updated: 'friend_updated',
    });

    const unsubChat = setupDomainListeners(app.chat, 'chat', {
      start: 'chat_loading_start',
      end: 'chat_loading_end',
      error: 'chat_loading_error',
      updated: 'sessions_changed',
    });

    return () => {
      unsubInventory();
      unsubGroups();
      unsubFriends();
      unsubChat();
    };
  }, [setAsyncDataDomainState]);

  // ---- movement pad: held buttons move the real camera --------------------
  useEffect(() => {
    const step = {
      fwd: [0, 1, 0],
      bck: [0, -1, 0],
      lft: [-1, 0, 0],
      rgt: [1, 0, 0],
      up: [0, 0, 1],
      dn: [0, 0, -1],
    }[cHeld];
    if (!step) return undefined;
    const metersPerTick = cRun ? 1.4 : 0.55;
    const timer = setInterval(
      () =>
        app.world.moveCamera(
          step[0] * metersPerTick,
          step[1] * metersPerTick,
          step[2] * metersPerTick,
        ),
      50,
    );
    return () => clearInterval(timer);
  }, [cHeld, cRun]);

  // The Settings switch is the only place RLV is turned on; turning it off forgets every restriction.
  useEffect(() => {
    app.rlv.setEnabled(Boolean(toggles.rlv));
  }, [toggles.rlv]);

  // JoystickEnabled: a connected gamepad moves the avatar only when the user turns it on.
  useEffect(() => {
    app.world.gamepadEnabled = Boolean(toggles.gamepad);
  }, [toggles.gamepad]);

  // Push-to-talk follows the viewer's PTTCurrentlyEnabled / PushToTalkToggle settings.
  useEffect(() => {
    app.voice.setUsePtt(Boolean(toggles.pttUse));
  }, [toggles.pttUse]);
  useEffect(() => {
    app.voice.setPttToggle(Boolean(toggles.pttToggle));
  }, [toggles.pttToggle]);

  useEffect(() => {
    saveViewerSettings({ layout, palette, dense, density: customTheme.density, toggles, prefs });
  }, [layout, palette, dense, customTheme.density, toggles, prefs]);

  useEffect(() => {
    app.world.configureRendering({
      drawDistance: Number.parseInt(prefs.draw, 10),
      fov: Number(prefs.fov),
      fps: prefs.fps === 'Uncapped' ? 0 : Number.parseInt(prefs.fps, 10),
      batterySaver: toggles.battery,
    });
    app.audio.setVolume(Number.parseInt(prefs.volume, 10) / 100 || 0);
    app.audio.setLevels({
      sfx: Number.parseInt(prefs.sfxVolume, 10) / 100 || 0,
      ui: Number.parseInt(prefs.uiVolume, 10) / 100 || 0,
      ambient: Number.parseInt(prefs.ambientVolume, 10) / 100 || 0,
    });
    app.voice.setSpeakerVolume(
      (Number.parseInt(prefs.volume, 10) / 100 || 0) *
        (Number.parseInt(prefs.voiceVolume, 10) / 100 || 0),
    );
    app.notifications.setFilters({
      local: toggles.notifyLocal,
      im: toggles.notifyIM,
      group: toggles.notifyGroup,
    });
  }, [
    prefs.draw,
    prefs.fov,
    prefs.fps,
    prefs.volume,
    prefs.voiceVolume,
    prefs.sfxVolume,
    prefs.uiVolume,
    prefs.ambientVolume,
    toggles.battery,
    toggles.notifyLocal,
    toggles.notifyIM,
    toggles.notifyGroup,
  ]);

  useEffect(() => {
    const syncAutoReply = ({ enabled }) =>
      setToggles((current) =>
        current.autoresponse === enabled ? current : { ...current, autoresponse: enabled },
      );
    app.chat.on('auto_reply_changed', syncAutoReply);
    return () => app.chat.off('auto_reply_changed', syncAutoReply);
  }, []);
  useEffect(() => {
    app.chat.setAutoReplyEnabled(toggles.autoresponse);
  }, [toggles.autoresponse]);
  useEffect(() => {
    app.chat.setHistoryLoggingEnabled(toggles.imLogs);
  }, [toggles.imLogs]);
  useEffect(() => {
    app.chat.setChatCommandsEnabled(Boolean(toggles.chatCmds));
  }, [toggles.chatCmds]);

  // ---- timers / drag refs (were plain `this.x` fields on the class) -----
  const cflRef = useRef(null); // console-nav tap flash timeout
  const clpRef = useRef(null); // console dock long-press-to-edit timeout
  const rlpRef = useRef(null); // radar row long-press timeout
  const lpFiredRef = useRef(false);
  const loginTimerRef = useRef(null);
  const searchTimerRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const toastTimerRef = useRef(null);

  useEffect(
    () => () => {
      clearTimeout(cflRef.current);
      clearTimeout(clpRef.current);
      clearTimeout(rlpRef.current);
      clearTimeout(loginTimerRef.current);
      clearTimeout(searchTimerRef.current);
      clearTimeout(reconnectTimerRef.current);
      clearTimeout(toastTimerRef.current);
    },
    [],
  );

  // ---- transient acknowledgement toast (notify) --------------------------
  // Ported from the mockup's `notify(msg)` — the shared feedback channel for
  // actions that don't have a more specific effect (dialog buttons, header
  // icons, map/profile/inventory taps, …).
  const notify = useCallback((msg) => {
    clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = setTimeout(() => setToast(''), 2200);
  }, []);

  const setThemeColor = useCallback(
    (key, value) =>
      setCustomTheme((theme) => ({
        ...theme,
        active: true,
        colors: { ...theme.colors, [key]: value },
      })),
    [],
  );
  const renameTheme = useCallback(
    (name) => setCustomTheme((theme) => ({ ...theme, active: true, name })),
    [],
  );
  const setLayoutMode = useCallback(
    (layoutMode) => setCustomTheme((theme) => ({ ...theme, active: true, layoutMode })),
    [],
  );
  const setDensity = useCallback((density) => {
    setCustomTheme((theme) => ({ ...theme, active: true, density }));
    setDense(density === 'compact');
  }, []);
  const setBreakpoint = useCallback(
    (breakpoint) => setCustomTheme((theme) => ({ ...theme, active: true, breakpoint })),
    [],
  );
  const selectPalette = useCallback((key) => {
    setPalette(key);
    setCustomTheme(themeFromPalette(PALETTES[key]));
    localStorage.removeItem(THEME_STORAGE_KEY);
  }, []);
  const saveTheme = useCallback(() => {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(customTheme));
    notify('Theme saved to this device.');
  }, [customTheme, notify]);
  const resetTheme = useCallback(() => {
    setCustomTheme(themeFromPalette(PALETTES[palette]));
    localStorage.removeItem(THEME_STORAGE_KEY);
    notify('Theme reset to the selected colour pack.');
  }, [palette, notify]);
  const importTheme = useCallback(
    async (json) => {
      try {
        const imported = sanitizeTheme(JSON.parse(json));
        if (!imported) throw new Error();
        setCustomTheme(imported);
        notify(`Imported “${imported.name}”.`);
        return true;
      } catch {
        notify('That file is not a valid Linkpoint theme.');
        return false;
      }
    },
    [notify],
  );
  const downloadTheme = useCallback(() => {
    const blob = new Blob([JSON.stringify(customTheme, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${
      customTheme.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') || 'linkpoint-theme'
    }.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify('Theme JSON exported.');
  }, [customTheme, notify]);
  const shareTheme = useCallback(async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('theme', encodeSharedTheme(customTheme));
    try {
      await navigator.clipboard.writeText(url.toString());
      notify('Share link copied.');
    } catch {
      window.prompt('Copy this theme link', url.toString());
    }
  }, [customTheme, notify]);

  const exportSettingsBackup = useCallback(
    (keybindingsSnapshot) => {
      const result = downloadSettingsBackupFile({
        viewerSettings: {
          layout,
          palette,
          dense,
          density: customTheme?.density,
          toggles,
          prefs,
        },
        customTheme,
        keybindings: keybindingsSnapshot,
        viewMode,
      });
      notify('Settings backup exported.');
      return result;
    },
    [layout, palette, dense, customTheme, toggles, prefs, viewMode, notify],
  );

  const restoreSettingsBackup = useCallback(
    (rawInput) => {
      const validation = validateSettingsBackup(rawInput);
      if (!validation.ok) {
        notify(validation.error);
        return validation;
      }
      const { data } = validation;
      const nextLayout =
        data.hasViewerSettings && data.viewerSettings.layout ? data.viewerSettings.layout : layout;
      const nextPalette =
        data.hasViewerSettings && data.viewerSettings.palette
          ? data.viewerSettings.palette
          : palette;

      const nextDensity =
        (data.hasViewerSettings ? data.viewerSettings.density : undefined) ||
        (data.hasCustomTheme && data.customTheme ? data.customTheme.density : undefined) ||
        (data.hasViewerSettings && typeof data.viewerSettings.dense === 'boolean'
          ? data.viewerSettings.dense
            ? 'compact'
            : 'standard'
          : customTheme?.density || 'standard');

      const nextDense =
        data.hasViewerSettings && typeof data.viewerSettings.dense === 'boolean'
          ? data.viewerSettings.dense
          : nextDensity === 'compact';

      let nextCustomTheme = customTheme;
      if (data.hasCustomTheme) {
        if (data.customTheme && data.customTheme.active) {
          nextCustomTheme = {
            ...data.customTheme,
            active: true,
            density: nextDensity,
          };
          try {
            localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(nextCustomTheme));
          } catch {
            /* storage disabled */
          }
        } else {
          const baseTheme =
            data.customTheme || themeFromPalette(PALETTES[nextPalette] || PALETTES.ink);
          nextCustomTheme = {
            ...baseTheme,
            active: false,
            density: nextDensity,
          };
          try {
            localStorage.removeItem(THEME_STORAGE_KEY);
          } catch {
            /* storage disabled */
          }
        }
      } else if (data.hasViewerSettings) {
        const paletteChanged = nextPalette !== palette;
        if (paletteChanged || !customTheme?.active) {
          nextCustomTheme = {
            ...themeFromPalette(PALETTES[nextPalette] || PALETTES.ink),
            density: nextDensity,
          };
          if (paletteChanged) {
            try {
              localStorage.removeItem(THEME_STORAGE_KEY);
            } catch {
              /* storage disabled */
            }
          }
        } else {
          nextCustomTheme = {
            ...customTheme,
            density: nextDensity,
          };
        }
      }

      const nextToggles = data.hasViewerSettings
        ? { ...toggles, ...data.viewerSettings.toggles }
        : toggles;
      const nextPrefs = data.hasViewerSettings ? { ...prefs, ...data.viewerSettings.prefs } : prefs;

      setLayout(nextLayout);
      setPalette(nextPalette);
      setCustomTheme(nextCustomTheme);
      setDense(nextDense);
      setToggles(nextToggles);
      setPrefs(nextPrefs);

      saveViewerSettings({
        layout: nextLayout,
        palette: nextPalette,
        dense: nextDense,
        density: nextCustomTheme.density,
        toggles: nextToggles,
        prefs: nextPrefs,
      });

      if (data.viewMode) {
        setViewModeState(data.viewMode);
        setDevice(resolveDevice(data.viewMode));
        try {
          localStorage.setItem('linkpoint_view_mode', data.viewMode);
        } catch {
          /* storage disabled */
        }
      }

      if (data.hasKeybindings) {
        persistAndSyncKeybindings({
          singleCharShortcutsEnabled: data.keybindings.singleCharShortcutsEnabled,
          customBindings: data.keybindings.customBindings,
          overrides: data.keybindings.overrides,
        });
      }

      notify('Settings and keybindings restored from backup.');
      return validation;
    },
    [layout, palette, customTheme, toggles, prefs, resolveDevice, notify],
  );

  // ---- derived lookups (T()/D()/navMode()) -------------------------------
  const T = useCallback(() => {
    const L = LAYOUTS[layout],
      P = PALETTES[palette];
    return {
      name: L.name + ' / ' + P.name,
      nav: L.nav,
      font: L.font,
      dfont: L.dfont,
      note: L.note + '   Colour pack: ' + P.note + '.',
      v: { ...P.c, ...L.s },
    };
  }, [layout, palette]);

  const D = useCallback(() => DEVICES[device], [device]);

  const navMode = useCallback(() => {
    const t = T(),
      d = D();
    if (d.desk) return 'floaters';
    if (t.nav === 'SWEEP') return 'sweep';
    if (d.split) return 'rail';
    return t.nav === 'TILES' ? 'tiles' : t.nav === 'RAIL' && d.w > 700 ? 'rail' : 'tabs';
  }, [T, D]);

  // ---- simple setters (set/setTab/dismiss/toggleSetting/pin/cycle) ------
  const setTab = useCallback((scr, v) => setTabs((s) => ({ ...s, [scr]: v })), []);
  const dismiss = useCallback((key) => setDismissed((s) => ({ ...s, [key]: true })), []);
  const toggleSetting = useCallback((key) => setToggles((s) => ({ ...s, [key]: !s[key] })), []);
  const setPref = useCallback((key, v) => setPrefs((s) => ({ ...s, [key]: v })), []);
  const pin = useCallback((key) => setPinned((s) => ({ ...s, [key]: !s[key] })), []);
  const cycleLayout = useCallback(() => {
    const ks = Object.keys(LAYOUTS);
    setLayout((cur) => ks[(ks.indexOf(cur) + 1) % ks.length]);
  }, []);
  const cyclePalette = useCallback(() => {
    const ks = Object.keys(PALETTES);
    const next = ks[(ks.indexOf(palette) + 1) % ks.length];
    setPalette(next);
    setCustomTheme(themeFromPalette(PALETTES[next]));
  }, [palette]);

  // ---- login (setLoginMode/setLoginGrid/connectLogin) --------------------
  // All known grids: the built-in Second Life / OpenSim presets plus
  // whatever the resident has added themselves this session.
  const allGrids = useCallback(() => GRIDS.concat(customGrids), [customGrids]);
  const setLoginMode = useCallback((m) => {
    setLoginModeState(m);
    setLoginError(null);
  }, []);
  const connectLogin = useCallback(
    async (gridKey, user, pass, remember = true, startLoc = 'last') => {
      setLoginBusy(true);
      setLoginError(null);
      try {
        const gridToUse = gridKey || loginGrid;
        const gridObj = allGrids().find((g) => g.key === gridToUse);
        if (!gridObj || ['offline', 'gemini'].includes(gridObj.key))
          throw new Error('Select a live grid endpoint.');
        const endpoint = gridObj.key.startsWith('custom-') ? gridObj.host : gridObj.key;
        await app.auth.login(endpoint, user?.trim() || '', pass, remember, startLoc);
        setScreen('Chat');
        notify('Connected as ' + app.auth.getUserDisplayName());
      } catch (err) {
        setLoginError(
          err instanceof Error ? err.message : 'Unable to connect to grid. Check your connection.',
        );
      } finally {
        setLoginBusy(false);
      }
    },
    [loginGrid, allGrids, notify],
  );

  // ---- login: add a custom grid ------------------------------------------
  // A resident can point the viewer at any OpenSim grid, not just the
  // built-in presets — this is the mockup's "add custom grid URI" flow.
  const openAddGrid = useCallback(() => {
    setAddGrid(true);
    setAddGridName('');
    setAddGridHost('');
  }, []);
  const cancelAddGrid = useCallback(() => setAddGrid(false), []);
  const saveCustomGrid = useCallback(() => {
    const name = addGridName.trim(),
      host = addGridHost.trim();
    if (!name || !host) {
      notify('Grid name and login URI are both required');
      return;
    }
    const key =
      'custom-' +
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')
        .slice(0, 24) +
      '-' +
      (customGrids.length + 1);
    setCustomGrids((g) => g.concat([{ key, label: name, host }]));
    setLoginGrid(key);
    setAddGrid(false);
    notify('Added grid — ' + name);
  }, [addGridName, addGridHost, customGrids]);

  // ---- resident search (openSearch/searchAdd) -----------------------------
  // `tab` picks which of the picker's three panes opens first: FRIENDS (the
  // contacts list, default — matches a real SL viewer's "start a conversation"
  // flow), NEARBY (radar-range residents), or SEARCH (grid-wide name lookup).
  const openSearch = useCallback((from, tab = 'FRIENDS') => {
    setSearchFrom(from);
    setSearchTab(tab);
    setSearchQuery('');
    setScreen('Search');
  }, []);
  const searchAdd = useCallback((name) => {
    setSearchState((s) => ({ ...s, [name]: 'sending' }));
    clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(
      () => setSearchState((s) => ({ ...s, [name]: 'sent' })),
      700,
    );
  }, []);
  // Start (or resume) an IM thread with a resident picked from Friends/Nearby.
  const startIm = useCallback((name) => {
    if (name) {
      app.chat.openSession(name);
    }
    setTabs((s) => ({ ...s, Chat: 'IM' }));
    setChip(name);
    setScreen('Chat');
  }, []);

  // ---- cache management ---------------------------------------------------
  const clearCache = useCallback(
    (key, name) => {
      setCacheCleared((c) => ({ ...c, [key]: true }));
      notify(name + ' cleared \u2014 assets refetch on demand');
    },
    [notify],
  );
  const clearAllCache = useCallback(async () => {
    try {
      const result = await localCache.clearCache(app.auth.user?.id);
      setCacheCleared({});
      notify(
        result.serverCleared
          ? 'Caches cleared — assets refetch on demand'
          : 'Device cache cleared; server cache could not be cleared.',
      );
    } catch (error) {
      notify(error.message || 'Cache could not be cleared.');
    }
  }, [notify]);

  // ---- settings: reconnect to grid ---------------------------------------
  const reconnect = useCallback(() => {
    setScreen('Login');
    notify('Sign in again to reconnect to your grid.');
  }, [notify]);

  const resolveFloaterDef = useCallback((id) => {
    const exact = FLOATERS.find((x) => x.id === id);
    if (exact) return exact;
    if (typeof id === 'string' && id.startsWith('ItemPropertiesFloater')) {
      return (
        FLOATERS.find((x) => x.id === 'ItemPropertiesFloater') || {
          id,
          title: 'Item Properties',
          icon: 'sliders-horizontal',
          x: 640,
          y: 72,
          w: 392,
          h: 500,
        }
      );
    }
    return { x: 24, y: 24, w: 320, h: 240 };
  }, []);

  const getDesktopBounds = useCallback(
    (customBounds) => {
      if (
        customBounds &&
        typeof customBounds.availW === 'number' &&
        typeof customBounds.availH === 'number'
      ) {
        return customBounds;
      }
      const t = T();
      const kind = deskKind(t);
      const G = deskGeometry(kind);
      const d = D() || DEVICES.desk;
      const totalW =
        typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : d?.w || 1440;
      const totalH =
        typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : d?.h || 900;
      const availW = Math.max(216, totalW - G.rail);
      const availH = Math.max(96, totalH - G.top - G.dock);
      return { kind, G, totalW, totalH, availW, availH };
    },
    [T, D],
  );

  // ---- desktop floater window model (flR/flDrag/flFocus/flToggle/flClose) --
  const flR = useCallback(
    (id) => {
      const f = resolveFloaterDef(id);
      const { availW, availH } = getDesktopBounds();
      const raw = { ...f, ...(flRect[id] || {}) };
      const minW = f?.minW || 216;
      const minH = f?.minH || 96;
      const w = Math.max(minW, Math.min(availW, raw.w));
      const h = Math.max(minH, Math.min(availH, raw.h));
      const x = Math.max(0, Math.min(Math.max(0, availW - w), raw.x));
      const y = Math.max(0, Math.min(Math.max(0, availH - h), raw.y));
      return { ...raw, x, y, w, h };
    },
    [flRect, resolveFloaterDef, getDesktopBounds],
  );

  // Focusing a window has to open it as well: only five floaters start open, so
  // navigating to Preferences/Groups/Notices/Teleport/Profile/Statistics on Desktop
  // used to raise and un-minimise a window that was never opened — the screen
  // simply did not change.
  const flFocus = useCallback((id) => {
    setFlOpen((o) => (o[id] ? o : { ...o, [id]: true }));
    setFlZ((z) => z.filter((x) => x !== id).concat(id));
    setScreen(id);
    setFlMin((m) => ({ ...m, [id]: false }));
    setMenu(null);
  }, []);

  const announceTimerRef = useRef(null);
  const announceGeometry = useCallback((text, immediate = false) => {
    if (announceTimerRef.current) clearTimeout(announceTimerRef.current);
    if (immediate) {
      liveRegionAnnouncer.announce(text, 'polite', 'status');
      return;
    }
    announceTimerRef.current = setTimeout(() => {
      liveRegionAnnouncer.announce(text, 'polite', 'status');
    }, 300);
  }, []);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current) clearTimeout(announceTimerRef.current);
    };
  }, []);

  const resolveFloaterTitle = useCallback(
    (id) => {
      if (itemPropertiesWindows[id]?.title) {
        return itemPropertiesWindows[id].title;
      }
      const f = resolveFloaterDef(id);
      return f?.title || id;
    },
    [itemPropertiesWindows, resolveFloaterDef],
  );

  const flReset = useCallback(
    (id) => {
      if (id) {
        setFlRect((st) => {
          const next = { ...st };
          delete next[id];
          return next;
        });
        setFlMax((m) => ({ ...m, [id]: false }));
        setFlPrevRect((p) => {
          const next = { ...p };
          delete next[id];
          return next;
        });
        const title = resolveFloaterTitle(id);
        announceGeometry(`${title} reset to default position`, true);
      } else {
        setFlRect({});
        setFlMax({});
        setFlPrevRect({});
        announceGeometry('All windows reset to default positions', true);
      }
    },
    [announceGeometry, resolveFloaterTitle],
  );

  const flMove = useCallback(
    (id, dxOrOpts, dyOpt) => {
      const dx =
        typeof dxOrOpts === 'object' && dxOrOpts !== null
          ? (dxOrOpts.dx ?? dxOrOpts.x ?? 0)
          : dxOrOpts || 0;
      const dy =
        typeof dxOrOpts === 'object' && dxOrOpts !== null
          ? (dxOrOpts.dy ?? dxOrOpts.y ?? 0)
          : dyOpt || 0;
      const { availW, availH } = getDesktopBounds();
      const r = flR(id);
      const maxX = Math.max(0, availW - r.w);
      const maxY = Math.max(0, availH - r.h);
      const newX = Math.max(0, Math.min(maxX, r.x + dx));
      const newY = Math.max(0, Math.min(maxY, r.y + dy));
      const next = { ...r, x: newX, y: newY };
      setFlRect((st) => ({ ...st, [id]: next }));
      setFlMax((m) => ({ ...m, [id]: false }));
      flFocus(id);
      const title = resolveFloaterTitle(id);
      announceGeometry(`${title} moved to ${newX}, ${newY}`);
      return next;
    },
    [flR, getDesktopBounds, flFocus, announceGeometry, resolveFloaterTitle],
  );

  const flResize = useCallback(
    (id, dwOrOpts, dhOpt) => {
      const dw =
        typeof dwOrOpts === 'object' && dwOrOpts !== null
          ? (dwOrOpts.dw ?? dwOrOpts.w ?? 0)
          : dwOrOpts || 0;
      const dh =
        typeof dwOrOpts === 'object' && dwOrOpts !== null
          ? (dwOrOpts.dh ?? dwOrOpts.h ?? 0)
          : dhOpt || 0;
      const { availW, availH } = getDesktopBounds();
      const r = flR(id);
      const f = resolveFloaterDef(id);
      const minW = f?.minW || 216;
      const minH = f?.minH || 96;
      const maxW = Math.max(minW, availW - r.x);
      const maxH = Math.max(minH, availH - r.y);
      const newW = Math.max(minW, Math.min(maxW, r.w + dw));
      const newH = Math.max(minH, Math.min(maxH, r.h + dh));
      const next = { ...r, w: newW, h: newH };
      setFlRect((st) => ({ ...st, [id]: next }));
      setFlMax((m) => ({ ...m, [id]: false }));
      flFocus(id);
      const title = resolveFloaterTitle(id);
      announceGeometry(`${title} resized to ${newW} by ${newH}`);
      return next;
    },
    [flR, getDesktopBounds, flFocus, announceGeometry, resolveFloaterDef, resolveFloaterTitle],
  );

  const flSnap = useCallback(
    (id, preset = 'maximize') => {
      const mode = String(preset).toLowerCase().replace(/[-_]/g, '');
      const { availW, availH } = getDesktopBounds();
      const r = flR(id);
      const title = resolveFloaterTitle(id);

      if (mode === 'restore') {
        const prev = flPrevRect[id] || { x: 24, y: 24, w: 320, h: 240 };
        setFlMax((m) => ({ ...m, [id]: false }));
        setFlRect((st) => ({ ...st, [id]: prev }));
        flFocus(id);
        announceGeometry(`${title} restored to ${prev.x}, ${prev.y}`, true);
        return prev;
      }

      if (mode === 'maximize' || mode === 'max' || mode === 'full') {
        if (!flMax[id]) {
          setFlPrevRect((prev) => ({ ...prev, [id]: r }));
        }
        const next = { x: 0, y: 0, w: availW, h: availH };
        setFlMax((m) => ({ ...m, [id]: true }));
        setFlRect((st) => ({ ...st, [id]: next }));
        flFocus(id);
        announceGeometry(`${title} maximized`, true);
        return next;
      }

      if (mode === 'left' || mode === 'snapleft') {
        if (!flMax[id]) {
          setFlPrevRect((prev) => ({ ...prev, [id]: prev[id] || r }));
        }
        const halfW = Math.floor(availW / 2);
        const next = { x: 0, y: 0, w: halfW, h: availH };
        setFlMax((m) => ({ ...m, [id]: false }));
        setFlRect((st) => ({ ...st, [id]: next }));
        flFocus(id);
        announceGeometry(`${title} snapped left`, true);
        return next;
      }

      if (mode === 'right' || mode === 'snapright') {
        if (!flMax[id]) {
          setFlPrevRect((prev) => ({ ...prev, [id]: prev[id] || r }));
        }
        const halfW = Math.floor(availW / 2);
        const next = { x: halfW, y: 0, w: availW - halfW, h: availH };
        setFlMax((m) => ({ ...m, [id]: false }));
        setFlRect((st) => ({ ...st, [id]: next }));
        flFocus(id);
        announceGeometry(`${title} snapped right`, true);
        return next;
      }

      if (mode === 'reset') {
        flReset(id);
        return r;
      }

      return r;
    },
    [
      flR,
      getDesktopBounds,
      flMax,
      flPrevRect,
      flFocus,
      announceGeometry,
      flReset,
      resolveFloaterTitle,
    ],
  );

  const flDrag = useCallback(
    (id, e, mode) => {
      e.preventDefault();
      e.stopPropagation();
      const { availW, availH } = getDesktopBounds();
      const f = FLOATERS.find((x) => x.id === id);
      const minW = f?.minW || 216;
      const minH = f?.minH || 96;
      const r = flR(id),
        sx = e.clientX,
        sy = e.clientY;
      const move = (ev) => {
        const dx = ev.clientX - sx,
          dy = ev.clientY - sy;
        const n =
          mode === 'size'
            ? {
                x: r.x,
                y: r.y,
                w: Math.max(minW, Math.min(availW - r.x, r.w + dx)),
                h: Math.max(minH, Math.min(availH - r.y, r.h + dy)),
              }
            : {
                x: Math.max(0, Math.min(Math.max(0, availW - r.w), r.x + dx)),
                y: Math.max(0, Math.min(Math.max(0, availH - r.h), r.y + dy)),
                w: r.w,
                h: r.h,
              };
        setFlRect((st) => ({ ...st, [id]: n }));
        setFlMax((m) => ({ ...m, [id]: false }));
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      flFocus(id);
    },
    [flR, getDesktopBounds, flFocus],
  );

  const flToggle = useCallback(
    (id) => {
      setFlOpen((open) => {
        const isMin = flMin[id];
        if (open[id] && !isMin) {
          setFlMin((m) => ({ ...m, [id]: true }));
          setMenu(null);
          return open;
        }
        setFlMin((m) => ({ ...m, [id]: false }));
        setFlZ((z) => z.filter((x) => x !== id).concat(id));
        setScreen(id);
        setMenu(null);
        return { ...open, [id]: true };
      });
    },
    [flMin],
  );

  const flClose = useCallback((id) => {
    setFlOpen((o) => ({ ...o, [id]: false }));
    setFlMin((m) => (m[id] ? { ...m, [id]: false } : m));
    if (typeof id === 'string' && id.startsWith('ItemPropertiesFloater-')) {
      setItemPropertiesWindows((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setFlZ((z) => z.filter((x) => x !== id));
    }
    setScreen((cur) => (cur === id ? (app.auth.isLoggedIn() ? 'Chat' : 'Login') : cur));
    setMenu(null);
  }, []);

  const flSetRect = useCallback(
    (id, rect) => {
      if (!id || !rect) return;
      const r = flR(id);
      const { availW, availH } = getDesktopBounds();

      const f = FLOATERS.find((x) => x.id === id);
      const minW = f?.minW || 216;
      const minH = f?.minH || 96;
      const rawW = rect.w !== undefined ? Number(rect.w) : r.w;
      const rawH = rect.h !== undefined ? Number(rect.h) : r.h;
      const nextW = Number.isFinite(rawW)
        ? Math.max(minW, Math.min(availW, Math.round(rawW)))
        : r.w;
      const nextH = Number.isFinite(rawH)
        ? Math.max(minH, Math.min(availH, Math.round(rawH)))
        : r.h;

      const rawX = rect.x !== undefined ? Number(rect.x) : r.x;
      const rawY = rect.y !== undefined ? Number(rect.y) : r.y;
      const maxX = Math.max(0, availW - nextW);
      const maxY = Math.max(0, availH - nextH);
      const nextX = Number.isFinite(rawX) ? Math.max(0, Math.min(maxX, Math.round(rawX))) : r.x;
      const nextY = Number.isFinite(rawY) ? Math.max(0, Math.min(maxY, Math.round(rawY))) : r.y;

      setFlRect((st) => ({
        ...st,
        [id]: { x: nextX, y: nextY, w: nextW, h: nextH },
      }));
    },
    [flR, getDesktopBounds],
  );

  const flApplyPreset = useCallback(
    (id, presetType) => {
      if (!id || !presetType) return;
      const r = flR(id);
      const def = resolveFloaterDef(id);
      const { availW, availH } = getDesktopBounds();

      const norm = String(presetType)
        .toLowerCase()
        .replace(/[^a-z]/g, '');
      const next = { ...r };

      if (norm.includes('topleft')) {
        next.x = 16;
        next.y = 16;
      } else if (norm.includes('topright')) {
        next.x = Math.max(0, availW - next.w - 16);
        next.y = 16;
      } else if (norm.includes('center')) {
        next.x = Math.max(0, Math.round((availW - next.w) / 2));
        next.y = Math.max(0, Math.round((availH - next.h) / 2));
      } else if (norm.includes('default')) {
        next.w = Math.max(216, Math.min(availW, def.w));
        next.h = Math.max(96, Math.min(availH, def.h));
        next.x = Math.min(next.x, Math.max(0, availW - next.w - 16));
        next.y = Math.min(next.y, Math.max(0, availH - next.h - 16));
      }

      setFlRect((st) => ({
        ...st,
        [id]: next,
      }));
    },
    [flR, resolveFloaterDef, getDesktopBounds],
  );

  // ---- notecard floater actions ------------------------------------------
  const openNotecard = useCallback(
    (item, options = {}) => {
      const canModify = canModifyItem(item);
      setNotecardItem(item || null);
      setNotecardReadOnly(Boolean(options.readOnly) || !canModify);
      if (options.text !== undefined && item?.id) {
        setNotecardDrafts((prev) => ({ ...prev, [item.id]: options.text }));
      }
      flFocus('Notecard');
    },
    [flFocus],
  );

  const closeNotecard = useCallback(() => {
    flClose('Notecard');
  }, [flClose]);

  const setNotecardDraft = useCallback((itemId, text) => {
    if (!itemId) return;
    setNotecardDrafts((prev) => {
      if (text === undefined) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: text };
    });
  }, []);

  const notecardDrag = useCallback((e, mode) => flDrag('Notecard', e, mode), [flDrag]);

  const notecardResize = useCallback((dw, dh) => flResize('Notecard', dw, dh), [flResize]);

  const notecardMinimize = useCallback(() => flToggle('Notecard'), [flToggle]);

  const notecardSnap = useCallback((dir) => flSnap('Notecard', dir), [flSnap]);

  const notecardClose = useCallback(() => flClose('Notecard'), [flClose]);

  const notecardFocus = useCallback(() => flFocus('Notecard'), [flFocus]);

  const notecardReset = useCallback(() => flReset('Notecard'), [flReset]);

  // ---- script editor & debug floater actions -----------------------------
  const openScript = useCallback(
    (item, options = {}) => {
      const normalized = item
        ? {
            ...item,
            taskId: options.taskId ?? item.taskId ?? null,
          }
        : null;
      setScriptItem(normalized);
      setScriptReadOnly(Boolean(options.readOnly));
      if (options.source !== undefined && normalized?.id) {
        setScriptDrafts((prev) => ({ ...prev, [normalized.id]: options.source }));
      }
      flFocus('ScriptEditor');
    },
    [flFocus],
  );

  const closeScript = useCallback(() => {
    flClose('ScriptEditor');
  }, [flClose]);

  const setScriptDraft = useCallback((itemId, source) => {
    if (!itemId) return;
    setScriptDrafts((prev) => {
      if (source === undefined) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: source };
    });
  }, []);

  const openScriptDebug = useCallback(() => {
    flFocus('ScriptDebug');
  }, [flFocus]);

  const closeScriptDebug = useCallback(() => {
    flClose('ScriptDebug');
  }, [flClose]);

  // ---- item properties floater actions (single & multi-instance) ----------
  const openItemProperties = useCallback(
    (itemsInput, options = {}) => {
      const rawList = Array.isArray(itemsInput) ? itemsInput : itemsInput ? [itemsInput] : [];
      const fallbackItems = {};
      const itemIds = [];

      for (const entry of rawList) {
        if (!entry) continue;
        if (typeof entry === 'string') {
          const cleanId = entry.trim();
          if (cleanId && !itemIds.includes(cleanId)) {
            itemIds.push(cleanId);
          }
        } else if (typeof entry === 'object') {
          if (entry.folder === true || entry.type === 'folder') continue;
          const cleanId = String(entry.id || entry.itemId || '').trim();
          if (cleanId && !itemIds.includes(cleanId)) {
            itemIds.push(cleanId);
            fallbackItems[cleanId] = entry;
          }
        }
      }

      const firstItem =
        itemIds.length > 0
          ? app.inventory?.items?.get?.(itemIds[0]) || fallbackItems[itemIds[0]]
          : null;
      const title =
        itemIds.length > 1
          ? `Item Properties (${itemIds.length} items)`
          : firstItem?.name
            ? `Item Properties: ${firstItem.name}`
            : 'Item Properties';

      const selectionSignature = itemIds.slice().sort().join('|');
      const forceNewWindow = Boolean(options.forceNewWindow || options.newWindow);

      let targetWindowId = options.windowId || null;
      if (!targetWindowId && !forceNewWindow && selectionSignature) {
        const existingMatch = Object.values(itemPropertiesWindows).find(
          (win) =>
            flOpen[win.windowId] && win.itemIds.slice().sort().join('|') === selectionSignature,
        );
        if (existingMatch) {
          targetWindowId = existingMatch.windowId;
        }
      }

      if (!targetWindowId) {
        const primaryOpen = Boolean(flOpen.ItemPropertiesFloater);
        const primaryWin = itemPropertiesWindows.ItemPropertiesFloater;
        const primaryHasDifferentSelection =
          primaryOpen &&
          !options.replaceActive &&
          primaryWin &&
          primaryWin.itemIds.length > 0 &&
          primaryWin.itemIds.slice().sort().join('|') !== selectionSignature;

        if (!primaryHasDifferentSelection && !forceNewWindow) {
          targetWindowId = 'ItemPropertiesFloater';
        } else {
          itemPropsSeqRef.current += 1;
          targetWindowId = `ItemPropertiesFloater-${itemPropsSeqRef.current}`;
          const base = resolveFloaterDef('ItemPropertiesFloater');
          const { availW, availH } = getDesktopBounds();
          const openCount =
            (flOpen.ItemPropertiesFloater ? 1 : 0) +
            Object.keys(itemPropertiesWindows).filter(
              (k) => k !== 'ItemPropertiesFloater' && flOpen[k],
            ).length;
          const offset = ((openCount % 6) + 1) * 28;
          const w = Math.max(216, Math.min(availW, base.w));
          const h = Math.max(96, Math.min(availH, base.h));
          const x = Math.max(0, Math.min(Math.max(0, availW - w), base.x - offset));
          const y = Math.max(0, Math.min(Math.max(0, availH - h), base.y + offset));
          setFlRect((st) => ({ ...st, [targetWindowId]: { x, y, w, h } }));
        }
      }

      setItemPropertiesWindows((prev) => ({
        ...prev,
        [targetWindowId]: {
          windowId: targetWindowId,
          itemIds,
          fallbackItems: {
            ...(prev[targetWindowId]?.fallbackItems || {}),
            ...fallbackItems,
          },
          title,
        },
      }));

      flFocus(targetWindowId);
      return targetWindowId;
    },
    [flOpen, itemPropertiesWindows, resolveFloaterDef, getDesktopBounds, flFocus],
  );

  const closeItemProperties = useCallback(
    (windowId = 'ItemPropertiesFloater') => {
      flClose(windowId);
    },
    [flClose],
  );

  const setItemPropertiesSelection = useCallback((windowId, itemsInput) => {
    const rawList = Array.isArray(itemsInput) ? itemsInput : itemsInput ? [itemsInput] : [];
    const fallbackItems = {};
    const itemIds = [];
    for (const entry of rawList) {
      if (!entry) continue;
      if (typeof entry === 'string') {
        if (!itemIds.includes(entry)) itemIds.push(entry);
      } else if (typeof entry === 'object' && !entry.folder && entry.type !== 'folder') {
        const cleanId = String(entry.id || entry.itemId || '').trim();
        if (cleanId && !itemIds.includes(cleanId)) {
          itemIds.push(cleanId);
          fallbackItems[cleanId] = entry;
        }
      }
    }
    const targetId = windowId || 'ItemPropertiesFloater';
    const firstItem =
      itemIds.length > 0
        ? app.inventory?.items?.get?.(itemIds[0]) || fallbackItems[itemIds[0]]
        : null;
    const title =
      itemIds.length > 1
        ? `Item Properties (${itemIds.length} items)`
        : firstItem?.name
          ? `Item Properties: ${firstItem.name}`
          : 'Item Properties';
    setItemPropertiesWindows((prev) => ({
      ...prev,
      [targetId]: {
        windowId: targetId,
        itemIds,
        fallbackItems: {
          ...(prev[targetId]?.fallbackItems || {}),
          ...fallbackItems,
        },
        title,
      },
    }));
  }, []);

  // ---- create landmark floater actions & persistence ----------------------
  const openLandmarkFloater = useCallback(() => {
    flFocus('CreateLandmark');
  }, [flFocus]);

  const closeLandmarkFloater = useCallback(() => {
    flClose('CreateLandmark');
  }, [flClose]);

  useEffect(() => {
    try {
      const persistedRect = flRect.CreateLandmark ? { CreateLandmark: flRect.CreateLandmark } : {};
      const persistedMin =
        typeof flMin.CreateLandmark === 'boolean' ? { CreateLandmark: flMin.CreateLandmark } : {};
      const persistedMax =
        typeof flMax.CreateLandmark === 'boolean' ? { CreateLandmark: flMax.CreateLandmark } : {};
      const persistedPrevRect = flPrevRect.CreateLandmark
        ? { CreateLandmark: flPrevRect.CreateLandmark }
        : {};
      localStorage.setItem(
        FLOATER_STATE_STORAGE_KEY,
        JSON.stringify({
          rect: persistedRect,
          min: persistedMin,
          max: persistedMax,
          prevRect: persistedPrevRect,
          open: { CreateLandmark: Boolean(flOpen.CreateLandmark) },
        }),
      );
    } catch {
      /* ignore storage write error */
    }
  }, [
    flRect.CreateLandmark,
    flMin.CreateLandmark,
    flMax.CreateLandmark,
    flPrevRect.CreateLandmark,
    flOpen.CreateLandmark,
  ]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      let binding = 'Ctrl+Shift+KeyD';
      try {
        const rawKb = localStorage.getItem('linkpoint_keybindings');
        if (rawKb) {
          const parsed = JSON.parse(rawKb);
          if (parsed?.customBindings?.createLandmark) {
            binding = parsed.customBindings.createLandmark;
          }
        }
      } catch {
        /* ignore storage read error */
      }

      const isDefaultCtrlShiftD =
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        (event.code === 'KeyD' || String(event.key || '').toLowerCase() === 'd');

      if (isDefaultCtrlShiftD || matchesKeyBinding(event, binding, true)) {
        event.preventDefault();
        openLandmarkFloater();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openLandmarkFloater]);

  // ---- worn HUDs (hudDrag/toggleHud) -------------------------------------
  const hudDrag = useCallback(
    (id, e) => {
      const start = hudPos[id] || {
        x: (HUDS.find((h) => h.id === id) || {}).x || 12,
        y: (HUDS.find((h) => h.id === id) || {}).y || 90,
      };
      const sx = e.clientX,
        sy = e.clientY;
      const move = (ev) =>
        setHudPos((s) => ({
          ...s,
          [id]: { x: start.x + (ev.clientX - sx), y: start.y + (ev.clientY - sy) },
        }));
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      e.preventDefault();
    },
    [hudPos],
  );
  const toggleHud = useCallback((id) => setHudOn((s) => ({ ...s, [id]: !s[id] })), []);

  // ---- console frame geometry (cf()) -------------------------------------
  const cf = useCallback(() => {
    const d = D(),
      wide = !!d.split && !d.desk;
    return lcarsGeometry(wide);
  }, [D]);

  const cTap = useCallback((id) => {
    clearTimeout(cflRef.current);
    setScreen(id);
    setCFlash(id);
    cflRef.current = setTimeout(() => setCFlash(''), 200);
  }, []);

  const cHold = useCallback((k) => {
    if (k === 'run') setCRun((r) => !r);
    else if (k === 'cam') app.world.toggleCameraMode();
    else setCHeld(k);
  }, []);

  // Dock buttons either open the matching screen or say plainly that the viewer
  // cannot do that yet. Nothing here pretends to have performed an action or
  // reports permissions (no-fly, not-your-land) the viewer has no way to know.
  const cPress = useCallback(
    (k) => {
      const b = CBTN[k];
      if (!b) return;
      if (k === 'ao') {
        if (navMode() === 'floaters') flToggle('AO');
        else setScreen('AO');
        setCReason('');
        return;
      }
      if (b.nav) {
        if (navMode() === 'floaters') flFocus(b.nav);
        else setScreen(b.nav);
        setCReason('');
        return;
      }
      setCReason(b.label + ' — NOT AVAILABLE IN THIS VIEWER YET');
    },
    [navMode, flToggle, flFocus, setScreen],
  );

  // ---- console dock hold-to-edit / radar long-press ----------------------
  const holdStart = useCallback(() => {
    clpRef.current = setTimeout(() => setCEdit(true), 480);
  }, []);
  const holdEnd = useCallback(() => clearTimeout(clpRef.current), []);
  const endEdit = useCallback(() => setCEdit(false), []);
  const togglePad = useCallback(() => setCPad((p) => !p), []);
  const toggleRun = useCallback(() => setCRun((r) => !r), []);
  const flyUpDown = useCallback(() => setCHeld('up'), []);
  const flyDnDown = useCallback(() => setCHeld('dn'), []);
  const flyRelease = useCallback(() => setCHeld(''), []);
  const addSlot = useCallback(() => {
    setCDock((dock) => {
      const miss = Object.keys(CBTN).filter((k) => dock.indexOf(k) < 0);
      if (!miss.length) {
        setCReason('PALETTE EMPTY');
        return dock;
      }
      return dock.concat(miss[0]);
    });
  }, []);
  const removeDockSlot = useCallback((k) => setCDock((d) => d.filter((x) => x !== k)), []);

  const radarTap = useCallback((id) => {
    if (lpFiredRef.current) {
      lpFiredRef.current = false;
      return;
    }
    setROpen((cur) => (cur === id ? null : id));
    setRMenu(null);
  }, []);
  const radarHold = useCallback((id) => {
    rlpRef.current = setTimeout(() => {
      lpFiredRef.current = true;
      setRMenu(id);
      setROpen(null);
    }, 460);
  }, []);
  const radarRelease = useCallback(() => clearTimeout(rlpRef.current), []);
  const radarBlipPick = useCallback((name) => {
    setROpen((cur) => (cur === name ? null : name));
    setRMenu(null);
  }, []);

  const toggleInvFolder = useCallback((name) => {
    setInvOpen((st) => ({ ...st, [name]: !(st[name] !== false) }));
  }, []);

  const setViewMode = useCallback(
    (mode) => {
      setViewModeState(mode);
      try {
        localStorage.setItem('linkpoint_view_mode', mode);
      } catch {}
      const newDev = resolveDevice(mode);
      setDevice(newDev);
      notify(
        mode === 'desktop'
          ? 'Switched to Desktop Mode (Firestorm Multi-Window)'
          : mode === 'mobile'
            ? 'Switched to Mobile Mode (Lumiya Touch)'
            : 'Switched to Auto-Responsive Mode',
      );
    },
    [resolveDevice, notify],
  );

  const toggleViewMode = useCallback(() => {
    const next = device === 'desk' ? 'mobile' : 'desktop';
    setViewMode(next);
  }, [device, setViewMode]);

  const screenPick = useCallback(
    (id) => {
      if (app.auth.isLoggedIn() && navMode() === 'floaters' && FLOATERS.some((f) => f.id === id)) {
        flFocus(id);
        setDialog(null);
        return;
      }
      setScreen(id);
      setDialog(null);
    },
    [navMode, flFocus],
  );

  return {
    state: {
      layout,
      palette,
      customTheme,
      device,
      viewMode,
      screen,
      dialog,
      dense,
      tabs,
      chip,
      tileOk,
      invOpen,
      dismissed,
      pinned,
      toggles,
      cond,
      hudOn,
      hudPos,
      hudPicker,
      target,
      targetPicker,
      navPeek,
      cPad,
      cHeld,
      cRun,
      cEdit,
      cFlash,
      cReason,
      cTog,
      rMode,
      rOpen,
      rMenu,
      cDock,
      flOpen,
      flMin,
      flRect,
      flMax,
      flPrevRect,
      flZ,
      menu,
      loginMode,
      loginGrid,
      loginBusy,
      loginError,
      customGrids,
      addGrid,
      addGridName,
      addGridHost,
      searchFrom,
      searchTab,
      searchQuery,
      searchState,
      reconnecting,
      toast,
      prefs,
      cacheCleared,
      camPreset,
      asyncDataState,
      notecardItem,
      notecardReadOnly,
      notecardDrafts,
      scriptItem,
      scriptReadOnly,
      scriptDrafts,
      itemPropertiesWindows,
    },
    actions: {
      openNotecard,
      closeNotecard,
      setNotecardDraft,
      notecardDrag,
      notecardResize,
      notecardMinimize,
      notecardSnap,
      notecardClose,
      notecardFocus,
      notecardReset,
      openScript,
      closeScript,
      setScriptDraft,
      openScriptDebug,
      closeScriptDebug,
      openItemProperties,
      closeItemProperties,
      setItemPropertiesSelection,
      openLandmarkFloater,
      closeLandmarkFloater,
      setAsyncDataDomainState,
      setAsyncDataState: setAsyncDataDomainState,
      setLayout,
      setPalette: selectPalette,
      setThemeColor,
      renameTheme,
      setLayoutMode,
      setDensity,
      setBreakpoint,
      saveTheme,
      resetTheme,
      importTheme,
      downloadTheme,
      shareTheme,
      exportSettingsBackup,
      restoreSettingsBackup,
      setDevice,
      setViewMode,
      toggleViewMode,
      setScreen: screenPick,
      setDialog,
      setDense,
      allGrids,
      openAddGrid,
      cancelAddGrid,
      saveCustomGrid,
      setAddGridName,
      setAddGridHost,
      setTab,
      setChip,
      setTileOk,
      toggleInvFolder,
      dismiss,
      toggleSetting,
      pin,
      cycleLayout,
      cyclePalette,
      setCond,
      setMenu,
      flR,
      flDrag,
      flFocus,
      flToggle,
      flClose,
      flMove,
      flResize,
      flSnap,
      flReset,
      flSetRect,
      flApplyPreset,
      hudDrag,
      toggleHud,
      setHudPicker,
      setTarget,
      setTargetPicker,
      setNavPeek,
      cf,
      cTap,
      cHold,
      cPress,
      holdStart,
      holdEnd,
      endEdit,
      togglePad,
      toggleRun,
      flyUpDown,
      flyDnDown,
      flyRelease,
      addSlot,
      removeDockSlot,
      radarTap,
      radarHold,
      radarRelease,
      radarBlipPick,
      setRMode,
      setLoginMode,
      setLoginGrid,
      connectLogin,
      openSearch,
      setSearchTab,
      setSearchQuery,
      searchAdd,
      startIm,
      reconnect,
      notify,
      setPref,
      clearCache,
      clearAllCache,
      setCamPreset,
    },
    T,
    D,
    navMode,
  };
}
