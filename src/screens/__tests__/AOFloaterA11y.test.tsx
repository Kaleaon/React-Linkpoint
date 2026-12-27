// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppProvider } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import AOFloater from '../AOFloater.jsx';
import { app } from '../../linkpoint/app';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { host: HTMLElement; root: Root } | null = null;

const STAND_UUID_1 = '15468e00-3400-bb66-cecc-646d7c14458e';
const STAND_UUID_2 = 'f5fc7433-043d-e819-8298-f519a119b688';

async function mountAOFloater() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        AppProvider as React.ComponentType<{ children?: React.ReactNode }>,
        null,
        createElement(
          ThemeProvider as React.ComponentType<{ children?: React.ReactNode }>,
          null,
          createElement(AOFloater),
        ),
      ),
    );
  });
  mounted = { host, root };
  return host;
}

const click = async (el: Element | null) => {
  await act(async () => {
    if (el) (el as HTMLElement).click();
  });
};

function assertMinTouchTarget(el: HTMLElement | null, description: string) {
  expect(el, `${description} should be rendered`).not.toBeNull();
  expect(el!.classList.contains('touch-target'), `${description} should use TouchTarget`).toBe(
    true,
  );
  expect(el!.style.minWidth, `${description} minWidth`).toBe('24px');
  expect(el!.style.minHeight, `${description} minHeight`).toBe('24px');
  if (el!.style.height) {
    const parsedHeight = parseFloat(el!.style.height);
    if (!Number.isNaN(parsedHeight)) {
      expect(parsedHeight, `${description} inline height must be >= 24px`).toBeGreaterThanOrEqual(
        24,
      );
    }
  }
}

describe('AOFloater accessibility (WCAG 2.2 SC 2.5.3, 1.4.1, 1.3.1, 2.5.8, 3.3.2)', () => {
  beforeEach(() => {
    localStorage.clear();
    app.ao.setEnabled(false);
    for (const p of [...app.ao.profiles]) {
      app.ao.deleteProfile(p.id);
    }
    for (const err of app.ao.getErrors()) {
      app.ao.clearAnimationError(err.assetId);
    }
    app.inventory.items.clear();
  });

  afterEach(async () => {
    if (mounted) {
      await act(async () => {
        mounted!.root.unmount();
      });
      mounted.host.remove();
      mounted = null;
    }
  });

  it('aligns accessible names with visible labels on the master switch and stand interval input (SC 2.5.3)', async () => {
    const host = await mountAOFloater();

    // Master switch: aria-label must start with visible text ("AO OFF" / "AO ON")
    const masterSwitch = host.querySelector('button[role="switch"]') as HTMLButtonElement | null;
    expect(masterSwitch).not.toBeNull();
    expect(masterSwitch!.textContent?.trim()).toBe('AO OFF');
    expect(masterSwitch!.getAttribute('aria-label')).toMatch(/^AO OFF\b/);

    await click(masterSwitch);
    expect(masterSwitch!.textContent?.trim()).toBe('AO ON');
    expect(masterSwitch!.getAttribute('aria-label')).toMatch(/^AO ON\b/);

    // Stand interval input: no conflicting aria-label; <label htmlFor="ao-stand-interval"> supplies the name
    const standIntervalInput = host.querySelector('#ao-stand-interval') as HTMLInputElement | null;
    const standIntervalLabel = host.querySelector(
      'label[for="ao-stand-interval"]',
    ) as HTMLLabelElement | null;
    expect(standIntervalInput).not.toBeNull();
    expect(standIntervalLabel).not.toBeNull();
    expect(standIntervalLabel!.textContent?.trim()).toBe('Stand Time (s):');
    expect(standIntervalInput!.hasAttribute('aria-label')).toBe(false);
  });

  it('uses non-color shape differentiation and screen-reader text for active locomotion while keeping aria-selected independent (SC 1.4.1, SC 1.3.1)', async () => {
    const host = await mountAOFloater();

    const standOption = host.querySelector(
      'button[role="option"][data-state-key="stand"]',
    ) as HTMLButtonElement | null;
    const walkOption = host.querySelector(
      'button[role="option"][data-state-key="walk"]',
    ) as HTMLButtonElement | null;
    expect(standOption).not.toBeNull();
    expect(walkOption).not.toBeNull();

    // Initially stand is both selected and current locomotion
    expect(standOption!.getAttribute('aria-selected')).toBe('true');
    expect(walkOption!.getAttribute('aria-selected')).toBe('false');

    // Active locomotion indicator is an SVG play icon + sr-only status text
    const activeIcon = standOption!.querySelector(
      'svg[data-locomotion-indicator="active"][aria-hidden="true"]',
    );
    expect(activeIcon).not.toBeNull();
    expect(standOption!.querySelector('.sr-only')?.textContent?.trim()).toBe('(Active locomotion)');

    // Inactive locomotion indicator is a hollow ring with transparent background and solid border
    const inactiveRing = walkOption!.querySelector(
      'span[data-locomotion-indicator="inactive"][aria-hidden="true"]',
    ) as HTMLElement | null;
    expect(inactiveRing).not.toBeNull();
    expect(inactiveRing!.style.background).toBe('transparent');
    expect(inactiveRing!.style.border).toContain('solid');
    expect(inactiveRing!.style.borderRadius).toBe('50%');
    expect(walkOption!.querySelector('.sr-only')).toBeNull();

    // Selecting "walk" in the editor changes aria-selected without changing active locomotion indicator
    await click(walkOption);
    expect(walkOption!.getAttribute('aria-selected')).toBe('true');
    expect(standOption!.getAttribute('aria-selected')).toBe('false');
    expect(standOption!.querySelector('.sr-only')?.textContent?.trim()).toBe('(Active locomotion)');
    expect(walkOption!.querySelector('.sr-only')).toBeNull();
  });

  it('enforces 24x24px minimum TouchTarget dimensions on all ten action buttons (SC 2.5.8)', async () => {
    const profile = app.ao.createProfile('Target Size Test');
    app.ao.addAnimationToState(profile.id, 'stand', {
      assetId: STAND_UUID_1,
      name: 'Stand One',
    });
    app.ao.addAnimationToState(profile.id, 'stand', {
      assetId: STAND_UUID_2,
      name: 'Stand Two',
    });

    const host = await mountAOFloater();

    // Trigger a validation message so the dismiss button renders
    const assignBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Assign UUID'),
    );
    await click(assignBtn || null);

    // 1. Dismiss message button
    const dismissBtn = host.querySelector(
      'button[aria-label="Dismiss message"]',
    ) as HTMLElement | null;
    assertMinTouchTarget(dismissBtn, 'Dismiss message button');

    // 2 & 3. Core and All filter buttons
    const coreBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Core',
    ) as HTMLElement | null;
    const allBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith('All ('),
    ) as HTMLElement | null;
    assertMinTouchTarget(coreBtn, 'Core filter button');
    assertMinTouchTarget(allBtn, 'All filter button');

    // 4 & 5. Previous Stand and Next Stand buttons
    const prevStandBtn = host.querySelector(
      'button[aria-label="Previous Stand"]',
    ) as HTMLElement | null;
    const nextStandBtn = host.querySelector(
      'button[aria-label="Next Stand"]',
    ) as HTMLElement | null;
    assertMinTouchTarget(prevStandBtn, 'Previous Stand button');
    assertMinTouchTarget(nextStandBtn, 'Next Stand button');

    // 6, 7 & 8. Move up, Move down, Remove buttons
    const moveUpBtn = host.querySelector(
      'button[aria-label="Move Stand One up"]',
    ) as HTMLElement | null;
    const moveDownBtn = host.querySelector(
      'button[aria-label="Move Stand One down"]',
    ) as HTMLElement | null;
    const removeBtn = host.querySelector(
      'button[aria-label="Remove Stand One"]',
    ) as HTMLElement | null;
    assertMinTouchTarget(moveUpBtn, 'Move up button');
    assertMinTouchTarget(moveDownBtn, 'Move down button');
    assertMinTouchTarget(removeBtn, 'Remove button');

    // 9 & 10. Cycle Previous Stand and Cycle Next Stand buttons
    const cyclePrevBtn = host.querySelector(
      'button[aria-label="Cycle Previous Stand"]',
    ) as HTMLElement | null;
    const cycleNextBtn = host.querySelector(
      'button[aria-label="Cycle Next Stand"]',
    ) as HTMLElement | null;
    assertMinTouchTarget(cyclePrevBtn, 'Cycle Previous Stand button');
    assertMinTouchTarget(cycleNextBtn, 'Cycle Next Stand button');
  });

  it('associates persistent visible <label htmlFor> elements with all seven text inputs and textareas without redundant aria-label (SC 3.3.2)', async () => {
    app.ao.createProfile('Label Test Set');
    const host = await mountAOFloater();

    const checkVisibleLabel = (id: string, expectedLabel: string) => {
      const control = host.querySelector(`#${id}`) as HTMLInputElement | HTMLTextAreaElement | null;
      const label = host.querySelector(`label[for="${id}"]`) as HTMLLabelElement | null;
      expect(control, `control #${id} should exist`).not.toBeNull();
      expect(label, `label[for="${id}"] should exist`).not.toBeNull();
      expect(label!.textContent?.trim()).toBe(expectedLabel);
      expect(label!.classList.contains('sr-only')).toBe(false);
      expect(control!.hasAttribute('aria-label')).toBe(false);
    };

    // Always-visible inputs: inventory filter, manual UUID, manual label
    checkVisibleLabel('ao-inv-filter', 'Filter');
    checkVisibleLabel('ao-manual-uuid', 'Asset UUID');
    checkVisibleLabel('ao-manual-label', 'Label');

    // New profile drawer
    const newBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'New',
    );
    await click(newBtn || null);
    checkVisibleLabel('ao-new-set-name', 'Set Name');

    // Rename profile drawer
    const renameBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Rename',
    );
    await click(renameBtn || null);
    checkVisibleLabel('ao-rename-set-name', 'New Name');

    // Import notecard drawer
    const notecardBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Notecard',
    );
    await click(notecardBtn || null);
    checkVisibleLabel('ao-import-set-name', 'Set Name');
    checkVisibleLabel('ao-notecard-text', 'Notecard Configuration');
  });
});
