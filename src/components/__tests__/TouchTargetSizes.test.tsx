import { afterEach, describe, expect, it } from 'vitest';
import { createElement, act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppProvider, useApp } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import FloatersDesktop from '../FloatersDesktop.jsx';
import ChipRow from '../ChipRow.jsx';
import Header from '../Header.jsx';
import BottomTabs from '../BottomTabs.jsx';
import MobileOverlayControls from '../MobileOverlayControls';
import SystemDialog from '../SystemDialog.jsx';
import TouchTarget from '../TouchTarget';
import { app } from '../../linkpoint/app';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { host: HTMLElement; root: Root } | null = null;

async function mount(ui: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(AppProvider, null, createElement(ThemeProvider, null, ui)));
  });
  mounted = { host, root };
  return host;
}

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.host.remove();
    mounted = null;
  }
});

describe('Minimum Touch Target Dimensions', () => {
  it('renders Camera HUD Close Button in FloatersDesktop with minimum 24x24 dimensions', async () => {
    const host = await mount(createElement(FloatersDesktop));
    const closeBtn = host.querySelector(
      'button[aria-label="Close Camera Controls"]',
    ) as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn.style.minWidth).toBe('24px');
    expect(closeBtn.style.minHeight).toBe('24px');
    expect(closeBtn.style.display).toBe('inline-flex');
    expect(closeBtn.style.alignItems).toBe('center');
    expect(closeBtn.style.justifyContent).toBe('center');
  });

  it('renders desktop floater titlebar buttons and corner resize grips with minimum 24x24 dimensions', async () => {
    const host = await mount(createElement(FloatersDesktop));
    const moveHandle = host.querySelector<HTMLElement>('[aria-label="Local Chat move handle"]');
    expect(moveHandle).not.toBeNull();
    const titlebarButtons =
      moveHandle!.parentElement!.querySelectorAll<HTMLButtonElement>('button');
    expect(titlebarButtons.length).toBeGreaterThanOrEqual(6);
    titlebarButtons.forEach((btn) => {
      expect(btn.classList.contains('touch-target')).toBe(true);
      expect(parseInt(btn.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(btn.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);
    });

    const resizeGrip = host.querySelector<HTMLElement>('[aria-label="Local Chat resize grip"]');
    expect(resizeGrip).not.toBeNull();
    expect(parseInt(resizeGrip!.style.width || '0', 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(resizeGrip!.style.height || '0', 10)).toBeGreaterThanOrEqual(24);
  });

  it('renders ChipRow conversation close button with minimum 24x24 dimensions', async () => {
    const origGetIMThreads = app.chat.getIMThreads;
    app.chat.getIMThreads = () => [{ contactName: 'Jules', unreadCount: 0 } as any];

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    function TestWrapper() {
      const { actions } = useApp();
      useEffect(() => {
        actions.setScreen('Chat');
        actions.setTab('Chat', 'IM');
        actions.setChip('Jules');
      }, []);
      return createElement(ChipRow);
    }

    try {
      await act(async () => {
        root.render(
          createElement(
            AppProvider,
            null,
            createElement(ThemeProvider, null, createElement(TestWrapper)),
          ),
        );
      });
      const closeBtn = host.querySelector(
        'button[title="Close conversation with Jules"]',
      ) as HTMLButtonElement;
      expect(closeBtn).not.toBeNull();
      expect(closeBtn.style.minWidth).toBe('24px');
      expect(closeBtn.style.minHeight).toBe('24px');
      expect(closeBtn.style.display).toBe('inline-flex');
      expect(closeBtn.style.alignItems).toBe('center');
      expect(closeBtn.style.justifyContent).toBe('center');
    } finally {
      app.chat.getIMThreads = origGetIMThreads;
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  it('renders Header action buttons with minimum 24x24 dimensions', async () => {
    const host = await mount(createElement(Header));
    const buttons = host.querySelectorAll('[role="button"]');
    buttons.forEach((btn) => {
      const el = btn as HTMLElement;
      if (el.style.minWidth) {
        expect(parseInt(el.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
      }
      if (el.style.minHeight) {
        expect(parseInt(el.style.minHeight, 10)).toBeGreaterThanOrEqual(24);
      }
    });
  });

  it('renders BottomTabs tab triggers with minimum 24x24 dimensions and TouchTarget properties', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    function TestBottomTabsWrapper() {
      const { actions } = useApp();
      useEffect(() => {
        actions.setDevice('ios');
      }, []);
      return createElement(BottomTabs);
    }

    try {
      await act(async () => {
        root.render(
          createElement(
            AppProvider,
            null,
            createElement(ThemeProvider, null, createElement(TestBottomTabsWrapper)),
          ),
        );
      });

      const navButtons = host.querySelectorAll('nav[aria-label="Bottom Navigation"] button');
      expect(navButtons.length).toBeGreaterThan(0);
      navButtons.forEach((btn) => {
        const el = btn as HTMLElement;
        expect(el.classList.contains('touch-target')).toBe(true);
        expect(parseInt(el.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
        expect(parseInt(el.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);
        expect(el.style.alignItems).toBe('center');
        expect(el.style.justifyContent).toBe('center');
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  it('renders MobileOverlayControls triggers with TouchTarget minimum 24x24 dimensions', async () => {
    const host = await mount(createElement(MobileOverlayControls, { cameraPreset: 'rear' }));
    const buttons = host.querySelectorAll('button');
    expect(buttons.length).toBeGreaterThan(0);
    buttons.forEach((btn) => {
      expect(btn.classList.contains('touch-target')).toBe(true);
      expect(parseInt(btn.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(btn.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);
      expect(btn.style.alignItems).toBe('center');
      expect(btn.style.justifyContent).toBe('center');
    });
  });

  it('TouchTarget applies default minWidth 24px and centering styles when wrapping 16px-20px icons', async () => {
    const icon = createElement('svg', { width: 16, height: 16, 'data-testid': 'icon' });
    const host = await mount(createElement(TouchTarget, null, icon));
    const btn = host.querySelector('button') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.style.minWidth).toBe('24px');
    expect(btn.style.minHeight).toBe('24px');
    expect(btn.style.display).toBe('inline-flex');
    expect(btn.style.alignItems).toBe('center');
    expect(btn.style.justifyContent).toBe('center');
  });

  it('renders teleport header cancel control as a TouchTarget button with accessible role, name, 24x24 size, and keyboard activation', async () => {
    try {
      const host = await mount(createElement(SystemDialog));

      await act(async () => {
        app.interactions.startTeleportSession('Ahern Welcome Area');
      });

      const cancelBtn = host.querySelector(
        'button[aria-label="Cancel teleport"]',
      ) as HTMLButtonElement;
      expect(cancelBtn).not.toBeNull();
      expect(cancelBtn.tagName).toBe('BUTTON');
      expect(cancelBtn.type).toBe('button');
      expect(cancelBtn.getAttribute('aria-label')).toBe('Cancel teleport');
      expect(cancelBtn.textContent).toBe('CANCEL');
      expect(cancelBtn.classList.contains('touch-target')).toBe(true);
      expect(cancelBtn.style.minWidth).toBe('24px');
      expect(cancelBtn.style.minHeight).toBe('24px');
      expect(cancelBtn.style.display).toBe('inline-flex');
      expect(cancelBtn.style.alignItems).toBe('center');
      expect(cancelBtn.style.justifyContent).toBe('center');
      expect(cancelBtn.style.background).toBe('transparent');

      // Verify keyboard focusability
      await act(async () => {
        cancelBtn.focus();
      });
      expect(document.activeElement).toBe(cancelBtn);

      // Verify keyboard activation with Enter cancels teleport session
      await act(async () => {
        cancelBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(app.interactions.teleportSession).toBeNull();
      expect(host.querySelector('button[aria-label="Cancel teleport"]')).toBeNull();

      // Re-open teleport session and verify keyboard activation with Space
      await act(async () => {
        app.interactions.startTeleportSession('Da Boom');
      });
      const cancelBtnSpace = host.querySelector(
        'button[aria-label="Cancel teleport"]',
      ) as HTMLButtonElement;
      expect(cancelBtnSpace).not.toBeNull();

      await act(async () => {
        cancelBtnSpace.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      });
      expect(app.interactions.teleportSession).toBeNull();

      // Re-open teleport session and verify pointer click activation
      await act(async () => {
        app.interactions.startTeleportSession('Kama City');
      });
      const cancelBtnClick = host.querySelector(
        'button[aria-label="Cancel teleport"]',
      ) as HTMLButtonElement;
      expect(cancelBtnClick).not.toBeNull();

      await act(async () => {
        cancelBtnClick.click();
      });
      expect(app.interactions.teleportSession).toBeNull();
    } finally {
      await act(async () => {
        app.interactions.clearTeleportSession();
      });
    }
  });
});
