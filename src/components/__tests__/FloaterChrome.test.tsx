// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppProvider, useApp } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import FloaterChrome from '../FloaterChrome';
import FloatersDesktop from '../FloatersDesktop.jsx';
import TouchTarget from '../TouchTarget';
import FocusRing from '../FocusRing';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { host: HTMLElement; root: Root } | null = null;

async function mountWithProviders(ui: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  let ctxRef: ReturnType<typeof useApp> | null = null;

  function Inspector() {
    ctxRef = useApp();
    return null;
  }

  await act(async () => {
    root.render(
      createElement(
        AppProvider,
        null,
        createElement(
          ThemeProvider,
          null,
          createElement(
            'div',
            { style: { position: 'relative', width: '1440px', height: '900px' } },
            [
              createElement(Inspector, { key: 'inspector' }),
              createElement(React.Fragment, { key: 'ui' }, ui),
            ],
          ),
        ),
      ),
    );
  });

  mounted = { host, root };
  return { host, getCtx: () => ctxRef! };
}

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.host.remove();
    mounted = null;
  }
  document.body.style.overflow = '';
  vi.restoreAllMocks();
});

describe('FloaterChrome shared accessible window chrome', () => {
  it('enforces >= 24x24 CSS pixel titlebar buttons and corner resize grip across default, sweep, and metro layouts', async () => {
    const onOpenLayoutDialog = vi.fn();
    const { host, getCtx } = await mountWithProviders(
      createElement(
        FloaterChrome,
        {
          floaterId: 'TestFloater',
          title: 'Test Window',
          icon: 'file-text',
          active: true,
          isMaximized: false,
          rect: { x: 40, y: 40, w: 320, h: 240 },
          availW: 1398,
          zIndex: 60,
          onOpenLayoutDialog,
        },
        createElement('div', null, 'Body'),
      ),
    );

    const verifySizes = () => {
      const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
      expect(buttons.length).toBe(6);
      for (const btn of buttons) {
        expect(btn.classList.contains('touch-target')).toBe(true);
        expect(parseInt(btn.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
        expect(parseInt(btn.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);
        expect(parseInt(btn.style.width || '0', 10)).toBeGreaterThanOrEqual(24);
        expect(parseInt(btn.style.height || '0', 10)).toBeGreaterThanOrEqual(24);
      }

      const resizeGrip = host.querySelector<HTMLElement>(
        '[role="separator"][aria-roledescription="window resize grip"]',
      );
      expect(resizeGrip).not.toBeNull();
      expect(parseInt(resizeGrip!.style.width || '0', 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(resizeGrip!.style.height || '0', 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(resizeGrip!.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(resizeGrip!.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);
    };

    // default layout
    verifySizes();

    // sweep layout
    await act(async () => {
      getCtx().actions.setLayout('sweep');
    });
    verifySizes();

    // metro (tiles) layout
    await act(async () => {
      getCtx().actions.setLayout('tiles');
    });
    verifySizes();
  });

  it('applies visible FocusRing with negative offset and no outline: none on move handle, titlebar buttons, and resize grip', async () => {
    const { host } = await mountWithProviders(
      createElement(
        FloaterChrome,
        {
          floaterId: 'TestFloater',
          title: 'Focus Test',
          active: true,
          isMaximized: false,
          rect: { x: 20, y: 20, w: 320, h: 240 },
          availW: 1398,
          zIndex: 60,
          onOpenLayoutDialog: vi.fn(),
        },
        createElement('div', null, 'Body'),
      ),
    );

    const moveHandle = host.querySelector<HTMLElement>(
      '[role="separator"][aria-roledescription="window move handle"]',
    );
    const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    const resizeGrip = host.querySelector<HTMLElement>(
      '[role="separator"][aria-roledescription="window resize grip"]',
    );

    expect(moveHandle).not.toBeNull();
    expect(closeBtn).not.toBeNull();
    expect(resizeGrip).not.toBeNull();

    for (const el of [moveHandle!, closeBtn!, resizeGrip!]) {
      expect(el.style.outline).not.toBe('none');

      await act(async () => {
        el.focus();
      });

      expect(el.getAttribute('data-focused')).toBe('true');
      expect(el.style.outline).toContain('solid');
      expect(el.style.outlineOffset).toBe('-2px');

      await act(async () => {
        el.blur();
      });

      expect(el.getAttribute('data-focused')).toBeNull();
    }
  });

  it('renders extraHeaderControls slot and binds Enter/Space on resize grip to open WindowLayoutDialog on dimensions', async () => {
    const onOpenLayoutDialog = vi.fn();
    const onMove = vi.fn();
    const onResize = vi.fn();
    const onExtra = vi.fn();

    const { host } = await mountWithProviders(
      createElement(
        FloaterChrome,
        {
          floaterId: 'PropsWin',
          title: 'Item Properties',
          active: false,
          isMaximized: false,
          rect: { x: 100, y: 50, w: 360, h: 300 },
          availW: 1398,
          zIndex: 20,
          onMove,
          onResize,
          onOpenLayoutDialog,
          extraHeaderControls: (
            <FocusRing ringOffset={-2}>
              <TouchTarget
                minSize={24}
                padding={0}
                data-testid="extra-compare-btn"
                onClick={onExtra}
              >
                +
              </TouchTarget>
            </FocusRing>
          ),
        },
        createElement('div', null, 'Content'),
      ),
    );

    const extraBtn = host.querySelector<HTMLButtonElement>('[data-testid="extra-compare-btn"]');
    expect(extraBtn).not.toBeNull();
    expect(parseInt(extraBtn!.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
    await act(async () => {
      extraBtn!.click();
    });
    expect(onExtra).toHaveBeenCalledTimes(1);

    // Arrow key move (10px and 50px with Shift)
    const moveHandle = host.querySelector<HTMLElement>(
      '[role="separator"][aria-roledescription="window move handle"]',
    );
    await act(async () => {
      moveHandle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      moveHandle!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
      );
    });
    expect(onMove).toHaveBeenNthCalledWith(1, 10, 0);
    expect(onMove).toHaveBeenNthCalledWith(2, 0, 50);

    // Arrow key resize and Enter/Space on resize grip -> opens dimensions section
    const resizeGrip = host.querySelector<HTMLElement>(
      '[role="separator"][aria-roledescription="window resize grip"]',
    );
    await act(async () => {
      resizeGrip!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      resizeGrip!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }),
      );
      resizeGrip!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      resizeGrip!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(onResize).toHaveBeenNthCalledWith(1, -10, 0);
    expect(onResize).toHaveBeenNthCalledWith(2, 0, -50);
    expect(onOpenLayoutDialog).toHaveBeenCalledWith('PropsWin', 'dimensions', resizeGrip);
    expect(onOpenLayoutDialog).toHaveBeenCalledTimes(2);
  });

  it('opens WindowLayoutDialog from NotecardFloater and LandmarkFloater and updates geometry with single-pointer clicks', async () => {
    const { host, getCtx } = await mountWithProviders(createElement(FloatersDesktop));

    // Open NotecardFloater and LandmarkFloater
    await act(async () => {
      getCtx().actions.flFocus('Notecard');
      getCtx().actions.flFocus('CreateLandmark');
    });

    // 1. NotecardFloater Layout & Position button -> opens WindowLayoutDialog -> Snap Top-Left updates rect
    const notecardRegion = host.querySelector<HTMLElement>(
      '[role="region"][aria-label^="Notecard"]',
    );
    expect(notecardRegion).not.toBeNull();
    const notecardLayoutBtn = Array.from(
      notecardRegion!.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
    ).find((b) => b.getAttribute('aria-label') === 'Layout & Position');
    expect(notecardLayoutBtn).toBeDefined();

    await act(async () => {
      notecardLayoutBtn!.click();
    });
    expect(host.querySelector('#window-layout-dialog-title')?.textContent).toContain('Notecard');

    const topLeftBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Snap Top-Left'),
    );
    expect(topLeftBtn).toBeDefined();
    await act(async () => {
      topLeftBtn!.click();
    });
    expect(getCtx().actions.flR('Notecard')).toMatchObject({ x: 16, y: 16 });

    // Close layout dialog
    const closeDialogBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Close layout dialog"]',
    );
    await act(async () => {
      closeDialogBtn!.click();
    });
    expect(host.querySelector('#window-layout-dialog-title')).toBeNull();

    // 2. LandmarkFloater Layout & Position button -> opens WindowLayoutDialog -> Snap Top-Left updates rect
    const landmarkDialog = host.querySelector<HTMLElement>('[data-testid="landmark-floater"]');
    expect(landmarkDialog).not.toBeNull();
    const landmarkLayoutBtn = Array.from(
      landmarkDialog!.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
    ).find((b) => b.getAttribute('aria-label') === 'Layout & Position');
    expect(landmarkLayoutBtn).toBeDefined();

    await act(async () => {
      landmarkLayoutBtn!.click();
    });
    expect(host.querySelector('#window-layout-dialog-title')?.textContent).toContain(
      'CreateLandmark',
    );

    const landmarkTopLeftBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Snap Top-Left'),
    );
    expect(landmarkTopLeftBtn).toBeDefined();
    await act(async () => {
      landmarkTopLeftBtn!.click();
    });
    expect(getCtx().actions.flR('CreateLandmark')).toMatchObject({ x: 16, y: 16 });
  });
});
