import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { LLQuaternion, MessageIDs, InstantMessageDialog } from '../sl-message-types';
import { EconomyManager } from '../economy-manager';
import {
  serializeParcelBuy,
  serializeParcelBuyPass,
  serializeParcelPropertiesUpdate,
} from '../world';
import {
  serializeGrantUserRightsPacket,
  serializeDeclineTeleportPacket,
} from '../phase2/friends-extended';
import { DirEventsQueryMessage, buildDirFindEventsQueryText } from '../search';
import { validateOutboundUdpPacket } from '../../../server';

const requireCjs = createRequire(import.meta.url);
const { ViewerSession } = requireCjs('../../../core/viewer-session.cjs');
const { declineLure, declineInventoryOffer, PendingInteractions } = requireCjs(
  '../../../core/sl-interactions.cjs',
);
const slActions = requireCjs('../../../core/sl-actions.cjs');
const { UUID } = requireCjs('@caspertech/node-metaverse');

const AGENT_ID = '11111111-2222-3333-4444-555555555555';
const SESSION_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OTHER_ID = '99999999-8888-7777-6666-555555555555';
const TYPING_ANIM_UUID = 'c541c47f-e0c0-058b-ad1a-d6ae3a4584d9';

describe('Canonical UDP Serializers & Verification Suite', () => {
  describe('1. Spatial Typing: ChatFromViewer (Low 80) + AgentAnimation (High 5)', () => {
    it('ViewerSession.sendTypingState sends canonical ChatFromViewer (types 4/5) and AgentAnimation (typing anim UUID)', async () => {
      const sendMessage = vi.fn();
      const session = new ViewerSession(() => undefined);
      session.identity = { agent_id: AGENT_ID };
      session.bot = {
        agent: { agentID: new UUID(AGENT_ID) },
        currentRegion: {
          circuit: {
            sessionID: new UUID(SESSION_ID),
            sendMessage,
          },
        },
      };

      await session.sendTypingState({ isTyping: true });
      expect(sendMessage).toHaveBeenCalledTimes(2);

      const [startChat, startChatFlags] = sendMessage.mock.calls[0];
      expect(startChat.name).toBe('ChatFromViewer');
      expect(startChat.id).toBe(0xffff0050);
      expect(startChat.ChatData.Type).toBe(4); // CHAT_TYPE_START
      expect(startChat.ChatData.Channel).toBe(0);
      expect(startChatFlags).toBe(0x40);

      const [startAnim, startAnimFlags] = sendMessage.mock.calls[1];
      expect(startAnim.name).toBe('AgentAnimation');
      expect(startAnim.id).toBe(5);
      expect(startAnim.AnimationList[0].AnimID.toString()).toBe(TYPING_ANIM_UUID);
      expect(startAnim.AnimationList[0].StartAnim).toBe(true);
      expect(startAnimFlags).toBe(0x40);

      sendMessage.mockClear();
      await session.sendTypingState({ isTyping: false });
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage.mock.calls[0][0].ChatData.Type).toBe(5); // CHAT_TYPE_STOP
      expect(sendMessage.mock.calls[1][0].AnimationList[0].StartAnim).toBe(false);
    });
  });

  describe('2. DirFindQuery (Low 31, 0xFFFF001F) for Events Search', () => {
    it('encodes pipe-delimited <date>|<category>|<searchText> with DirFindFlags.DateEvents (32)', () => {
      expect(buildDirFindEventsQueryText('Live Jazz', 'u', 20).toString('utf8')).toBe(
        'u|20|Live Jazz\0',
      );
      const msg = new DirEventsQueryMessage({
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        queryText: 'Live Jazz',
        category: 20,
        dateText: 'u',
      });
      expect(msg.name).toBe('DirFindQuery');
      expect(msg.id).toBe(0xffff001f);
      expect(msg.QueryData.QueryFlags & 32).toBe(32);
      expect(msg.QueryData.QueryText[msg.QueryData.QueryText.length - 1]).toBe(0);
    });
  });

  describe('3. 6-byte UDP Packet Header & Canonical Wire Layouts', () => {
    it('MoneyTransferRequest (0xFFFF0137) passes /api/udp-proxy validation', () => {
      const econ = new EconomyManager();
      const packet = econ.serializeMoneyTransferRequest({
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        destinationId: OTHER_ID,
        amount: 500,
        transactionType: 5001,
        description: 'Tip',
      });
      expect(validateOutboundUdpPacket(packet)).toEqual({
        valid: true,
        wireId: 0xffff0137,
        name: 'MoneyTransferRequest',
      });
    });

    it('ParcelBuyPass (0xFFFF00CE), ParcelBuy (0xFFFF00D5), and ParcelPropertiesUpdate (0xFFFF00C6) pass /api/udp-proxy validation', () => {
      const passPkt = serializeParcelBuyPass({
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        localId: 12,
      });
      expect(validateOutboundUdpPacket(passPkt)).toEqual({
        valid: true,
        wireId: 0xffff00ce,
        name: 'ParcelBuyPass',
      });

      const buyPkt = serializeParcelBuy({
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        groupId: OTHER_ID,
        localId: 12,
        price: 1000,
        area: 512,
      });
      expect(validateOutboundUdpPacket(buyPkt)).toEqual({
        valid: true,
        wireId: 0xffff00d5,
        name: 'ParcelBuy',
      });

      const updatePkt = serializeParcelPropertiesUpdate({
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        localId: 12,
        name: 'Home',
        desc: 'Cozy spot',
      });
      expect(validateOutboundUdpPacket(updatePkt)).toEqual({
        valid: true,
        wireId: 0xffff00c6,
        name: 'ParcelPropertiesUpdate',
      });
    });

    it('GrantUserRights (0xFFFF0140) includes U8 count=1 and passes /api/udp-proxy validation', () => {
      const pkt = serializeGrantUserRightsPacket(AGENT_ID, SESSION_ID, OTHER_ID, 0x7);
      expect(pkt.payload.length).toBe(63);
      expect(pkt.payload[42]).toBe(1);
      expect(validateOutboundUdpPacket(pkt.payload)).toEqual({
        valid: true,
        wireId: 0xffff0140,
        name: 'GrantUserRights',
      });
    });

    it('TeleportCancel (0xFFFF0048) includes 6-byte header and passes /api/udp-proxy validation', () => {
      const pkt = serializeDeclineTeleportPacket(AGENT_ID, SESSION_ID);
      expect(pkt.payload.length).toBe(42);
      expect(validateOutboundUdpPacket(pkt.payload)).toEqual({
        valid: true,
        wireId: 0xffff0048,
        name: 'TeleportCancel',
      });
    });
  });

  describe('4. Inventory & Lure Decline Dialog Codes', () => {
    it('declineInventoryOffer uses dialog 6 (InventoryDeclined) for agent offers and dialog 11 (TaskInventoryDeclined) for task offers', async () => {
      const pending = new PendingInteractions();
      const sendImprovedInstantMessage = vi.fn().mockResolvedValue(undefined);
      const bot = { clientCommands: { comms: { sendImprovedInstantMessage } } };

      const agentOfferId = pending.add('inventory-offer', {
        from: OTHER_ID,
        requestID: SESSION_ID,
        fromTask: false,
      });
      await declineInventoryOffer(bot, pending, { id: agentOfferId });
      expect(sendImprovedInstantMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ dialog: InstantMessageDialog.INVENTORY_DECLINED }),
      );

      const taskOfferId = pending.add('inventory-offer', {
        from: OTHER_ID,
        requestID: SESSION_ID,
        fromTask: true,
      });
      await declineInventoryOffer(bot, pending, { id: taskOfferId });
      expect(sendImprovedInstantMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ dialog: InstantMessageDialog.TASK_INVENTORY_DECLINED }),
      );
    });

    it('declineLure uses dialog 24 (LURE_DECLINED) and never sends TeleportCancel', async () => {
      const pending = new PendingInteractions();
      const sendImprovedInstantMessage = vi.fn().mockResolvedValue(undefined);
      const bot = { clientCommands: { comms: { sendImprovedInstantMessage } } };
      const id = pending.add('lure', { from: OTHER_ID, sessionID: SESSION_ID });
      await declineLure(bot, pending, { id });
      expect(sendImprovedInstantMessage).toHaveBeenCalledWith(
        expect.objectContaining({ dialog: InstantMessageDialog.LURE_DECLINED }),
      );
    });
  });

  describe('5. LLQuaternion.unpack & sl-actions.cjs PacketFlags.Reliable (0x40)', () => {
    it('LLQuaternion.unpack reads 12 bytes (3x Float32 LE) and reconstructs unit w >= 0', () => {
      const buf = new ArrayBuffer(12);
      const view = new DataView(buf);
      view.setFloat32(0, 0.5, true);
      view.setFloat32(4, 0.5, true);
      view.setFloat32(8, 0.5, true);

      const q = LLQuaternion.unpack(buf);
      expect(q.x).toBeCloseTo(0.5, 5);
      expect(q.y).toBeCloseTo(0.5, 5);
      expect(q.z).toBeCloseTo(0.5, 5);
      expect(q.w).toBeCloseTo(0.5, 5);

      expect(() => LLQuaternion.unpack(new ArrayBuffer(8))).toThrow(RangeError);
    });

    it('sl-actions.cjs sends PacketFlags.Reliable (0x40), never 0x01', async () => {
      const sendMessage = vi.fn();
      const bot = {
        agent: { agentID: new UUID(AGENT_ID) },
        currentRegion: {
          circuit: {
            sessionID: new UUID(SESSION_ID),
            sendMessage,
          },
        },
      };
      await slActions.linkObjects(bot, { objectLocalIds: [101, 102] });
      expect(sendMessage).toHaveBeenCalled();
      expect(sendMessage.mock.calls[0][1]).toBe(0x40);
    });
  });

  describe('6. /api/udp-proxy Outbound Packet Validation', () => {
    it('rejects packets shorter than 7 bytes or with invalid flag bits', () => {
      expect(validateOutboundUdpPacket(Buffer.alloc(6)).valid).toBe(false);
      // Low nibble flag 0x01 is invalid
      const badFlag = Buffer.from([0x01, 0, 0, 0, 1, 0, 0x04]);
      expect(validateOutboundUdpPacket(badFlag).valid).toBe(false);
    });

    it('rejects fabricated/untracked opcodes (e.g. 0xFFFF0100, 0xFFFF0101, 0xFFFF0016, 0xFFFF01A2)', () => {
      for (const badId of [0xffff0100, 0xffff0101, 0xffff0016, 0xffff01a2]) {
        const buf = Buffer.alloc(16);
        buf[0] = 0x40;
        buf.writeUInt32BE(badId >>> 0, 6);
        const res = validateOutboundUdpPacket(buf);
        expect(res.valid).toBe(false);
      }
    });

    it('rejects Trusted (sim-only) opcodes like RegionHandshake (0xFFFF0094)', () => {
      const buf = Buffer.alloc(16);
      buf[0] = 0x40;
      buf.writeUInt32BE(MessageIDs.REGION_HANDSHAKE >>> 0, 6);
      const res = validateOutboundUdpPacket(buf);
      expect(res.valid).toBe(false);
      expect(res.reason).toMatch(/Disallowed outbound UDP opcode/);
    });

    it('rejects Zerocoded (0x80) flag on Unencoded messages like GroupTitleUpdate (0xFFFF0179)', () => {
      const buf = Buffer.alloc(16);
      buf[0] = 0xc0; // Zerocoded | Reliable
      buf.writeUInt32BE(MessageIDs.GROUP_TITLE_UPDATE >>> 0, 6);
      const res = validateOutboundUdpPacket(buf);
      expect(res.valid).toBe(false);
      expect(res.reason).toMatch(/Zerocoded flag.*Unencoded/);
    });

    it('accepts zero-coded Zerocoded messages like ChatFromViewer (0xFFFF0050)', () => {
      // 0xFF 0xFF 0x00 0x50 zero-coded -> 0xFF 0xFF 0x00 0x01 0x50
      const buf = Buffer.from([0xc0, 0, 0, 0, 1, 0, 0xff, 0xff, 0x00, 0x01, 0x50, 0x00, 0x04]);
      const res = validateOutboundUdpPacket(buf);
      expect(res).toEqual({
        valid: true,
        wireId: 0xffff0050,
        name: 'ChatFromViewer',
      });
    });
  });
});
