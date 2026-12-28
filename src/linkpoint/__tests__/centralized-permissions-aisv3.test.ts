import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createRequire } from 'module';
import {
  PERM_COPY,
  PERM_MODIFY,
  PERM_TRANSFER,
  PERM_NONE,
  canModifyItem,
  canCopyItem,
  canTransferItem,
  canModifyObject,
  normalizePermissions,
} from '../permissions';
import { normalizeItemPermissions } from '../services/inventory-properties-service';
import { ObjectManagerExtended } from '../phase2/objects-extended';
import { app } from '../app';
import { slBridge } from '../sl-bridge';
import { ObjectInspector } from '../../components/ObjectInspector';
import { ThemeProvider } from '../../context/ThemeContext.jsx';
import { AppProvider } from '../../context/AppContext.jsx';

const require = createRequire(import.meta.url);
const corePermissions = require('../../../core/permissions.cjs');
const { serializeObject } = require('../../../core/serializers.cjs');
const { ViewerSession } = require('../../../core/viewer-session.cjs');

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { host: HTMLElement; root: Root } | null = null;

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.host.remove();
    mounted = null;
  }
  app.world.selectedObject = null;
  vi.restoreAllMocks();
});

describe('Centralized Fail-Closed Permissions', () => {
  it('defaults absent masks to 0x00000000 (false) in both TS and CJS evaluators', () => {
    expect(PERM_NONE).toBe(0x00000000);
    expect(canModifyItem(null)).toBe(false);
    expect(canModifyItem({})).toBe(false);
    expect(canCopyItem({})).toBe(false);
    expect(canTransferItem({})).toBe(false);
    expect(canModifyObject({})).toBe(false);
    expect(normalizePermissions(undefined).ownerMask).toBe(0);

    expect(corePermissions.hasPermissionMask(null, PERM_MODIFY)).toBe(false);
    expect(corePermissions.hasPermissionMask({}, PERM_MODIFY)).toBe(false);
    expect(corePermissions.hasPermissionMask({}, PERM_COPY)).toBe(false);
    expect(corePermissions.canModifyObject({})).toBe(false);
    expect(corePermissions.normalizePermissions(undefined).ownerMask).toBe(0);
  });

  it('evaluates canonical PERM_MODIFY, PERM_COPY, and PERM_TRANSFER masks', () => {
    const modOnly = { permissions: { ownerMask: PERM_MODIFY } };
    expect(canModifyItem(modOnly)).toBe(true);
    expect(canCopyItem(modOnly)).toBe(false);
    expect(canTransferItem(modOnly)).toBe(false);
    expect(canModifyObject(modOnly)).toBe(true);

    const copyMod = { permissions: { ownerMask: PERM_MODIFY | PERM_COPY } };
    expect(canModifyItem(copyMod)).toBe(true);
    expect(canCopyItem(copyMod)).toBe(true);
    expect(canTransferItem(copyMod)).toBe(false);
    expect(corePermissions.hasPermissionMask(copyMod, PERM_MODIFY)).toBe(true);
    expect(corePermissions.hasPermissionMask(copyMod, PERM_COPY)).toBe(true);
  });

  it('normalizeItemPermissions defaults missing permission fields to fail-closed 0x00000000', () => {
    const normalized = normalizeItemPermissions({
      id: 'item-1',
      name: 'No-Perms Item',
    });
    expect(normalized.baseMask).toBe(0);
    expect(normalized.ownerMask).toBe(0);
    expect(normalized.groupMask).toBe(0);
    expect(normalized.everyoneMask).toBe(0);
    expect(normalized.nextOwnerMask).toBe(0);
  });

  it('World.canModifyObject is fail-closed when permissions are absent', () => {
    expect(app.world.canModifyObject({ id: 'obj-unhydrated', name: 'Prim' })).toBe(false);
    expect(app.world.canModifyObject(null)).toBe(false);
    expect(
      app.world.canModifyObject({
        id: 'obj-mod',
        name: 'Editable Prim',
        permissions: { ownerMask: PERM_MODIFY },
      }),
    ).toBe(true);
  });

  it('ObjectManagerExtended blocks link, delink, updatePrimParams, and deleteObject without PERM_MODIFY', async () => {
    const mockBridge = {
      linkObjects: vi.fn(),
      delinkObjects: vi.fn(),
      updatePrimParams: vi.fn(),
      deleteObject: vi.fn(),
    };
    const mgr = new ObjectManagerExtended(mockBridge);
    mgr.setPermissions('10', { ownerMask: PERM_COPY }); // no PERM_MODIFY

    await expect(mgr.linkObjects({ objectLocalIds: [10, 11] })).rejects.toThrow(/PERM_MODIFY/);
    await expect(mgr.delinkObjects({ objectLocalIds: [10] })).rejects.toThrow(/PERM_MODIFY/);
    await expect(mgr.updatePrimParams({ objectLocalId: 10, shape: 'box' })).rejects.toThrow(
      /PERM_MODIFY/,
    );
    await expect(mgr.deleteObject({ objectLocalIds: [10] })).rejects.toThrow(/PERM_MODIFY/);

    expect(mockBridge.linkObjects).not.toHaveBeenCalled();
    expect(mockBridge.delinkObjects).not.toHaveBeenCalled();
    expect(mockBridge.updatePrimParams).not.toHaveBeenCalled();
    expect(mockBridge.deleteObject).not.toHaveBeenCalled();
  });
});

describe('Object Serialization & Inspector Fail-Closed Enforcement', () => {
  it('serializeObject outputs updateFlags, owner/creator IDs, and fail-closed canModify', () => {
    const unhydrated = serializeObject({
      object: {
        ID: 42,
        FullID: { toString: () => '11111111-1111-1111-1111-111111111111' },
        Flags: 0x00000010,
        Name: 'Cube',
      },
    });
    expect(unhydrated.updateFlags).toBe(0x00000010);
    expect(unhydrated.canModify).toBe(false);
    expect(unhydrated.ownerMask).toBe(0);

    const hydrated = serializeObject({
      object: {
        ID: 43,
        FullID: { toString: () => '22222222-2222-2222-2222-222222222222' },
        Flags: 0x00000020,
        CreatorID: { toString: () => '33333333-3333-3333-3333-333333333333' },
        OwnerID: { toString: () => '44444444-4444-4444-4444-444444444444' },
        ownerMask: PERM_MODIFY | PERM_COPY,
        baseMask: PERM_MODIFY | PERM_COPY,
        Name: 'Editable Cube',
      },
    });
    expect(hydrated.updateFlags).toBe(0x00000020);
    expect(hydrated.creatorId).toBe('33333333-3333-3333-3333-333333333333');
    expect(hydrated.ownerId).toBe('44444444-4444-4444-4444-444444444444');
    expect(hydrated.ownerMask).toBe(PERM_MODIFY | PERM_COPY);
    expect(hydrated.canModify).toBe(true);
  });

  it('ObjectInspector disables numeric Position/Rotation/Scale inputs when PERM_MODIFY is absent and dispatches selectObject', async () => {
    const selectSpy = vi
      .spyOn(slBridge, 'selectObject')
      .mockResolvedValue({ success: true, localIds: [777] });
    (slBridge as any).connected = true;

    app.world.selectedObject = {
      id: 'obj-ro',
      localId: 777,
      name: 'Locked Prim',
      position: [128, 128, 25],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    mounted = { host, root };

    await act(async () => {
      root.render(
        createElement(
          AppProvider,
          null,
          createElement(ThemeProvider, null, createElement(ObjectInspector)),
        ),
      );
    });

    expect(selectSpy).toHaveBeenCalledWith(777);

    const numberInputs = Array.from(
      host.querySelectorAll('input[type="number"]'),
    ) as HTMLInputElement[];
    expect(numberInputs.length).toBeGreaterThan(0);
    for (const input of numberInputs) {
      expect(input.disabled).toBe(true);
    }

    (slBridge as any).connected = false;
  });
});

describe('ViewerSession Notecards & AISv3-First Inventory Moves', () => {
  it('uses SimInventoryItem transfer source for zero-UUID or restricted notecards', async () => {
    const session = new ViewerSession({});
    session.status = 'connected';

    let capturedTransfer: any = null;
    session.bot = {
      currentRegion: {
        caps: { isCapAvailable: () => false },
        circuit: {
          sessionID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        },
      },
      clientCommands: {
        agent: { agentID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
        asset: {
          transfer: vi.fn(async (channelType: any, sourceType: any, priority: any, params: any) => {
            capturedTransfer = { channelType, sourceType, priority, params };
            return Buffer.from('Test');
          }),
        },
      },
      agent: {
        agentID: { toString: () => 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
        sessionID: { toString: () => 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' },
      },
    };

    const result = await session.downloadNotecard('00000000-0000-0000-0000-000000000000', {
      itemId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      permissions: { ownerMask: PERM_COPY },
    });

    expect(Buffer.from(result).toString('utf8')).toBe('Test');
    // TransferSourceType.SimInventoryItem === 3
    expect(capturedTransfer.sourceType).toBe(3);
    expect(capturedTransfer.params.length).toBe(100);
  });

  it('commits moveInventoryItem, moveInventoryFolder, and purgeInventoryTrash via InventoryAPIv3 first and falls back to UDP on 405/501', async () => {
    const session = new ViewerSession({});
    session.status = 'connected';

    const sentUdpMessages: any[] = [];
    session.bot = {
      currentRegion: {
        caps: {
          isCapAvailable: (name: string) => name === 'InventoryAPIv3',
          getCapability: async (name: string) =>
            name === 'InventoryAPIv3' ? 'https://sim.example.com/cap/ais3' : null,
          capabilities: { InventoryAPIv3: 'https://sim.example.com/cap/ais3' },
        },
        circuit: {
          sendMessage: (msg: any) => {
            sentUdpMessages.push(msg);
          },
        },
      },
      agent: {
        agentID: { toString: () => '11111111-1111-1111-1111-111111111111' },
        sessionID: { toString: () => '22222222-2222-2222-2222-222222222222' },
      },
    };

    // 1. AISv3 succeeds with valid LLSD XML
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        '<llsd><map><key>parent_id</key><uuid>33333333-3333-3333-3333-333333333333</uuid></map></llsd>',
    } as any);

    const aisMove = await session.moveInventoryItem({
      itemId: '44444444-4444-4444-4444-444444444444',
      targetFolderId: '33333333-3333-3333-3333-333333333333',
    });
    expect(aisMove.transport).toBe('aisv3');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sentUdpMessages).toHaveLength(0);

    // 2. AISv3 returns 405 -> falls back to UDP MoveInventoryItem, MoveInventoryFolder, PurgeInventoryDescendents
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 405,
      text: async () => 'Method Not Allowed',
    } as any);

    const udpItemMove = await session.moveInventoryItem({
      itemId: '44444444-4444-4444-4444-444444444444',
      targetFolderId: '33333333-3333-3333-3333-333333333333',
    });
    expect(udpItemMove.transport).toBe('udp');

    const udpFolderMove = await session.moveInventoryFolder({
      folderId: '55555555-5555-5555-5555-555555555555',
      targetFolderId: '33333333-3333-3333-3333-333333333333',
    });
    expect(udpFolderMove.transport).toBe('udp');

    const udpPurge = await session.purgeInventoryTrash({
      folderId: '66666666-6666-6666-6666-666666666666',
    });
    expect(udpPurge.transport).toBe('udp');

    expect(sentUdpMessages).toHaveLength(3);
  });
});
