import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from 'react';
import CapabilityExplorer from '../../screens/CapabilityExplorer.jsx';
import { EditMemberRolesModal } from '../../screens/LiveScreens.jsx';
import { app } from '../app';
import { slBridge } from '../sl-bridge';
import { SLConnectionFull } from '../sl-connection-full';
import { WorldViewer } from '../world';
import { CapabilitiesManager } from '../phase2/capabilities';
import { GroupsManager } from '../phase2/groups';
import {
  GroupAdminCapabilityService,
  GROUP_POWERS,
} from '../services/group-admin-capability-service';
import { mountScreen, unmount, click, flush } from './ui-helpers';

const require = createRequire(import.meta.url);
const { METHODS, callViewer } = require('../../../core/viewer-api.cjs');
const { ViewerSession, GroupRoleUpdateMessage } = require('../../../core/viewer-session.cjs');
const { UUID } = require('@caspertech/node-metaverse');
const { PacketFlags } = require('@caspertech/node-metaverse/dist/lib/enums/PacketFlags');
const { Subject } = require('rxjs');

const VALID_GROUP_ID = '11111111-2222-3333-4444-555555555555';
const VALID_ROLE_A = 'aaaaaaaa-1111-2222-3333-444444444444';
const VALID_ROLE_B = 'bbbbbbbb-1111-2222-3333-444444444444';
const VALID_MEMBER_ID = 'cccccccc-1111-2222-3333-444444444444';
const VALID_AGENT_ID = 'dddddddd-1111-2222-3333-444444444444';
const VALID_SESSION_ID = 'eeeeeeee-1111-2222-3333-444444444444';

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Backend capability and event queue broker', () => {
  let mounted: any = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    (slBridge as any).connected = false;
    (slBridge as any).sessionId = null;
    app.protocol.capabilities = {};
    app.protocol.seedCapability = null;
    app.capabilities.clearCache();
    app.capabilities.seedUrl = null;
  });

  afterEach(async () => {
    if (mounted) {
      await unmount(mounted);
      mounted = null;
    }
    (slBridge as any).connected = false;
    (slBridge as any).sessionId = null;
  });

  describe('Requirements 1-5: ViewerSession capabilities, diagnostics, and live EEP environment', () => {
    it('counts region.caps.capabilities in getDiagnostics and returns sanitized boolean map in getCapabilities', async () => {
      const session = new ViewerSession(() => undefined);
      const mockCaps = {
        active: true,
        gotSeedCap: true,
        onGotSeedCap: new Subject(),
        eventQueueClient: null,
        agent: {},
        capabilities: {
          EventQueueGet: 'https://sim1234.agni.lindenlab.com:12043/cap/secret-eq-token',
          ExtEnvironment: 'https://sim1234.agni.lindenlab.com:12043/cap/secret-env-token',
          GetTexture: 'https://sim1234.agni.lindenlab.com:12043/cap/secret-tex-token',
        },
      };
      session.bot = {
        currentRegion: {
          regionName: 'Ahern',
          ip: '198.51.100.1',
          port: 13000,
          circuit: { ping: 42, packetLoss: 0, circuitCode: 12345 },
          caps: mockCaps,
        },
      };

      expect(METHODS.has('getCapabilities')).toBe(true);
      const diagnostics = session.getDiagnostics();
      expect(diagnostics.capabilities).toBe(3);

      const caps = await callViewer(session, 'getCapabilities');
      expect(caps).toEqual({
        EventQueueGet: true,
        ExtEnvironment: true,
        GetTexture: true,
      });
      // Secret capability URLs must never appear in serialized capability output
      expect(JSON.stringify(caps)).not.toContain('secret-');
      expect(JSON.stringify(caps)).not.toContain('https://');
    });

    it('emits sanitized capabilities and live environment on onGotSeedCap, EventQueueGet updates, and teleports', async () => {
      const events: Array<{ type: string; data: any }> = [];
      const session = new ViewerSession((type: string, data: any) => events.push({ type, data }));
      const onGotSeedCap = new Subject();
      const envPayload = {
        dayLength: 14400,
        dayOffset: 3600,
        dayCycle: {
          frames: new Map([
            ['sky1', { type: 'sky', sunlightColor: [1, 0.9, 0.8, 1] }],
            ['water1', { type: 'water', waterFogColor: [0.1, 0.2, 0.3, 1] }],
          ]),
        },
      };
      const mockRegion: any = {
        regionName: 'Morris',
        environment: null,
        circuit: {
          sessionID: new UUID(VALID_SESSION_ID),
          sendMessage: vi.fn(),
        },
        caps: {
          gotSeedCap: false,
          onGotSeedCap,
          capabilities: {},
          isCapAvailable: vi.fn(async (name: string) => name === 'ExtEnvironment'),
          capsGetString: vi.fn(async () => null),
          capsGetXML: vi.fn(async () => envPayload),
        },
      };
      session.bot = {
        agent: { agentID: new UUID(VALID_AGENT_ID) },
        currentRegion: mockRegion,
      };

      session.watchRegionCapabilities(mockRegion);

      // Simulate seed capability settlement
      mockRegion.caps.capabilities = {
        EventQueueGet: 'https://sim.example.com/cap/secret-eq',
        ExtEnvironment: 'https://sim.example.com/cap/secret-ext-env',
      };
      mockRegion.caps.gotSeedCap = true;
      mockRegion.caps.capsGetString.mockResolvedValueOnce(envPayload);
      onGotSeedCap.next();
      await flush();

      const capEvents = events.filter((e) => e.type === 'capabilities');
      expect(capEvents.length).toBeGreaterThanOrEqual(1);
      expect(capEvents[capEvents.length - 1].data).toEqual({
        EventQueueGet: true,
        ExtEnvironment: true,
      });

      const envEvents = events.filter((e) => e.type === 'environment');
      expect(envEvents.length).toBeGreaterThanOrEqual(1);
      expect(envEvents[envEvents.length - 1].data).toMatchObject({
        dayLength: 14400,
        dayOffset: 3600,
      });

      // Simulate EventQueueGet environment update
      const envCountBeforeEq = events.filter((e) => e.type === 'environment').length;
      session.handleEventQueueEvents([
        {
          message: 'ExtEnvironment',
          body: {
            dayLength: 7200,
            dayOffset: 1800,
            dayCycle: envPayload.dayCycle,
          },
        },
      ]);
      const envEventsAfterEq = events.filter((e) => e.type === 'environment');
      expect(envEventsAfterEq.length).toBe(envCountBeforeEq + 1);
      expect(envEventsAfterEq[envEventsAfterEq.length - 1].data.dayLength).toBe(7200);

      // Simulate teleportHome re-emitting capabilities and refreshing environment upon arrival
      const capCountBeforeTp = events.filter((e) => e.type === 'capabilities').length;
      mockRegion.caps.capsGetString.mockResolvedValueOnce(envPayload);
      const tpPromise = session.teleportHome();
      session.handleTeleportEvent('finish', { regionName: 'Home Region' });
      await tpPromise;
      await flush();
      expect(events.filter((e) => e.type === 'capabilities').length).toBeGreaterThan(
        capCountBeforeTp,
      );
    });
  });

  describe('Requirements 6-7: SLConnectionFull & LinkpointApp capability lifecycle', () => {
    it('stores boolean capability map, emits capabilities_ready, and skips browser EventQueueGet polling in bridged sessions', async () => {
      const conn = new SLConnectionFull();
      (slBridge as any).connected = true;

      const readySpy = vi.fn();
      conn.on('capabilities_ready', readySpy);

      slBridge.emit('capabilities', {
        EventQueueGet: true,
        ExtEnvironment: true,
        GetTexture: 'https://should-be-sanitized-to-bool',
      });

      expect(conn.capabilities).toEqual({
        EventQueueGet: true,
        ExtEnvironment: true,
        GetTexture: true,
      });
      expect(readySpy).toHaveBeenCalledWith({
        EventQueueGet: true,
        ExtEnvironment: true,
        GetTexture: true,
      });

      // Browser EventQueueGet polling must not start during bridged sessions
      conn.startEventQueue();
      expect(conn.eventQueueRunning).toBe(false);
    });

    it('clears CapabilitiesManager and SLConnectionFull.capabilities on region_changed and logout', () => {
      app.capabilities.setCapability('GetTexture', 'https://sim.example.com/cap/tex');
      app.capabilities.seedUrl = 'https://sim.example.com/cap/seed';
      app.protocol.capabilities = { EventQueueGet: true, GetTexture: true };
      app.protocol.seedCapability = 'https://sim.example.com/cap/seed';

      app.world.emit('region_changed', { name: 'NewRegion', x: 1000, y: 1000 });
      expect(app.capabilities.hasCapability('GetTexture')).toBe(false);
      expect(app.capabilities.seedUrl).toBeNull();
      expect(app.protocol.capabilities).toEqual({});
      expect(app.protocol.seedCapability).toBeNull();

      // Re-seed and verify logout also clears
      app.capabilities.setCapability('FetchInventory2', 'https://sim.example.com/cap/inv');
      app.capabilities.seedUrl = 'https://sim.example.com/cap/seed2';
      app.protocol.capabilities = { FetchInventory2: true };
      app.protocol.seedCapability = 'https://sim.example.com/cap/seed2';

      app.auth.emit('logout');
      expect(app.capabilities.hasCapability('FetchInventory2')).toBe(false);
      expect(app.capabilities.seedUrl).toBeNull();
      expect(app.protocol.capabilities).toEqual({});
      expect(app.protocol.seedCapability).toBeNull();
    });
  });

  describe('Requirement 8: CapabilityExplorer boolean active entries and safe search', () => {
    it('renders boolean true capabilities as ACTIVE with em-dash placeholder and filters safely without throwing', async () => {
      app.protocol.connected = true;
      app.protocol.capabilities = {
        EventQueueGet: true,
        ExtEnvironment: true,
        GetTexture: true,
      };

      mounted = await mountScreen(CapabilityExplorer);
      const host = mounted.host;

      expect(host.querySelector('[data-testid="total-capability-count"]')?.textContent).toContain(
        '3 ACTIVE CAPABILITIES',
      );
      const envItem = host.querySelector('[data-testid="capability-item-ExtEnvironment"]');
      expect(envItem).not.toBeNull();
      expect(envItem?.textContent).toContain('ACTIVE');
      expect(envItem?.querySelector('[data-testid="capability-endpoint"]')?.textContent).toBe('—');

      // Search must not throw TypeError on non-string endpoint values
      const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement;
      await act(async () => {
        setInputValue(searchInput, 'extenv');
      });

      const items = host.querySelectorAll('[data-testid^="capability-item-"]');
      expect(items.length).toBe(1);
      expect(items[0].textContent).toContain('ExtEnvironment');
    });
  });

  describe('Requirements 9-10: GroupRoleUpdate UDP, GroupAdminCapabilityService bridge routing, and batched modifyGroupRole', () => {
    it('dispatches GroupRoleUpdateMessage (0xFFFF017A) with PacketFlags.Reliable from ViewerSession.updateGroupRole', async () => {
      const sentEvents: any[] = [];
      const session = new ViewerSession((type: string, data: any) =>
        sentEvents.push({ type, data }),
      );
      const sendMessage = vi.fn();
      session.bot = {
        agent: { agentID: new UUID(VALID_AGENT_ID) },
        currentRegion: {
          circuit: {
            sessionID: new UUID(VALID_SESSION_ID),
            sendMessage,
          },
        },
      };
      session.identity = { agentId: VALID_AGENT_ID };

      expect(METHODS.has('updateGroupRole')).toBe(true);
      const result = await callViewer(session, 'updateGroupRole', {
        groupId: VALID_GROUP_ID,
        roleId: VALID_ROLE_A,
        name: 'Builders',
        title: 'Master Builder',
        description: 'Builds things',
        powers: GROUP_POWERS.MEMBER_INVITE.bit.toString(),
        updateType: 3,
      });

      expect(result).toMatchObject({
        success: true,
        groupId: VALID_GROUP_ID,
        roleId: VALID_ROLE_A,
        updateType: 3,
        messageId: '0xFFFF017A',
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [msg, flags] = sendMessage.mock.calls[0];
      expect(msg).toBeInstanceOf(GroupRoleUpdateMessage);
      expect(flags).toBe(PacketFlags.Reliable);
      expect(msg.id).toBe(0xffff017a);
      expect(msg.RoleData[0].UpdateType).toBe(3);
      expect(msg.RoleData[0].Name.toString('utf8')).toBe('Builders');
      expect(sentEvents.some((e) => e.type === 'group_role_updated')).toBe(true);
    });

    it('routes GroupAdminCapabilityService mutations over slBridge UDP RPCs when bridged', async () => {
      (slBridge as any).connected = true;
      const capsMgr = new CapabilitiesManager();
      const groupsMgr = new GroupsManager();
      groupsMgr.replaceMembers(VALID_GROUP_ID, [
        { id: VALID_MEMBER_ID, name: 'Test Resident', roleIds: [VALID_ROLE_A] },
      ]);
      const service = new GroupAdminCapabilityService(capsMgr, groupsMgr);

      const updateRoleSpy = vi
        .spyOn(slBridge, 'updateGroupRole')
        .mockResolvedValue({ success: true } as any);
      const modifyRoleSpy = vi
        .spyOn(slBridge, 'modifyGroupRole')
        .mockResolvedValue({ success: true, groupId: VALID_GROUP_ID, changes: [] });
      const ejectSpy = vi
        .spyOn(slBridge, 'ejectGroupMember')
        .mockResolvedValue({ success: true, groupId: VALID_GROUP_ID, memberId: VALID_MEMBER_ID });
      const inviteSpy = vi
        .spyOn(slBridge, 'inviteGroupMember')
        .mockResolvedValue({ success: true, groupId: VALID_GROUP_ID, avatarId: VALID_AGENT_ID });

      expect(service.hasCapability('update_role')).toBe(true);

      await service.createRole(VALID_GROUP_ID, {
        roleId: VALID_ROLE_B,
        name: 'Moderators',
        title: 'Mod',
        powers: GROUP_POWERS.MEMBER_EJECT.bit,
      });
      expect(updateRoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: VALID_GROUP_ID, roleId: VALID_ROLE_B, updateType: 4 }),
      );

      await service.updateRole(VALID_GROUP_ID, VALID_ROLE_B, { name: 'Senior Mods' });
      expect(updateRoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: VALID_GROUP_ID, roleId: VALID_ROLE_B, updateType: 3 }),
      );

      await service.deleteRole(VALID_GROUP_ID, VALID_ROLE_B);
      expect(updateRoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: VALID_GROUP_ID, roleId: VALID_ROLE_B, updateType: 5 }),
      );

      await service.assignMemberRoles(VALID_GROUP_ID, VALID_MEMBER_ID, [VALID_ROLE_B]);
      expect(modifyRoleSpy).toHaveBeenCalledWith({
        groupId: VALID_GROUP_ID,
        changes: [
          { roleId: VALID_ROLE_B, memberId: VALID_MEMBER_ID, change: 0 },
          { roleId: VALID_ROLE_A, memberId: VALID_MEMBER_ID, change: 1 },
        ],
      });

      await service.ejectMember(VALID_GROUP_ID, VALID_MEMBER_ID);
      expect(ejectSpy).toHaveBeenCalledWith({
        groupId: VALID_GROUP_ID,
        memberId: VALID_MEMBER_ID,
      });

      await service.inviteMember(VALID_GROUP_ID, VALID_AGENT_ID, [VALID_ROLE_A]);
      expect(inviteSpy).toHaveBeenCalledWith({
        groupId: VALID_GROUP_ID,
        avatarId: VALID_AGENT_ID,
        roleId: VALID_ROLE_A,
      });
    });

    it('accepts batched changes arrays in LinkpointApp.modifyGroupRole and EditMemberRolesModal without TypeError', async () => {
      (slBridge as any).connected = true;
      const bridgeSpy = vi
        .spyOn(slBridge, 'modifyGroupRole')
        .mockResolvedValue({ success: true, groupId: VALID_GROUP_ID, changes: [] });

      const batch = [
        { roleId: VALID_ROLE_A, memberId: VALID_MEMBER_ID, change: 0 },
        { roleId: VALID_ROLE_B, memberId: VALID_MEMBER_ID, change: 1 },
      ];
      const res = await app.modifyGroupRole(VALID_GROUP_ID, batch);
      expect(res.success).toBe(true);
      expect(res.changes).toEqual(batch);
      expect(bridgeSpy).toHaveBeenCalledWith({
        groupId: VALID_GROUP_ID,
        changes: batch,
      });

      // Also exercise EditMemberRolesModal save flow end-to-end
      bridgeSpy.mockClear();
      const onClose = vi.fn();
      mounted = await mountScreen(() =>
        createElement(EditMemberRolesModal, {
          isOpen: true,
          groupId: VALID_GROUP_ID,
          groupName: 'Test Group',
          member: { id: VALID_MEMBER_ID, name: 'Test Member', roles: [VALID_ROLE_A] },
          roles: [
            { id: VALID_ROLE_A, name: 'Officers' },
            { id: VALID_ROLE_B, name: 'Builders' },
          ],
          onClose,
          V: {},
        }),
      );

      const checkboxes = mounted.host.querySelectorAll('input[type="checkbox"]');
      expect(checkboxes.length).toBe(2);
      // Toggle second role (Builders) on
      await click(checkboxes[1] as HTMLElement);
      const saveBtn = Array.from(mounted.host.querySelectorAll('button')).find((b: any) =>
        b.textContent?.includes('Save'),
      ) as HTMLElement;
      expect(saveBtn).toBeTruthy();
      await click(saveBtn);
      await flush();

      expect(bridgeSpy).toHaveBeenCalledWith({
        groupId: VALID_GROUP_ID,
        changes: [{ roleId: VALID_ROLE_B, memberId: VALID_MEMBER_ID, change: 0 }],
      });
    });
  });

  describe('Requirement 11: WorldViewer.updateParcelProperties bridged routing and LLSD XML serialization', () => {
    it('serializes direct capability POST bodies using LLSD.buildXML instead of JSON.stringify', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => '<llsd><map><key>success</key><boolean>true</boolean></map></llsd>',
      });
      globalThis.fetch = fetchSpy as any;

      const mockProtocol = {
        connected: true,
        agentId: VALID_AGENT_ID,
        sessionId: VALID_SESSION_ID,
        capabilities: {
          ParcelPropertiesUpdate: 'https://sim.example.com/cap/parcel-update',
        },
        sendPacket: vi.fn(),
        on: vi.fn(),
      };
      const viewer = new WorldViewer(mockProtocol);
      viewer.region = { name: 'Ahern', parcel: { LocalID: 7, Name: 'Old' } };

      const ok = await viewer.updateParcelProperties({ localId: 7, name: 'LLSD Parcel' });
      expect(ok).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://sim.example.com/cap/parcel-update');
      expect(init.headers['Content-Type']).toBe('application/llsd+xml');
      expect(init.body).toContain('<llsd>');
      expect(init.body).toContain('<key>Name</key><string>LLSD Parcel</string>');
      expect(init.body.trim().startsWith('{')).toBe(false);
    });

    it('routes bridged boolean capability updates through slBridge.updateParcelProperties', async () => {
      (slBridge as any).connected = true;
      const bridgeSpy = vi
        .spyOn(slBridge, 'updateParcelProperties')
        .mockResolvedValue({ success: true, transport: 'capability' });

      const mockProtocol = {
        connected: true,
        agentId: VALID_AGENT_ID,
        sessionId: VALID_SESSION_ID,
        capabilities: {
          ParcelPropertiesUpdate: true,
        },
        sendPacket: vi.fn(),
        on: vi.fn(),
      };
      const viewer = new WorldViewer(mockProtocol);
      viewer.region = { name: 'Ahern', parcel: { LocalID: 9, Name: 'Old' } };

      const ok = await viewer.updateParcelProperties({ localId: 9, name: 'Bridged Parcel' });
      expect(ok).toBe(true);
      expect(bridgeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ localId: 9, name: 'Bridged Parcel' }),
      );
      expect(mockProtocol.sendPacket).not.toHaveBeenCalled();
      expect(viewer.lastParcelTransport).toBe('capability');
    });
  });
});
