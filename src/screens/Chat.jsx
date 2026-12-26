import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import { useApp } from '../context/AppContext.jsx';
import Icon from '../components/Icon.jsx';
import AccessibleChatLog from '../components/AccessibleChatLog.jsx';
import { app } from '../linkpoint/app';
import { liveRegionAnnouncer } from '../services/LiveRegionAnnouncer';

export default function Chat() {
  const { V, t } = useTheme();
  const { state, actions } = useApp();
  const [messages, setMessages] = useState(() => [...app.chat.messages]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const messagesEndRef = useRef(null);
  const connected = app.auth.isLoggedIn();

  // Auto-Reply / Away Message state
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(() => app.chat.isAutoReplyEnabled());
  const [awayMessage, setAwayMessage] = useState(() => app.chat.getAwayMessage());
  const [showAwaySettings, setShowAwaySettings] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [voice, setVoice] = useState({
    state: app.voice.state,
    muted: app.voice.muted,
    message: '',
  });
  const [activeSpeakers, setActiveSpeakers] = useState({});
  const [typingUsers, setTypingUsers] = useState(() => app.chat?.getTypingUsers?.() || []);

  useEffect(() => {
    const updateTyping = () => setTypingUsers(app.chat?.getTypingUsers?.() || []);
    app.chat?.on?.('typing_updated', updateTyping);
    app.chat?.on?.('user_typing', updateTyping);
    return () => {
      app.chat?.off?.('typing_updated', updateTyping);
      app.chat?.off?.('user_typing', updateTyping);
    };
  }, []);

  useEffect(() => {
    const updateVoice = (next) => setVoice((current) => ({ ...current, ...next }));
    const updateSpeaking = (data) => {
      const map = {};
      if (Array.isArray(data?.speakers)) {
        data.speakers.forEach((s) => {
          if (s.speaking) map[s.id] = s;
        });
      }
      setActiveSpeakers(map);
    };

    app.voice.on('state', updateVoice);
    app.voice.on('speaking', updateSpeaking);
    return () => {
      app.voice.off('state', updateVoice);
      app.voice.off('speaking', updateSpeaking);
    };
  }, []);

  // Active sub-tab from navigation (LOCAL, IM, GROUP)
  const activeTab = state.tabs?.Chat || 'LOCAL';

  // Selected contact for IMs
  const [selectedContact, setSelectedContact] = useState(() => state.chip || '');

  // Update selected contact if chip changes
  useEffect(() => {
    if (state.chip) {
      setSelectedContact(state.chip);
    }
  }, [state.chip]);

  useEffect(() => {
    const refresh = () => setMessages([...app.chat.messages]);
    const onAutoReplyChange = (cfg) => {
      setAutoReplyEnabled(cfg.enabled);
      setAwayMessage(cfg.awayMessage);
    };

    app.chat.on('message_received', refresh);
    app.chat.on('message_sent', refresh);
    app.chat.on('auto_reply_changed', onAutoReplyChange);

    return () => {
      app.chat.off('message_received', refresh);
      app.chat.off('message_sent', refresh);
      app.chat.off('auto_reply_changed', onAutoReplyChange);
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, activeTab, selectedContact]);

  // Friends and IM Threads for Contact Picker
  const [friends, setFriends] = useState(() => app.friends.getFriends());
  useEffect(() => {
    const refreshFriends = () => setFriends(app.friends.getFriends());
    app.friends.on('friend_added', refreshFriends);
    app.friends.on('friend_updated', refreshFriends);
    app.friends.on('friend_removed', refreshFriends);
    return () => {
      app.friends.off('friend_added', refreshFriends);
      app.friends.off('friend_updated', refreshFriends);
      app.friends.off('friend_removed', refreshFriends);
    };
  }, []);
  const imThreads = useMemo(() => app.chat.getIMThreads(), [messages]);

  // Groups for the group picker: known group records plus any group that has already spoken to us.
  const [knownGroups, setKnownGroups] = useState(() => app.groups.getGroups());
  useEffect(() => {
    if (activeTab !== 'GROUP') return undefined;
    let cancelled = false;
    Promise.resolve(app.loadGroups())
      .then((list) => {
        if (!cancelled) setKnownGroups(Array.isArray(list) ? list : app.groups.getGroups());
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeTab, connected]);
  const groupOptions = useMemo(() => {
    const byId = new Map(
      knownGroups.filter((g) => g?.id).map((g) => [g.id, { id: g.id, name: g.name || 'Group' }]),
    );
    for (const m of messages) {
      if (m.type === 'group' && m.groupId && !byId.has(m.groupId))
        byId.set(m.groupId, { id: m.groupId, name: m.groupName || 'Group' });
    }
    return Array.from(byId.values());
  }, [knownGroups, messages]);
  const [selectedGroup, setSelectedGroup] = useState('');
  const [groupQuery, setGroupQuery] = useState('');
  useEffect(() => {
    if (!selectedGroup && groupOptions.length === 1) setSelectedGroup(groupOptions[0].id);
  }, [groupOptions, selectedGroup]);
  useEffect(() => {
    if (activeTab !== 'GROUP' || !state.chip) return;
    const requested = groupOptions.find(
      (group) => group.id === state.chip || group.name === state.chip,
    );
    if (requested) setSelectedGroup(requested.id);
  }, [activeTab, groupOptions, state.chip]);
  const matchingGroups = useMemo(() => {
    const needle = groupQuery.trim().toLocaleLowerCase();
    return needle
      ? groupOptions.filter((group) => group.name.toLocaleLowerCase().includes(needle))
      : groupOptions;
  }, [groupOptions, groupQuery]);

  // Filter messages based on activeTab
  const visibleMessages = useMemo(() => {
    const myId = app.auth.user?.id;
    return messages.filter((m) => {
      if (activeTab === 'LOCAL') {
        return m.type !== 'im' && m.type !== 'group';
      }
      if (activeTab === 'IM') {
        if (m.type !== 'im') return false;
        if (!selectedContact) return true; // Show all IMs if no contact picked
        const targetClean = selectedContact.toLowerCase().trim();
        const matchesSender =
          (m.sender || '').toLowerCase().trim() === targetClean || m.senderId === selectedContact;
        const matchesRecipient =
          (m.recipientName || '').toLowerCase().trim() === targetClean ||
          m.recipientId === selectedContact;
        return matchesSender || matchesRecipient;
      }
      if (activeTab === 'GROUP') {
        return m.type === 'group' && (!selectedGroup || m.groupId === selectedGroup);
      }
      return true;
    });
  }, [messages, activeTab, selectedContact, selectedGroup]);

  const handleToggleAutoReply = () => {
    const next = !autoReplyEnabled;
    app.chat.setAutoReplyEnabled(next);
    setAutoReplyEnabled(next);
    liveRegionAnnouncer.announce(
      next ? 'Away auto-reply enabled' : 'Away auto-reply disabled',
      'polite',
    );
  };

  const handleSaveAwayMessage = (e) => {
    e.preventDefault();
    app.chat.setAwayMessage(awayMessage);
    setSavedNotice(true);
    liveRegionAnnouncer.announce('Away message saved', 'polite');
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleResetRecipients = () => {
    app.chat.clearAutoReplyRecipients();
    setSavedNotice(true);
    liveRegionAnnouncer.announce('Cleared replied contacts memory', 'polite');
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const resolveIMTarget = (contact, friendsList, threads) => {
    let targetId = contact;
    let targetName = contact;
    const matchedFriend = friendsList.find(
      (f) => f.id === contact || f.name?.toLowerCase() === contact.toLowerCase(),
    );
    if (matchedFriend) {
      targetId = matchedFriend.id;
      targetName = matchedFriend.name;
    } else {
      const matchedThread = threads.find(
        (t) => t.contactId === contact || t.contactName?.toLowerCase() === contact.toLowerCase(),
      );
      if (matchedThread) {
        targetId = matchedThread.contactId;
        targetName = matchedThread.contactName;
      }
    }
    return { targetId, targetName };
  };

  const activeTypingText = useMemo(() => {
    if (!typingUsers.length) return '';
    if (activeTab === 'IM') {
      if (!selectedContact) return '';
      const target = resolveIMTarget(selectedContact, friends, imThreads);
      const isTargetTyping = typingUsers.some(
        (u) =>
          u.userId === target.targetId ||
          u.name?.toLowerCase() === target.targetName?.toLowerCase() ||
          u.name?.toLowerCase() === selectedContact.toLowerCase(),
      );
      return isTargetTyping ? `${target.targetName || selectedContact} is typing…` : '';
    } else if (activeTab === 'LOCAL') {
      const names = typingUsers.map((u) => u.name || 'Resident');
      if (names.length === 1) return `${names[0]} is typing…`;
      if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
      return `${names.length} residents are typing…`;
    }
    return '';
  }, [typingUsers, activeTab, selectedContact, friends, imThreads]);

  // Typing indicator state and helpers
  const isTypingRef = useRef(false);
  const typingTimeoutRef = useRef(null);
  const activeTypingTargetRef = useRef(null);

  const stopTypingTimer = () => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
  };

  const sendTypingSignal = useCallback(
    (isTyping, targetOverride = null) => {
      const target = targetOverride || {
        tab: activeTab,
        recipientId:
          activeTab === 'IM' ? resolveIMTarget(selectedContact, friends, imThreads).targetId : null,
      };

      if (isTyping) {
        isTypingRef.current = true;
        activeTypingTargetRef.current = target;
        if (target.tab === 'LOCAL') {
          app.chat.sendTypingState(true);
        } else if (target.tab === 'IM' && target.recipientId) {
          app.chat.sendIMTypingState(target.recipientId, true);
        }
      } else {
        if (!isTypingRef.current && !targetOverride) return;
        isTypingRef.current = false;
        const currentTarget = targetOverride || activeTypingTargetRef.current || target;
        if (currentTarget?.tab === 'LOCAL') {
          app.chat.sendTypingState(false);
        } else if (currentTarget?.tab === 'IM' && currentTarget?.recipientId) {
          app.chat.sendIMTypingState(currentTarget.recipientId, false);
        }
        activeTypingTargetRef.current = null;
      }
    },
    [activeTab, selectedContact, friends, imThreads],
  );

  useEffect(() => {
    return () => {
      if (isTypingRef.current && activeTypingTargetRef.current) {
        stopTypingTimer();
        sendTypingSignal(false, activeTypingTargetRef.current);
      }
    };
  }, [activeTab, selectedContact, sendTypingSignal]);

  const handleInputChange = (e) => {
    const val = e.target.value;
    setDraft(val);

    if (!connected) return;

    if (!val.trim()) {
      stopTypingTimer();
      sendTypingSignal(false);
      return;
    }

    if (!isTypingRef.current) {
      sendTypingSignal(true);
    }

    stopTypingTimer();
    typingTimeoutRef.current = setTimeout(() => {
      sendTypingSignal(false);
    }, 5000);
  };

  const send = async (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    if (!connected) return setError('Chat is unavailable while disconnected.');
    stopTypingTimer();
    sendTypingSignal(false);
    setSending(true);
    setError('');

    try {
      if (activeTab === 'IM') {
        const { targetId, targetName } = resolveIMTarget(selectedContact, friends, imThreads);

        if (!targetId) {
          throw new Error('Please select a friend or recipient to send an Instant Message.');
        }

        await app.chat.sendInstantMessage(targetId, text, targetName);
      } else if (activeTab === 'GROUP') {
        const group = groupOptions.find((g) => g.id === selectedGroup);
        if (!group) throw new Error('Select a group above before sending a group message.');
        await app.chat.sendGroupMessage(group.id, text, group.name);
      } else {
        await app.chat.sendMessage(text, 0, 1);
      }

      setDraft('');
      setMessages([...app.chat.messages]);
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Message could not be sent.';
      setError(msg);
      liveRegionAnnouncer.announce(msg, 'assertive');
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="chat-container"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--chat-bg-scrim, ' + V.bg + ')',
        color: 'var(--chat-text, ' + V.ink + ')',
      }}
    >
      {/* Auto-Reply / Away Message Controls Header */}
      <div
        style={{
          padding: '8px 12px',
          background: V.surf,
          borderBottom: `1px solid ${V.outv}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2
              style={{
                fontSize: '11px',
                fontWeight: 700,
                margin: 0,
                color: autoReplyEnabled ? '#eab308' : V.ink2,
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Icon name="clock" size={13} />
              AWAY AUTO-REPLY: {autoReplyEnabled ? 'ON' : 'OFF'}
            </h2>
            {autoReplyEnabled && (
              <span
                style={{
                  fontSize: '10px',
                  padding: '1px 6px',
                  borderRadius: V.rs,
                  background: 'rgba(234, 179, 8, 0.15)',
                  color: '#eab308',
                  border: '1px solid rgba(234, 179, 8, 0.3)',
                }}
              >
                ACTIVE
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={handleToggleAutoReply}
              style={{
                padding: '3px 8px',
                fontSize: '10px',
                fontWeight: 700,
                background: autoReplyEnabled ? '#eab308' : V.bg,
                color: autoReplyEnabled ? '#000' : V.ink,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                cursor: 'pointer',
              }}
              title="Toggle Auto-Reply on incoming IMs"
            >
              {autoReplyEnabled ? 'DISABLE AWAY' : 'SET AWAY'}
            </button>
            <button
              type="button"
              onClick={() => setShowAwaySettings(!showAwaySettings)}
              style={{
                padding: '3px 8px',
                fontSize: '10px',
                background: V.bg,
                color: V.pri,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                cursor: 'pointer',
              }}
              title="Configure custom away message"
            >
              {showAwaySettings ? 'HIDE AWAY CONFIG' : 'CONFIG AWAY MSG'}
            </button>
          </div>
        </div>

        {/* Collapsible Away Message Configuration */}
        {showAwaySettings && (
          <form
            onSubmit={handleSaveAwayMessage}
            style={{
              marginTop: 4,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '8px',
              background: V.bg,
              borderRadius: V.rs,
              border: `1px solid ${V.outv}`,
            }}
          >
            <label
              htmlFor="chat-away-message-input"
              style={{ fontSize: '11px', fontWeight: 600, color: V.ink }}
            >
              Custom 'Away' Message for incoming IMs:
            </label>
            <textarea
              id="chat-away-message-input"
              value={awayMessage}
              onChange={(e) => setAwayMessage(e.target.value)}
              rows={2}
              placeholder="Enter custom away message..."
              style={{
                width: '100%',
                padding: '6px 8px',
                fontSize: '12px',
                fontFamily: t.font,
                background: V.surf,
                color: V.ink,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                resize: 'vertical',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="submit"
                  style={{
                    padding: '4px 10px',
                    fontSize: '11px',
                    fontWeight: 700,
                    background: V.pri,
                    color: V.onpri,
                    border: 0,
                    borderRadius: V.rs,
                    cursor: 'pointer',
                  }}
                >
                  SAVE AWAY MESSAGE
                </button>
                <button
                  type="button"
                  onClick={handleResetRecipients}
                  style={{
                    padding: '4px 8px',
                    fontSize: '10px',
                    background: V.surf,
                    color: V.ink2,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                    cursor: 'pointer',
                  }}
                  title="Clear already-replied contact memory so they receive the notice again"
                >
                  CLEAR REPLIED CONTACTS
                </button>
              </div>
              {savedNotice && (
                <span style={{ fontSize: '10px', color: V.pri, fontWeight: 600 }}>SAVED!</span>
              )}
            </div>
          </form>
        )}

        {/* Group Selector (When GROUP tab is active) */}
        {activeTab === 'GROUP' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(120px, .7fr) minmax(160px, 1fr)',
              alignItems: 'center',
              gap: 7,
              paddingBottom: 2,
            }}
          >
            <label style={{ position: 'relative' }}>
              <span className="sr-only">Search group conversations</span>
              <Icon
                name="search"
                size={13}
                style={{ position: 'absolute', left: 8, top: 8, color: V.ink2 }}
              />
              <input
                value={groupQuery}
                onChange={(event) => setGroupQuery(event.target.value)}
                placeholder="Find a group…"
                style={{
                  boxSizing: 'border-box',
                  width: '100%',
                  height: 30,
                  padding: '0 8px 0 27px',
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  background: V.bg,
                  color: V.ink,
                  fontSize: 11,
                }}
              />
            </label>
            {groupOptions.length === 0 && (
              <span style={{ fontSize: '10px', color: V.ink2 }}>
                No groups available on this connection.
              </span>
            )}
            {groupOptions.length > 0 && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: V.ink2 }}>TO</span>
                <select
                  aria-label="Group conversation"
                  value={selectedGroup}
                  onChange={(event) => {
                    setSelectedGroup(event.target.value);
                    actions?.setChip(event.target.value);
                  }}
                  style={{
                    width: '100%',
                    minWidth: 0,
                    height: 30,
                    padding: '0 8px',
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                    background: V.bg,
                    color: V.ink,
                    fontSize: 11,
                  }}
                >
                  <option value="">Choose a group</option>
                  {matchingGroups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {/* Instant Messenger Contact Selector & Voice Call Bar (When IM tab is active) */}
        {activeTab === 'IM' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '4px 8px',
                background: V.bg,
                borderRadius: V.rs,
                border: `1px solid ${V.outv}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon
                  name={voice.muted ? 'mic-off' : 'mic'}
                  size={13}
                  style={{
                    color: voice.state === 'connected' ? (voice.muted ? V.err : V.pri) : V.ink2,
                  }}
                />
                <span style={{ fontSize: '10px', fontWeight: 700, color: V.ink }}>
                  IM CALL:{' '}
                  {voice.state === 'connected'
                    ? voice.muted
                      ? 'MUTED'
                      : 'LIVE'
                    : voice.state === 'connecting'
                      ? 'CONNECTING...'
                      : 'OFF'}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {voice.state === 'connected' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => app.voice.setMuted(!voice.muted)}
                      style={{
                        padding: '2px 8px',
                        fontSize: '10px',
                        fontWeight: 700,
                        background: voice.muted ? V.pri : V.surf,
                        color: voice.muted ? V.onpri : V.ink,
                        border: `1px solid ${V.outv}`,
                        borderRadius: V.rs,
                        cursor: 'pointer',
                      }}
                    >
                      {voice.muted ? 'UNMUTE MIC' : 'MUTE MIC'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void app.voice.disconnect()}
                      style={{
                        padding: '2px 6px',
                        fontSize: '10px',
                        background: 'transparent',
                        color: V.err,
                        border: `1px solid ${V.err}`,
                        borderRadius: V.rs,
                        cursor: 'pointer',
                      }}
                    >
                      END CALL
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!connected}
                    onClick={() =>
                      void app.voice.connect({ grid: app.auth.user?.grid }).catch(() => {})
                    }
                    style={{
                      padding: '2px 8px',
                      fontSize: '10px',
                      fontWeight: 700,
                      background: V.pri,
                      color: V.onpri,
                      border: 0,
                      borderRadius: V.rs,
                      cursor: 'pointer',
                    }}
                  >
                    START VOICE CALL
                  </button>
                )}
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                overflowX: 'auto',
                paddingTop: 2,
                paddingBottom: 2,
              }}
            >
              <span style={{ fontSize: '10px', fontWeight: 700, color: V.ink2, flexShrink: 0 }}>
                RECIPIENT:
              </span>
              <button
                type="button"
                aria-pressed={!selectedContact}
                onClick={() => {
                  setSelectedContact('');
                  actions?.setChip('');
                }}
                style={{
                  minHeight: 24,
                  minWidth: 24,
                  padding: '4px 8px',
                  alignItems: 'center',
                  boxSizing: 'border-box',
                  fontSize: '10px',
                  borderRadius: V.rs,
                  border: `1px solid ${!selectedContact ? V.pri : V.outv}`,
                  background: !selectedContact ? V.pri : V.bg,
                  color: !selectedContact ? V.onpri : V.ink,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                ALL CONVERSATIONS
              </button>
              {friends.map((f) => {
                const isSelected = selectedContact === f.name || selectedContact === f.id;
                const isOnline = f.onlineStatus === 'online';
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedContact(f.name);
                      actions?.setChip(f.name);
                    }}
                    style={{
                      position: 'relative',
                      minHeight: 24,
                      minWidth: 24,
                      padding: '4px 8px',
                      alignItems: 'center',
                      boxSizing: 'border-box',
                      fontSize: '10px',
                      borderRadius: V.rs,
                      border: `1px solid ${isSelected ? V.pri : V.outv}`,
                      background: isSelected ? V.pri : V.bg,
                      color: isSelected ? V.onpri : V.ink,
                      cursor: 'pointer',
                      display: 'flex',
                      gap: 4,
                      flexShrink: 0,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 6,
                        height: 6,
                        boxSizing: 'border-box',
                        borderRadius: '50%',
                        background: isOnline ? '#22c55e' : 'transparent',
                        border: isOnline ? 'none' : '1.5px solid #6b7280',
                        flexShrink: 0,
                      }}
                    />
                    {f.name}
                    <span className="sr-only">{isOnline ? ' (online)' : ' (offline)'}</span>
                  </button>
                );
              })}
              {imThreads
                .filter(
                  (t) => !friends.some((f) => f.id === t.contactId || f.name === t.contactName),
                )
                .map((t) => {
                  const isSelected =
                    selectedContact === t.contactName || selectedContact === t.contactId;
                  return (
                    <button
                      key={t.contactId}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedContact(t.contactName);
                        actions?.setChip(t.contactName);
                      }}
                      style={{
                        minHeight: 24,
                        minWidth: 24,
                        padding: '4px 8px',
                        alignItems: 'center',
                        boxSizing: 'border-box',
                        fontSize: '10px',
                        borderRadius: V.rs,
                        border: `1px solid ${isSelected ? V.pri : V.outv}`,
                        background: isSelected ? V.pri : V.bg,
                        color: isSelected ? V.onpri : V.ink,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {t.contactName}
                    </button>
                  );
                })}
            </div>
          </div>
        )}
      </div>

      {/* Messages Transcript */}
      <AccessibleChatLog
        messages={visibleMessages}
        variant="embedded"
        activeTab={activeTab}
        ariaLabel={`${activeTab} chat transcript`}
        emptyStateMessage={
          connected
            ? activeTab === 'IM'
              ? selectedContact
                ? `No Instant Messages yet with ${selectedContact}.`
                : 'No Instant Messages yet. Pick a resident above to start an IM.'
              : activeTab === 'GROUP'
                ? selectedGroup
                  ? `No messages yet in ${groupOptions.find((group) => group.id === selectedGroup)?.name || 'this group'}.`
                  : 'Choose a group above to open its conversation.'
                : 'Listening to live Second Life region chat…'
            : 'Connect to a grid to chat.'
        }
      />

      {/* Chat Send Input Form */}
      <form
        onSubmit={send}
        style={{ padding: 12, borderTop: `1px solid ${V.outv}`, background: V.surf }}
      >
        {activeTypingText && (
          <div
            role="status"
            aria-live="polite"
            style={{
              color: V.info,
              marginBottom: 6,
              fontSize: '11px',
              fontStyle: 'italic',
              display: 'flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: V.info,
                display: 'inline-block',
              }}
            />
            <span>{activeTypingText}</span>
          </div>
        )}
        {error && (
          <div role="alert" style={{ color: V.err, marginBottom: 7, fontSize: '12px' }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          <label htmlFor="chat-input" className="sr-only">
            {activeTab === 'IM'
              ? `Instant message ${selectedContact || 'resident'}`
              : activeTab === 'GROUP'
                ? 'Message group chat'
                : 'Message local chat'}
          </label>
          <input
            id="chat-input"
            value={draft}
            onChange={handleInputChange}
            disabled={!connected || sending}
            placeholder={
              !connected
                ? 'Disconnected'
                : activeTab === 'IM'
                  ? selectedContact
                    ? `Instant Message to ${selectedContact}…`
                    : 'Select a friend above or enter message…'
                  : activeTab === 'GROUP'
                    ? selectedGroup
                      ? `Message ${groupOptions.find((group) => group.id === selectedGroup)?.name || 'group'}…`
                      : 'Select a group above…'
                    : 'Say to nearby region…'
            }
            autoComplete="off"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 44,
              padding: '0 12px',
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              background: V.bg,
              color: V.ink,
              fontSize: 16,
            }}
          />
          <button
            type="submit"
            disabled={!connected || !draft.trim() || sending}
            aria-label={
              activeTab === 'IM'
                ? 'Send Instant Message'
                : activeTab === 'GROUP'
                  ? 'Send group message'
                  : 'Send local chat'
            }
            style={{
              width: 48,
              border: 0,
              borderRadius: V.rs,
              background: V.pri,
              color: V.onpri,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="send" size={19} />
          </button>
        </div>
      </form>
    </div>
  );
}
