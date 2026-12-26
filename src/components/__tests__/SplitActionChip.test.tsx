import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SplitActionChip from '../SplitActionChip.jsx';
import PresenceIndicator from '../PresenceIndicator.jsx';
import ChipRow from '../ChipRow.jsx';
import ConsoleFrame from '../ConsoleFrame.jsx';
import { AppProvider, useApp } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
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

function assertNoNestedInteractiveButtons(rootEl: ParentNode) {
  const nested = rootEl.querySelectorAll(
    'button button, button [role="button"], [role="button"] button, [role="button"] [role="button"]',
  );
  expect(nested.length).toBe(0);
}

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.host.remove();
    mounted = null;
  }
  vi.useRealTimers();
});

describe('SplitActionChip primitive', () => {
  it('renders a neutral wrapper containing sibling native button controls with >=24px secondary target', async () => {
    const onPrimary = vi.fn();
    const onSecondary = vi.fn();

    const host = await mount(
      <SplitActionChip
        onPrimaryClick={onPrimary}
        pressed={true}
        onSecondaryClick={onSecondary}
        secondaryLabel="Remove item"
        secondaryContent="×"
      >
        <span>Item label</span>
      </SplitActionChip>,
    );

    assertNoNestedInteractiveButtons(host);

    const wrapper = host.querySelector('[data-split-action-chip="true"]') as HTMLElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper.tagName).toBe('DIV');
    expect(wrapper.getAttribute('role')).toBeNull();
    expect(wrapper.getAttribute('tabindex')).toBeNull();

    const buttons = wrapper.querySelectorAll(':scope > button');
    expect(buttons.length).toBe(2);

    const primaryBtn = buttons[0] as HTMLButtonElement;
    const secondaryBtn = buttons[1] as HTMLButtonElement;

    expect(primaryBtn.type).toBe('button');
    expect(primaryBtn.getAttribute('aria-pressed')).toBe('true');
    expect(secondaryBtn.type).toBe('button');
    expect(secondaryBtn.getAttribute('aria-label')).toBe('Remove item');
    expect(parseInt(secondaryBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(secondaryBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);

    await act(async () => {
      secondaryBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      secondaryBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      secondaryBtn.click();
    });

    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();

    await act(async () => {
      primaryBtn.click();
    });

    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it('omits the secondary button when onSecondaryClick is not provided', async () => {
    const host = await mount(
      <SplitActionChip onPrimaryClick={vi.fn()} primaryLabel="Only primary" disabled={true}>
        <span>Action</span>
      </SplitActionChip>,
    );

    const buttons = host.querySelectorAll('button');
    expect(buttons.length).toBe(1);
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
    expect(buttons[0].getAttribute('aria-label')).toBe('Only primary');
  });
});

describe('PresenceIndicator primitive', () => {
  it('renders a filled dot and Online sr-only text when online', async () => {
    const host = await mount(<PresenceIndicator isOnline={true} />);
    const wrapper = host.querySelector('[data-presence="online"]') as HTMLElement;
    expect(wrapper).not.toBeNull();

    const visualDot = wrapper.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(visualDot).not.toBeNull();
    expect(visualDot.style.background).not.toBe('transparent');
    expect(visualDot.style.borderRadius).toBe('50%');

    const srText = wrapper.querySelector('.sr-only');
    expect(srText?.textContent).toBe('Online');
  });

  it('renders a hollow bordered ring and Offline sr-only text when offline', async () => {
    const host = await mount(<PresenceIndicator isOnline={false} />);
    const wrapper = host.querySelector('[data-presence="offline"]') as HTMLElement;
    expect(wrapper).not.toBeNull();

    const visualRing = wrapper.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(visualRing).not.toBeNull();
    expect(visualRing.style.background).toBe('transparent');
    expect(visualRing.style.border).toContain('solid');
    expect(visualRing.style.borderRadius).toBe('50%');

    const srText = wrapper.querySelector('.sr-only');
    expect(srText?.textContent).toBe('Offline');
  });
});

describe('ChipRow WCAG 2.2 compliance', () => {
  it('renders sibling primary and close buttons, presence shape + sr-only text, and native NEW IM button', async () => {
    const origGetIMThreads = app.chat.getIMThreads;
    const origGetFriends = app.friends.getFriends;
    const origCloseSession = app.chat.closeSession;

    const closeSpy = vi.fn();
    app.chat.getIMThreads = () => [
      { contactName: 'Alice', unreadCount: 2 } as any,
      { contactName: 'Bob', unreadCount: 0 } as any,
    ];
    app.friends.getFriends = () => [
      { name: 'Alice', onlineStatus: 'online' } as any,
      { name: 'Bob', onlineStatus: 'offline' } as any,
    ];
    app.chat.closeSession = closeSpy;

    let latestChip = '';

    function TestChipRow() {
      const { state, actions } = useApp();
      latestChip = state.chip;
      useEffect(() => {
        actions.setScreen('Chat');
        actions.setTab('Chat', 'IM');
        actions.setChip('Alice');
      }, []);
      return <ChipRow />;
    }

    try {
      const host = await mount(<TestChipRow />);

      // Zero nested interactive controls
      assertNoNestedInteractiveButtons(host);

      const chips = host.querySelectorAll('[data-split-action-chip="true"]');
      expect(chips.length).toBe(2);

      // Alice chip: online, active, unread count 2
      const alicePrimary = chips[0].querySelector(
        ':scope > button:first-child',
      ) as HTMLButtonElement;
      const aliceClose = chips[0].querySelector(
        'button[aria-label="Close conversation with Alice"]',
      ) as HTMLButtonElement;
      expect(alicePrimary.type).toBe('button');
      expect(alicePrimary.getAttribute('aria-pressed')).toBe('true');
      expect(alicePrimary.textContent).toContain('Online');
      expect(alicePrimary.textContent).toContain('Alice');
      expect(alicePrimary.textContent).toContain('2');
      expect(alicePrimary.querySelector('[data-presence="online"]')).not.toBeNull();
      expect(aliceClose).not.toBeNull();
      expect(aliceClose.type).toBe('button');
      expect(parseInt(aliceClose.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(aliceClose.style.minHeight, 10)).toBeGreaterThanOrEqual(24);

      // Bob chip: offline, not active
      const bobPrimary = chips[1].querySelector(':scope > button:first-child') as HTMLButtonElement;
      const bobClose = chips[1].querySelector(
        'button[aria-label="Close conversation with Bob"]',
      ) as HTMLButtonElement;
      expect(bobPrimary.type).toBe('button');
      expect(bobPrimary.getAttribute('aria-pressed')).toBe('false');
      expect(bobPrimary.textContent).toContain('Offline');
      expect(bobPrimary.textContent).toContain('Bob');
      const bobRing = bobPrimary.querySelector(
        '[data-presence="offline"] [aria-hidden="true"]',
      ) as HTMLElement;
      expect(bobRing.style.background).toBe('transparent');
      expect(bobClose).not.toBeNull();

      // Closing Bob does not select Bob (active chip remains Alice)
      await act(async () => {
        bobClose.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        bobClose.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        bobClose.click();
      });

      expect(closeSpy).toHaveBeenCalledWith('Bob');
      expect(latestChip).toBe('Alice');

      // NEW IM is a native <button type="button">
      const newImBtn = host.querySelector(
        'button[aria-label="Start new Instant Message"]',
      ) as HTMLButtonElement;
      expect(newImBtn).not.toBeNull();
      expect(newImBtn.tagName).toBe('BUTTON');
      expect(newImBtn.type).toBe('button');
    } finally {
      app.chat.getIMThreads = origGetIMThreads;
      app.friends.getFriends = origGetFriends;
      app.chat.closeSession = origCloseSession;
    }
  });
});

describe('ConsoleFrame dock SplitActionChip accessibility', () => {
  it('renders non-nested sibling dock and remove buttons (>=24x24px) and removes without triggering cPress', async () => {
    vi.useFakeTimers();

    let latestState: any = null;

    function TestConsoleFrame() {
      const { state, actions } = useApp();
      latestState = state;
      useEffect(() => {
        actions.setViewMode('mobile');
        actions.setLayout('sweep');
        actions.setScreen('3D View');
      }, []);
      return <ConsoleFrame />;
    }

    const host = await mount(<TestConsoleFrame />);

    const flyBtn = host.querySelector('button[aria-label="fly"]') as HTMLButtonElement;
    expect(flyBtn).not.toBeNull();
    expect(flyBtn.tagName).toBe('BUTTON');
    expect(flyBtn.type).toBe('button');

    // Enter dock edit mode via long-press holdStart
    await act(async () => {
      flyBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      vi.advanceTimersByTime(600);
    });

    expect(latestState.cEdit).toBe(true);

    // Zero nested interactive controls inside dock slots
    const dockChips = host.querySelectorAll('[data-split-action-chip="true"]');
    expect(dockChips.length).toBeGreaterThan(0);
    dockChips.forEach((chip) => assertNoNestedInteractiveButtons(chip));

    const removeFlyBtn = host.querySelector('button[aria-label="Remove fly"]') as HTMLButtonElement;
    expect(removeFlyBtn).not.toBeNull();
    expect(removeFlyBtn.tagName).toBe('BUTTON');
    expect(removeFlyBtn.type).toBe('button');
    expect(parseInt(removeFlyBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(removeFlyBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);

    // Ensure remove button is a sibling, not a descendant of flyBtn
    expect(flyBtn.contains(removeFlyBtn)).toBe(false);

    const flyTogBefore = !!latestState.cTog.fly;
    await act(async () => {
      removeFlyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      removeFlyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      removeFlyBtn.click();
    });

    // Slot was removed without toggling fly (cPress not triggered)
    expect(latestState.cDock).not.toContain('fly');
    expect(!!latestState.cTog.fly).toBe(flyTogBefore);
  });
});
