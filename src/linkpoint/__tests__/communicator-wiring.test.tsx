// @vitest-environment jsdom
import { act } from 'react';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';

import { ChatManager } from '../chat';
import { ChatProtocolAdapter } from '../chat-protocol-adapter';
import { SLConnectionFull } from '../sl-connection-full';
import { slBridge } from '../sl-bridge';
import { MuteList } from '../mute-list';
import { app } from '../app';
import { GroupsScreen } from '../../screens/LiveScreens.jsx';
import Chat from '../../screens/Chat.jsx';
import { mountScreen, unmount, click, flush, buttonByText, type Mounted } from './ui-helpers';

const require = createRequire(import.meta.url);
const { ViewerSession } = require('../../../core/viewer-session.cjs');
const { MuteListLoader } = require('../../../core/sl-mutelist.cjs');
const { patchCommsInstantMessage } = require('../../../scripts/patch-metaverse.cjs');
const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');

function makeEvents() {
  return {
    onNewObjectEvent: new Subject(),
    onObjectUpdatedEvent: new Subject(),
    onObjectUpdatedTerseEvent: new Subject(),
    onObjectKilledEvent: new Subject(),
    onNearbyChat: new Subject(),
    onInstantMessage: new Subject(),
    onGroupChat: new Subject(),
    onAgentTyping: new Subject(),
    onParcelPropertiesEvent: new Subject(),
    onAvatarEnteredRegion: new Subject(),
    onFriendOnline: new Subject(),
    onFriendRequest: new Subject(),
    onFriendResponse: new Subject(),
    onFriendRemoved: new Subject(),
    onScriptDialog: new Subject(),
    onLure: new Subject(),
    onInventoryOffered: new Subject(),
    onGroupNotice: new Subject(),
    onGroupInvite: new Subject(),
    onBalanceUpdated: new Subject(),
    onDisconnected: new Subject(),
  };
}

describe('Communicator wiring: group chat, offline IMs, typing, mutes, and names', () => {
  let mounted: Mounted | null = null;

  afterEach(async () => {
    await unmount(mounted);
    mounted = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('subscribes onGroupChat on Node and delivers group messages to Chat screen', async () => {
    const emitted: Array<{ type: string; data: any }> = [];
    const session = new ViewerSession((type: string, data: any) => emitted.push({ type, data }));
    const events = makeEvents();
    session.subscribeEvents(events);

    const groupId = '11111111-2222-3333-4444-555555555555';
    events.onGroupChat.next({
      groupID: { toString: () => groupId },
      from: { toString: () => 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
      fromName: 'Alice Resident',
      message: 'Welcome to group chat!',
    });

    const groupEvent = emitted.find((e) => e.type === 'group-chat');
    expect(groupEvent).toBeDefined();
    expect(groupEvent?.data).toMatchObject({
      groupId,
      fromId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      fromName: 'Alice',
      message: 'Welcome to group chat!',
      dialog: 17,
    });

    // Forward through SLConnectionFull -> ChatManager -> Chat screen
    const conn = new SLConnectionFull();
    const received: any[] = [];
    conn.on('ChatFromSimulator', (payload: any) => received.push(payload));
    (conn as any).attachBridge();
    slBridge.emit('group-chat', groupEvent?.data);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      groupId,
      chatType: 'group',
      type: 'group',
      message: 'Welcome to group chat!',
    });

    const prevGroups = app.groups.getGroups();
    app.groups.setGroupInfo(groupId, { id: groupId, name: 'Builders Guild' });
    vi.spyOn(app, 'loadGroups').mockResolvedValue(app.groups.getGroups());
    await app.chat.handleIncomingMessage(received[0]);

    try {
      mounted = await mountScreen(Chat);
      await act(async () => {
        mounted!.ctx.current.actions.setTab('Chat', 'GROUP');
      });
      await flush();
      expect(mounted.host.textContent).toContain('Welcome to group chat!');
    } finally {
      app.groups.replaceGroups(prevGroups);
    }
  });

  it('preserves offline flag in Comms.js patch and ViewerSession, and skips Away auto-reply for offline IMs', async () => {
    const sampleComms = `
      imEvent.flags = InstantMessageEventFlags_1.InstantMessageEventFlags.normal;
      this.clientEvents.onInstantMessage.next(imEvent);
    `;
    const patched = patchCommsInstantMessage(sampleComms);
    expect(patched).toContain('imEvent.offline = im.MessageBlock.Offline;');
    expect(patched).toContain('imEvent.dialog = im.MessageBlock.Dialog;');
    expect(patchCommsInstantMessage(patched)).toBe(patched);

    const emitted: Array<{ type: string; data: any }> = [];
    const session = new ViewerSession((type: string, data: any) => emitted.push({ type, data }));
    const events = makeEvents();
    session.subscribeEvents(events);

    events.onInstantMessage.next({
      from: { toString: () => 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' },
      fromName: 'Bob Resident',
      message: 'Stored offline hello',
      dialog: 0,
      offline: 1,
    });

    const imEvt = emitted.find((e) => e.type === 'im');
    expect(imEvt?.data).toMatchObject({
      fromId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      fromName: 'Bob',
      message: 'Stored offline hello',
      dialog: 0,
      offline: 1,
    });

    const sendInstantMessage = vi.fn().mockResolvedValue(undefined);
    const manager = new ChatManager(
      { sendInstantMessage },
      { user: { id: 'self-id', fullName: 'Self' } },
    );
    manager.setAutoReplyEnabled(true);
    manager.setAwayMessage('I am away right now');

    // Offline IM must NOT trigger auto-reply
    await manager.handleIncomingMessage({
      ...imEvt?.data,
      chatType: 'im',
      type: 'im',
    });
    expect(sendInstantMessage).not.toHaveBeenCalled();

    // Live IM (offline: 0) MUST still trigger auto-reply
    await manager.handleIncomingMessage({
      id: 'live-im-1',
      fromId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      fromName: 'Carol',
      message: 'Are you there?',
      dialog: 0,
      offline: 0,
      chatType: 'im',
      type: 'im',
    });
    expect(sendInstantMessage).toHaveBeenCalledTimes(1);
    expect(sendInstantMessage).toHaveBeenCalledWith(
      'cccccccc-cccc-cccc-cccc-cccccccccccc',
      '[Auto-Response] I am away right now',
    );
  });

  it('wires ChatProtocolAdapter.sendIMTypingState through SLConnectionFull and SLBridge and never sends blank Dialog 0 IMs', async () => {
    const callSpy = vi.spyOn(slBridge as any, 'call').mockResolvedValue({ sent: true });
    const conn = new SLConnectionFull();
    conn.connected = true;
    const adapter = new ChatProtocolAdapter(conn);

    const recipientId = '11111111-1111-1111-1111-111111111111';
    expect(await adapter.sendIMTypingState(recipientId, true)).toBe(true);
    expect(callSpy).toHaveBeenLastCalledWith('sendIMTypingState', {
      recipientId,
      isTyping: true,
    });

    expect(await adapter.sendIMTypingState(recipientId, false)).toBe(true);
    expect(callSpy).toHaveBeenLastCalledWith('sendIMTypingState', {
      recipientId,
      isTyping: false,
    });

    // When protocol only exposes sendInstantMessage (Dialog 0), typing must NOT send a blank IM
    const sendInstantMessage = vi.fn().mockResolvedValue(undefined);
    const legacyAdapter = new ChatProtocolAdapter({ sendInstantMessage });
    expect(await legacyAdapter.sendIMTypingState(recipientId, true)).toBe(false);
    expect(sendInstantMessage).not.toHaveBeenCalled();
  });

  it('resolves empty mute list on open circuit to loaded state in MuteList', () => {
    vi.useFakeTimers();
    const sent: any[] = [];
    const circuit = {
      sessionID: { toString: () => 'sess' },
      sendMessage: (m: any) => sent.push(m),
      subscribeToMessages: () => ({ unsubscribe: vi.fn() }),
    };
    const muteList = new MuteList();
    const loader = new MuteListLoader(
      () => circuit,
      { toString: () => 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
      (result: any) => muteList.load(result),
      { timeoutMs: 500 },
    );

    expect(loader.request()).toBe(true);
    expect(sent[0].id).toBe(Message.MuteListRequest);

    vi.advanceTimersByTime(600);
    expect(muteList.state).toBe('loaded');
    expect(muteList.count).toBe(0);
  });

  it('batches GetDisplayNames requests to 100 UUIDs, strips Resident surnames, and resolves group members and directory results', async () => {
    const fetchCalls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      fetchCalls.push(url);
      const parsedUrl = new URL(url);
      const ids = parsedUrl.searchParams.getAll('ids');
      expect(ids.length).toBeLessThanOrEqual(100);
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            agents: ids.map((id, idx) => ({
              id,
              display_name: idx === 0 ? 'Aria Starlight' : '',
              legacy_first_name: `User${idx}`,
              legacy_last_name: 'Resident',
            })),
          }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const session = new ViewerSession(() => undefined);
    // Preserve http:// capability URL verbatim (guardrail)
    const capUrl = 'http://sim.example.test:12046/cap/display-names-opaque';
    session.bot = {
      currentRegion: {
        caps: {
          isCapAvailable: vi.fn().mockResolvedValue(true),
          getCapability: vi.fn().mockResolvedValue(capUrl),
        },
      },
      clientCommands: {
        groups: {
          getMemberList: vi.fn().mockResolvedValue([
            {
              AgentID: { toString: () => '11111111-1111-1111-1111-111111111101' },
              Title: 'Founder',
              OnlineStatus: 'Online',
              IsOwner: true,
              AgentPowers: 1n,
            },
            {
              AgentID: { toString: () => '11111111-1111-1111-1111-111111111102' },
              Title: 'Member',
              OnlineStatus: 'Offline',
              IsOwner: false,
              AgentPowers: 0n,
            },
          ]),
        },
      },
    };

    // Bulk batching (> 100 UUIDs -> 2 requests of <= 100)
    const manyIds = Array.from(
      { length: 125 },
      (_, i) => `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
    );
    const bulk = await session.resolveAvatarNames({ ids: manyIds });
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0].startsWith(capUrl)).toBe(true);
    expect(bulk.names[manyIds[0]]).toBe('Aria Starlight');
    expect(bulk.names[manyIds[1]]).toBe('User1');
    expect(bulk.names[manyIds[1]]).not.toContain('Resident');

    // getGroupDetails(members) resolves member names via resolveAvatarNames
    const members = await session.getGroupDetails({
      groupId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      section: 'members',
    });
    expect(members[0].name).toBe('Aria Starlight');
    expect(members[1].name).toBe('User1');

    // runDirectorySearch(people) resolves display names via resolveAvatarNames and strips Resident
    const personId = '11111111-1111-1111-1111-111111111101';
    const personFallbackId = '22222222-2222-2222-2222-222222222202';
    session.bot.agent = { agentID: { toString: () => '99999999-9999-9999-9999-999999999999' } };
    session.bot.currentRegion.circuit = {
      sessionID: { toString: () => '88888888-8888-8888-8888-888888888888' },
      sendMessage: vi.fn(),
      waitForMessage: vi.fn().mockResolvedValue({
        QueryReplies: [
          {
            AgentID: { toString: () => personId, isZero: () => false },
            FirstName: Buffer.from('Aria'),
            LastName: Buffer.from('Resident'),
            Group: Buffer.from(''),
            Online: true,
          },
          {
            AgentID: { toString: () => personFallbackId, isZero: () => false },
            FirstName: Buffer.from('Devon'),
            LastName: Buffer.from('Resident'),
            Group: Buffer.from(''),
            Online: false,
          },
        ],
      }),
    };
    const dir = await session.runDirectorySearch({ category: 'people', query: 'Aria' });
    expect(dir.results).toHaveLength(2);
    expect(dir.results[0].displayName).toBe('Aria Starlight');
    expect(dir.results[1].displayName).not.toContain('Resident');
  });

  it('resolves missing member names in GroupsScreen and renders policy placeholder when unknown', async () => {
    const groupId = '22222222-3333-4444-5555-666666666666';
    const memberKnown = 'aaaaaaaa-1111-1111-1111-111111111111';
    const memberUnknown = 'bbbbbbbb-2222-2222-2222-222222222222';
    const prevGroups = app.groups.getGroups();

    app.groups.replaceGroups([{ id: groupId, name: 'Test Guild', title: 'Member' }]);
    app.groups.replaceMembers(groupId, [
      { id: memberKnown, title: 'Officer', onlineStatus: 'Online' },
      { id: memberUnknown, title: 'Member', onlineStatus: 'Offline' },
    ]);
    vi.spyOn(app, 'loadGroups').mockResolvedValue(app.groups.getGroups());
    vi.spyOn(app, 'loadGroupDetails').mockResolvedValue([]);
    const resolveSpy = vi
      .spyOn(app.inventory, 'resolveAvatarNames')
      .mockResolvedValue({ [memberKnown]: 'Mira Nova' });

    try {
      mounted = await mountScreen(GroupsScreen);
      await flush();
      const guildBtn = buttonByText(mounted.host, /Test Guild/);
      if (guildBtn) await click(guildBtn);
      const membersBtn = buttonByText(mounted.host, /Members/i);
      if (membersBtn) await click(membersBtn);
      await flush();

      expect(resolveSpy).toHaveBeenCalledWith(expect.arrayContaining([memberKnown, memberUnknown]));
      expect(mounted.host.textContent).toContain('Mira Nova');
      const strongs = Array.from(mounted.host.querySelectorAll('strong')).map(
        (el) => el.textContent,
      );
      expect(strongs).toContain('Mira Nova');
      expect(strongs).toContain('—');
      expect(strongs).not.toContain(memberUnknown);
    } finally {
      app.groups.replaceGroups(prevGroups);
    }
  });
});
