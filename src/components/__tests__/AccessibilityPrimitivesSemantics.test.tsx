// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import { ErrorRecoveryProvider } from '../../context/ErrorRecoveryContext';
import { ErrorRecoveryService } from '../../linkpoint/errorRecovery';
import { liveRegionAnnouncer } from '../../services/LiveRegionAnnouncer';
import { app } from '../../linkpoint/app';
import { slBridge } from '../../linkpoint/sl-bridge';
import { localCache } from '../../linkpoint/local-cache';
import StatusMessage from '../StatusMessage.jsx';
import { ErrorRecoveryBanner } from '../ErrorRecoveryBanner';
import { ErrorRecoveryModal } from '../ErrorRecoveryModal';
import StateBlock from '../StateBlock.jsx';
import SystemDialog from '../SystemDialog.jsx';
import LiveRegionAnnouncerComponent from '../LiveRegionAnnouncerComponent.jsx';
import Search from '../../screens/Search.jsx';
import CacheScreen from '../../screens/CacheScreen.jsx';
import { ActionRemapRow } from '../../screens/Settings.jsx';
import CalendarScreen from '../../screens/CalendarScreen.jsx';
import DiagnosticsPanel from '../../screens/DiagnosticsPanel.jsx';
import {
  buttonByText,
  click,
  flush,
  mountScreen,
  typeInto,
  unmount,
  type Mounted,
} from '../../linkpoint/__tests__/ui-helpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: Mounted | null = null;
let rawMounted: { host: HTMLElement; root: Root } | null = null;

async function mountRaw(ui: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <AppProvider>
        <ThemeProvider>{ui}</ThemeProvider>
      </AppProvider>,
    );
  });
  rawMounted = { host, root };
  return host;
}

beforeEach(() => {
  liveRegionAnnouncer.setThrottleMs(0);
});

afterEach(async () => {
  if (mounted) {
    await unmount(mounted);
    mounted = null;
  }
  if (rawMounted) {
    await act(async () => {
      rawMounted!.root.unmount();
    });
    rawMounted.host.remove();
    rawMounted = null;
  }
  await act(async () => {
    app.interactions.clear();
    app.interactions.clearTeleportSession();
    app.notices.clear();
  });
  vi.restoreAllMocks();
});

describe('StatusMessage shared primitive (WCAG 2.2 SC 4.1.3)', () => {
  it('routes polite status updates and assertive alerts via liveRegionAnnouncer without duplicating live attributes on the visible node', async () => {
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');

    const host = await mountRaw(
      <div>
        <LiveRegionAnnouncerComponent />
        <StatusMessage data-testid="polite-msg" channel="status">
          <span aria-hidden="true">✓</span>
          <span>Saved preferences</span>
        </StatusMessage>
        <StatusMessage data-testid="alert-msg" channel="alert" message="Connection lost" />
      </div>,
    );

    const politeEl = host.querySelector('[data-testid="polite-msg"]');
    const alertEl = host.querySelector('[data-testid="alert-msg"]');

    expect(politeEl?.getAttribute('role')).toBeNull();
    expect(politeEl?.getAttribute('aria-live')).toBeNull();
    expect(alertEl?.getAttribute('role')).toBeNull();
    expect(alertEl?.getAttribute('aria-live')).toBeNull();

    expect(announceSpy).toHaveBeenCalledWith('Saved preferences', 'polite', 'status');
    expect(announceSpy).toHaveBeenCalledWith('Connection lost', 'assertive', 'alert');
  });
});

describe('ErrorRecoveryBanner and ErrorRecoveryModal announcements', () => {
  it('announces offline assertively and retry queue politely without live attributes on conditionally mounted banner or focus displacement', async () => {
    const service = new ErrorRecoveryService();
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');

    try {
      const host = await mountRaw(
        <ErrorRecoveryProvider customService={service}>
          <LiveRegionAnnouncerComponent />
          <ErrorRecoveryBanner />
          <input id="focus-anchor" aria-label="Focus anchor" />
        </ErrorRecoveryProvider>,
      );

      const focusAnchor = host.querySelector('#focus-anchor') as HTMLInputElement;
      focusAnchor.focus();
      expect(document.activeElement).toBe(focusAnchor);

      await act(async () => {
        service.setOnlineStatus(false);
      });

      const banner = host.querySelector('[data-testid="error-recovery-banner"]');
      expect(banner).not.toBeNull();
      expect(banner?.getAttribute('role')).toBeNull();
      expect(banner?.getAttribute('aria-live')).toBeNull();
      expect(announceSpy).toHaveBeenCalledWith(
        'Network disconnected. Auto-reconnecting when signal restores…',
        'assertive',
        'alert',
      );
      expect(document.activeElement).toBe(focusAnchor);

      let resolveRetry: () => void = () => {};
      const pendingRetry = new Promise<void>((resolve) => {
        resolveRetry = resolve;
      });

      await act(async () => {
        (service as any).retryQueue.push({
          id: 'retry-1',
          action: () => pendingRetry,
          category: 'service',
          code: 'TEMP',
          description: 'Pending request',
          attempts: 0,
          maxRetries: 1,
        });
        service.setOnlineStatus(true);
      });

      expect(announceSpy).toHaveBeenCalledWith(
        expect.stringContaining('Retrying failed requests'),
        'polite',
        'status',
      );
      expect(document.activeElement).toBe(focusAnchor);

      await act(async () => {
        resolveRetry();
      });
    } finally {
      service.destroy();
    }
  });

  it('announces copy confirmation politely when Copy Telemetry succeeds in ErrorRecoveryModal', async () => {
    const service = new ErrorRecoveryService();
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    try {
      const host = await mountRaw(
        <ErrorRecoveryProvider customService={service}>
          <ErrorRecoveryModal />
        </ErrorRecoveryProvider>,
      );

      await act(async () => {
        try {
          await service.enqueueRetry({
            action: () => Promise.reject(new Error('Backend outage')),
            category: 'service',
            code: 'BACKEND_OUTAGE',
            description: 'Fetch profile',
            maxRetries: 1,
          });
        } catch {
          // expected
        }
      });

      const copyBtn = buttonByText(host, 'Copy Telemetry');
      expect(copyBtn).toBeDefined();
      await click(copyBtn);
      await flush();

      expect(writeText).toHaveBeenCalledTimes(1);
      expect(announceSpy).toHaveBeenCalledWith(
        'Diagnostic telemetry copied to clipboard.',
        'polite',
        'status',
      );
    } finally {
      service.destroy();
    }
  });
});

describe('StateBlock semantics and conditional mount announcements', () => {
  it('derives role="alert" for error state and role="status" for loading/empty states, announcing via liveRegionAnnouncer', async () => {
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');

    const host = await mountRaw(
      <div>
        <StateBlock status="error" title="SYNC FAILED" body="Could not reach simulator." />
        <StateBlock status="loading" title="LOADING" body="Fetching inventory..." />
      </div>,
    );

    const blocks = host.querySelectorAll('[data-testid="state-block"]');
    expect(blocks.length).toBe(2);
    expect(blocks[0].getAttribute('role')).toBe('alert');
    expect(blocks[0].getAttribute('aria-live')).toBe('assertive');
    expect(blocks[1].getAttribute('role')).toBe('status');
    expect(blocks[1].getAttribute('aria-live')).toBe('polite');

    expect(announceSpy).toHaveBeenCalledWith(
      'SYNC FAILED. Could not reach simulator.',
      'assertive',
      'alert',
    );
    expect(announceSpy).toHaveBeenCalledWith('LOADING. Fetching inventory...', 'polite', 'status');
  });
});

describe('SystemDialog teleport stage and failure announcements', () => {
  it('announces teleport stage changes once without per-frame rAF flooding and announces failure assertively once', async () => {
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');
    app.interactions.init();

    await mountRaw(<SystemDialog />);

    await act(async () => {
      app.interactions.startTeleportSession('Ahern');
    });

    announceSpy.mockClear();

    // Emit multiple ticks with the same stage label
    await act(async () => {
      app.interactions.emit('teleport_tick', {
        stepPercent: 40,
        statusText: 'Contacting destination region...',
      });
      app.interactions.emit('teleport_tick', {
        stepPercent: 45,
        statusText: 'Contacting destination region...',
      });
      app.interactions.emit('teleport_tick', {
        stepPercent: 50,
        statusText: 'Contacting destination region...',
      });
      await new Promise((r) => requestAnimationFrame(r));
    });

    const stageCalls = announceSpy.mock.calls.filter(
      ([msg]) => msg === 'Contacting destination region...',
    );
    expect(stageCalls.length).toBe(1);
    expect(stageCalls[0]).toEqual(['Contacting destination region...', 'polite', 'status']);

    // Emit failure
    await act(async () => {
      app.interactions.failTeleportSession('Destination parcel is full');
    });

    expect(announceSpy).toHaveBeenCalledWith(
      'Teleport failed: Destination parcel is full',
      'assertive',
      'alert',
    );
  });
});

describe('Screen accessibility: Search, CacheScreen, Settings, CalendarScreen, DiagnosticsPanel', () => {
  it('Search renders semantic h2/h3 headings and announces empty states via liveRegionAnnouncer', async () => {
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');
    (slBridge as any).connected = true;
    vi.spyOn(slBridge, 'searchDir').mockResolvedValue({ results: [], hasMore: false } as any);

    mounted = await mountScreen(Search);

    const h2 = mounted.host.querySelector('h2');
    expect(h2?.textContent?.trim()).toBe('GRID DIRECTORY');

    expect(announceSpy).toHaveBeenCalledWith(
      'Type at least 2 characters to search residents grid-wide',
      'polite',
      'status',
    );
  });

  it('CacheScreen wires FormField error semantics on invalid mount path and announces valid status', async () => {
    const announceSpy = vi.spyOn(liveRegionAnnouncer, 'announce');
    localCache.setLocation('internal');

    mounted = await mountScreen(() => (
      <ErrorRecoveryProvider>
        <CacheScreen />
      </ErrorRecoveryProvider>
    ));

    const pathInput = mounted.host.querySelector(
      'input[aria-label="Custom cache mount path"]',
    ) as HTMLInputElement;
    expect(pathInput).not.toBeNull();

    // Invalid relative path
    await typeInto(pathInput, 'relative/path');
    expect(pathInput.getAttribute('aria-invalid')).toBe('true');
    const errorId = pathInput.getAttribute('aria-errormessage');
    expect(errorId).toBeTruthy();
    expect(pathInput.getAttribute('aria-describedby')).toContain(errorId!);

    const alertEl = mounted.host.querySelector(`[id="${errorId}"]`);
    expect(alertEl?.getAttribute('role')).toBe('alert');
    expect(alertEl?.getAttribute('data-testid')).toBe('mount-path-validation-status');

    // Valid path clears aria-invalid and announces politely via StatusMessage
    announceSpy.mockClear();
    await typeInto(pathInput, '/media/usb/sl-cache');
    expect(pathInput.getAttribute('aria-invalid')).toBeNull();
    expect(announceSpy).toHaveBeenCalledWith(
      expect.stringContaining('Valid mount path format'),
      'polite',
      'status',
    );
  });

  it('Settings ActionRemapRow wires aria-invalid, aria-describedby, aria-errormessage, and role="alert" on invalid key', async () => {
    const host = await mountRaw(
      <ActionRemapRow
        action="toggleMouselook"
        label="Toggle Mouselook"
        description="Switch camera mode"
        currentBinding="KeyM"
        onSave={() => true}
      />,
    );

    const keyInput = host.querySelector(
      'input[aria-label="Key for Toggle Mouselook"]',
    ) as HTMLInputElement;
    expect(keyInput).not.toBeNull();
    expect(keyInput.getAttribute('aria-invalid')).toBeNull();

    await typeInto(keyInput, '   ');
    await click(buttonByText(host, 'Update'));

    expect(keyInput.getAttribute('aria-invalid')).toBe('true');
    const errorId = keyInput.getAttribute('aria-errormessage');
    expect(errorId).toBeTruthy();
    expect(keyInput.getAttribute('aria-describedby')).toContain(errorId!);

    const alertEl = host.querySelector(`[id="${errorId}"]`);
    expect(alertEl?.getAttribute('role')).toBe('alert');
    expect(alertEl?.textContent).toContain('Please specify a key.');
  });

  it('CalendarScreen exposes semantic h2/h3 headings and links both cal-start and cal-end to a single error ID when invalid', async () => {
    app.notices.init();
    mounted = await mountScreen(CalendarScreen);

    // Empty state has semantic h2
    expect(mounted.host.querySelector('h2')?.textContent?.trim()).toBe('GROUP NOTICES');

    await act(async () => {
      (app.protocol as any).emit('group_notice', {
        id: 'n-a11y',
        groupId: 'g1',
        fromName: 'Officer',
        subject: 'Build Workshop',
        message: 'Join us Saturday 7pm SLT.',
        timestamp: Date.UTC(2026, 2, 4, 12, 0),
      });
    });

    expect(mounted.host.querySelector('h2')?.textContent?.trim()).toBe('GROUP NOTICES');

    const noticeBtn = mounted.host.querySelector('ul[aria-label="Group notices"] button');
    await click(noticeBtn);

    expect(mounted.host.querySelector('h3')?.textContent?.trim()).toBe('Build Workshop');

    const startInput = mounted.host.querySelector('#cal-start') as HTMLInputElement;
    const endInput = mounted.host.querySelector('#cal-end') as HTMLInputElement;

    expect(startInput.getAttribute('aria-invalid')).toBeNull();
    expect(endInput.getAttribute('aria-invalid')).toBeNull();

    await typeInto(endInput, '2026-03-07T18:00');

    const errorEl = mounted.host.querySelector('#cal-time-error');
    expect(errorEl?.getAttribute('role')).toBe('alert');
    expect(errorEl?.textContent).toContain('must end after it starts');

    expect(startInput.getAttribute('aria-invalid')).toBe('true');
    expect(endInput.getAttribute('aria-invalid')).toBe('true');
    expect(startInput.getAttribute('aria-describedby')).toBe('cal-time-error');
    expect(endInput.getAttribute('aria-describedby')).toBe('cal-time-error');
    expect(startInput.getAttribute('aria-errormessage')).toBe('cal-time-error');
    expect(endInput.getAttribute('aria-errormessage')).toBe('cal-time-error');
  });

  it('DiagnosticsPanel sparkline exposes role="img", dynamic aria-label, linked summary, and aria-hidden bars', async () => {
    vi.spyOn(app.protocol, 'getDiagnostics').mockReturnValue({
      ...app.protocol.getDiagnostics(),
      connected: true,
      latencyMs: 42,
    });
    vi.spyOn(app.protocol, 'fetchDiagnostics').mockResolvedValue({
      ...app.protocol.getDiagnostics(),
      connected: true,
      latencyMs: 68,
    });

    mounted = await mountScreen(DiagnosticsPanel);
    await flush();

    const sparkline = mounted.host.querySelector('[data-testid="latency-history-sparkline"]');
    expect(sparkline).not.toBeNull();
    expect(sparkline?.getAttribute('role')).toBe('img');
    expect(sparkline?.getAttribute('aria-describedby')).toBe('latency-history-summary');

    const ariaLabel = sparkline?.getAttribute('aria-label') || '';
    expect(ariaLabel).toContain('2 samples');
    expect(ariaLabel).toContain('latest 68 ms');
    expect(ariaLabel).toContain('min 42 ms');
    expect(ariaLabel).toContain('max 68 ms');

    const summary = mounted.host.querySelector('#latency-history-summary');
    expect(summary?.textContent).toContain('Min: 42 ms');
    expect(summary?.textContent).toContain('Max: 68 ms');

    const bars = sparkline?.querySelectorAll('div');
    expect(bars?.length).toBe(2);
    bars?.forEach((bar) => {
      expect(bar.getAttribute('aria-hidden')).toBe('true');
    });
  });
});
