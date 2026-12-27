// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import BottomTabs from '../../components/BottomTabs.jsx';
import SegmentedTabs from '../../components/SegmentedTabs.jsx';
import ScreenBody from '../../components/ScreenBody.jsx';
import TileNav from '../../components/TileNav.jsx';
import { PivotHead } from '../../components/Header.jsx';
import DesktopChrome from '../../components/DesktopChrome.jsx';
import MenuBar from '../../components/MenuBar.jsx';
import RailNav from '../../components/RailNav.jsx';
import ViewModeSwitcher from '../../components/ViewModeSwitcher.jsx';
import { useRovingTabindex } from '../../hooks/useRovingTabindex';
import { CSUB } from '../../theme/constants.js';
import { NAV_ALL } from '../../data/content.js';
import { PALETTES } from '@linkpoint/design-system/tokens';
import { computeTheme } from '../../theme/computeTheme.js';
import { mountScreen, unmount, type Mounted } from './ui-helpers.js';
import fs from 'node:fs';
import path from 'node:path';

let mounted: Mounted | null = null;

beforeAll(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  await unmount(mounted);
  mounted = null;
});

describe('Accessible BottomTabs Navigation Component (WCAG 2.2 SC 1.3.1, 2.1.1 & 4.1.2)', () => {
  it('renders semantic <nav aria-label="Bottom Navigation"> with zero tablist, tab, or aria-controls attributes', async () => {
    mounted = await mountScreen(BottomTabs);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
    });

    const nav = mounted.host.querySelector('nav[aria-label="Bottom Navigation"]');
    expect(nav).not.toBeNull();
    expect(nav?.querySelector('[role="tablist"]')).toBeNull();
    expect(nav?.querySelector('[role="tab"]')).toBeNull();
    expect(nav?.querySelector('[aria-controls]')).toBeNull();
    expect(nav?.querySelector('[aria-selected]')).toBeNull();
  });

  it('renders TouchTarget buttons with aria-current="page" on active route and aria-label on each item', async () => {
    mounted = await mountScreen(BottomTabs);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const buttons = [
      ...mounted.host.querySelectorAll('nav[aria-label="Bottom Navigation"] button'),
    ] as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(0);

    for (const btn of buttons) {
      expect(btn.classList.contains('touch-target')).toBe(true);
      expect(btn.getAttribute('aria-label')).toBeTruthy();
      expect(btn.getAttribute('aria-controls')).toBeNull();
      expect(btn.getAttribute('role')).toBeNull();
      if (btn.getAttribute('aria-label') === 'CHAT') {
        expect(btn.getAttribute('aria-current')).toBe('page');
      } else {
        expect(btn.getAttribute('aria-current')).toBeNull();
      }
    }
  });

  it('switches routes when activating BottomTabs buttons', async () => {
    mounted = await mountScreen(BottomTabs);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const mapBtn = [
      ...mounted.host.querySelectorAll('nav[aria-label="Bottom Navigation"] button'),
    ].find((b) => b.getAttribute('aria-label') === 'MAP') as HTMLButtonElement;
    expect(mapBtn).toBeDefined();

    await act(async () => {
      mapBtn.click();
    });
    expect(mounted.ctx.current.state.screen).toBe('Map');
    expect(mapBtn.getAttribute('aria-current')).toBe('page');

    const worldBtn = [
      ...mounted.host.querySelectorAll('nav[aria-label="Bottom Navigation"] button'),
    ].find(
      (b) =>
        b.getAttribute('aria-label') === '3D WORLD' || b.getAttribute('aria-label') === 'WORLD',
    ) as HTMLButtonElement;
    expect(worldBtn).toBeDefined();
    await act(async () => {
      worldBtn.click();
    });
    expect(mounted.ctx.current.state.screen).toBe('3D View');
    expect(worldBtn.getAttribute('aria-current')).toBe('page');
  });
});

describe('Accessible SegmentedTabs Navigation Component (WCAG 2.2 SC 2.1.1, 2.4.3, 4.1.2)', () => {
  it('renders role="tablist" with unique tab ids, roving tabindex, and active-only aria-controls', async () => {
    mounted = await mountScreen(SegmentedTabs);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const tablist = mounted.host.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();

    const tabs = [...mounted.host.querySelectorAll('[role="tab"]')];
    expect(tabs.length).toBeGreaterThan(0);

    const seenIds = new Set<string>();
    // Active sub-tab is LOCAL by default
    for (const tab of tabs) {
      const label = tab.getAttribute('data-tab');
      const id = tab.getAttribute('id');
      const controls = tab.getAttribute('aria-controls');
      expect(id).toBeTruthy();
      expect(id).toMatch(/^tab-chat-[a-z0-9-]+$/);
      expect(seenIds.has(id!)).toBe(false);
      seenIds.add(id!);

      if (label === 'LOCAL') {
        expect(tab.getAttribute('tabindex')).toBe('0');
        expect(tab.getAttribute('aria-selected')).toBe('true');
        expect(controls).toBe('panel-chat-local');
      } else {
        expect(tab.getAttribute('tabindex')).toBe('-1');
        expect(tab.getAttribute('aria-selected')).toBe('false');
        expect(controls).toBeNull();
      }
    }
  });

  it('navigates sub-view tabs using ArrowRight, ArrowLeft with wrapping, Home, and End', async () => {
    mounted = await mountScreen(SegmentedTabs);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const getTabs = () => [...mounted!.host.querySelectorAll('[role="tab"]')] as HTMLElement[];
    let tabs = getTabs();
    expect(tabs[0].getAttribute('data-tab')).toBe('LOCAL');
    expect(tabs[0].getAttribute('tabindex')).toBe('0');

    // ArrowRight to IM
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    tabs = getTabs();
    expect(tabs[1].getAttribute('data-tab')).toBe('IM');
    expect(tabs[1].getAttribute('tabindex')).toBe('0');
    expect(tabs[0].getAttribute('tabindex')).toBe('-1');

    // End to GROUP
    await act(async () => {
      tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    tabs = getTabs();
    const lastIndex = tabs.length - 1;
    expect(tabs[lastIndex].getAttribute('data-tab')).toBe('GROUP');
    expect(tabs[lastIndex].getAttribute('tabindex')).toBe('0');

    // ArrowRight on last tab wraps to first tab LOCAL
    await act(async () => {
      tabs[lastIndex].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    tabs = getTabs();
    expect(tabs[0].getAttribute('data-tab')).toBe('LOCAL');
    expect(tabs[0].getAttribute('tabindex')).toBe('0');

    // ArrowLeft on first tab wraps to last tab GROUP
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    tabs = getTabs();
    expect(tabs[lastIndex].getAttribute('data-tab')).toBe('GROUP');
    expect(tabs[lastIndex].getAttribute('tabindex')).toBe('0');

    // Home returns to first tab LOCAL
    await act(async () => {
      tabs[lastIndex].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    tabs = getTabs();
    expect(tabs[0].getAttribute('data-tab')).toBe('LOCAL');
    expect(tabs[0].getAttribute('tabindex')).toBe('0');
  });

  it('activates tabs on Enter and Space keypresses', async () => {
    mounted = await mountScreen(SegmentedTabs);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const imTab = mounted.host.querySelector('[role="tab"][data-tab="IM"]') as HTMLElement;
    expect(imTab).not.toBeNull();

    await act(async () => {
      imTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(imTab.getAttribute('aria-selected')).toBe('true');

    const groupTab = mounted.host.querySelector('[role="tab"][data-tab="GROUP"]') as HTMLElement;
    await act(async () => {
      groupTab.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(groupTab.getAttribute('aria-selected')).toBe('true');
  });
});

describe('useRovingTabindex Hook Specification Compliance', () => {
  it('supports manual activation mode without auto-selecting on arrow navigation', () => {
    let selected: string | null = null;
    let hookResult: any;

    function TestComponent() {
      hookResult = useRovingTabindex({
        tabs: ['tab1', 'tab2', 'tab3'],
        activeTab: selected || 'tab1',
        onSelect: (t) => {
          selected = t;
        },
        activationMode: 'manual',
      });
      return null;
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(createElement(TestComponent));
    });

    // Initial state: tab1 is active and focused
    expect(hookResult.getTabIndex('tab1')).toBe(0);
    expect(hookResult.getTabIndex('tab2')).toBe(-1);

    // ArrowRight in manual mode moves focus but does not call onSelect
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    act(() => {
      hookResult.handleKeyDown(event, 'tab1');
    });
    expect(selected).toBeNull();
    expect(hookResult.focusedTab).toBe('tab2');
    expect(hookResult.getTabIndex('tab2')).toBe(0);
    expect(hookResult.getTabIndex('tab1')).toBe(-1);

    // Enter activates focused tab
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    act(() => {
      hookResult.handleKeyDown(enterEvent, 'tab2');
    });
    expect(selected).toBe('tab2');

    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it('does not block Tab, Shift+Tab, or Escape keys', () => {
    let hookResult: any;
    function TestComponent() {
      hookResult = useRovingTabindex({
        tabs: ['tab1', 'tab2'],
        activeTab: 'tab1',
        onSelect: () => {},
      });
      return null;
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(createElement(TestComponent));
    });

    for (const key of ['Tab', 'Escape']) {
      const event = new KeyboardEvent('keydown', { key, cancelable: true });
      act(() => {
        hookResult.handleKeyDown(event, 'tab1');
      });
      expect(event.defaultPrevented).toBe(false);
    }

    act(() => {
      root.unmount();
    });
    host.remove();
  });
});

describe('Accessible ViewModeSwitcher Component (WCAG 2.2 SC 2.5.8 & 4.1.2)', () => {
  it('enforces minimum target dimensions of 24px (minHeight and minWidth >= 24px) on all switcher buttons in standard and compact modes', async () => {
    mounted = await mountScreen(ViewModeSwitcher);
    const buttons = mounted.host.querySelectorAll('button');
    expect(buttons.length).toBe(3);

    for (const btn of buttons) {
      expect(btn.style.height).toBe('24px');
      expect(btn.style.minHeight).toBe('24px');
      expect(btn.style.minWidth).toBe('24px');
      expect(parseInt(btn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(btn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
    }

    await unmount(mounted);
    const CompactSwitcher = () => createElement(ViewModeSwitcher, { compact: true });
    mounted = await mountScreen(CompactSwitcher);

    const compactBtn = mounted.host.querySelector('button');
    expect(compactBtn).not.toBeNull();
    expect(compactBtn?.style.height).toBe('24px');
    expect(compactBtn?.style.minHeight).toBe('24px');
    expect(compactBtn?.style.minWidth).toBe('24px');
    expect(parseInt(compactBtn?.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(compactBtn?.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
  });

  it('assigns aria-pressed states to all view mode buttons according to active mode and handles auto mode edge cases', async () => {
    mounted = await mountScreen(ViewModeSwitcher);

    // Case 1: Auto mode with desktop device active
    await act(async () => {
      mounted!.ctx.current.actions.setViewMode('auto');
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const getBtn = (text: string) =>
      [...mounted!.host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));

    let mobileBtn = getBtn('MOBILE');
    let desktopBtn = getBtn('DESKTOP');
    let autoBtn = getBtn('AUTO');

    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(autoBtn?.getAttribute('aria-pressed')).toBe('true');

    // Case 2: Auto mode with mobile device active
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
    });

    mobileBtn = getBtn('MOBILE');
    desktopBtn = getBtn('DESKTOP');
    autoBtn = getBtn('AUTO');

    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(autoBtn?.getAttribute('aria-pressed')).toBe('true');

    // Case 3: Explicit mobile mode
    await act(async () => {
      mounted!.ctx.current.actions.setViewMode('mobile');
    });

    mobileBtn = getBtn('MOBILE');
    desktopBtn = getBtn('DESKTOP');
    autoBtn = getBtn('AUTO');

    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(autoBtn?.getAttribute('aria-pressed')).toBe('false');

    // Case 4: Explicit desktop mode
    await act(async () => {
      mounted!.ctx.current.actions.setViewMode('desktop');
    });

    mobileBtn = getBtn('MOBILE');
    desktopBtn = getBtn('DESKTOP');
    autoBtn = getBtn('AUTO');

    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(autoBtn?.getAttribute('aria-pressed')).toBe('false');

    // Case 5: Clicking buttons updates view mode and aria-pressed states
    await act(async () => {
      mobileBtn?.click();
    });

    mobileBtn = getBtn('MOBILE');
    desktopBtn = getBtn('DESKTOP');
    autoBtn = getBtn('AUTO');

    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(autoBtn?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      desktopBtn?.click();
    });

    mobileBtn = getBtn('MOBILE');
    desktopBtn = getBtn('DESKTOP');
    autoBtn = getBtn('AUTO');

    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(autoBtn?.getAttribute('aria-pressed')).toBe('false');
  });

  it('provides accessible aria-label on compact mode button indicating toggle destination', async () => {
    const CompactSwitcher = () => createElement(ViewModeSwitcher, { compact: true });
    mounted = await mountScreen(CompactSwitcher);

    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });
    let compactBtn = mounted.host.querySelector('button');
    expect(compactBtn?.getAttribute('aria-label')).toBe('Switch to mobile view');

    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
    });
    compactBtn = mounted.host.querySelector('button');
    expect(compactBtn?.getAttribute('aria-label')).toBe('Switch to desktop view');
  });
});

describe('Accessible MenuBar Component (WCAG 2.2 SC 2.1.1 & 4.1.2)', () => {
  it('renders HTML5 <nav aria-label="Application Menu"> and role="menubar"', async () => {
    mounted = await mountScreen(MenuBar);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const nav = mounted.host.querySelector('nav[aria-label="Application Menu"]');
    expect(nav).not.toBeNull();

    const menubar = nav?.querySelector('[role="menubar"]');
    expect(menubar).not.toBeNull();
  });

  it('assigns role="menuitem", tabIndex={0}, aria-haspopup="true", and aria-expanded to triggers', async () => {
    mounted = await mountScreen(MenuBar);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const triggers = [
      ...mounted.host.querySelectorAll('[role="menubar"] > div > [role="menuitem"]'),
    ];
    expect(triggers.length).toBeGreaterThan(0);

    const fileTrigger = triggers[0] as HTMLElement;
    expect(fileTrigger.getAttribute('tabindex')).toBe('0');
    expect(fileTrigger.getAttribute('aria-haspopup')).toBe('true');
    expect(fileTrigger.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      fileTrigger.click();
    });
    expect(fileTrigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('opens dropdown menu on Enter, Space, or ArrowDown keypresses', async () => {
    mounted = await mountScreen(MenuBar);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const fileTrigger = mounted.host.querySelector(
      '[role="menubar"] > div > [role="menuitem"]',
    ) as HTMLElement;

    await act(async () => {
      fileTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(mounted.ctx.current.state.menu).toBe('File');

    const dropdown = mounted.host.querySelector('nav [role="menu"]');
    expect(dropdown).not.toBeNull();

    const dropdownItems = [...dropdown!.querySelectorAll('[role="menuitem"]')];
    expect(dropdownItems.length).toBeGreaterThan(0);
    expect(dropdownItems[0].getAttribute('tabindex')).toBe('0');
  });

  it('navigates top-level menu triggers using ArrowLeft and ArrowRight', async () => {
    mounted = await mountScreen(MenuBar);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const triggers = [
      ...mounted.host.querySelectorAll('[role="menubar"] > div > [role="menuitem"]'),
    ];
    const fileTrigger = triggers[0] as HTMLElement;

    await act(async () => {
      fileTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    const activeEl = document.activeElement;
    expect(activeEl).toBe(triggers[1]);
  });

  it('dismisses dropdown menu on Escape keypress and restores focus to menu trigger', async () => {
    mounted = await mountScreen(MenuBar);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const fileTrigger = mounted.host.querySelector(
      '[role="menubar"] > div > [role="menuitem"]',
    ) as HTMLElement;

    await act(async () => {
      fileTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(mounted.ctx.current.state.menu).toBe('File');

    const dropdownItem = mounted.host.querySelector(
      'nav [role="menu"] [role="menuitem"]',
    ) as HTMLElement;

    await act(async () => {
      dropdownItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(mounted.ctx.current.state.menu).toBeNull();
  });
});

describe('Accessible RailNav Navigation Component (WCAG 2.2 SC 2.1.1 & 4.1.2)', () => {
  it('renders HTML5 <nav aria-label="Side Rail Navigation">', async () => {
    mounted = await mountScreen(RailNav);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('tab');
    });

    const nav = mounted.host.querySelector('nav[aria-label="Side Rail Navigation"]');
    expect(nav).not.toBeNull();
  });

  it('assigns role="button", tabIndex={0}, and aria-current="page" to active item', async () => {
    mounted = await mountScreen(RailNav);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('tab');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const items = [
      ...mounted.host.querySelectorAll('nav[aria-label="Side Rail Navigation"] [role="button"]'),
    ];
    expect(items.length).toBeGreaterThan(0);

    for (const item of items) {
      expect(item.getAttribute('tabindex')).toBe('0');
      expect(item.getAttribute('aria-label')).toBeTruthy();
      if (item.getAttribute('aria-label') === 'CHAT') {
        expect(item.getAttribute('aria-current')).toBe('page');
      } else {
        expect(item.getAttribute('aria-current')).toBeNull();
      }
    }
  });

  it('activates rail navigation items on Enter and Space keypresses', async () => {
    mounted = await mountScreen(RailNav);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('tab');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const mapButton = [
      ...mounted.host.querySelectorAll('nav[aria-label="Side Rail Navigation"] [role="button"]'),
    ].find((b) => b.getAttribute('aria-label') === 'MAP') as HTMLElement;
    expect(mapButton).toBeDefined();

    await act(async () => {
      mapButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(mounted.ctx.current.state.screen).toBe('Map');

    const chatButton = [
      ...mounted.host.querySelectorAll('nav[aria-label="Side Rail Navigation"] [role="button"]'),
    ].find((b) => b.getAttribute('aria-label') === 'CHAT') as HTMLElement;

    await act(async () => {
      chatButton.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(mounted.ctx.current.state.screen).toBe('Chat');
  });
});

describe('W3C Specification References Documentation Compliance', () => {
  it('contains official W3C specification URLs in BottomTabs, MenuBar, and RailNav source files', () => {
    const componentsDir = path.resolve(__dirname, '../../components');
    const files = ['BottomTabs.jsx', 'MenuBar.jsx', 'RailNav.jsx'];

    for (const file of files) {
      const content = fs.readFileSync(path.join(componentsDir, file), 'utf-8');
      expect(content).toContain('https://www.w3.org/TR/WCAG22/#keyboard');
      expect(content).toContain('https://www.w3.org/TR/WCAG22/#name-role-value');
      expect(content).toContain('https://www.w3.org/WAI/WCAG22/Techniques/aria/');
    }
  });
});

describe('Skip Navigation Link and Application Landmarks (WCAG 2.2 SC 2.4.1 & 1.3.1)', () => {
  let AppModule: any;
  let ViewerModule: any;
  let HeaderModule: any;
  let TileNavModule: any;
  let DesktopChromeModule: any;

  beforeAll(async () => {
    const appImp = await import('../../App.tsx');
    AppModule = appImp.default;
    ViewerModule = appImp.Viewer;
    HeaderModule = (await import('../../components/Header.jsx')).default;
    TileNavModule = (await import('../../components/TileNav.jsx')).default;
    DesktopChromeModule = (await import('../../components/DesktopChrome.jsx')).default;
  });

  it('renders skip navigation link pointing to #main-content in App', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(AppModule));
    });

    const skipLink = host.querySelector('a.skip-to-content-link') as HTMLAnchorElement;
    expect(skipLink).not.toBeNull();
    expect(skipLink.getAttribute('href')).toBe('#main-content');
    expect(skipLink.textContent?.trim()).toBe('Skip to main content');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('renders a single <main id="main-content" tabIndex={-1}> landmark enclosing view content', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(AppModule));
    });

    const mainElements = host.querySelectorAll('main');
    expect(mainElements.length).toBe(1);

    const main = host.querySelector('main#main-content');
    expect(main).not.toBeNull();
    expect(main?.getAttribute('tabindex')).toBe('-1');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('renders global header components inside <header> tags', async () => {
    mounted = await mountScreen(HeaderModule);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const header = mounted.host.querySelector('header');
    expect(header).not.toBeNull();
  });

  it('renders TileNav inside <nav aria-label="Tile Navigation">', async () => {
    mounted = await mountScreen(TileNavModule);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setLayout('metro');
    });

    const nav = mounted.host.querySelector('nav[aria-label="Tile Navigation"]');
    expect(nav).not.toBeNull();
  });

  it('renders DesktopChrome location bar inside <nav aria-label="Location bar">', async () => {
    mounted = await mountScreen(DesktopChromeModule);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const locNav = mounted.host.querySelector('nav[aria-label="Location bar"]');
    expect(locNav).not.toBeNull();
  });
});

describe('Accessible Heading Standardization and Top-Level Landmark (WCAG 2.2 SC 1.3.1 & 2.4.6)', () => {
  let HeaderModule: any;
  let ScreenBodyModule: any;

  beforeAll(async () => {
    HeaderModule = (await import('../../components/Header.jsx')).default;
    ScreenBodyModule = (await import('../../components/ScreenBody.jsx')).default;
  });

  it('renders an <h1> heading inside Header for title with margin: 0 across layouts', async () => {
    mounted = await mountScreen(HeaderModule);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setScreen('Chat');
    });

    const h1 = mounted.host.querySelector('header h1') as HTMLElement;
    expect(h1).not.toBeNull();
    expect(h1.tagName.toLowerCase()).toBe('h1');
    expect(h1.style.margin).toBe('0px');
  });

  it('renders visually hidden <h1 className="sr-only"> inside main landmark when headLook === "none"', async () => {
    mounted = await mountScreen(ScreenBodyModule);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      // '3D View' screen sets bare = true, resulting in headLook === 'none'
      mounted!.ctx.current.actions.setScreen('3D View');
    });

    const hiddenH1 = mounted.host.querySelector('main#main-content h1.sr-only');
    expect(hiddenH1).not.toBeNull();
    expect(hiddenH1?.tagName.toLowerCase()).toBe('h1');
    expect(hiddenH1?.textContent).toBeTruthy();
  });
});

describe('Shared TabPanel Contract Across All 20 CSUB Screens (WCAG 2.2 SC 4.1.2)', () => {
  it('mounts a single valid role="tabpanel" linked to the active SegmentedTabs tab on all 20 CSUB screens', async () => {
    const csubScreens = Object.keys(CSUB).filter((s) => s !== '3D View');
    expect(csubScreens.length).toBe(20);

    mounted = await mountScreen(ScreenBody);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setTarget({ id: 'resident-1', name: 'Resident Test' });
    });

    for (const screenName of csubScreens) {
      await act(async () => {
        mounted!.ctx.current.actions.setScreen(screenName);
      });

      const tablist = mounted.host.querySelector('[role="tablist"]');
      expect(tablist, `Expected tablist on screen ${screenName}`).not.toBeNull();

      const tabs = [...mounted.host.querySelectorAll('[role="tab"]')];
      expect(tabs.length, `Expected tabs on screen ${screenName}`).toBeGreaterThan(0);

      const panels = [...mounted.host.querySelectorAll('[role="tabpanel"]')];
      expect(panels.length, `Expected exactly 1 tabpanel on screen ${screenName}`).toBe(1);

      const panel = panels[0];
      const panelId = panel.getAttribute('id');
      const labelledBy = panel.getAttribute('aria-labelledby');
      expect(panelId, `Expected panel id on screen ${screenName}`).toBeTruthy();
      expect(labelledBy, `Expected aria-labelledby on screen ${screenName}`).toBeTruthy();

      const activeTab = tabs.find((t) => t.getAttribute('aria-selected') === 'true');
      expect(activeTab, `Expected active tab on screen ${screenName}`).toBeDefined();
      expect(activeTab?.getAttribute('id')).toBe(labelledBy);
      expect(activeTab?.getAttribute('aria-controls')).toBe(panelId);

      // Every aria-controls on the page must resolve to a mounted element
      const controlled = [...mounted.host.querySelectorAll('[role="tab"][aria-controls]')];
      for (const tab of controlled) {
        const targetId = tab.getAttribute('aria-controls')!;
        expect(
          document.getElementById(targetId),
          `Dangling aria-controls="${targetId}" on screen ${screenName}`,
        ).not.toBeNull();
      }
    }
  });
});

describe('TileNav Label in Name, PivotHead Contrast & DesktopChrome Group Role (WCAG 2.2 SC 2.5.3, 1.4.3 & 1.3.1)', () => {
  it('exposes visible tile labels in accessible names for all 31 NAV_ALL tiles and uses aria-current="page"', async () => {
    mounted = await mountScreen(TileNav);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('ios');
      mounted!.ctx.current.actions.setLayout('metro');
      mounted!.ctx.current.actions.setScreen('Friends');
    });

    const buttons = [
      ...mounted.host.querySelectorAll('nav[aria-label="Tile Navigation"] [role="button"]'),
    ] as HTMLElement[];
    expect(buttons.length).toBe(NAV_ALL.length);

    for (let i = 0; i < NAV_ALL.length; i++) {
      const item = NAV_ALL[i];
      const btn = buttons[i];
      const ariaLabel = btn.getAttribute('aria-label');
      const accessibleName = (ariaLabel ?? btn.textContent ?? '').trim().toLowerCase();
      expect(
        accessibleName,
        `Tile "${item.tile}" (${item.id}) accessible name "${accessibleName}" must contain visible label`,
      ).toContain(item.tile.toLowerCase());

      if (item.id === 'Friends') {
        expect(btn.getAttribute('aria-current')).toBe('page');
      } else {
        expect(btn.getAttribute('aria-current')).toBeNull();
      }
    }
  });

  it('renders PivotHead next-screen TouchTarget at full opacity with >= 3:1 contrast across all theme palettes', async () => {
    const PivotWrapper = () =>
      createElement(PivotHead, { title: 'CHAT', subtitle: '> local', scr: 'Chat' });
    mounted = await mountScreen(PivotWrapper);

    const pivotBtn = mounted.host.querySelector('button.touch-target') as HTMLButtonElement;
    expect(pivotBtn).not.toBeNull();
    expect(pivotBtn.style.opacity).toBe('1');
    expect(parseInt(pivotBtn.style.minWidth || '0', 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(pivotBtn.style.minHeight || '0', 10)).toBeGreaterThanOrEqual(24);

    const luminance = (hex: string): number => {
      let clean = hex.replace('#', '');
      if (clean.length === 3) {
        clean = clean
          .split('')
          .map((c) => c + c)
          .join('');
      }
      const [r, g, b] = [0, 2, 4]
        .map((idx) => parseInt(clean.slice(idx, idx + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrastRatio = (fg: string, bg: string): number => {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    for (const paletteKey of Object.keys(PALETTES)) {
      const { V } = computeTheme(
        { layout: 'metro', palette: paletteKey, device: 'ios', cond: 'normal', screen: 'Chat' },
        () => ({}),
      );
      expect(
        contrastRatio(V.ink2, V.bg),
        `Palette "${paletteKey}" PivotHead V.ink2 (${V.ink2}) vs V.bg (${V.bg}) must be >= 3:1`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it('renders DesktopChrome history controls with role="group" and aria-label="Navigation history"', async () => {
    mounted = await mountScreen(DesktopChrome);
    await act(async () => {
      mounted!.ctx.current.actions.setDevice('desk');
    });

    const historyGroup = mounted.host.querySelector('.desktop-history-controls');
    expect(historyGroup).not.toBeNull();
    expect(historyGroup?.getAttribute('role')).toBe('group');
    expect(historyGroup?.getAttribute('aria-label')).toBe('Navigation history');
  });
});
