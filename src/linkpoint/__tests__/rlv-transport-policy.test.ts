import { afterEach, describe, expect, it, vi } from 'vitest';
import { RlvController } from '../rlv';
import { createRlvTransportPolicy } from '../rlv-transport-policy';
import { SLBridge } from '../sl-bridge';
import type { RlvObjectInfo } from '../rlv-handler';

const COLLAR_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_OBJ_ID = '22222222-2222-4222-8222-222222222222';
const AVATAR_ID = '33333333-3333-4333-8333-333333333333';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeBridgeWithRlv(options?: {
  resolveObjectInfo?: (id: string | number) => RlvObjectInfo | null;
  isInternalRlvReply?: () => boolean;
}) {
  const rlv = new RlvController(true);

  const policy = createRlvTransportPolicy({
    rlv,
    resolveObjectInfo: options?.resolveObjectInfo,
    getAgentPositionGlobal: () => [256128, 256128, 25],
    getCurrentRegionName: () => 'TestRegion',
    getRegionOriginMeters: () => [256000, 256000],
    isInternalRlvReply: options?.isInternalRlvReply,
  });

  const bridge = new SLBridge();
  (bridge as any).connected = true;
  (bridge as any).sessionId = 'test-session-id';
  bridge.setPolicyInterceptor(policy);

  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  } as Response);

  return { rlv, bridge, fetchSpy };
}

describe('RLVa Central Transport Policy (SLBridge.call interceptor)', () => {
  it('has zero overhead (no interceptor attached) when policyInterceptor is cleared', async () => {
    const bridge = new SLBridge();
    (bridge as any).connected = true;
    (bridge as any).sessionId = 'test-session-id';
    bridge.setPolicyInterceptor(null);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as Response);

    await expect(bridge.call('detachAttachment', { attachmentPoint: 'chest' })).resolves.toEqual({
      ok: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('blocks detachAttachment, removeWorn, wearItem, and wearOutfit under outfit/attachment locks', async () => {
    const { rlv, bridge, fetchSpy } = makeBridgeWithRlv();

    rlv.processMessage(COLLAR_ID, '@detach=n');
    await expect(bridge.call('detachAttachment', { attachmentPoint: 'chest' })).rejects.toThrow(
      /RLV|blocked|detach/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    rlv.processMessage(COLLAR_ID, '@remoutfit:jacket=n');
    await expect(bridge.call('removeWorn', { wearableType: 'jacket' })).rejects.toThrow(
      /RLV|blocked|outfit/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    rlv.processMessage(COLLAR_ID, '@addoutfit:shirt=n');
    await expect(bridge.call('wearItem', { wearableType: 'shirt' })).rejects.toThrow(
      /RLV|blocked|outfit/i,
    );
    await expect(bridge.call('wearOutfit', { folderId: 'folder-1' })).rejects.toThrow(
      /RLV|blocked|outfit/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks touchObject under @touchall=n and @touchworld=n', async () => {
    const { rlv, bridge, fetchSpy } = makeBridgeWithRlv({
      resolveObjectInfo: (id) => ({
        id: String(id),
        rootId: String(id),
        isAttachment: false,
        isHud: false,
        isOwnedByYou: false,
        isVolume: true,
        distanceSquared: 4,
      }),
    });

    rlv.processMessage(COLLAR_ID, '@touchworld=n');
    await expect(bridge.call('touchObject', { objectId: OTHER_OBJ_ID })).rejects.toThrow(
      /RLV|touch/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks build, rez, edit, link, delink, delete, and transform mutations under @rez=n and @edit=n', async () => {
    const { rlv, bridge, fetchSpy } = makeBridgeWithRlv();

    rlv.processMessage(COLLAR_ID, '@rez=n');
    await expect(bridge.call('addObject', { shape: 'box' })).rejects.toThrow(/RLV|rez/i);

    rlv.processMessage(COLLAR_ID, '@edit=n');
    for (const [method, params] of [
      ['updatePrimParams', { localId: 101 }],
      ['linkObjects', { objectLocalIds: [101, 102] }],
      ['delinkObjects', { objectLocalIds: [101] }],
      ['deleteObject', { localId: 101 }],
      ['commitObjectTransaction', { objectId: OTHER_OBJ_ID }],
      ['streamObjectDelta', { objectId: OTHER_OBJ_ID }],
      ['commitObjectTransform', { objectId: OTHER_OBJ_ID }],
    ] as const) {
      await expect(bridge.call(method, params as Record<string, unknown>)).rejects.toThrow(
        /RLV|edit/i,
      );
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks inventory, notecard, landmark, map, group, gesture, and payment RPCs under corresponding RLVa restrictions', async () => {
    const { rlv, bridge, fetchSpy } = makeBridgeWithRlv();

    rlv.processMessage(
      COLLAR_ID,
      '@showinv=n,viewnote=n,showloc=n,showworldmap=n,setgroup=n,sendgesture=n,buy=n,pay=n',
    );

    await expect(bridge.call('getInventory', {})).rejects.toThrow(/RLV|inventory/i);
    await expect(bridge.call('createInventoryFolder', { name: 'New' })).rejects.toThrow(
      /RLV|inventory/i,
    );
    await expect(bridge.call('removeInventoryItem', { itemId: 'item-1' })).rejects.toThrow(
      /RLV|inventory/i,
    );
    await expect(bridge.call('fetchNotecard', { itemId: 'note-1' })).rejects.toThrow(
      /RLV|notecard/i,
    );
    await expect(bridge.call('saveNotecard', { itemId: 'note-1', text: 'hi' })).rejects.toThrow(
      /RLV|notecard/i,
    );
    await expect(bridge.call('createLandmark', { name: 'Home' })).rejects.toThrow(
      /RLV|landmark|location/i,
    );
    await expect(bridge.call('getMapBlocks', { minX: 0, maxX: 10 })).rejects.toThrow(/RLV|map/i);
    await expect(bridge.call('activateGroup', { groupId: 'group-1' })).rejects.toThrow(
      /RLV|group/i,
    );
    await expect(bridge.call('activateGesture', { itemId: 'gest-1' })).rejects.toThrow(
      /RLV|gesture/i,
    );
    await expect(bridge.call('payObject', { objectId: OTHER_OBJ_ID, amount: 10 })).rejects.toThrow(
      /RLV|buy|pay/i,
    );
    await expect(bridge.call('payAvatar', { avatarId: AVATAR_ID, amount: 10 })).rejects.toThrow(
      /RLV|pay/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks teleport, teleportHome, acceptLure, sit, stand, sendInstantMessage, and sendChat under restrictions', async () => {
    const { rlv, bridge, fetchSpy } = makeBridgeWithRlv();

    rlv.processMessage(COLLAR_ID, '@tploc=n,tplm=n,tplure=n,sit=n,unsit=n,sendim=n,sendchat=n');

    await expect(
      bridge.call('teleport', { region: 'Elsewhere', x: 128, y: 128, z: 25 }),
    ).rejects.toThrow(/RLV|teleport/i);
    await expect(
      bridge.call('teleport', { region: 'Elsewhere', isLandmark: true }),
    ).rejects.toThrow(/RLV|teleport/i);
    await expect(bridge.call('teleportHome', {})).rejects.toThrow(/RLV|teleport/i);
    await expect(bridge.call('acceptLure', { senderId: AVATAR_ID })).rejects.toThrow(
      /RLV|teleport/i,
    );
    await expect(bridge.call('sit', { objectId: OTHER_OBJ_ID })).rejects.toThrow(/RLV|sit/i);
    await expect(bridge.call('stand', {})).rejects.toThrow(/RLV|stand/i);
    await expect(
      bridge.call('sendInstantMessage', { to: AVATAR_ID, message: 'hi' }),
    ).rejects.toThrow(/RLV|IM/i);
    await expect(bridge.call('sendChat', { channel: 0, message: 'hello' })).rejects.toThrow(
      /RLV|chat/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows internal RLV replies on sendChat even when @sendchat=n and @sendchannel=n are active', async () => {
    let internalReply = false;
    const { rlv, bridge, fetchSpy } = makeBridgeWithRlv({
      isInternalRlvReply: () => internalReply,
    });

    rlv.processMessage(COLLAR_ID, '@sendchat=n,sendchannel=n');

    internalReply = true;
    await expect(
      bridge.call('sendChat', { channel: 99, message: 'RestrainedLove viewer' }),
    ).resolves.toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('allows force commands from the restricting object to bypass its own @tploc=n lock', async () => {
    let teleportCalls = 0;
    let policyDuringForce: string | null = 'not-checked';

    const rlv = new RlvController(true, {
      teleportToGlobal: () => {
        teleportCalls++;
        policyDuringForce = policy('teleport', { region: 'Elsewhere', x: 10, y: 10, z: 20 });
      },
    });
    const policy = createRlvTransportPolicy({ rlv });

    rlv.processMessage(COLLAR_ID, '@tploc=n');
    expect(policy('teleport', { region: 'Elsewhere', x: 10, y: 10, z: 20 })).not.toBeNull();

    rlv.processMessage(COLLAR_ID, '@tpto:100/200/30=force');
    expect(teleportCalls).toBe(1);
    expect(policyDuringForce).toBeNull();
  });
});
