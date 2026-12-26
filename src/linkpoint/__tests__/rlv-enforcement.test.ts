import { afterEach, describe, expect, it, vi } from 'vitest';
import { LinkpointApp } from '../app';
import { ChatManager } from '../chat';
import { EconomyManager } from '../economy-manager';
import { GestureRuntimeEngine } from '../gesture-runtime-engine';
import { RlvController } from '../rlv';
import { RlvRet } from '../rlv-handler';
import { slBridge } from '../sl-bridge';

const COLLAR_ID = '11111111-1111-4111-8111-111111111111';
const SEAT_ID = '22222222-2222-4222-8222-222222222222';
const FRIEND_ID = '33333333-3333-4333-8333-333333333333';

afterEach(() => {
  slBridge.setPolicyInterceptor(null);
  vi.restoreAllMocks();
});

describe('RLVa Environment Hooks, Lifecycle, and Subsystem Enforcement', () => {
  it('wires all 18 RlvEnvironment hooks on LinkpointApp and dynamically attaches/detaches SLBridge policy', () => {
    const app = new LinkpointApp();
    const env = (app.rlv.handler as any).env;

    const expectedHooks = [
      'selfId',
      'sendChat',
      'sendInstantMessage',
      'avatarDistanceSquared',
      'agentPositionGlobal',
      'activeGroupName',
      'sitObjectId',
      'isSitting',
      'stand',
      'sit',
      'sitOnGround',
      'setFlying',
      'isFlying',
      'teleportToGlobal',
      'teleportToRegion',
      'nearbyAvatars',
      'locationNames',
      'isOwnAttachment',
    ];
    for (const hook of expectedHooks) {
      expect(typeof env[hook], `Expected RlvEnvironment.${hook} to be wired`).toBe('function');
    }

    // Policy interceptor is detached when RLV is off (zero overhead)
    expect((slBridge as any).policyInterceptor).toBeNull();

    // Turning RLV on attaches policy interceptor
    app.rlv.setEnabled(true);
    expect(typeof (slBridge as any).policyInterceptor).toBe('function');

    // Turning RLV off clears restrictions and detaches policy interceptor
    app.rlv.processMessage(COLLAR_ID, '@unsit=n,sendchat=n');
    expect(app.rlv.handler.hasBehaviour('unsit')).toBe(true);
    expect(app.rlv.handler.hasBehaviour('sendchat')).toBe(true);

    app.rlv.setEnabled(false);
    expect(app.rlv.handler.hasBehaviour('unsit')).toBe(false);
    expect(app.rlv.handler.hasBehaviour('sendchat')).toBe(false);
    expect((slBridge as any).policyInterceptor).toBeNull();
  });

  it('uses live world.isSitting() so standing avatar can teleport under @unsit=n while seated avatar cannot stand or teleport', () => {
    const app = new LinkpointApp();
    app.rlv.setEnabled(true);
    app.rlv.processMessage(COLLAR_ID, '@unsit=n');

    // Standing avatar: isSitting() is false -> teleport allowed
    expect(app.world.isSitting()).toBe(false);
    expect(app.rlv.handler.canTeleportToLocation()).toBe(true);

    // Seated avatar: avatar scene object has parentId pointing to SEAT_ID
    (app.protocol as any).agentId = 'self-avatar-id';
    (app.world as any).localObjectIds.set(42, SEAT_ID);
    (app.world as any).sceneObjects.set('self-avatar-id', {
      id: 'self-avatar-id',
      parentId: 42,
    });
    expect(app.world.isSitting()).toBe(true);
    expect(app.world.getSitObjectId()).toBe(SEAT_ID);
    expect(app.rlv.handler.canStand()).toBe(false);
    expect(app.rlv.handler.canTeleportToLocation()).toBe(false);
  });

  it('clears all active RLVa restrictions on logout and simulator disconnect', async () => {
    const app = new LinkpointApp();
    app.rlv.setEnabled(true);

    app.rlv.processMessage(COLLAR_ID, '@tploc=n,sendchat=n,showinv=n');
    expect(app.rlv.handler.hasBehaviour('tploc')).toBe(true);
    expect(app.rlv.handler.hasBehaviour('sendchat')).toBe(true);
    expect(app.rlv.handler.hasBehaviour('showinv')).toBe(true);

    // Simulator disconnect clears restrictions
    app.protocol.emit('disconnected');
    expect(app.rlv.handler.hasBehaviour('tploc')).toBe(false);
    expect(app.rlv.handler.hasBehaviour('sendchat')).toBe(false);
    expect(app.rlv.handler.hasBehaviour('showinv')).toBe(false);

    // Re-apply and test auth logout event
    app.rlv.processMessage(COLLAR_ID, '@tploc=n,showloc=n');
    expect(app.rlv.handler.hasBehaviour('tploc')).toBe(true);
    expect(app.rlv.handler.hasBehaviour('showloc')).toBe(true);

    app.auth.emit('logout');
    expect(app.rlv.handler.hasBehaviour('tploc')).toBe(false);
    expect(app.rlv.handler.hasBehaviour('showloc')).toBe(false);
  });

  it('blocks chat-triggered gestures under @sendgesture=n and suppresses auto-reply IMs under @sendim=n in ChatManager', async () => {
    const sendChat = vi.fn().mockResolvedValue(undefined);
    const sendInstantMessage = vi.fn().mockResolvedValue(undefined);
    const protocol: any = {
      connected: true,
      agentId: 'self-id',
      avatarName: 'Self Resident',
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
      sendChat,
      sendInstantMessage,
    };
    const auth: any = {
      isLoggedIn: () => true,
      getDisplayName: () => 'Self Resident',
      session: { agentId: 'self-id' },
    };

    const chat = new ChatManager(protocol, auth);
    const rlv = new RlvController(true);
    chat.setRlv(rlv.handler);

    const processOutboundChat = vi.fn().mockResolvedValue({ matched: true });
    chat.setGestureEngine({ processOutboundChat } as any);

    // Gesture blocked under @sendgesture=n
    rlv.processMessage(COLLAR_ID, '@sendgesture=n');
    await chat.sendMessage('/wave');
    expect(processOutboundChat).not.toHaveBeenCalled();

    // Auto-reply IM suppressed under @sendim=n
    rlv.processMessage(COLLAR_ID, '@sendim=n');
    chat.setAutoReplyEnabled(true);
    chat.setAwayMessage('I am busy right now.');
    await (chat as any).triggerAutoReply(FRIEND_ID, 'Friend Resident');
    expect(sendInstantMessage).not.toHaveBeenCalled();
  });

  it('blocks GestureRuntimeEngine executeGesture, handleKeyDown, and processOutboundChat under @sendgesture=n', async () => {
    const rlv = new RlvController(true);
    rlv.processMessage(COLLAR_ID, '@sendgesture=n');

    const chatSender = vi.fn().mockResolvedValue(undefined);
    const animTrigger = vi.fn().mockResolvedValue(undefined);
    const soundTrigger = vi.fn().mockResolvedValue(undefined);

    const engine = new GestureRuntimeEngine({
      sendChat: chatSender,
      playAnimation: animTrigger,
      playSound: soundTrigger,
    } as any);
    engine.setCanPlayGestures(() => !rlv.isEnabled() || rlv.handler.canPlayGestures());

    engine.registerGesture('g-1', {
      name: 'Wave',
      trigger: '/wave',
      replaceWith: 'waves hello!',
      key: 'F2',
      modifiers: 0,
      steps: [{ type: 'chat', text: 'Hello everyone!' }],
    } as any);

    const directResult = await engine.executeGesture('g-1');
    expect(directResult.completed).toBe(false);
    expect(directResult.aborted).toBe(true);
    expect(directResult.stepsExecuted).toBe(0);

    const chatResult = await engine.processOutboundChat('/wave');
    expect(chatResult.triggered).toBe(false);
    expect(chatResult.text).toBe('/wave');

    const keyExecutions = engine.handleKeyDown({
      key: 'F2',
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: vi.fn(),
    } as any);
    expect(keyExecutions).toEqual([]);

    expect(chatSender).not.toHaveBeenCalled();
    expect(animTrigger).not.toHaveBeenCalled();
    expect(soundTrigger).not.toHaveBeenCalled();
  });

  it('blocks EconomyManager.payObject under @buy=n and EconomyManager.payAvatar under @pay=n', async () => {
    const rlv = new RlvController(true);

    const payObjectBridge = vi.fn().mockResolvedValue({});
    const payAvatarBridge = vi.fn().mockResolvedValue({});
    const protocol: any = {
      connected: true,
      agentId: 'self-id',
      slBridge: {
        payObject: payObjectBridge,
        payAvatar: payAvatarBridge,
      },
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    };

    const economy = new EconomyManager(protocol);
    economy.setRlv(rlv.handler);

    rlv.processMessage(COLLAR_ID, '@buy=n,pay=n');

    await expect(economy.payObject({ targetId: SEAT_ID, amount: 50 })).rejects.toThrow(
      /RLV|buy|pay/i,
    );
    await expect(economy.payAvatar({ targetId: FRIEND_ID, amount: 25 })).rejects.toThrow(
      /RLV|pay/i,
    );
    expect(payObjectBridge).not.toHaveBeenCalled();
    expect(payAvatarBridge).not.toHaveBeenCalled();
  });

  it('preserves FAILED_UNSUPPORTED and empty positive-channel replies for unimplemented #RLV and camera commands', () => {
    const replies: Array<{ channel: number; message: string }> = [];
    const rlv = new RlvController(true, {
      sendChat: (text, channel) => {
        replies.push({ channel, message: text });
      },
    });

    const r1 = rlv.handler.processCommand(COLLAR_ID, 'getinv=7777');
    const r2 = rlv.handler.processCommand(COLLAR_ID, 'getinvworn=7778');
    const r3 = rlv.handler.processCommand(COLLAR_ID, 'setcam_fov:1.0=force');
    const r4 = rlv.handler.processCommand(COLLAR_ID, 'attach:folder=force');

    expect([r1, r2, r3, r4]).toEqual([
      RlvRet.FAILED_UNSUPPORTED,
      RlvRet.FAILED_UNSUPPORTED,
      RlvRet.FAILED_UNSUPPORTED,
      RlvRet.FAILED_UNSUPPORTED,
    ]);
    expect(replies).toEqual([
      { channel: 7777, message: '' },
      { channel: 7778, message: '' },
    ]);
  });
});
