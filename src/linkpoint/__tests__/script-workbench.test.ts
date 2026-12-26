import { describe, expect, it, vi } from 'vitest';
import {
  SCRIPT_PERMISSIONS,
  SCRIPT_PERMISSION_BITS,
  SCRIPT_PERMISSION_DEFINITIONS,
  decodeScriptPermissionMask,
  includesDebitPermission,
} from '../../data/slTypes';
import {
  MAX_SCRIPT_BYTES,
  buildScriptSyntaxTable,
  evaluateScriptPermissions,
  inferScriptTarget,
  isScriptOversized,
  parseScriptCompileErrors,
  tokenizeScriptLine,
} from '../script-syntax';
import { ScriptDebugManager } from '../script-debug';
import { InteractionsManager } from '../interactions';
import { Utils } from '../utils';

import slInteractions from '../../../core/sl-interactions.cjs';

describe('SCRIPT_PERMISSIONS (all 17 PERMISSION_* bitmasks)', () => {
  it('defines all 17 Second Life script permission bitmasks accurately', () => {
    expect(SCRIPT_PERMISSION_DEFINITIONS).toHaveLength(17);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_DEBIT).toBe(0x00002);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_TAKE_CONTROLS).toBe(0x00004);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_REMAP_CONTROLS).toBe(0x00008);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_TRIGGER_ANIMATION).toBe(0x00010);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_ATTACH).toBe(0x00020);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_RELEASE_OWNERSHIP).toBe(0x00040);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_CHANGE_LINKS).toBe(0x00080);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_CHANGE_JOINTS).toBe(0x00100);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_CHANGE_PERMISSIONS).toBe(0x00200);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_TRACK_CAMERA).toBe(0x00400);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_CONTROL_CAMERA).toBe(0x00800);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_TELEPORT).toBe(0x01000);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_SILENT_ESTATE_MANAGEMENT).toBe(0x04000);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_OVERRIDE_ANIMATIONS).toBe(0x08000);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_RETURN_OBJECTS).toBe(0x10000);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_PRIVILEGED_LAND_ACCESS).toBe(0x80000);
    expect(SCRIPT_PERMISSION_BITS.PERMISSION_GAME_CONTROL).toBe(0x100000);
    expect(SCRIPT_PERMISSIONS.debit).toContain('Linden');
  });

  it('decodes bitmasks and flags PERMISSION_DEBIT as high risk', () => {
    const mask =
      SCRIPT_PERMISSION_BITS.PERMISSION_DEBIT | SCRIPT_PERMISSION_BITS.PERMISSION_TAKE_CONTROLS;
    expect(includesDebitPermission(mask)).toBe(true);
    expect(includesDebitPermission(SCRIPT_PERMISSION_BITS.PERMISSION_TRIGGER_ANIMATION)).toBe(
      false,
    );
    const decoded = decodeScriptPermissionMask(mask);
    expect(decoded.map((p) => p.key)).toEqual(['PERMISSION_DEBIT', 'PERMISSION_TAKE_CONTROLS']);
    expect(decoded[0].highRisk).toBe(true);
    expect(Boolean(decoded[1].highRisk)).toBe(false);
  });
});

describe('script-syntax (lazy LSL/SLua tables, region overlay, diagnostics, TPV)', () => {
  it('lazy-loads mined definitions and overlays active region LSLSyntax', async () => {
    const lslTable = await buildScriptSyntaxTable(
      'lsl',
      {
        functions: {
          llRegionCustomFunc: {
            arguments: [{ x: 'integer' }],
            return: 'string',
            tooltip: 'Region-provided extension',
          },
        },
        constants: { CUSTOM_REGION_CONST: { type: 'integer', value: 9 } },
      },
      'Sandbox Island',
    );

    expect(lslTable.regionOverlayApplied).toBe(true);
    expect(lslTable.regionName).toBe('Sandbox Island');
    expect(lslTable.functions.has('llSay')).toBe(true);
    expect(lslTable.functions.has('llRegionCustomFunc')).toBe(true);
    expect(lslTable.constants.has('CUSTOM_REGION_CONST')).toBe(true);

    const sig = lslTable.lookupSignature('llSay');
    expect(sig).toContain('llSay');

    const sluaTable = await buildScriptSyntaxTable('slua');
    expect(sluaTable.keywords.has('local')).toBe(true);
    expect(sluaTable.types.size).toBeGreaterThan(0);
  });

  it('tokenizes LSL and SLua lines and infers targets', async () => {
    const lslTable = await buildScriptSyntaxTable('lsl');
    const lslTokens = tokenizeScriptLine('llSay(0, "hello"); // greet', lslTable);
    expect(lslTokens.some((t) => t.type === 'function' && t.value === 'llSay')).toBe(true);
    expect(lslTokens.some((t) => t.type === 'comment')).toBe(true);

    const sluaTable = await buildScriptSyntaxTable('slua');
    const sluaTokens = tokenizeScriptLine('local x = ll.Say(0, "hi") -- slua', sluaTable);
    expect(sluaTokens.some((t) => t.type === 'keyword' && t.value === 'local')).toBe(true);
    expect(sluaTokens.some((t) => t.type === 'comment')).toBe(true);

    expect(inferScriptTarget('local function run() end')).toBe('luau');
    expect(inferScriptTarget('default { state_entry() {} }')).toBe('mono');
  });

  it('parses simulator compile error formats with exact line numbers and enforces 65536 bytes', () => {
    const parsed = parseScriptCompileErrors([
      '(12, 4) : ERROR : Syntax error',
      'Line 27: Name not defined within scope',
      '(5, 2) : ERROR : Type mismatch',
    ]);
    expect(parsed[0]).toMatchObject({ line: 12, column: 4 });
    expect(parsed[0].message).toContain('Syntax error');
    expect(parsed[1]).toMatchObject({ line: 27 });
    expect(parsed[1].message).toContain('Name not defined within scope');
    expect(parsed[2]).toMatchObject({ line: 5, column: 2 });
    expect(parsed[2].message).toContain('Type mismatch');

    expect(isScriptOversized('a'.repeat(MAX_SCRIPT_BYTES))).toBe(false);
    expect(isScriptOversized('a'.repeat(MAX_SCRIPT_BYTES + 1))).toBe(true);
  });

  it('enforces TPV Copy/Modify rules for script viewing, editing, and export', () => {
    const noMod = evaluateScriptPermissions({ permissions: { ownerMask: 0x00008000 } }); // COPY only
    expect(noMod.canView).toBe(false);
    expect(noMod.canModify).toBe(false);
    expect(noMod.canExport).toBe(false);

    const modNoCopy = evaluateScriptPermissions({ permissions: { ownerMask: 0x00004000 } }); // MODIFY only
    expect(modNoCopy.canView).toBe(true);
    expect(modNoCopy.canModify).toBe(true);
    expect(modNoCopy.canExport).toBe(false);

    const fullPerm = evaluateScriptPermissions(
      {
        permissions: { ownerMask: 0x00008000 | 0x00004000 | 0x00002000 },
        creatorId: 'agent-1',
      },
      'agent-1',
    );
    expect(fullPerm.canView).toBe(true);
    expect(fullPerm.canModify).toBe(true);
    expect(fullPerm.canExport).toBe(true);
  });
});

describe('ScriptDebugManager (DEBUG_CHANNEL)', () => {
  it('captures DEBUG_CHANNEL messages isolated per object and supports clearing', () => {
    const chat = new Utils.EventEmitter();
    const debug = new ScriptDebugManager(chat);

    chat.emit('script_debug', {
      objectId: 'obj-1',
      objectName: 'Vendor Box',
      ownerName: 'Owner One',
      message: 'Stack-Heap Collision',
      channel: 2147483647,
      timestamp: 1000,
    });
    chat.emit('script_debug', {
      objectId: 'obj-2',
      objectName: 'Door Controller',
      message: 'Math Error: divide by zero',
      channel: 2147483647,
      timestamp: 2000,
    });

    expect(debug.getEntries()).toHaveLength(2);
    expect(debug.getEntries('obj-1')).toHaveLength(1);
    expect(debug.getGroups()).toHaveLength(2);

    debug.clear('obj-1');
    expect(debug.getEntries()).toHaveLength(1);
    expect(debug.getEntries()[0].objectId).toBe('obj-2');

    debug.clear();
    expect(debug.getEntries()).toHaveLength(0);
  });
});

describe('InteractionsManager runtime scripting + MuteList filtering', () => {
  function createMockProtocol() {
    const proto = new Utils.EventEmitter() as any;
    proto.answerScriptQuestion = vi.fn().mockResolvedValue({ answered: true });
    proto.revokePermissions = vi.fn().mockResolvedValue({ revoked: true });
    proto.forceReleaseScriptControls = vi.fn().mockResolvedValue({ released: true });
    proto.confirmLoadURL = vi.fn().mockImplementation(async ({ url }) => ({
      allowed: String(url).startsWith('https://'),
      url,
    }));
    proto.acceptScriptTeleport = vi.fn().mockResolvedValue({ accepted: true });
    return proto;
  }

  it('tracks ScriptQuestion grants, revokes them via RevokePermissions, and handles ScriptControlChange', async () => {
    const proto = createMockProtocol();
    const mgr = new InteractionsManager(proto);
    mgr.init();

    proto.emit('script_question', {
      id: 'sq-1',
      taskId: 'task-1',
      itemId: 'item-1',
      objectName: 'Dance HUD',
      objectOwner: 'DJ Resident',
      questions: SCRIPT_PERMISSION_BITS.PERMISSION_TRIGGER_ANIMATION,
    });

    expect(mgr.items).toHaveLength(1);
    const req = mgr.items[0];
    expect(req.kind).toBe('script-question');

    await mgr.answerScriptQuestion(req.id, true);
    expect(proto.answerScriptQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'sq-1',
        grant: true,
        questions: SCRIPT_PERMISSION_BITS.PERMISSION_TRIGGER_ANIMATION,
      }),
    );
    expect(mgr.grantedPermissions).toHaveLength(1);

    const revokedCount = await mgr.revokeAllPermissions();
    expect(revokedCount).toBe(1);
    expect(proto.revokePermissions).toHaveBeenCalledWith({
      objectId: 'task-1',
      permissions: 0,
    });
    expect(mgr.grantedPermissions).toHaveLength(0);

    proto.emit('script_control_change', {
      controls: 1,
      taking: true,
      passToAgent: false,
    });
    expect(mgr.capturedControls?.taking).toBe(true);

    await mgr.forceReleaseControls();
    expect(proto.forceReleaseScriptControls).toHaveBeenCalledTimes(1);
    expect(mgr.capturedControls).toBeNull();
  });

  it('filters ScriptDialog, LoadURL, and ScriptTeleportRequest from muted senders/objects', () => {
    const proto = createMockProtocol();
    const mgr = new InteractionsManager(proto);
    mgr.init();
    mgr.setMuteChecker((id, name) => id === 'muted-obj' || name === 'Spammer');

    proto.emit('script_dialog', {
      id: 'dlg-1',
      objectId: 'muted-obj',
      objectName: 'Spam Box',
      ownerId: 'owner-1',
      message: 'Buy now',
      buttons: ['OK'],
      chatChannel: -1,
    });
    proto.emit('load_url', {
      id: 'url-1',
      objectId: 'muted-obj',
      objectName: 'Spam Box',
      ownerId: 'owner-1',
      message: 'Click here',
      url: 'https://example.com',
    });
    proto.emit('script_teleport', {
      id: 'tp-1',
      objectId: 'obj-ok',
      objectName: 'Spammer',
      simName: 'Sandbox',
      simPosition: [128, 128, 25],
    });
    expect(mgr.items).toHaveLength(0);

    proto.emit('load_url', {
      id: 'url-2',
      objectId: 'good-obj',
      objectName: 'Info Kiosk',
      ownerId: 'owner-2',
      message: 'Read docs',
      url: 'http://insecure.example.com',
    });
    expect(mgr.items).toHaveLength(1);
    expect(mgr.items[0].kind === 'load-url' && mgr.items[0].httpsAllowed).toBe(false);
  });
});

describe('core/sl-interactions.cjs wire protocol', () => {
  it('enforces HTTPS-only URLs in confirmLoadURL and builds valid UDP packets', async () => {
    expect(slInteractions.isSafeHttpsUrl('https://secondlife.com/docs')).toBe(true);
    expect(slInteractions.isSafeHttpsUrl('http://secondlife.com/docs')).toBe(false);
    expect(slInteractions.isSafeHttpsUrl('javascript:alert(1)')).toBe(false);

    const pending = new slInteractions.PendingInteractions();
    const badId = pending.add('load-url', {
      Data: {
        ObjectName: Buffer.from('Kiosk'),
        ObjectID: '33333333-3333-3333-3333-333333333333',
        OwnerID: '44444444-4444-4444-4444-444444444444',
        Message: Buffer.from('Insecure'),
        URL: Buffer.from('http://insecure.example.com'),
      },
    });
    await expect(slInteractions.confirmLoadURL(pending, { id: badId })).rejects.toThrow(/HTTPS/i);

    const goodId = pending.add('load-url', {
      Data: {
        ObjectName: Buffer.from('Kiosk'),
        ObjectID: '33333333-3333-3333-3333-333333333333',
        OwnerID: '44444444-4444-4444-4444-444444444444',
        Message: Buffer.from('Docs'),
        URL: Buffer.from('https://secondlife.com/'),
      },
    });
    const ok = await slInteractions.confirmLoadURL(pending, { id: goodId });
    expect(ok).toEqual({ allowed: true, url: 'https://secondlife.com/' });

    const sent: any[] = [];
    const mockCircuit = {
      sendMessage: vi.fn((msg: any) => sent.push(msg)),
    };
    const mockBot = {
      clientEvents: {},
      currentRegion: { circuit: mockCircuit },
      agent: {
        agentID: '11111111-1111-1111-1111-111111111111',
        sessionID: '22222222-2222-2222-2222-222222222222',
      },
    };

    const sqId = pending.add('script-question', {
      Data: {
        TaskID: '33333333-3333-3333-3333-333333333333',
        ItemID: '44444444-4444-4444-4444-444444444444',
        ObjectName: Buffer.from('Dance HUD'),
        ObjectOwner: Buffer.from('DJ'),
        Questions: 0x10,
      },
    });
    await slInteractions.answerScriptQuestion(mockBot, pending, {
      id: sqId,
      grant: true,
      questions: 0x10,
    });
    await slInteractions.revokePermissions(mockBot, {
      objectId: '33333333-3333-3333-3333-333333333333',
      permissions: 0,
    });
    await slInteractions.forceReleaseScriptControls(mockBot);

    expect(sent.map((m) => m.name)).toEqual([
      'ScriptAnswerYes',
      'RevokePermissions',
      'ForceScriptControlRelease',
    ]);
  });
});
