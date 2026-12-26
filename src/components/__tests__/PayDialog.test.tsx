import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import React, { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PayDialog from '../PayDialog.jsx';
import { AppContext, AppProvider } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import { app } from '../../linkpoint/app.ts';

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
  vi.restoreAllMocks();
});

describe('PayDialog Component', () => {
  beforeEach(() => {
    app.economy.currencySymbol = 'L$';
    app.economy.isZeroCurrency = false;
  });

  it('renders preset amounts and handles preset selection', async () => {
    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const title = host.querySelector('#pay-dialog-title');
    expect(title?.textContent).toContain('Pay Resident');

    const presets = Array.from(host.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('L$'),
    );
    expect(presets.length).toBeGreaterThanOrEqual(4);

    const payBtn = host.querySelector('button[type="submit"]');
    expect(payBtn?.textContent).toContain('Pay L$ 10'); // Default preset is 10

    // Click L$ 50 preset
    const preset50 = presets.find((b) => b.textContent?.includes('50'));
    expect(preset50).toBeDefined();

    await act(async () => {
      preset50?.click();
    });

    expect(payBtn?.textContent).toContain('Pay L$ 50');
  });

  it('allows custom amount input and submits payment to avatar', async () => {
    const payAvatarSpy = vi.spyOn(app.economy, 'payAvatar').mockResolvedValueOnce({
      id: 'tx-123',
      agentId: 'current',
      targetId: 'resident-1',
      targetName: 'Aimee Resident',
      targetType: 'avatar',
      amount: 75,
      type: 'tip',
      description: 'Tip for DJ set',
      timestamp: Date.now(),
      status: 'success',
    });

    const onSuccess = vi.fn();

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        onSuccess,
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const customInput = host.querySelector(
      'input[placeholder="Custom amount"]',
    ) as HTMLInputElement;
    expect(customInput).not.toBeNull();

    await act(async () => {
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set;
      nativeInputValueSetter?.call(customInput, '75');
      customInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(payBtn?.textContent).toContain('Pay L$ 75');

    await act(async () => {
      payBtn.click();
    });

    expect(payAvatarSpy).toHaveBeenCalledWith({
      targetId: 'resident-1',
      targetName: 'Aimee Resident',
      amount: 75,
      description: 'Tip for Aimee Resident',
    });

    expect(onSuccess).toHaveBeenCalled();
    expect(host.textContent).toContain('Payment Successful');
  });

  it('submits payment to object when target is an object', async () => {
    const payObjectSpy = vi.spyOn(app.economy, 'payObject').mockResolvedValueOnce({
      id: 'tx-obj-1',
      agentId: 'current',
      targetId: 'object-99',
      targetName: 'Vendor Machine',
      targetType: 'object',
      amount: 100,
      type: 'payment',
      description: 'Payment for Vendor Machine',
      timestamp: Date.now(),
      status: 'success',
    });

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'object-99', name: 'Vendor Machine', type: 'object' },
      }),
    );

    const title = host.querySelector('#pay-dialog-title');
    expect(title?.textContent).toContain('Pay Object');

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;

    await act(async () => {
      payBtn.click();
    });

    expect(payObjectSpy).toHaveBeenCalledWith({
      targetId: 'object-99',
      targetName: 'Vendor Machine',
      amount: 10,
      description: 'Payment for Vendor Machine',
    });

    expect(host.textContent).toContain('Payment Successful');
  });

  it('displays error message when payment throws', async () => {
    vi.spyOn(app.economy, 'payAvatar').mockRejectedValueOnce(new Error('Insufficient L$ balance'));

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;

    await act(async () => {
      payBtn.click();
    });

    expect(host.textContent).toContain('Insufficient L$ balance');
  });

  it('displays notice and disables pay when in zero-currency mode', async () => {
    app.economy.isZeroCurrency = true;

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    expect(host.textContent).toContain('This grid operates in zero-currency mode');

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(payBtn.disabled).toBe(true);
  });

  it('applies non-blocking docked bottom sheet layout and theme tokens', async () => {
    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const overlay = host.querySelector('.pay-modal-overlay') as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(overlay.style.position).toBe('fixed');
    expect(overlay.style.pointerEvents).toBe('none');
    expect(overlay.style.backgroundColor).toBe('transparent');

    const container = host.querySelector('.pay-modal-container') as HTMLElement;
    expect(container).not.toBeNull();
    expect(container.style.pointerEvents).toBe('auto');
    expect(container.style.backgroundColor).not.toBe('#1e222d'); // no longer static hex
  });

  it('renders seller identity and item price confirmation details when provided', async () => {
    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: {
          id: 'vendor-44',
          name: 'Designer Dress Vendor',
          type: 'object',
          sellerName: 'Samantha Designer',
          price: 250,
        },
      }),
    );

    expect(host.textContent).toContain('Seller / Owner:');
    expect(host.textContent).toContain('Samantha Designer');
    expect(host.textContent).toContain('Item Price:');
    expect(host.textContent).toContain('L$ 250');

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(payBtn.textContent).toContain('Pay L$ 250');
  });

  it('blocks payment submission and disables button when amount exceeds available L$ balance', async () => {
    app.economy.balance = 50;

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: {
          id: 'vendor-expensive',
          name: 'Expensive Item',
          type: 'object',
          price: 250,
        },
      }),
    );

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(payBtn.disabled).toBe(true);

    await act(async () => {
      payBtn.click();
    });

    expect(host.textContent).toContain('Insufficient L$ balance');
  });

  it('renders dynamic fast-pay preset buttons mapped from quote buttons', async () => {
    app.economy.balance = 500;
    const objectId = 'vendor-custom-buttons';

    // Mock app.objectPay.getQuote
    const quoteSpy = vi.spyOn(app.objectPay, 'getQuote').mockResolvedValueOnce({
      objectId,
      defaultPrice: 100,
      buttons: [25, 50, 100, 250],
      hideCustom: false,
      timestamp: Date.now(),
    });

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: {
          id: objectId,
          name: 'Dynamic Vendor',
          type: 'object',
        },
      }),
    );

    // Wait for quote resolution
    await act(async () => {
      await Promise.resolve();
    });

    expect(quoteSpy).toHaveBeenCalledWith(objectId);
    expect(host.textContent).toContain('Fast-pay Presets');

    // Fast-pay buttons should match quote buttons: 25, 50, 100, 250
    const buttons = Array.from(host.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('L$'),
    );
    const buttonTexts = buttons.map((b) => b.textContent?.trim());
    expect(buttonTexts).toContain('L$ 25');
    expect(buttonTexts).toContain('L$ 50');
    expect(buttonTexts).toContain('L$ 100');
    expect(buttonTexts).toContain('L$ 250');

    // Default price is 100, so pay button should default to L$ 100
    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(payBtn.textContent).toContain('Pay L$ 100');

    // Custom amount input should be present since hideCustom is false
    const customInput = host.querySelector('input[placeholder="Custom amount"]');
    expect(customInput).not.toBeNull();
  });

  it('suppresses custom amount input when quote specifies hideCustom (defaultPrice = -2)', async () => {
    app.economy.balance = 500;
    const objectId = 'vendor-fixed-prices';

    vi.spyOn(app.objectPay, 'getQuote').mockResolvedValueOnce({
      objectId,
      defaultPrice: -2,
      buttons: [100, 200, 300, 400],
      hideCustom: true,
      timestamp: Date.now(),
    });

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: {
          id: objectId,
          name: 'Fixed Price Vendor',
          type: 'object',
        },
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Custom amount input should NOT be rendered when hideCustom is true
    const customInput = host.querySelector('input[placeholder="Custom amount"]');
    expect(customInput).toBeNull();
    expect(host.textContent).not.toContain('Or enter custom amount');

    // Presets should be rendered
    expect(host.textContent).toContain('Fast-pay Presets');
    const buttons = Array.from(host.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('L$'),
    );
    const buttonTexts = buttons.map((b) => b.textContent?.trim());
    expect(buttonTexts).toContain('L$ 100');
    expect(buttonTexts).toContain('L$ 200');
    expect(buttonTexts).toContain('L$ 300');
    expect(buttonTexts).toContain('L$ 400');
  });

  it('uses cached quote immediately without triggering redundant network query', async () => {
    app.economy.balance = 500;
    const objectId = 'vendor-cached-instant';

    vi.spyOn(app.objectPay, 'getCachedQuote').mockReturnValueOnce({
      objectId,
      defaultPrice: 300,
      buttons: [100, 200, 300, 400],
      hideCustom: false,
      timestamp: Date.now(),
    });
    const getQuoteSpy = vi.spyOn(app.objectPay, 'getQuote');

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: {
          id: objectId,
          name: 'Cached Vendor',
          type: 'object',
        },
      }),
    );

    // No network getQuote should have been called because it was cached
    expect(getQuoteSpy).not.toHaveBeenCalled();

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(payBtn.textContent).toContain('Pay L$ 300');
  });

  it('exposes role="status", aria-live="polite", and moves focus to Done on payment success', async () => {
    app.economy.balance = 500;
    vi.spyOn(app.economy, 'payAvatar').mockResolvedValueOnce({
      id: 'tx-status-1',
      agentId: 'current',
      targetId: 'resident-1',
      targetName: 'Aimee Resident',
      targetType: 'avatar',
      amount: 10,
      type: 'tip',
      description: 'Tip for Aimee Resident',
      timestamp: Date.now(),
      status: 'success',
    });

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      payBtn.click();
    });

    const statusPanel = host.querySelector('[role="status"]');
    expect(statusPanel).not.toBeNull();
    expect(statusPanel?.getAttribute('aria-live')).toBe('polite');
    expect(statusPanel?.textContent).toContain('Payment Successful');

    const statusIcon = statusPanel?.querySelector('svg');
    expect(statusIcon?.getAttribute('aria-hidden')).toBe('true');

    const doneBtn = Array.from(statusPanel?.querySelectorAll('button') || []).find(
      (b) => b.textContent?.trim() === 'Done',
    );
    expect(doneBtn).toBeDefined();
    expect(document.activeElement).toBe(doneBtn);
  });

  it('exposes role="alert" and theme V.err contrast tokens on insufficient-balance warning', async () => {
    app.economy.balance = 50;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          AppContext.Provider,
          {
            value: {
              state: {
                layout: 'terminal',
                palette: 'aero',
                device: 'ios',
                cond: 'normal',
                screen: 'Chat',
              },
              actions: { cf: () => ({}) },
            } as unknown as React.ContextType<typeof AppContext>,
          },
          createElement(
            ThemeProvider,
            null,
            createElement(PayDialog, {
              isOpen: true,
              onClose: vi.fn(),
              target: {
                id: 'vendor-expensive',
                name: 'Expensive Item',
                type: 'object',
                price: 250,
              },
            }),
          ),
        ),
      );
    });
    mounted = { host, root };

    const alertBanner = host.querySelector('[role="alert"]') as HTMLElement | null;
    expect(alertBanner).not.toBeNull();
    expect(alertBanner?.textContent).toContain('Insufficient L$ balance');

    // Light palette 'aero' defines err: '#BA1A1A' -> rgb(186, 26, 26)
    expect(alertBanner?.style.color).toBe('rgb(186, 26, 26)');
    expect(alertBanner?.style.borderColor).toBe('rgb(186, 26, 26)');
    expect(alertBanner?.style.fontFamily).not.toBe('');

    const alertIcon = alertBanner?.querySelector('svg') as SVGElement | null;
    expect(alertIcon).not.toBeNull();
    expect(alertIcon?.getAttribute('aria-hidden')).toBe('true');
    expect(alertIcon?.style.color).toBe('rgb(186, 26, 26)');
  });

  it('exposes role="alert" and aria-hidden icon on payment error banner', async () => {
    app.economy.balance = 500;
    vi.spyOn(app.economy, 'payAvatar').mockRejectedValueOnce(new Error('Transaction declined'));

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const payBtn = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      payBtn.click();
    });

    const alertBanner = host.querySelector('[role="alert"]');
    expect(alertBanner).not.toBeNull();
    expect(alertBanner?.textContent).toContain('Transaction declined');

    const alertIcon = alertBanner?.querySelector('svg');
    expect(alertIcon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('associates preset buttons with a labeled group and updates aria-pressed on preset and custom input', async () => {
    app.economy.balance = 500;

    const host = await mount(
      createElement(PayDialog, {
        isOpen: true,
        onClose: vi.fn(),
        target: { id: 'resident-1', name: 'Aimee Resident', type: 'avatar' },
      }),
    );

    const presetLabel = host.querySelector('#pay-presets-label');
    expect(presetLabel).not.toBeNull();
    expect(presetLabel?.tagName).toBe('DIV');
    expect(presetLabel?.textContent).toContain('Quick-tip Presets');

    const presetGroup = host.querySelector('[role="group"][aria-labelledby="pay-presets-label"]');
    expect(presetGroup).not.toBeNull();

    const presetButtons = Array.from(presetGroup?.querySelectorAll('button') || []);
    expect(presetButtons.length).toBe(4);

    // Default preset is 10
    expect(
      presetButtons.map((b) => [b.textContent?.trim(), b.getAttribute('aria-pressed')]),
    ).toEqual([
      ['L$ 5', 'false'],
      ['L$ 10', 'true'],
      ['L$ 50', 'false'],
      ['L$ 100', 'false'],
    ]);

    // Click L$ 50 preset
    await act(async () => {
      presetButtons[2].click();
    });
    expect(
      presetButtons.map((b) => [b.textContent?.trim(), b.getAttribute('aria-pressed')]),
    ).toEqual([
      ['L$ 5', 'false'],
      ['L$ 10', 'false'],
      ['L$ 50', 'true'],
      ['L$ 100', 'false'],
    ]);

    // Enter a custom amount -> all presets must report aria-pressed="false"
    const customInput = host.querySelector(
      'input[placeholder="Custom amount"]',
    ) as HTMLInputElement;
    await act(async () => {
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set;
      nativeInputValueSetter?.call(customInput, '75');
      customInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(presetButtons.every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);

    // Clicking a preset again restores aria-pressed="true" on that preset
    await act(async () => {
      presetButtons[0].click();
    });
    expect(
      presetButtons.map((b) => [b.textContent?.trim(), b.getAttribute('aria-pressed')]),
    ).toEqual([
      ['L$ 5', 'true'],
      ['L$ 10', 'false'],
      ['L$ 50', 'false'],
      ['L$ 100', 'false'],
    ]);
  });
});
