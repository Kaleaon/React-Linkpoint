// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppProvider } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import { saveViewerSettings } from '../../hooks/viewerSettings.js';
import Settings from '../../screens/Settings.jsx';
import MapScreen from '../../screens/Map.jsx';
import RadarScreen from '../../screens/Radar.jsx';
import OutfitViewer from '../../screens/OutfitViewer.jsx';
import InventoryScreen from '../../screens/Inventory.jsx';
import LandmarkFloater from '../../components/LandmarkFloater.jsx';
import TeleportHistoryFloater from '../../components/TeleportHistoryFloater.jsx';
import NotecardFloater from '../../components/NotecardFloater.jsx';
import { ObjectInspector } from '../../components/ObjectInspector';
import { app } from '../app';
import { RLV_STRINGS } from '../rlv-data';
import { slBridge } from '../sl-bridge';
import { mountScreen, unmount, click, type Mounted } from './ui-helpers';

const COLLAR_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_AVATAR_ID = '33333333-3333-4333-8333-333333333333';

let mounted: Mounted | null = null;
let directRoot: Root | null = null;
let directHost: HTMLDivElement | null = null;

async function mountWithProviders(element: React.ReactElement) {
  directHost = document.createElement('div');
  document.body.appendChild(directHost);
  directRoot = createRoot(directHost);
  await act(async () => {
    directRoot!.render(
      React.createElement(AppProvider, null, React.createElement(ThemeProvider, null, element)),
    );
  });
  return directHost;
}

beforeEach(() => {
  localStorage.clear();
  app.rlv.setEnabled(false);
  app.rlv.handler.reset();
});

afterEach(async () => {
  app.rlv.setEnabled(false);
  app.rlv.handler.reset();
  if (mounted) {
    await unmount(mounted);
    mounted = null;
  }
  if (directRoot) {
    await act(async () => {
      directRoot!.unmount();
    });
    directRoot = null;
  }
  if (directHost) {
    directHost.remove();
    directHost = null;
  }
  vi.restoreAllMocks();
});

describe('RLVa Reactive UI Enforcement', () => {
  it('enables RestrainedLove switch in standard mode Settings and clears restrictions when toggled off', async () => {
    // Pre-populate backup state with RLV enabled so turning it off proves no lock-in
    saveViewerSettings({ toggles: { rlv: true } });

    mounted = await mountScreen(Settings);
    await act(async () => {
      app.rlv.processMessage(COLLAR_ID, '@showloc=n,sendchat=n');
    });
    expect(app.rlv.isEnabled()).toBe(true);
    expect(app.rlv.handler.hasBehaviour('showloc')).toBe(true);
    expect(app.rlv.handler.hasBehaviour('sendchat')).toBe(true);

    const rlvSwitch = mounted.host
      .querySelector('#rlv-label')
      ?.closest('.settings-switch-row')
      ?.querySelector('[role="switch"]') as HTMLElement | null;

    expect(rlvSwitch).not.toBeNull();
    expect(rlvSwitch?.getAttribute('aria-disabled')).not.toBe('true');
    expect(rlvSwitch?.getAttribute('aria-checked')).toBe('true');

    // Toggle RLV off in standard mode -> restrictions clear immediately
    await click(rlvSwitch!);
    expect(rlvSwitch?.getAttribute('aria-checked')).toBe('false');
    expect(app.rlv.isEnabled()).toBe(false);
    expect(app.rlv.handler.hasBehaviour('showloc')).toBe(false);
    expect(app.rlv.handler.hasBehaviour('sendchat')).toBe(false);
  });

  it('hides MapScreen and skips map block loading under @showworldmap=n', async () => {
    saveViewerSettings({ toggles: { rlv: true } });
    const callSpy = vi.spyOn(slBridge, 'call').mockResolvedValue({ blocks: [] } as any);

    mounted = await mountScreen(MapScreen);
    await act(async () => {
      app.rlv.setEnabled(true);
      app.rlv.processMessage(COLLAR_ID, '@showworldmap=n');
    });

    expect(mounted.host.querySelector('[data-testid="map-rlv-restricted"]')).not.toBeNull();
    const mapCalls = callSpy.mock.calls.filter(([method]) => method === 'getMapBlocks');
    expect(mapCalls).toHaveLength(0);
  });

  it('hides nearby residents in Radar under @shownearby=n and anonymizes names under @shownames=n', async () => {
    saveViewerSettings({ toggles: { rlv: true } });
    const origAvatars = (app.world as any).nearbyAvatars;
    (app.world as any).nearbyAvatars = [
      {
        id: OTHER_AVATAR_ID,
        name: 'Alice Resident',
        displayName: 'Alice',
        position: [120, 130, 25],
        distance: 5,
      },
    ];

    try {
      mounted = await mountScreen(RadarScreen);
      await act(async () => {
        app.rlv.setEnabled(true);
        app.rlv.processMessage(COLLAR_ID, '@shownames=n');
      });
      expect(mounted.host.textContent).not.toContain('Alice');

      await act(async () => {
        app.rlv.processMessage(COLLAR_ID, '@shownearby=n');
      });
      expect(mounted.host.textContent).toContain(RLV_STRINGS.blockedNearby);
    } finally {
      (app.world as any).nearbyAvatars = origAvatars;
    }
  });

  it('masks LandmarkFloater location fields and blocks landmark creation under @showloc=n', async () => {
    saveViewerSettings({ toggles: { rlv: true } });

    const origRegion = app.world.region;
    const origPos = app.world.avatarPosition;
    (app.world as any).region = {
      id: 'reg-1',
      name: 'SecretRegion',
      maturity: 'Moderate',
      parcel: { id: 1, name: 'SecretParcel' },
    };
    app.world.avatarPosition = [111, 222, 33];

    try {
      const customCreate = vi.fn();
      const host = await mountWithProviders(
        React.createElement(LandmarkFloater, {
          embedded: true,
          onCreate: customCreate,
          onClose: vi.fn(),
        }),
      );
      await act(async () => {
        app.rlv.setEnabled(true);
        app.rlv.processMessage(COLLAR_ID, '@showloc=n');
      });

      expect(host.textContent).not.toContain('SecretRegion');
      expect(host.textContent).not.toContain('SecretParcel');
      expect(host.textContent).not.toContain('111, 222, 33');
      expect(host.textContent).toContain(RLV_STRINGS.hiddenRegion);

      const form = host.querySelector('form');
      expect(form).not.toBeNull();
      await act(async () => {
        form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(customCreate).not.toHaveBeenCalled();
    } finally {
      (app.world as any).region = origRegion;
      app.world.avatarPosition = origPos;
    }
  });

  it('masks TeleportHistoryFloater entries and disables teleporting under @showloc=n and @tploc=n', async () => {
    saveViewerSettings({ toggles: { rlv: true } });

    const origConnected = app.protocol.connected;
    const origAgentId = app.protocol.agentId;
    (app.protocol as any).connected = true;
    (app.protocol as any).agentId = 'self-avatar-id';
    vi.spyOn(app.auth, 'isLoggedIn').mockReturnValue(true);
    vi.spyOn(app.teleportHistory, 'getHistory').mockResolvedValue([
      {
        id: 'tp-1',
        region: 'PrivateIsland',
        parcel: 'HiddenCove',
        x: 64,
        y: 128,
        z: 30,
        slurl: 'secondlife://PrivateIsland/64/128/30',
        timestamp: Date.now(),
      },
    ] as any);

    try {
      const host = await mountWithProviders(
        React.createElement(TeleportHistoryFloater, {
          embedded: true,
          onClose: vi.fn(),
        }),
      );
      await act(async () => {
        app.rlv.setEnabled(true);
        app.rlv.processMessage(COLLAR_ID, '@showloc=n,tploc=n');
      });

      expect(host.textContent).not.toContain('PrivateIsland');
      expect(host.textContent).not.toContain('HiddenCove');
      expect(host.textContent).toContain(RLV_STRINGS.hiddenRegion);

      const tpBtn = Array.from(host.querySelectorAll('button')).find((b) =>
        /teleport/i.test(b.textContent || ''),
      );
      if (tpBtn) {
        expect(tpBtn.disabled).toBe(true);
      }
    } finally {
      (app.protocol as any).connected = origConnected;
      (app.protocol as any).agentId = origAgentId;
    }
  });

  it('hides InventoryScreen under @showinv=n and NotecardFloater under @viewnote=n', async () => {
    saveViewerSettings({ toggles: { rlv: true } });

    mounted = await mountScreen(InventoryScreen);
    await act(async () => {
      app.rlv.setEnabled(true);
      app.rlv.processMessage(COLLAR_ID, '@showinv=n,viewnote=n');
    });
    expect(mounted.host.querySelector('[data-testid="inventory-rlv-restricted"]')).not.toBeNull();

    const noteHost = await mountWithProviders(
      React.createElement(NotecardFloater, {
        item: { itemId: 'note-1', name: 'Secret Note' },
        onClose: vi.fn(),
      }),
    );
    await act(async () => {
      app.rlv.setEnabled(true);
      app.rlv.processMessage(COLLAR_ID, '@viewnote=n');
    });
    expect(noteHost.querySelector('[data-testid="notecard-rlv-restricted"]')).not.toBeNull();
  });

  it('disables OutfitViewer Take Off button when @detach=n is active', async () => {
    saveViewerSettings({ toggles: { rlv: true } });

    vi.spyOn(app, 'loadOutfit').mockResolvedValue({
      items: [
        {
          id: 'att-1',
          itemId: 'att-1',
          name: 'Collar',
          category: 'attachment',
          type: 'object',
          attachmentPoint: 'Neck',
          worn: true,
        },
      ],
      outfits: [],
    } as any);

    mounted = await mountScreen(OutfitViewer);
    await act(async () => {
      app.rlv.setEnabled(true);
      app.rlv.processMessage(COLLAR_ID, '@detach=n');
    });
    const takeOffBtn = Array.from(mounted.host.querySelectorAll('button')).find((b) =>
      /take off/i.test(b.textContent || ''),
    );
    expect(takeOffBtn).toBeTruthy();
    expect(takeOffBtn?.disabled).toBe(true);
  });

  it('blocks ObjectInspector touch and edit actions under @touchworld=n and @edit=n', async () => {
    saveViewerSettings({ toggles: { rlv: true } });

    const origSelected = app.world.selectedObject;
    app.world.selectedObject = {
      id: 'obj-1',
      localId: 901,
      name: 'Locked Box',
      position: [10, 20, 30],
      scale: [1, 1, 1],
      rotation: [0, 0, 0, 1],
    } as any;

    try {
      const touchSpy = vi.spyOn(app.world, 'touchObject').mockResolvedValue(undefined as any);
      const commitSpy = vi
        .spyOn(app.objectEditPipeline, 'commit')
        .mockResolvedValue(undefined as any);
      const host = await mountWithProviders(React.createElement(ObjectInspector));
      await act(async () => {
        app.rlv.setEnabled(true);
        app.rlv.processMessage(COLLAR_ID, '@touchworld=n,edit=n');
      });

      const touchBtn = Array.from(host.querySelectorAll('button, [role="button"]')).find((b) =>
        /touch/i.test((b.textContent || '').trim()),
      ) as HTMLElement | undefined;
      expect(touchBtn).toBeTruthy();
      await act(async () => {
        touchBtn!.click();
      });
      expect(touchSpy).not.toHaveBeenCalled();

      const applyBtn = Array.from(host.querySelectorAll('button, [role="button"]')).find((b) =>
        /apply/i.test(b.textContent || ''),
      ) as HTMLElement | undefined;
      if (applyBtn) {
        await act(async () => {
          applyBtn.click();
        });
        expect(commitSpy).not.toHaveBeenCalled();
      }
    } finally {
      app.world.selectedObject = origSelected;
    }
  });
});
