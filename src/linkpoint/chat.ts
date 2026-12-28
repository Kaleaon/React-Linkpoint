/**
 * Linkpoint PWA - Chat Module
 */

import { Utils } from './utils';
import { isFabricatedContact, purgeFabricatedMessages } from './fabricated-data';
import { ChatProtocolAdapter } from './chat-protocol-adapter';
import { ChatType } from './sl-message-types';
import { CHAT_SOURCE, type RlvHandler } from './rlv-handler';
import { RLV_STRINGS } from './rlv-data';
import type { GestureRuntimeEngine } from './gesture-runtime-engine';

export interface AutoReplyConfig {
  enabled: boolean;
  awayMessage: string;
}

export class ChatManager extends Utils.EventEmitter {
  public protocol: any;
  public adapter: ChatProtocolAdapter;
  public auth: any;
  public messages: any[] = [];
  /** Our own outgoing local chat awaiting the simulator's echo, so it is logged once. */
  private pendingEchoes: { text: string; until: number }[] = [];
  public maxMessages: number = 1000;
  private historyLoggingEnabled = true;
  private messageFilter: ((message: any) => boolean) | null = null;

  setMessageFilter(filter: (message: any) => boolean) {
    this.messageFilter = filter;
  }

  /** RLV: object commands are consumed, restricted chat and IMs are filtered, and what is said is limited. Null turns it off. */
  setRlv(rlv: RlvHandler | null) {
    this.rlv = rlv;
  }
  private rlv: RlvHandler | null = null;
  private gestureEngine: GestureRuntimeEngine | null = null;
  private chatCommandsEnabled: boolean = true;

  /** Attach the gesture runtime engine to evaluate outbound chat triggers on channel 0. */
  setGestureEngine(engine: GestureRuntimeEngine | null) {
    this.gestureEngine = engine;
  }

  getGestureEngine(): GestureRuntimeEngine | null {
    return this.gestureEngine;
  }

  setChatCommandsEnabled(enabled: boolean) {
    this.chatCommandsEnabled = Boolean(enabled);
  }

  isChatCommandsEnabled(): boolean {
    return this.chatCommandsEnabled;
  }
  public autoReplyEnabled: boolean = false;
  public awayMessage: string =
    'I am currently away. Your message has been received and I will reply as soon as possible.';
  private autoReplyRecipients: Set<string> = new Set();
  public openSessions: Map<string, { contactId: string; contactName: string; openedAt: number }> =
    new Map();
  public closedSessions: Set<string> = new Set();

  constructor(protocolManager: any, authManager: any) {
    super();
    this.adapter =
      protocolManager instanceof ChatProtocolAdapter
        ? protocolManager
        : new ChatProtocolAdapter(protocolManager);
    this.protocol = this.adapter.protocol || protocolManager;
    this.auth = authManager;
  }

  init() {
    if (this.protocol && typeof this.protocol.on === 'function') {
      this.protocol.on('ChatFromSimulator', (data: any) => this.handleIncomingMessage(data));
      this.protocol.on('chat', (data: any) => this.handleIncomingMessage(data));
      this.protocol.on('im', (data: any) => this.handleIncomingMessage({ ...data, type: 'im' }));
      this.protocol.on('typing', (data: any) => this.handleTypingEvent(data));
      this.protocol.on('im_typing', (data: any) => this.handleTypingEvent(data));
    }
    this.loadSessions();
    this.loadChatHistory();
    this.loadAutoReplyConfig();
  }

  loadSessions() {
    this.emit('chat_loading_start');
    try {
      const savedOpen = Utils.storage.get('linkpoint_open_im_sessions', null);
      if (Array.isArray(savedOpen)) {
        const real = savedOpen.filter(
          (s: any) =>
            s &&
            typeof s.contactName === 'string' &&
            !isFabricatedContact(s.contactId, s.contactName),
        );
        this.openSessions = new Map(real.map((s: any) => [s.contactName.toLowerCase().trim(), s]));
        if (real.length !== savedOpen.length) this.saveSessions();
      }
      const savedClosed = Utils.storage.get('linkpoint_closed_im_sessions', null);
      if (Array.isArray(savedClosed)) {
        this.closedSessions = new Set(savedClosed.map((n: string) => n.toLowerCase().trim()));
      }
      const count = this.openSessions.size;
      const status = count > 0 ? 'ready' : 'empty';
      this.emit('chat_loading_end', { itemCount: count, status });
    } catch (err) {
      this.emit('chat_loading_error', { error: err instanceof Error ? err.message : String(err) });
      this.emit('chat_loading_end', { itemCount: 0, status: 'error' });
    }
  }

  saveSessions() {
    try {
      Utils.storage.set('linkpoint_open_im_sessions', Array.from(this.openSessions.values()));
      Utils.storage.set('linkpoint_closed_im_sessions', Array.from(this.closedSessions.values()));
    } catch {
      // Storage error ignored
    }
  }

  openSession(contactName: string, contactId?: string) {
    if (!contactName) return;
    const cleanName = contactName.trim();
    const key = cleanName.toLowerCase();
    this.closedSessions.delete(key);
    this.openSessions.set(key, {
      contactId: contactId || cleanName,
      contactName: cleanName,
      openedAt: Date.now(),
    });
    this.saveSessions();
    this.emit('sessions_changed');
  }

  closeSession(contactName: string) {
    if (!contactName) return;
    const key = contactName.toLowerCase().trim();
    this.closedSessions.add(key);
    this.openSessions.delete(key);
    this.saveSessions();
    this.emit('sessions_changed');
  }

  isSessionInUse(contactName: string): boolean {
    if (!contactName) return false;
    const key = contactName.toLowerCase().trim();
    if (this.closedSessions.has(key)) return false;
    if (this.openSessions.has(key)) return true;
    return this.messages.some((m) => {
      if (m.type !== 'im') return false;
      const s = (m.sender || '').toLowerCase().trim();
      const r = (m.recipientName || '').toLowerCase().trim();
      return s === key || r === key;
    });
  }

  markMessagesAsRead(contactName: string) {
    if (!contactName) return;
    const key = contactName.toLowerCase().trim();
    let updated = false;
    for (const m of this.messages) {
      if (
        m.type === 'im' &&
        (m.sender?.toLowerCase().trim() === key || m.senderId === contactName)
      ) {
        if (m.unread) {
          m.unread = false;
          updated = true;
        }
      }
    }
    if (updated) {
      this.saveChatHistory();
      this.emit('message_received', {});
    }
  }

  setAutoReplyEnabled(enabled: boolean) {
    this.autoReplyEnabled = Boolean(enabled);
    if (!this.autoReplyEnabled) {
      this.autoReplyRecipients.clear();
    }
    this.saveAutoReplyConfig();
    this.emit('auto_reply_changed', {
      enabled: this.autoReplyEnabled,
      awayMessage: this.awayMessage,
    });
  }

  isAutoReplyEnabled(): boolean {
    return this.autoReplyEnabled;
  }

  setAwayMessage(message: string) {
    const trimmed = typeof message === 'string' ? message.trim() : '';
    this.awayMessage = trimmed || 'I am currently away.';
    this.saveAutoReplyConfig();
    this.emit('auto_reply_changed', {
      enabled: this.autoReplyEnabled,
      awayMessage: this.awayMessage,
    });
  }

  getAwayMessage(): string {
    return this.awayMessage;
  }

  clearAutoReplyRecipients() {
    this.autoReplyRecipients.clear();
  }

  hasAutoRepliedTo(senderId: string): boolean {
    return this.autoReplyRecipients.has(senderId);
  }

  saveAutoReplyConfig() {
    Utils.storage.set('linkpoint_auto_reply_config', {
      enabled: this.autoReplyEnabled,
      awayMessage: this.awayMessage,
    });
  }

  loadAutoReplyConfig() {
    const config = Utils.storage.get('linkpoint_auto_reply_config', null);
    if (config) {
      if (typeof config.enabled === 'boolean') {
        this.autoReplyEnabled = config.enabled;
      }
      if (typeof config.awayMessage === 'string' && config.awayMessage.trim()) {
        this.awayMessage = config.awayMessage;
      }
    }
  }

  private typingSentOverride: boolean | null = null;
  private typingUsers: Map<string, { isTyping: boolean; name?: string; timestamp: number }> =
    new Map();
  private typingTimers: Map<string, any> = new Map();

  public handleTypingEvent(data: any) {
    const userId = data?.agentId || data?.fromId || data?.senderId;
    if (!userId) return;
    const isTyping = Boolean(
      data?.isTyping ??
      (data?.dialog === 41 || data?.chatType === 4 || data?.type === 'typing_start'),
    );
    const name = data?.fromName || data?.name || data?.sender || 'Resident';

    if (this.typingTimers.has(userId)) {
      clearTimeout(this.typingTimers.get(userId));
      this.typingTimers.delete(userId);
    }

    if (isTyping) {
      this.typingUsers.set(userId, { isTyping: true, name, timestamp: Date.now() });
      const timer = setTimeout(() => {
        this.typingUsers.delete(userId);
        this.typingTimers.delete(userId);
        this.emit('user_typing', { userId, name, isTyping: false });
        this.emit('typing_updated', this.getTypingUsers());
      }, 5000);
      this.typingTimers.set(userId, timer);
    } else {
      this.typingUsers.delete(userId);
    }

    this.emit('user_typing', { userId, name, isTyping });
    this.emit('typing_updated', this.getTypingUsers());
  }

  public getTypingUsers(): Array<{ userId: string; name: string }> {
    const now = Date.now();
    const active: Array<{ userId: string; name: string }> = [];
    for (const [userId, info] of this.typingUsers.entries()) {
      if (now - info.timestamp > 5000) {
        this.typingUsers.delete(userId);
        if (this.typingTimers.has(userId)) {
          clearTimeout(this.typingTimers.get(userId));
          this.typingTimers.delete(userId);
        }
      } else {
        active.push({ userId, name: info.name || 'Resident' });
      }
    }
    return active;
  }

  setTypingSentEnabled(enabled: boolean) {
    this.typingSentOverride = Boolean(enabled);
  }

  isTypingSentEnabled(): boolean {
    if (this.typingSentOverride !== null) {
      return this.typingSentOverride;
    }
    try {
      const settings = Utils.storage.get('linkpoint_viewer_settings', null);
      if (settings?.toggles && typeof settings.toggles.typingSent === 'boolean') {
        return settings.toggles.typingSent;
      }
    } catch {
      // Ignore storage errors
    }
    return true;
  }

  async sendTypingState(isTyping: boolean, recipientId?: string): Promise<void> {
    if (recipientId) {
      return this.sendIMTypingState(recipientId, isTyping);
    }
    if (!this.auth?.isLoggedIn()) return;
    if (!this.isTypingSentEnabled()) return;
    if (this.rlv?.isEnabled() && !this.rlv.canSendTypingStart()) return;

    try {
      await this.adapter.sendTypingState(isTyping);
    } catch (error) {
      console.warn('[ChatManager] Failed to send spatial typing state:', error);
    }
  }

  async sendIMTypingState(recipientId: string, isTyping: boolean): Promise<void> {
    if (!recipientId) return;
    if (!this.auth?.isLoggedIn()) return;
    if (!this.isTypingSentEnabled()) return;
    if (
      this.rlv?.isEnabled() &&
      (!this.rlv.canSendTypingStart() || !this.rlv.canSendIM(recipientId))
    ) {
      return;
    }

    try {
      await this.adapter.sendIMTypingState(recipientId, isTyping);
    } catch (error) {
      console.warn(`[ChatManager] Failed to send IM typing state for ${recipientId}:`, error);
    }
  }

  async sendMessage(
    message: string,
    channel: number = 0,
    type: ChatType = ChatType.NORMAL,
    options?: { skipGestureTriggers?: boolean },
  ) {
    if (!message.trim()) throw new Error('Message cannot be empty');
    if (!this.auth.isLoggedIn()) throw new Error('Not connected to a grid');

    // Forward outbound public spatial chat streams to the gesture runtime engine for trigger matching
    if (
      !options?.skipGestureTriggers &&
      channel === 0 &&
      (type === ChatType.WHISPER || type === ChatType.NORMAL || type === ChatType.SHOUT) &&
      this.gestureEngine &&
      this.chatCommandsEnabled &&
      (!this.rlv?.isEnabled() || this.rlv.canPlayGestures())
    ) {
      const triggerResult = this.gestureEngine.processOutboundChat(message, { channel, type });
      if (triggerResult.triggered) {
        this.emit('gesture_triggered', {
          matchedGestureIds: triggerResult.matchedGestureIds,
          consumed: triggerResult.consumed,
          text: triggerResult.text,
        });
      }
      if (triggerResult.consumed) {
        return;
      }
      message = triggerResult.text;
    }

    // RLV decides what actually leaves the avatar: filtered, redirected to a channel, or not at all
    if (this.rlv?.isEnabled() && type !== ChatType.START && type !== ChatType.STOP) {
      const prepared = this.rlv.prepareOutgoingChat(message, type, channel);
      if (!prepared) return;
      message = prepared.text;
      type = prepared.type as ChatType;
      if (!message.trim() && channel === 0) return;
    }

    const echo = type === ChatType.START ? null : { text: message, until: Date.now() + 15000 };
    if (echo) this.pendingEchoes.push(echo);
    try {
      await this.adapter.sendSpatialChat(message, channel, type);

      const messageData = {
        id: Utils.generateUUID(),
        sender:
          typeof this.auth.getUserDisplayName === 'function'
            ? this.auth.getUserDisplayName()
            : this.auth.user?.fullName || this.auth.user?.username || 'Me',
        senderId: this.auth.user?.id,
        text: message,
        timestamp: Date.now(),
        type: type === 4 ? 'im' : 'local',
      };

      this.addMessage(messageData);
      this.emit('message_sent', messageData);
    } catch (error) {
      if (echo) this.pendingEchoes = this.pendingEchoes.filter((e) => e !== echo);
      console.error('Error sending message:', error);
      throw error;
    }
  }

  async sendInstantMessage(
    recipientId: string,
    message: string,
    recipientName: string = 'Resident',
  ) {
    if (!message.trim()) throw new Error('Message cannot be empty');
    if (!recipientId) throw new Error('Recipient ID required');
    if (!this.auth.isLoggedIn()) throw new Error('Not connected to a grid');
    if (this.rlv?.isEnabled() && !this.rlv.canSendIM(recipientId))
      throw new Error(RLV_STRINGS.blockedGeneric);

    try {
      const result = await this.adapter.sendDirectIM(recipientId, message, recipientName);

      const messageData = {
        id: Utils.generateUUID(),
        sender:
          typeof this.auth.getUserDisplayName === 'function'
            ? this.auth.getUserDisplayName()
            : this.auth.user?.fullName || this.auth.user?.username || 'Me',
        senderId: this.auth.user?.id,
        recipientId,
        recipientName,
        text: message,
        timestamp: Date.now(),
        type: 'im',
        queued: result.queued,
      };

      this.addMessage(messageData);
      this.emit('message_sent', messageData);
      return messageData;
    } catch (error) {
      console.error('Error sending instant message:', error);
      throw error;
    }
  }

  async sendGroupMessage(groupId: string, message: string, groupName: string = 'Group') {
    if (!message.trim()) throw new Error('Message cannot be empty');
    if (!groupId) throw new Error('Group ID required');
    if (!this.auth.isLoggedIn()) throw new Error('Not connected to a grid');

    try {
      if (
        typeof this.protocol?.sendGroupMessage !== 'function' &&
        typeof this.protocol?.sendImprovedInstantMessage !== 'function' &&
        !this.adapter.isTransportAvailable()
      ) {
        throw new Error('Group chat is unavailable on this connection');
      }
      await this.adapter.sendGroupChat(groupId, message, groupName);

      const messageData = {
        id: Utils.generateUUID(),
        sender:
          typeof this.auth.getUserDisplayName === 'function'
            ? this.auth.getUserDisplayName()
            : this.auth.user?.fullName || this.auth.user?.username || 'Me',
        senderId: this.auth.user?.id,
        groupId,
        groupName,
        text: message,
        timestamp: Date.now(),
        type: 'group',
      };

      this.addMessage(messageData);
      this.emit('message_sent', messageData);
      return messageData;
    } catch (error) {
      console.error('Error sending group message:', error);
      throw error;
    }
  }

  getIMThreads(): Array<{
    contactId: string;
    contactName: string;
    lastMessage: string;
    timestamp: number;
    unreadCount: number;
  }> {
    const threadMap = new Map<
      string,
      {
        contactId: string;
        contactName: string;
        lastMessage: string;
        timestamp: number;
        unreadCount: number;
      }
    >();
    const myId = this.auth?.user?.id;

    for (const msg of this.messages) {
      if (msg.type !== 'im') continue;
      const isOutgoing = Boolean(myId && msg.senderId === myId);
      const contactId = isOutgoing
        ? msg.recipientId || msg.recipientName || 'unknown'
        : msg.senderId || msg.sender || 'unknown';
      const contactName = isOutgoing ? msg.recipientName || 'Resident' : msg.sender || 'Resident';
      const key = contactName.toLowerCase().trim();

      if (this.closedSessions.has(key)) continue;

      const isUnread = Boolean(!isOutgoing && msg.unread);
      const existing = threadMap.get(key);
      if (!existing) {
        threadMap.set(key, {
          contactId,
          contactName,
          lastMessage: msg.text || '',
          timestamp: msg.timestamp || Date.now(),
          unreadCount: isUnread ? 1 : 0,
        });
      } else {
        if ((msg.timestamp || 0) >= existing.timestamp) {
          existing.lastMessage = msg.text || '';
          existing.timestamp = msg.timestamp || existing.timestamp;
        }
        if (isUnread) {
          existing.unreadCount = (existing.unreadCount || 0) + 1;
        }
      }
    }

    // Also include explicitly opened sessions that haven't exchanged messages yet
    for (const [key, session] of this.openSessions.entries()) {
      if (this.closedSessions.has(key)) continue;
      if (!threadMap.has(key)) {
        threadMap.set(key, {
          contactId: session.contactId,
          contactName: session.contactName,
          lastMessage: 'Active conversation session',
          timestamp: session.openedAt,
          unreadCount: 0,
        });
      }
    }

    return Array.from(threadMap.values()).sort((a, b) => b.timestamp - a.timestamp);
  }

  getConversations(): any[] {
    return this.getIMThreads();
  }

  getIMMessages(contactId?: string): any[] {
    const myId = this.auth?.user?.id;
    return this.messages.filter((m) => {
      if (m.type !== 'im') return false;
      if (!contactId) return true;
      const cid = contactId.toLowerCase().trim();
      const sender = (m.sender || '').toLowerCase().trim();
      const rec = (m.recipientName || '').toLowerCase().trim();
      return (
        (m.senderId === contactId && m.senderId !== myId) ||
        m.recipientId === contactId ||
        sender === cid ||
        rec === cid
      );
    });
  }

  async handleIncomingMessage(data: any): Promise<void> {
    const chatTypeNum = Number(data.chatType);
    const dialogNum = Number(data.dialog);
    if (
      chatTypeNum === 4 ||
      chatTypeNum === 5 ||
      dialogNum === 41 ||
      dialogNum === 42 ||
      chatTypeNum === 41 ||
      chatTypeNum === 42
    ) {
      const isTyping = chatTypeNum === 4 || dialogNum === 41 || chatTypeNum === 41;
      const senderId = data.fromId || data.from || data.OwnerID || data.senderId;
      const senderName = data.fromName || data.FromName || data.sender || 'Resident';
      this.handleTypingEvent({
        agentId: senderId,
        fromName: senderName,
        isTyping,
      });
      const isSpatialTyping = chatTypeNum === 4 || chatTypeNum === 5;
      if (isSpatialTyping && this.auth?.app?.world?.setTyping) {
        this.auth.app.world.setTyping(senderId, isTyping);
      }
      return;
    }

    const isGroup = data.type === 'group' || data.chatType === 'group' || data.chatType === 9;
    const isIM =
      !isGroup &&
      (data.type === 'im' ||
        data.chatType === 'im' ||
        data.chatType === 4 ||
        data.dialog !== undefined);
    const senderId = data.fromId || data.from || data.OwnerID || data.senderId;
    const msgText = data.message || data.Message || data.text || '';
    const senderName = data.fromName || data.FromName || data.sender || 'Unknown';
    const isScriptError = Boolean(
      data.isScriptError ||
      data.chatType === 6 ||
      data.channel === 2147483647 ||
      msgText.includes('Script run-time error') ||
      msgText.includes('Stack-Heap Collision'),
    );
    if (isScriptError && msgText) {
      this.emit('script_debug', {
        objectId: senderId ? String(senderId) : senderName,
        objectName: senderName,
        ownerName: String(data.ownerName || data.OwnerName || ''),
        channel: Number.isFinite(Number(data.channel)) ? Number(data.channel) : 0x7fffffff,
        message: msgText,
        timestamp: Number.isFinite(Number(data.timestamp)) ? Number(data.timestamp) : Date.now(),
      });
    }
    const isObject = Boolean(
      data.sourceType === 2 ||
      data.sourceType === 'object' ||
      isScriptError ||
      senderName.startsWith('[') ||
      senderName.includes('HUD') ||
      senderName === 'av',
    );

    // RLV: object commands (llOwnerSay "@...") are never shown, and restricted chat is filtered before it is displayed
    let rlvText = msgText;
    let rlvName = senderName;
    if (this.rlv?.isEnabled()) {
      const chatType = Number(data.chatType);
      if (!isIM && !isGroup && this.rlv.handleObjectChat(String(senderId || ''), msgText, chatType))
        return;
      if (isIM) rlvText = this.rlv.filterIncomingIM(String(senderId || ''), msgText);
      else if (!isGroup) {
        const filtered = this.rlv.filterIncomingChat({
          fromId: String(senderId || ''),
          fromName: senderName,
          text: msgText,
          chatType: Number.isFinite(chatType) ? chatType : 1,
          sourceType: isObject
            ? CHAT_SOURCE.OBJECT
            : typeof data.sourceType === 'number'
              ? data.sourceType
              : CHAT_SOURCE.AGENT,
        });
        if (filtered.text === null) return;
        rlvText = filtered.text;
        rlvName = filtered.fromName ?? senderName;
      }
    }

    // The simulator echoes our own local chat back, possibly before sendMessage has returned.
    const myId = this.auth?.user?.id;
    if (senderId && this.typingUsers.has(senderId)) {
      this.handleTypingEvent({ agentId: senderId, isTyping: false });
    }
    if (!isIM && !isGroup && myId && senderId === myId) {
      const now = Date.now();
      this.pendingEchoes = this.pendingEchoes.filter((e) => e.until > now);
      const at = this.pendingEchoes.findIndex((e) => e.text === msgText);
      if (at !== -1) {
        this.pendingEchoes.splice(at, 1);
        return;
      }
    }

    const offlineFlag = Number(data.offline) > 0 || data.offline === true ? 1 : 0;

    const messageData = {
      id: data.id || Utils.generateUUID(),
      sender: rlvName,
      senderId,
      ownerId: data.ownerId,
      groupId: data.groupId,
      groupName: data.groupName,
      text: rlvText,
      timestamp: data.timestamp || Date.now(),
      type: isGroup ? 'group' : isIM ? 'im' : data.chatType || data.type || 'local',
      offline: offlineFlag,
      isObject,
      isScriptError,
      sourceType: isObject ? 2 : data.sourceType || 1,
      channel: data.channel ?? 0,
    };

    if (this.messageFilter && !this.messageFilter(messageData)) return;
    this.addMessage(messageData);
    this.emit('message_received', messageData);

    // Auto-reply logic for incoming live IMs (never auto-reply to stored offline IM deliveries)
    if (isIM && !offlineFlag && this.autoReplyEnabled && this.awayMessage && senderId) {
      const myId = this.auth?.user?.id;
      // Do not reply to messages sent by our own avatar
      if (!myId || senderId !== myId) {
        await this.triggerAutoReply(senderId, messageData.sender);
      }
    }
  }

  async triggerAutoReply(recipientId: string, recipientName: string) {
    if (!recipientId || this.autoReplyRecipients.has(recipientId)) {
      return;
    }
    if (this.rlv?.isEnabled() && !this.rlv.canSendIM(recipientId)) {
      return;
    }

    this.autoReplyRecipients.add(recipientId);

    const replyText = `[Auto-Response] ${this.awayMessage}`;
    try {
      await this.adapter.sendDirectIM(recipientId, replyText, recipientName);

      const autoReplyMessage = {
        id: Utils.generateUUID(),
        sender:
          typeof this.auth?.getUserDisplayName === 'function'
            ? this.auth.getUserDisplayName()
            : this.auth?.user?.fullName || this.auth?.user?.username || 'Me',
        senderId: this.auth?.user?.id,
        recipientId,
        recipientName,
        text: replyText,
        timestamp: Date.now(),
        type: 'im',
        isAutoReply: true,
      };

      this.addMessage(autoReplyMessage);
      this.emit('auto_reply_sent', autoReplyMessage);
      this.emit('message_sent', autoReplyMessage);
    } catch (error) {
      console.warn('[ChatManager] Failed to dispatch auto-reply:', error);
    }
  }

  addMessage(messageData: any) {
    if (messageData.type === 'im') {
      const myId = this.auth?.user?.id;
      const isOutgoing = Boolean(myId && messageData.senderId === myId);
      const contactName = isOutgoing ? messageData.recipientName : messageData.sender;
      if (contactName) {
        const clean = contactName.trim();
        this.closedSessions.delete(clean.toLowerCase());
        this.openSessions.set(clean.toLowerCase(), {
          contactId: isOutgoing ? messageData.recipientId || clean : messageData.senderId || clean,
          contactName: clean,
          openedAt: messageData.timestamp || Date.now(),
        });
        this.saveSessions();
      }
    }
    this.messages.push(messageData);
    if (this.messages.length > this.maxMessages) this.messages.shift();
    this.saveChatHistory();
  }

  setHistoryLoggingEnabled(enabled: boolean) {
    this.historyLoggingEnabled = Boolean(enabled);
    if (!this.historyLoggingEnabled) Utils.storage.remove('linkpoint_chat_history');
  }

  saveChatHistory() {
    if (!this.historyLoggingEnabled) return;
    Utils.storage.set('linkpoint_chat_history', this.messages.slice(-150));
  }

  loadChatHistory() {
    const saved = Utils.storage.get('linkpoint_chat_history', null);
    if (!Array.isArray(saved)) return;
    const { messages, removed } = purgeFabricatedMessages(saved);
    this.messages = messages;
    // Earlier builds seeded invented conversations into the saved history.
    // Drop them from storage too, so they cannot come back on the next load.
    if (removed) this.saveChatHistory();
  }

  clearHistory() {
    this.messages = [];
    this.openSessions.clear();
    this.closedSessions.clear();
    this.saveSessions();
    this.saveChatHistory();
    this.emit('history_cleared');
    this.emit('sessions_changed');
  }
}
