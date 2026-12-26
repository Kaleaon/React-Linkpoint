import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import { AppProvider } from '../../context/AppContext.jsx';
import { app } from '../../linkpoint/app';
import { SCRIPT_PERMISSION_BITS } from '../../data/slTypes';
import ScriptFloater from '../ScriptFloater.jsx';
import ScriptDebugFloater from '../ScriptDebugFloater.jsx';
import InteractionDialog from '../InteractionDialog.jsx';
import ScriptControlPill from '../ScriptControlPill.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let mounted = null;

async function mountWithProviders(ui) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { host, root };

  await act(async () => {
    root.render(
      <AppProvider>
        <ThemeProvider>{ui}</ThemeProvider>
      </AppProvider>,
    );
  });
  return host;
}

async function unmount() {
  if (!mounted) return;
  const { host, root } = mounted;
  mounted = null;
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

describe('ScriptFloater UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await unmount();
  });

  it('loads script source, switches compiler target to SLua (Luau), and shows inline compile errors', async () => {
    const onSave = vi.fn().mockResolvedValue({
      compiled: false,
      errors: ['(2, 1) : ERROR : Syntax error'],
    });
    const host = await mountWithProviders(
      <ScriptFloater
        item={{
          id: 'script-1',
          assetId: 'asset-1',
          name: 'Greeter.lsl',
          source: 'default\n{\n  state_entry() {}\n}',
          permissions: { ownerMask: 0x00004000 | 0x00008000 },
        }}
        onSave={onSave}
      />,
    );

    const editor = host.querySelector('textarea[aria-label="Script source editor"]');
    expect(editor).toBeTruthy();
    expect(editor.value).toContain('state_entry');

    const targetSelect = host.querySelector('select[aria-label="Compiler target"]');
    expect(targetSelect).toBeTruthy();
    await act(async () => {
      targetSelect.value = 'luau';
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(targetSelect.value).toBe('luau');

    const saveBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      /Save & Compile/i.test(b.textContent || ''),
    );
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn.click();
    });

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'script-1', target: 'luau' }),
    );
    expect(host.textContent).toContain('Line 2:1');
    expect(host.textContent).toContain('Syntax error');
  });

  it('blocks viewing source for no-modify scripts per TPV compliance', async () => {
    const host = await mountWithProviders(
      <ScriptFloater
        item={{
          id: 'script-locked',
          name: 'Locked.lsl',
          source: 'secret()',
          permissions: { ownerMask: 0x00008000 }, // COPY only, no MODIFY
        }}
      />,
    );

    expect(host.textContent).toContain('No-Modify Script Protected');
    expect(host.querySelector('textarea[aria-label="Script source editor"]')).toBeNull();
  });
});

describe('ScriptDebugFloater UI', () => {
  afterEach(async () => {
    await unmount();
    app.scriptDebug.clear();
  });

  it('renders DEBUG_CHANNEL entries grouped by object and clears them', async () => {
    app.scriptDebug.record({
      objectId: 'obj-a',
      objectName: 'Greeter Prim',
      message: 'Script run-time error',
      channel: 2147483647,
      timestamp: Date.now(),
    });

    const host = await mountWithProviders(<ScriptDebugFloater />);
    expect(host.textContent).toContain('Script run-time error');
    expect(host.textContent).toContain('Greeter Prim (1)');

    const clearBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      /Clear All/i.test(b.textContent || ''),
    );
    await act(async () => {
      clearBtn.click();
    });
    expect(host.textContent).toContain('No DEBUG_CHANNEL messages received');
  });
});

describe('InteractionDialog & ScriptControlPill UI', () => {
  beforeEach(() => {
    app.interactions.init();
  });

  afterEach(async () => {
    await unmount();
    app.interactions.clear();
    vi.restoreAllMocks();
  });

  it('renders 3-column bottom-up ScriptDialog buttons', async () => {
    app.protocol.emit('script_dialog', {
      id: 'dlg-test-1',
      objectId: 'obj-dlg',
      objectName: 'Menu Box',
      ownerId: 'owner-1',
      message: 'Choose an option',
      buttons: ['B1', 'B2', 'B3', 'T1', 'T2', 'T3'],
      chatChannel: -99,
    });

    const host = await mountWithProviders(<InteractionDialog />);
    const buttons = Array.from(host.querySelectorAll('button'));
    const labels = buttons.map((b) => b.textContent);
    expect(labels.slice(0, 6)).toEqual(['T1', 'T2', 'T3', 'B1', 'B2', 'B3']);
  });

  it('shows high-severity scam warning banner for PERMISSION_DEBIT ScriptQuestion', async () => {
    app.protocol.emit('script_question', {
      id: 'sq-test-1',
      taskId: 'obj-debit',
      itemId: 'item-debit',
      objectName: 'Tip Jar',
      objectOwner: 'Vendor Owner',
      questions: SCRIPT_PERMISSION_BITS.PERMISSION_DEBIT,
    });

    const host = await mountWithProviders(<InteractionDialog />);
    expect(host.querySelector('[data-testid="permission-debit-warning"]')).toBeTruthy();
    expect(host.textContent).toContain('SCAM WARNING — PERMISSION_DEBIT');
    expect(host.textContent).toContain('GRANT L$ DEBIT');
  });

  it('blocks non-HTTPS LoadURL links', async () => {
    app.protocol.emit('load_url', {
      id: 'url-test-1',
      objectId: 'obj-url',
      objectName: 'Web Kiosk',
      ownerId: 'owner-1',
      message: 'Visit site',
      url: 'http://insecure.example.com',
    });

    const host = await mountWithProviders(<InteractionDialog />);
    const openBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      /OPEN HTTPS LINK/i.test(b.textContent || ''),
    );
    expect(openBtn).toBeTruthy();
    expect(openBtn.disabled).toBe(true);
    expect(host.textContent).toContain('Only HTTPS links may be opened');
  });

  it('renders ScriptControlPill when controls are captured and releases on click', async () => {
    const releaseSpy = vi
      .spyOn(app.interactions, 'forceReleaseControls')
      .mockResolvedValue({ released: true });

    app.protocol.emit('script_control_change', {
      controls: 1,
      taking: true,
      passToAgent: false,
    });

    const host = await mountWithProviders(<ScriptControlPill />);
    const btn = Array.from(host.querySelectorAll('button')).find((b) =>
      /RELEASE CONTROLS/i.test(b.textContent || ''),
    );
    expect(btn).toBeTruthy();
    await act(async () => {
      btn.click();
    });
    expect(releaseSpy).toHaveBeenCalledTimes(1);
  });
});
