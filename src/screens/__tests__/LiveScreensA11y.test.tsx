// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FriendsScreen, WorldScreen } from '../LiveScreens.jsx';
import { AppProvider, useApp } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import { app } from '../../linkpoint/app';
import { computeThemeTokens, contrastRatio } from '@linkpoint/design-system/tokens';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface AppActionsBridge {
  setPalette: (palette: string) => void;
  startIm: (name: string) => void;
}

const LIGHT_PALETTES = ['aero', 'paper', 'nouveau', 'calm', 'solarpunk'] as const;

let mounted: { host: HTMLElement; root: Root } | null = null;
let currentAppActions: AppActionsBridge | null = null;

function hexToRgb(hex: string): string {
  let clean = hex.replace('#', '');
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
}

function expectColorMatch(actual: string | undefined, expectedHex: string) {
  const normActual = actual?.trim().toLowerCase();
  const hexNorm = expectedHex.toLowerCase();
  const rgbNorm = hexToRgb(expectedHex).toLowerCase();
  expect(
    normActual === hexNorm || normActual === rgbNorm,
    `Expected color "${actual}" to match "${expectedHex}" (or "${rgbNorm}")`,
  ).toBe(true);
}

function ActionBridge() {
  const { actions } = useApp();
  useEffect(() => {
    currentAppActions = actions as unknown as AppActionsBridge;
  }, [actions]);
  return null;
}

async function mountWithProviders(ui: ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        AppProvider,
        null,
        createElement(ActionBridge),
        createElement(ThemeProvider, null, ui),
      ),
    );
  });
  mounted = { host, root };
  return host;
}

describe('LiveScreens accessibility (FriendsScreen & WorldScreen)', () => {
  const origGetFriends = app.friends.getFriends;
  const origLoadFriends = app.loadFriends;
  const origWorldInit = app.world.init;
  const origWorldStopRendering = app.world.stopRendering;

  beforeEach(() => {
    localStorage.clear();
    app.friends.getFriends = () =>
      [
        { id: 'friend-1', name: 'Alice Resident', onlineStatus: 'online' },
        { id: 'friend-2', name: 'Bob Resident', onlineStatus: 'offline' },
      ] as unknown as ReturnType<typeof origGetFriends>;
    app.loadFriends = vi.fn(async () => []) as unknown as typeof origLoadFriends;
    app.world.init = vi.fn(async () => {}) as unknown as typeof origWorldInit;
    app.world.stopRendering = vi.fn(() => {}) as unknown as typeof origWorldStopRendering;
  });

  afterEach(async () => {
    app.friends.getFriends = origGetFriends;
    app.loadFriends = origLoadFriends;
    app.world.init = origWorldInit;
    app.world.stopRendering = origWorldStopRendering;

    if (mounted) {
      await act(async () => {
        mounted!.root.unmount();
      });
      mounted.host.remove();
      mounted = null;
    }
    currentAppActions = null;
    vi.restoreAllMocks();
  });

  it('renders friend rows as native buttons with FocusRing, phrasing content, and aria-hidden dots', async () => {
    const host = await mountWithProviders(<FriendsScreen />);

    const rows = Array.from(host.querySelectorAll('.inventory-row'));
    expect(rows.length).toBe(2);

    const aliceRow = rows[0] as HTMLElement;
    const aliceTrigger = Array.from(aliceRow.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Alice Resident'),
    ) as HTMLButtonElement | undefined;

    expect(aliceTrigger).toBeDefined();
    expect(aliceTrigger!.tagName).toBe('BUTTON');
    expect(aliceTrigger!.type).toBe('button');
    expect(aliceTrigger!.getAttribute('aria-expanded')).toBe('false');

    // Valid phrasing content inside <button>: no descendant <div> elements
    expect(aliceTrigger!.querySelector('div')).toBeNull();

    // Decorative status dot is hidden from assistive technologies
    const dot = aliceTrigger!.querySelector('span[aria-hidden="true"]') as HTMLElement | null;
    expect(dot).not.toBeNull();

    // FocusRing sets data-focused="true" and a visible outline on focus, and clears on blur
    await act(async () => {
      aliceTrigger!.focus();
      aliceTrigger!.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    });
    expect(aliceTrigger!.getAttribute('data-focused')).toBe('true');
    expect(aliceTrigger!.style.outline).toContain('2px solid');
    expect(aliceTrigger!.style.outlineOffset).toBe('2px');

    await act(async () => {
      aliceTrigger!.blur();
      aliceTrigger!.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    expect(aliceTrigger!.getAttribute('data-focused')).toBeNull();
  });

  it('toggles FriendContactInspector via click and keyboard activation while preserving sibling controls', async () => {
    const host = await mountWithProviders(<FriendsScreen />);

    const getAliceTrigger = () =>
      Array.from(host.querySelectorAll('button')).find((btn) =>
        btn.textContent?.includes('Alice Resident'),
      ) as HTMLButtonElement | undefined;

    const aliceTrigger = getAliceTrigger();
    expect(aliceTrigger).toBeDefined();
    expect(aliceTrigger!.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('aside')).toBeNull();

    // Click activation opens FriendContactInspector
    await act(async () => {
      aliceTrigger!.click();
    });
    expect(getAliceTrigger()!.getAttribute('aria-expanded')).toBe('true');
    const inspector = host.querySelector('aside');
    expect(inspector).not.toBeNull();
    expect(inspector!.textContent).toContain('Alice Resident');

    // Native button keyboard activation (Enter/Space triggers click in browsers)
    await act(async () => {
      const btn = getAliceTrigger()!;
      btn.focus();
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      btn.click();
    });
    expect(getAliceTrigger()!.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('aside')).toBeNull();

    await act(async () => {
      const btn = getAliceTrigger()!;
      btn.focus();
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      btn.click();
    });
    expect(getAliceTrigger()!.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('aside')).not.toBeNull();

    // Sibling INSPECTOR and IM buttons remain present and clickable
    const aliceRow = getAliceTrigger()!.closest('.inventory-row') as HTMLElement;
    const inspectorBtn = Array.from(aliceRow.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'INSPECTOR',
    );
    const imBtn = Array.from(aliceRow.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'IM',
    );
    expect(inspectorBtn).toBeDefined();
    expect(imBtn).toBeDefined();

    // Clicking INSPECTOR toggles the inspector closed
    await act(async () => {
      inspectorBtn!.click();
    });
    expect(getAliceTrigger()!.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('aside')).toBeNull();
  });

  it('uses V.ok and V.ink2 tokens with >= 4.5:1 contrast against V.surf across all five light palettes', async () => {
    const host = await mountWithProviders(<FriendsScreen />);
    expect(currentAppActions).not.toBeNull();

    for (const palette of LIGHT_PALETTES) {
      await act(async () => {
        currentAppActions!.setPalette(palette);
      });

      const tokens = computeThemeTokens('terminal', palette);
      const ratio = contrastRatio(tokens.ok, tokens.surf);
      expect(
        ratio,
        `Palette '${palette}' V.ok (${tokens.ok}) vs V.surf (${tokens.surf}) contrast ${ratio.toFixed(2)}:1 < 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);

      const rows = Array.from(host.querySelectorAll('.inventory-row'));
      const aliceTrigger = Array.from(rows[0].querySelectorAll('button')).find((btn) =>
        btn.textContent?.includes('Alice Resident'),
      ) as HTMLButtonElement;
      const bobTrigger = Array.from(rows[1].querySelectorAll('button')).find((btn) =>
        btn.textContent?.includes('Bob Resident'),
      ) as HTMLButtonElement;

      const aliceDot = aliceTrigger.querySelector('span[aria-hidden="true"]') as HTMLElement;
      const bobDot = bobTrigger.querySelector('span[aria-hidden="true"]') as HTMLElement;
      const aliceStatus = Array.from(aliceTrigger.querySelectorAll('span')).find(
        (el) => el.textContent?.trim().toLowerCase() === 'online',
      ) as HTMLElement;
      const bobStatus = Array.from(bobTrigger.querySelectorAll('span')).find(
        (el) => el.textContent?.trim().toLowerCase() === 'offline',
      ) as HTMLElement;

      expectColorMatch(aliceDot.style.backgroundColor, tokens.ok);
      expectColorMatch(bobDot.style.backgroundColor, tokens.ink2);
      expectColorMatch(aliceStatus.style.color, tokens.ok);
      expectColorMatch(bobStatus.style.color, tokens.ink2);
    }
  });

  it('renders WorldScreen canvas with id, role="img", aria-label, and fallback text', async () => {
    const host = await mountWithProviders(<WorldScreen />);

    const canvas = host.querySelector('canvas#world-canvas') as HTMLCanvasElement | null;
    expect(canvas).not.toBeNull();
    expect(canvas!.getAttribute('id')).toBe('world-canvas');
    expect(canvas!.getAttribute('role')).toBe('img');
    expect(canvas!.getAttribute('aria-label')).toBe('Live simulator scene');
    expect(canvas!.textContent?.trim()).toBe('Live simulator scene');
  });
});
