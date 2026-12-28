import { useEffect, useMemo, useRef, useState } from 'react';
import { app } from '../linkpoint/app.ts';
import { slBridge } from '../linkpoint/sl-bridge.ts';
import { Utils } from '../linkpoint/utils.ts';
import { MuteFlag, MuteType } from '../linkpoint/mute-list.ts';
import Icon from '../components/Icon.jsx';
import CrystalLoader from '../components/CrystalLoader.jsx';
import AccessibleButton from '../components/AccessibleButton.jsx';
import SkeletonLoader from '../components/SkeletonLoader.jsx';
import SyncActionButton from '../components/SyncActionButton.tsx';
import SecondaryViewLoader from '../components/SecondaryViewLoader';
import CollapsibleSystemDetails from '../components/CollapsibleSystemDetails';
import GroupAdminFloater from '../components/GroupAdminFloater.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { useApp } from '../context/AppContext.jsx';
import Radar from './Radar.jsx';
import ContactsScreen from './ContactsScreen.jsx';
import CalendarScreen from './CalendarScreen.jsx';
import FocusTrap from '../components/FocusTrap.jsx';
import FocusRing from '../components/FocusRing';
import { GROUP_POWERS, hasGroupPower } from '../linkpoint/phase2/groups.ts';
import { CreateGroupNoticeModal } from '../components/CreateGroupNoticeModal.jsx';

function Empty({ icon, children }) {
  return (
    <div className="honest-empty">
      <Icon name={icon} size={30} />
      <p>{children}</p>
    </div>
  );
}

function Rows({ rows, icon = 'circle' }) {
  return (
    <div className="live-list">
      {rows.map((row) => (
        <div className="inventory-row" key={row.id || row.name || row.title}>
          <Icon name={row.icon || icon} size={17} />
          <div>
            <strong>{row.name || row.title || row.id}</strong>
            {row.meta || row.message ? <small>{row.meta || row.message}</small> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

export function FriendContactInspector({ friend, onClose, onStartIm, V, t }) {
  if (friend && !app.contacts.has(friend.id)) {
    app.contacts.saveFriends([friend]);
  }
  const contact = app.contacts.get(friend.id);
  const [noteText, setNoteText] = useState(() => contact?.note || '');
  const [linkInputs, setLinkInputs] = useState({});
  const [linkErrors, setLinkErrors] = useState({});
  const [permissions, setPermissions] = useState(() => friend?.permissions || {});

  useEffect(() => {
    setPermissions(friend?.permissions || {});
  }, [friend?.id, friend?.permissions]);

  useEffect(() => {
    if (!friend?.id) return;
    const onRightsUpdated = (data) => {
      if (data && (data.friendId === friend.id || data.targetId === friend.id)) {
        setPermissions(data.permissions || {});
      }
    };
    app.friends?.on?.('friend_rights_updated', onRightsUpdated);
    app.friends?.on?.('friend_updated', onRightsUpdated);
    return () => {
      app.friends?.removeListener?.('friend_rights_updated', onRightsUpdated);
      app.friends?.removeListener?.('friend_updated', onRightsUpdated);
    };
  }, [friend?.id]);

  const togglePermission = (key) => {
    const updated = {
      ...permissions,
      [key]: !permissions[key],
    };
    setPermissions(updated);
    app.friends?.setFriendPermissions?.(friend.id, updated);
  };

  useEffect(() => {
    setNoteText(contact?.note || '');
  }, [friend.id, contact?.note]);

  useEffect(() => {
    if (!contact) return;
    if (noteText === contact.note) return;
    const timer = setTimeout(() => {
      try {
        app.contacts.setNote(friend.id, noteText);
      } catch (err) {
        console.warn('Auto-save note failed:', err);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [friend.id, noteText, contact?.note]);

  const saveLink = (service) => {
    const val = linkInputs[service] || '';
    const res = app.contacts.setLink(friend.id, service, val);
    setLinkErrors((prev) => ({ ...prev, [service]: res.ok ? '' : res.error }));
    if (res.ok) setLinkInputs((prev) => ({ ...prev, [service]: '' }));
  };

  const removeLink = (service) => {
    app.contacts.removeLink(friend.id, service);
  };

  return (
    <aside
      className="record-detail contact-inspector-drawer"
      style={{
        background: V.surf,
        borderColor: V.outv,
        padding: 12,
        borderRadius: V.rs,
        border: `1px solid ${V.outv}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: '15px' }}>{friend.name}</h2>
        <button
          className="detail-close"
          onClick={onClose}
          aria-label="Close friend details"
          style={{
            background: 'none',
            border: 0,
            color: V.ink2,
            fontSize: '20px',
            cursor: 'pointer',
          }}
        >
          ×
        </button>
      </div>

      <dl style={{ margin: 0, fontSize: '12px' }}>
        <dt style={{ fontWeight: 700, color: V.ink2 }}>Status</dt>
        <dd
          style={{
            margin: '0 0 6px 0',
            color: friend.onlineStatus === 'online' ? '#22c55e' : V.ink2,
            textTransform: 'capitalize',
          }}
        >
          {friend.onlineStatus || 'offline'}
        </dd>
        <dt style={{ fontWeight: 700, color: V.ink2, marginBottom: 4 }}>Permissions</dt>
        <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label
            htmlFor={`inspector-perm-online-${friend.id}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
              fontSize: '12px',
            }}
          >
            <input
              type="checkbox"
              id={`inspector-perm-online-${friend.id}`}
              name="canSeeOnline"
              aria-label="canSeeOnline"
              checked={Boolean(permissions.canSeeOnline)}
              onChange={() => togglePermission('canSeeOnline')}
            />
            <span>See online status</span>
          </label>
          <label
            htmlFor={`inspector-perm-map-${friend.id}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
              fontSize: '12px',
            }}
          >
            <input
              type="checkbox"
              id={`inspector-perm-map-${friend.id}`}
              name="canSeeOnMap"
              aria-label="canSeeOnMap"
              checked={Boolean(permissions.canSeeOnMap)}
              onChange={() => togglePermission('canSeeOnMap')}
            />
            <span>Map location</span>
          </label>
          <label
            htmlFor={`inspector-perm-modify-${friend.id}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
              fontSize: '12px',
            }}
          >
            <input
              type="checkbox"
              id={`inspector-perm-modify-${friend.id}`}
              name="canModifyObjects"
              aria-label="canModifyObjects"
              checked={Boolean(permissions.canModifyObjects)}
              onChange={() => togglePermission('canModifyObjects')}
            />
            <span>Modify objects</span>
          </label>
        </dd>
      </dl>

      <CollapsibleSystemDetails summary="Developer Details" ariaLabel="Developer Details">
        <dl style={{ margin: 0, fontSize: '11px' }}>
          <dt style={{ fontWeight: 700, color: V.ink2 }}>Resident UUID</dt>
          <dd style={{ margin: 0, wordBreak: 'break-all', fontFamily: 'monospace' }}>
            {friend.id}
          </dd>
        </dl>
      </CollapsibleSystemDetails>

      <div style={{ borderTop: `1px solid ${V.outv}`, paddingTop: 8 }}>
        <label
          htmlFor={`inspector-note-${friend.id}`}
          style={{
            display: 'block',
            fontSize: '10.5px',
            fontWeight: 700,
            color: V.ink2,
            marginBottom: 4,
          }}
        >
          NOTES (AUTO-SAVED)
        </label>
        <textarea
          id={`inspector-note-${friend.id}`}
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          placeholder="Add notes for this contact..."
          maxLength={1000}
          rows={2}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '6px',
            fontSize: '12px',
            background: V.bg,
            color: V.ink,
            border: `1px solid ${V.outv}`,
            borderRadius: V.rs,
            resize: 'vertical',
          }}
        />
      </div>

      <div style={{ borderTop: `1px solid ${V.outv}`, paddingTop: 8 }}>
        <span
          style={{
            display: 'block',
            fontSize: '10.5px',
            fontWeight: 700,
            color: V.ink2,
            marginBottom: 6,
          }}
        >
          SOCIAL & WEB LINKS
        </span>
        {[
          { service: 'telegram', label: 'Telegram', placeholder: '@username or t.me link' },
          { service: 'discord', label: 'Discord', placeholder: 'user id or username' },
          { service: 'web', label: 'Website', placeholder: 'https://...' },
        ].map(({ service, label, placeholder }) => {
          const current = contact?.links?.find((l) => l.service === service);
          return (
            <div key={service} style={{ marginBottom: 6 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '11px',
                  marginBottom: 2,
                }}
              >
                <span style={{ fontWeight: 600 }}>{label}:</span>
                {current ? (
                  current.url ? (
                    <a
                      href={current.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: V.pri }}
                    >
                      {current.label}
                    </a>
                  ) : (
                    <span style={{ color: V.ink2 }}>{current.label}</span>
                  )
                ) : (
                  <span style={{ color: V.ink2 }}>not set</span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <input
                  value={linkInputs[service] || ''}
                  placeholder={placeholder}
                  onChange={(e) =>
                    setLinkInputs((prev) => ({ ...prev, [service]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveLink(service);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '3px 6px',
                    fontSize: '11px',
                    background: V.bg,
                    color: V.ink,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                  }}
                />
                <button
                  type="button"
                  onClick={() => saveLink(service)}
                  style={{
                    padding: '2px 6px',
                    fontSize: '10px',
                    fontWeight: 700,
                    background: V.surf,
                    color: V.ink,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                    cursor: 'pointer',
                  }}
                >
                  {current ? 'REPLACE' : 'ADD'}
                </button>
                {current && (
                  <button
                    type="button"
                    onClick={() => removeLink(service)}
                    style={{
                      padding: '2px 6px',
                      fontSize: '10px',
                      background: V.surf,
                      color: V.ink2,
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                      cursor: 'pointer',
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
              {linkErrors[service] && (
                <span style={{ color: V.err, fontSize: '10px', display: 'block', marginTop: 2 }}>
                  {linkErrors[service]}
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 4 }}>
        <button
          type="button"
          onClick={() => {
            onStartIm();
            onClose();
          }}
          style={{
            width: '100%',
            padding: '8px',
            background: V.pri,
            color: V.onpri,
            border: 0,
            borderRadius: V.rs,
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          START INSTANT MESSAGE
        </button>
      </div>
    </aside>
  );
}

export function FriendsScreen() {
  const { V, t } = useTheme();
  const { state, actions } = useApp();
  const [, setRevision] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [selectedFriend, setSelectedFriend] = useState(null);

  useEffect(() => {
    const listener = () => setRevision((n) => n + 1);
    app.friends.addStatusListener(listener);
    app.friends.on('friend_added', listener);
    app.friends.on('friend_updated', listener);
    app.friends.on('friend_removed', listener);
    app.protocol.on('friends_loaded', listener);
    app.protocol.on('friend_status', listener);
    void app.loadFriends();
    return () => {
      app.friends.removeStatusListener(listener);
      app.friends.off('friend_added', listener);
      app.friends.off('friend_updated', listener);
      app.friends.off('friend_removed', listener);
      app.protocol.off('friends_loaded', listener);
      app.protocol.off('friend_status', listener);
    };
  }, []);

  const handleSyncFriends = async () => {
    setSyncing(true);
    try {
      await app.loadFriends();
      setRevision((n) => n + 1);
    } finally {
      setSyncing(false);
    }
  };

  const filterTab = state.tabs?.Friends || 'ALL';
  if (filterTab === 'CONTACTS') return <ContactsScreen />;

  const allFriends = app.friends.getFriends();
  const filtered = allFriends.filter((f) => {
    if (filterTab === 'ONLINE') return f.onlineStatus === 'online';
    return true;
  });

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        padding: 12,
        gap: 10,
        background: V.bg,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '11px', color: V.ink2, fontWeight: 700 }}>
          {allFriends.filter((f) => f.onlineStatus === 'online').length} ONLINE ·{' '}
          {allFriends.length} TOTAL FRIENDS
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <SyncActionButton
            type="button"
            onClick={handleSyncFriends}
            loading={syncing}
            disabled={!app.auth.isLoggedIn()}
            iconName="rotate-cw"
            size={13}
            idleText="SYNC FRIENDS"
            loadingText="SYNCING…"
            style={{
              padding: '4px 10px',
              fontSize: '11px',
              fontWeight: 700,
              background: V.surf,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              color: V.pri,
              cursor: 'pointer',
            }}
            title="Reload friends list from Second Life"
          />
        </div>
      </div>

      {!filtered.length ? (
        <Empty icon="users">
          {app.auth.isLoggedIn()
            ? filterTab === 'ONLINE'
              ? 'None of your friends are currently online.'
              : app.friendsError
                ? `Friends could not be loaded: ${app.friendsError} Tap SYNC FRIENDS to try again.`
                : 'No friends loaded from the grid. Retrying automatically; tap SYNC FRIENDS to try now.'
            : 'Connect to a grid to see your friends.'}
        </Empty>
      ) : (
        <div className="live-list" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {filtered.map((friend) => {
            const isOnline = friend.onlineStatus === 'online';
            return (
              <div
                key={friend.id}
                className="inventory-row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  background: V.surf,
                  border: `1px solid ${V.outv}`,
                  borderRadius: V.rs,
                  marginBottom: 6,
                }}
              >
                <FocusRing ringColor={V.pri} ringOffset={2} borderRadius={V.rs}>
                  <button
                    type="button"
                    aria-expanded={selectedFriend?.id === friend.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      cursor: 'pointer',
                      flex: 1,
                      background: 'transparent',
                      border: 0,
                      padding: 0,
                      textAlign: 'left',
                      font: 'inherit',
                      color: 'inherit',
                    }}
                    onClick={() =>
                      setSelectedFriend(selectedFriend?.id === friend.id ? null : friend)
                    }
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 9,
                        height: 9,
                        borderRadius: '50%',
                        background: isOnline ? V.ok : V.ink2,
                        boxShadow: isOnline ? `0 0 6px ${V.ok}` : 'none',
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ display: 'block' }}>
                      <strong style={{ color: V.ink, fontSize: '13px', display: 'block' }}>
                        {friend.name}
                      </strong>
                      <span
                        style={{
                          display: 'block',
                          fontSize: '11px',
                          color: isOnline ? V.ok : V.ink2,
                          textTransform: 'capitalize',
                        }}
                      >
                        {friend.onlineStatus || 'offline'}
                      </span>
                    </span>
                  </button>
                </FocusRing>

                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedFriend(selectedFriend?.id === friend.id ? null : friend)
                    }
                    style={{
                      padding: '4px 8px',
                      fontSize: '11px',
                      fontWeight: 700,
                      background: V.surf,
                      color: V.ink,
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                    title="Quick-edit contact notes and links"
                  >
                    <Icon name="contact" size={13} />
                    INSPECTOR
                  </button>
                  <button
                    type="button"
                    onClick={() => actions.startIm(friend.name)}
                    style={{
                      padding: '4px 10px',
                      fontSize: '11px',
                      fontWeight: 700,
                      background: V.pri,
                      color: V.onpri,
                      border: 0,
                      borderRadius: V.rs,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <Icon name="message-circle" size={13} />
                    IM
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selectedFriend && (
        <FriendContactInspector
          friend={selectedFriend}
          onClose={() => setSelectedFriend(null)}
          onStartIm={() => actions.startIm(selectedFriend.name)}
          V={V}
          t={t}
        />
      )}
    </div>
  );
}

export function RadarScreen() {
  return <Radar />;
}

export function MapScreen() {
  const [region, setRegion] = useState(app.world.region);
  useEffect(() => {
    const refresh = (next) => setRegion(next);
    app.world.on('region_changed', refresh);
    return () => app.world.off('region_changed', refresh);
  }, []);
  return region ? (
    <Rows
      rows={[
        {
          id: region.id || region.name,
          name: region.name,
          meta: [region.x, region.y].filter((v) => v != null).join(', '),
        },
      ]}
      icon="map-pin"
    />
  ) : (
    <Empty icon="map">No region handshake has been received.</Empty>
  );
}

export function WorldScreen() {
  useEffect(() => {
    void app.world.init();
    return () => app.world.stopRendering();
  }, []);
  return (
    <div className="world-runtime">
      <canvas id="world-canvas" role="img" aria-label="Live simulator scene">
        Live simulator scene
      </canvas>
      {!app.world.region ? (
        <div className="world-overlay">Waiting for a live simulator scene</div>
      ) : null}
    </div>
  );
}

export function GroupsScreen() {
  const { V, t } = useTheme();
  const { actions } = useApp();
  const [showDetail, setShowDetail] = useState(false);
  const [detailStatus, setDetailStatus] = useState('');
  const [listError, setListError] = useState('');
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [, refreshStoreSnapshot] = useState(0);
  const [, refreshNotices] = useState(0);
  const [groups, setGroups] = useState(() => app.groups.getGroups());
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(() => groups[0]?.id || '');
  const [section, setSection] = useState('OVERVIEW');
  const [loading, setLoading] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState(() => app.groups.getActiveGroupId());
  const [activating, setActivating] = useState(false);
  const [lastActivateTime, setLastActivateTime] = useState(0);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState('');
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [ejectTarget, setEjectTarget] = useState(null);
  const [rolesTarget, setRolesTarget] = useState(null);
  const [memberFilter, setMemberFilter] = useState('');
  const [showAdminFloater, setShowAdminFloater] = useState(false);
  const [showNoticeModal, setShowNoticeModal] = useState(false);

  useEffect(() => {
    setConfirmLeave(false);
    setLeaveError('');
  }, [selectedId]);

  useEffect(() => {
    const handleStoreUpdate = () => {
      setGroups(app.groups.getGroups());
      refreshStoreSnapshot((v) => v + 1);
    };
    const handleGroupsListChanged = () => {
      const next = app.groups.getGroups();
      setGroups(next);
      setActiveGroupId(app.groups.getActiveGroupId());
      setSelectedId((current) =>
        next.some((group) => group.id === current) ? current : next[0]?.id || '',
      );
      refreshStoreSnapshot((v) => v + 1);
    };
    app.groups.on('roles_updated', handleStoreUpdate);
    app.groups.on('role_updated', handleStoreUpdate);
    app.groups.on('members_updated', handleStoreUpdate);
    app.groups.on('member_ejected', handleStoreUpdate);
    app.groups.on('member_removed', handleStoreUpdate);
    app.groups.on('member_invited', handleStoreUpdate);
    app.groups.on('groups_updated', handleGroupsListChanged);
    app.groups.on('group_left', handleGroupsListChanged);
    return () => {
      app.groups.off('roles_updated', handleStoreUpdate);
      app.groups.off('role_updated', handleStoreUpdate);
      app.groups.off('members_updated', handleStoreUpdate);
      app.groups.off('member_ejected', handleStoreUpdate);
      app.groups.off('member_removed', handleStoreUpdate);
      app.groups.off('member_invited', handleStoreUpdate);
      app.groups.off('groups_updated', handleGroupsListChanged);
      app.groups.off('group_left', handleGroupsListChanged);
    };
  }, []);

  useEffect(() => {
    const handleActiveChanged = (payload) => {
      if (payload?.groupId !== undefined) {
        setActiveGroupId(payload.groupId);
        setGroups(app.groups.getGroups());
      }
    };
    app.groups.on('active_group_changed', handleActiveChanged);
    slBridge.on('active_group_changed', handleActiveChanged);
    return () => {
      app.groups.off('active_group_changed', handleActiveChanged);
      slBridge.off('active_group_changed', handleActiveChanged);
    };
  }, []);

  const handleActivateGroup = async (targetId) => {
    const now = Date.now();
    if (activating || now - lastActivateTime < 1000) return;
    setActivating(true);
    setLastActivateTime(now);
    try {
      await app.activateGroup(targetId);
      setActiveGroupId(targetId);
      setGroups(app.groups.getGroups());
      setListError('');
    } catch (err) {
      setListError(err?.message || 'Failed to update active group.');
    } finally {
      setTimeout(() => setActivating(false), 500);
    }
  };

  const refresh = async () => {
    setLoading(true);
    try {
      const loaded = await app.loadGroups();
      const next = Array.isArray(loaded) ? loaded : app.groups.getGroups();
      setGroups(next);
      setListError('');
      setDetailRefresh((value) => value + 1);
      setSelectedId((current) =>
        next.some((group) => group.id === current) ? current : next[0]?.id || '',
      );
    } catch (error) {
      setListError(error?.message || 'Groups could not be refreshed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const [resolvedMemberNames, setResolvedMemberNames] = useState({});
  const attemptedMemberIdsRef = useRef(new Set());

  useEffect(() => {
    const update = () => refreshNotices((value) => value + 1);
    app.notices.on('notices_changed', update);
    app.notices.on('group_cache_updated', update);
    app.groupNoticeSyncEngine?.on('group_sync_complete', update);
    return () => {
      app.notices.off('notices_changed', update);
      app.notices.off('group_cache_updated', update);
      app.groupNoticeSyncEngine?.off('group_sync_complete', update);
    };
  }, []);

  useEffect(() => {
    if (!selectedId || section !== 'MEMBERS') return undefined;
    const currentMembers = Array.from(app.groups.getGroupMembers(selectedId).values());
    const missingIds = currentMembers
      .filter((m) => m?.id && !m.name && !attemptedMemberIdsRef.current.has(String(m.id)))
      .map((m) => String(m.id));
    if (missingIds.length === 0) return undefined;
    for (const id of missingIds) attemptedMemberIdsRef.current.add(id);

    let cancelled = false;
    const resolvePromise =
      typeof app.inventory?.resolveAvatarNames === 'function'
        ? app.inventory.resolveAvatarNames(missingIds)
        : typeof slBridge?.resolveAvatarNames === 'function'
          ? slBridge.resolveAvatarNames(missingIds).then((res) => res?.names || {})
          : null;

    if (resolvePromise) {
      Promise.resolve(resolvePromise)
        .then((resolved) => {
          if (cancelled || !resolved || typeof resolved !== 'object') return;
          const entries = Object.entries(resolved).filter(
            ([, name]) => typeof name === 'string' && name.trim().length > 0,
          );
          if (entries.length === 0) return;
          setResolvedMemberNames((prev) => {
            const next = { ...prev };
            for (const [id, name] of entries) {
              next[id] = name;
              next[id.toLowerCase()] = name;
            }
            return next;
          });
        })
        .catch(() => {
          // Leave unresolvable names absent so member rows render "—"
        });
    }
    return () => {
      cancelled = true;
    };
  }, [selectedId, section, detailStatus, detailRefresh, groups]);

  useEffect(() => {
    if (selectedId && section === 'NOTICES') {
      app.groupNoticeSyncEngine?.enqueueGroup(selectedId, 'HIGH');
    }
  }, [selectedId, section]);

  useEffect(() => {
    let current = true;
    if (!selectedId) {
      setDetailStatus('');
      return;
    }
    const requested = section === 'OVERVIEW' ? 'profile' : section.toLowerCase();
    setDetailStatus(requested === 'notices' ? 'Loading group notices…' : 'Loading group details…');
    app
      .loadGroupDetails(selectedId, requested)
      .then(() => {
        if (current) {
          setGroups(app.groups.getGroups());
          setDetailStatus('');
        }
      })
      .catch((error) => {
        if (current) setDetailStatus(error.message || 'Group details could not be loaded.');
      });
    return () => {
      current = false;
    };
  }, [selectedId, section, detailRefresh]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return groups;
    return groups.filter((group) =>
      [group.name, group.title, group.charter, group.role].some((value) =>
        String(value || '')
          .toLocaleLowerCase()
          .includes(needle),
      ),
    );
  }, [groups, query]);
  const selected = groups.find((group) => group.id === selectedId) || null;
  const members = selected
    ? Array.from(app.groups.getGroupMembers(selected.id).values()).map((member) => {
        if (member.name) return member;
        const resolved =
          resolvedMemberNames[member.id] ||
          resolvedMemberNames[String(member.id || '').toLowerCase()];
        return resolved ? { ...member, name: resolved } : member;
      })
    : [];
  const roles = selected ? Array.from(app.groups.getGroupRoles(selected.id).values()) : [];

  const ZERO_GROUP_UUID = '00000000-0000-0000-0000-000000000000';
  const currentAgentId = app.protocol?.agentId || app.auth?.agentId || '';
  const myMemberRecord = selected
    ? members.find((m) => String(m.id || '').toLowerCase() === String(currentAgentId).toLowerCase())
    : null;
  const explicitlyNotOwner =
    selected?.isOwner === false || (myMemberRecord && myMemberRecord.isOwner === false);
  const isOwner =
    !explicitlyNotOwner &&
    Boolean(
      selected?.isOwner ||
      myMemberRecord?.isOwner ||
      (selected?.role && String(selected.role).toLowerCase() === 'owner') ||
      (selected?.founderId &&
        currentAgentId &&
        String(selected.founderId).toLowerCase() !== ZERO_GROUP_UUID &&
        String(selected.founderId).toLowerCase() === String(currentAgentId).toLowerCase()),
    );
  const explicitCoOwners =
    Number(selected?.ownerCount) > 1 ||
    selected?.isSoleOwner === false ||
    members.filter((m) => Boolean(m.isOwner)).length > 1 ||
    roles.some(
      (r) =>
        String(r.name || '').toLowerCase() === 'owners' &&
        (Number(r.memberCount) > 1 || (Array.isArray(r.members) && r.members.length > 1)),
    );
  const isSoleOwner = Boolean(selected?.isSoleOwner) || (isOwner && !explicitCoOwners);

  const handleLeaveGroup = async () => {
    if (!selected || leaving || isSoleOwner) return;
    const departingId = selected.id;
    const departingName = selected.name || 'group';
    const currentIndex = groups.findIndex((g) => g.id === departingId);
    setLeaving(true);
    setLeaveError('');
    try {
      await app.leaveGroup(departingId);
      if (app.groups.getGroupInfo(departingId)) {
        app.groups.removeGroup(departingId);
      }
      const next = app.groups.getGroups();
      setGroups(next);
      setActiveGroupId(app.groups.getActiveGroupId());
      setConfirmLeave(false);
      setShowAdminFloater(false);
      const fallbackIndex = currentIndex >= 0 ? Math.min(currentIndex, next.length - 1) : 0;
      const nextSelectedId = next[fallbackIndex]?.id || next[0]?.id || '';
      setSelectedId(nextSelectedId);
      if (!nextSelectedId) {
        setShowDetail(false);
      }
      Utils.showToast(`Left ${departingName}.`, 'success');
    } catch (err) {
      const msg = err?.message || 'Failed to leave group.';
      setLeaveError(msg);
      Utils.showToast(msg, 'error');
    } finally {
      setLeaving(false);
    }
  };
  const userPowers = isOwner
    ? GROUP_POWERS.All
    : (selected?.powers ?? myMemberRecord?.powers ?? 0n);

  const canInvite = isOwner || hasGroupPower(userPowers, GROUP_POWERS.Invite | GROUP_POWERS.All);
  const canEject = isOwner || hasGroupPower(userPowers, GROUP_POWERS.Eject | GROUP_POWERS.All);
  const canAssignRoles =
    isOwner ||
    hasGroupPower(
      userPowers,
      GROUP_POWERS.AssignMember | GROUP_POWERS.AssignMemberLimited | GROUP_POWERS.All,
    );
  const canSendNotices =
    isOwner ||
    hasGroupPower(userPowers, (1n << 14n) | (GROUP_POWERS.NOTICES_SEND || 0n) | GROUP_POWERS.All);
  const hasModerationPowers = canInvite || canEject || canAssignRoles;

  const memberNeedle = memberFilter.trim().toLowerCase();
  const filteredMembers = memberNeedle
    ? members.filter((m) =>
        [m.name, m.title, m.id].some((v) =>
          String(v || '')
            .toLowerCase()
            .includes(memberNeedle),
        ),
      )
    : members;
  const notices = selected
    ? [
        ...new Map(
          [
            ...app.groups.getGroupNotices(selected.id),
            ...app.notices.list().filter((notice) => notice.groupId === selected.id),
          ].map((notice) => [notice.id, notice]),
        ).values(),
      ].sort((a, b) => a.timestamp - b.timestamp)
    : [];
  const button = {
    minHeight: 34,
    padding: '0 12px',
    border: `1px solid ${V.outv}`,
    borderRadius: V.rs,
    background: V.surf,
    color: V.ink,
    cursor: 'pointer',
    font: `700 10.5px/1 ${t.font}`,
    letterSpacing: '.06em',
  };

  const openChat = () => {
    if (!selected) return;
    actions.setChip(selected.id);
    actions.setTab('Chat', 'GROUP');
    actions.setScreen('Chat');
  };

  return (
    <div
      className={`group-browser${showDetail ? ' group-browser-detail' : ''}`}
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        background: V.bg,
        color: V.ink,
        overflow: 'hidden',
        containerType: 'inline-size',
      }}
    >
      <aside
        className="group-list-pane"
        aria-label="Your groups"
        style={{
          width: 'clamp(210px, 34%, 340px)',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          borderRight: `1px solid ${V.outv}`,
          background: V.surf,
        }}
      >
        <div style={{ padding: 12, display: 'grid', gap: 8, borderBottom: `1px solid ${V.outv}` }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <strong style={{ font: `700 11px/1 ${t.font}`, letterSpacing: '.09em' }}>
              {groups.length} GROUP{groups.length === 1 ? '' : 'S'}
            </strong>
            <SyncActionButton
              type="button"
              onClick={refresh}
              loading={loading}
              iconName="refresh-cw"
              size={14}
              aria-label="Reload groups"
              title="Reload groups"
              style={{ ...button, width: 34, padding: 0 }}
            />
          </div>
          <label style={{ position: 'relative', display: 'block' }}>
            <span className="sr-only">Search your groups</span>
            <Icon
              name="search"
              size={15}
              style={{ position: 'absolute', left: 10, top: 10, color: V.ink2 }}
            />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search groups by name…"
              style={{
                boxSizing: 'border-box',
                width: '100%',
                minHeight: 36,
                padding: '0 32px',
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                background: V.bg,
                color: V.ink,
                font: `400 13px/1 ${t.font}`,
              }}
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear group search"
                style={{
                  position: 'absolute',
                  right: 4,
                  top: 4,
                  width: 28,
                  height: 28,
                  border: 0,
                  background: 'transparent',
                  color: V.ink2,
                  cursor: 'pointer',
                }}
              >
                <Icon name="x" size={14} />
              </button>
            ) : null}
          </label>
        </div>
        {listError ? (
          <p role="alert" style={{ padding: '0 12px', color: V.err }}>
            {listError}
          </p>
        ) : null}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 7 }}>
          {!filtered.length ? (
            <div style={{ padding: 18, textAlign: 'center', color: V.ink2, fontSize: 12 }}>
              {groups.length
                ? `No groups match “${query}”.`
                : 'No group records have been received.'}
            </div>
          ) : (
            filtered.map((group) => {
              const selectedActive = group.id === selectedId;
              const isGroupActive =
                Boolean(group?.id) &&
                group.id.toLowerCase() === (activeGroupId || '').toLowerCase() &&
                activeGroupId !== '00000000-0000-0000-0000-000000000000';
              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(group.id);
                    setSection('OVERVIEW');
                    setShowDetail(true);
                  }}
                  aria-current={selectedActive ? 'true' : undefined}
                  style={{
                    width: '100%',
                    minHeight: 52,
                    padding: '8px 10px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 9,
                    textAlign: 'left',
                    border: 0,
                    borderLeft: `3px solid ${selectedActive ? V.pri : 'transparent'}`,
                    borderRadius: V.rs,
                    background: selectedActive ? V.priC : 'transparent',
                    color: selectedActive ? V.onpriC : V.ink,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    style={{
                      width: 31,
                      height: 31,
                      flex: '0 0 31px',
                      display: 'grid',
                      placeItems: 'center',
                      borderRadius: V.rs,
                      background: selectedActive ? V.pri : V.bg,
                      color: selectedActive ? V.onpri : V.ink2,
                    }}
                  >
                    <Icon name="users-round" size={16} />
                  </span>
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        justifyContent: 'space-between',
                      }}
                    >
                      <strong
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontSize: 12.5,
                        }}
                      >
                        {group.name || 'Unnamed group'}
                      </strong>
                      {isGroupActive && (
                        <span
                          className="active-badge"
                          style={{
                            padding: '1px 5px',
                            borderRadius: 3,
                            background: V.pri,
                            color: V.onpri,
                            fontSize: 9,
                            fontWeight: 700,
                            letterSpacing: '.06em',
                            flexShrink: 0,
                          }}
                        >
                          ACTIVE
                        </span>
                      )}
                    </span>
                    <small
                      style={{
                        display: 'block',
                        marginTop: 3,
                        color: selectedActive ? V.onpriC : V.ink2,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {group.title ||
                        group.role ||
                        (group.members != null ? `${group.members} members` : 'Member')}
                    </small>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main
        className="group-detail-pane"
        style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}
      >
        {!selected ? (
          <Empty icon="users-round">Choose a group to see its details.</Empty>
        ) : (
          <>
            <header
              style={{
                padding: '16px clamp(14px, 3vw, 24px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                borderBottom: `1px solid ${V.outv}`,
                background: V.surf,
              }}
            >
              <button
                className="group-back"
                type="button"
                style={button}
                onClick={() => setShowDetail(false)}
                aria-label="Back to groups"
              >
                <Icon name="arrow-left" size={16} />
              </button>
              <div style={{ minWidth: 0 }}>
                <div
                  style={{ color: V.ink2, fontSize: 10, fontWeight: 700, letterSpacing: '.12em' }}
                >
                  GROUP PROFILE
                </div>
                <h2
                  style={{
                    margin: '4px 0 0',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    font: `700 clamp(17px, 3vw, 22px)/1.2 ${t.font}`,
                  }}
                >
                  {selected.name || 'Unnamed group'}
                </h2>
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  justifyContent: 'flex-end',
                  flexShrink: 0,
                }}
              >
                {selected?.id?.toLowerCase() === (activeGroupId || '').toLowerCase() &&
                activeGroupId !== '00000000-0000-0000-0000-000000000000' ? (
                  <button
                    type="button"
                    disabled={activating}
                    onClick={() => handleActivateGroup('00000000-0000-0000-0000-000000000000')}
                    aria-label="Clear active group"
                    style={{
                      ...button,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: V.surf,
                      borderColor: V.outv,
                      color: V.ink,
                      opacity: activating ? 0.6 : 1,
                    }}
                  >
                    <Icon name="x-circle" size={14} style={{ color: V.err || V.ink2 }} />
                    CLEAR ACTIVE
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={activating}
                    onClick={() => handleActivateGroup(selected.id)}
                    aria-label="Activate Group"
                    style={{
                      ...button,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: V.surf,
                      borderColor: V.outv,
                      color: V.ink,
                      opacity: activating ? 0.6 : 1,
                    }}
                  >
                    <Icon name="shield" size={14} style={{ color: V.pri }} />
                    ACTIVATE GROUP
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAdminFloater((open) => !open)}
                  aria-label="Manage Group"
                  style={{
                    ...button,
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    background: V.surf,
                    borderColor: V.outv,
                    color: V.ink,
                  }}
                >
                  <Icon name="settings" size={14} style={{ color: V.pri }} />
                  MANAGE GROUP
                </button>
                <button
                  type="button"
                  disabled={leaving || isSoleOwner}
                  aria-expanded={confirmLeave}
                  onClick={() => {
                    if (leaving || isSoleOwner) return;
                    setLeaveError('');
                    setConfirmLeave((prev) => !prev);
                  }}
                  aria-label="Leave Group"
                  title={
                    isSoleOwner ? 'Sole group owners cannot leave the group.' : 'Leave this group'
                  }
                  style={{
                    ...button,
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    background: V.surf,
                    borderColor: V.warn || V.err || '#f59e0b',
                    color: V.warn || V.err || '#f59e0b',
                    cursor: leaving || isSoleOwner ? 'not-allowed' : 'pointer',
                    opacity: leaving || isSoleOwner ? 0.5 : 1,
                  }}
                >
                  <Icon name="log-out" size={14} style={{ color: V.warn || V.err || '#f59e0b' }} />
                  LEAVE GROUP
                </button>
                <button
                  type="button"
                  onClick={openChat}
                  style={{
                    ...button,
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    background: V.pri,
                    borderColor: V.pri,
                    color: V.onpri,
                  }}
                >
                  <Icon name="message-circle" size={15} /> MESSAGE
                </button>
              </div>
            </header>
            {confirmLeave && !isSoleOwner ? (
              <div
                role="region"
                aria-label="Confirm group departure"
                className="leave-group-confirm"
                style={{
                  padding: '10px clamp(14px, 3vw, 24px)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  borderBottom: `1px solid ${V.warn || V.err || '#f59e0b'}`,
                  background: V.surf,
                }}
              >
                <div style={{ display: 'grid', gap: 4, minWidth: 200, flex: 1 }}>
                  <span
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      color: V.warn || V.err || '#f59e0b',
                      font: `700 12px/1.35 ${t.font}`,
                    }}
                  >
                    <Icon name="alert-triangle" size={15} />
                    Leave {selected.name || 'this group'}?
                  </span>
                  <small style={{ color: V.ink2, fontSize: 11.5, lineHeight: 1.4 }}>
                    {selected?.id?.toLowerCase() === (activeGroupId || '').toLowerCase() &&
                    activeGroupId !== ZERO_GROUP_UUID
                      ? 'Your active group title will be cleared and you will exit this group immediately.'
                      : 'You will immediately exit this group and lose its roles and notices.'}
                  </small>
                  {leaveError ? (
                    <span role="alert" style={{ color: V.err, fontSize: 11.5, fontWeight: 600 }}>
                      {leaveError}
                    </span>
                  ) : null}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
                  <button
                    type="button"
                    disabled={leaving}
                    onClick={() => {
                      setConfirmLeave(false);
                      setLeaveError('');
                    }}
                    style={{
                      ...button,
                      background: 'transparent',
                      borderColor: V.outv,
                      color: V.ink,
                      opacity: leaving ? 0.6 : 1,
                    }}
                  >
                    CANCEL
                  </button>
                  <button
                    type="button"
                    disabled={leaving}
                    onClick={handleLeaveGroup}
                    style={{
                      ...button,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: V.surf,
                      borderColor: V.err || V.warn || '#ef4444',
                      color: V.err || V.warn || '#ef4444',
                      cursor: leaving ? 'not-allowed' : 'pointer',
                      opacity: leaving ? 0.6 : 1,
                    }}
                  >
                    <Icon name="log-out" size={14} />
                    {leaving ? 'LEAVING…' : 'CONFIRM LEAVE'}
                  </button>
                </div>
              </div>
            ) : null}
            <nav
              aria-label="Group information sections"
              style={{
                display: 'flex',
                gap: 2,
                padding: '8px 12px 0',
                overflowX: 'auto',
                borderBottom: `1px solid ${V.outv}`,
              }}
            >
              {[
                ['OVERVIEW', 'info'],
                ['MEMBERS', 'users'],
                ['ROLES', 'shield'],
                ['NOTICES', 'bell'],
              ].map(([label, icon]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setSection(label)}
                  aria-pressed={section === label}
                  style={{
                    ...button,
                    border: 0,
                    borderBottom: `2px solid ${section === label ? V.pri : 'transparent'}`,
                    borderRadius: 0,
                    background: 'transparent',
                    color: section === label ? V.pri : V.ink2,
                    display: 'flex',
                    gap: 6,
                    alignItems: 'center',
                  }}
                >
                  <Icon name={icon} size={13} />
                  {label}
                </button>
              ))}
            </nav>
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: 'clamp(14px, 3vw, 24px)',
              }}
            >
              {detailStatus && section !== 'NOTICES' ? (
                detailStatus.startsWith('Loading') ? (
                  <SecondaryViewLoader
                    layout="inline"
                    label={detailStatus}
                    style={{ marginBottom: 12 }}
                  />
                ) : (
                  <p role="status" style={{ color: V.ink2 }}>
                    {detailStatus}
                  </p>
                )
              ) : null}
              {section === 'OVERVIEW' ? (
                <div style={{ display: 'grid', gap: 16, maxWidth: 720 }}>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                      gap: 8,
                    }}
                  >
                    {[
                      ['YOUR TITLE', selected.title || selected.role || 'Member'],
                      [
                        'ACTIVE STATUS',
                        selected?.id?.toLowerCase() === (activeGroupId || '').toLowerCase() &&
                        activeGroupId !== '00000000-0000-0000-0000-000000000000'
                          ? 'ACTIVE'
                          : 'Inactive',
                      ],
                      ['MEMBERS', selected.members ?? (members.length || '—')],
                      ['ENROLLMENT', selected.openEnrollment ? 'Open' : 'Invitation'],
                      ['JOIN FEE', `${selected.membershipFee ?? selected.joinFee ?? 0} L$`],
                    ].map(([label, value]) => (
                      <div
                        key={label}
                        style={{
                          padding: 12,
                          border: `1px solid ${V.outv}`,
                          borderRadius: V.rs,
                          background: V.surf,
                        }}
                      >
                        <small style={{ color: V.ink2, fontWeight: 700, letterSpacing: '.07em' }}>
                          {label}
                        </small>
                        <strong style={{ display: 'block', marginTop: 7, fontSize: 14 }}>
                          {value}
                        </strong>
                      </div>
                    ))}
                  </div>
                  <section>
                    <h3 style={{ margin: '0 0 8px', fontSize: 12, letterSpacing: '.08em' }}>
                      CHARTER
                    </h3>
                    <p
                      style={{
                        margin: 0,
                        padding: 14,
                        minHeight: 54,
                        whiteSpace: 'pre-wrap',
                        lineHeight: 1.6,
                        border: `1px solid ${V.outv}`,
                        borderRadius: V.rs,
                        background: V.surf,
                        color: V.ink2,
                        fontSize: 13,
                      }}
                    >
                      {selected.charter || 'This group has not provided a charter.'}
                    </p>
                  </section>
                </div>
              ) : null}
              {section === 'MEMBERS' ? (
                <div style={{ display: 'grid', gap: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 14px',
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                      background: V.surf,
                    }}
                  >
                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
                    >
                      <strong style={{ fontSize: 13, letterSpacing: '.06em' }}>
                        {members.length} MEMBER{members.length === 1 ? '' : 'S'}
                      </strong>
                      {hasModerationPowers ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '2px 8px',
                            borderRadius: 4,
                            background: V.priC || 'rgba(99, 102, 241, 0.15)',
                            color: V.onpriC || V.pri,
                            fontSize: 11,
                            fontWeight: 700,
                            letterSpacing: '.05em',
                          }}
                          title={`Officer privileges: ${[canInvite && 'Invite', canEject && 'Eject', canAssignRoles && 'Assign Roles'].filter(Boolean).join(', ')}`}
                        >
                          <Icon name="shield-check" size={13} />
                          OFFICER ACCESS
                        </span>
                      ) : (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '2px 8px',
                            borderRadius: 4,
                            background: V.bg,
                            color: V.ink2,
                            fontSize: 11,
                            fontWeight: 600,
                          }}
                        >
                          READ-ONLY
                        </span>
                      )}
                    </div>

                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
                    >
                      {canInvite ? (
                        <button
                          type="button"
                          onClick={() => setShowInviteModal(true)}
                          aria-label="Invite new member to group"
                          style={{
                            ...button,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            background: V.pri,
                            borderColor: V.pri,
                            color: V.onpri,
                          }}
                        >
                          <Icon name="user-plus" size={14} />
                          INVITE MEMBER
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {members.length > 5 ? (
                    <label style={{ position: 'relative', display: 'block' }}>
                      <span className="sr-only">Filter group members</span>
                      <Icon
                        name="search"
                        size={14}
                        style={{ position: 'absolute', left: 10, top: 9, color: V.ink2 }}
                      />
                      <input
                        value={memberFilter}
                        onChange={(e) => setMemberFilter(e.target.value)}
                        placeholder="Filter members by name or ID…"
                        style={{
                          boxSizing: 'border-box',
                          width: '100%',
                          minHeight: 32,
                          padding: '0 30px',
                          border: `1px solid ${V.outv}`,
                          borderRadius: V.rs,
                          background: V.surf,
                          color: V.ink,
                          fontSize: 12,
                        }}
                      />
                      {memberFilter ? (
                        <button
                          type="button"
                          onClick={() => setMemberFilter('')}
                          aria-label="Clear member filter"
                          style={{
                            position: 'absolute',
                            right: 4,
                            top: 4,
                            width: 24,
                            height: 24,
                            border: 0,
                            background: 'transparent',
                            color: V.ink2,
                            cursor: 'pointer',
                          }}
                        >
                          <Icon name="x" size={13} />
                        </button>
                      ) : null}
                    </label>
                  ) : null}

                  <GroupDetailList
                    items={filteredMembers}
                    empty={
                      memberFilter
                        ? `No members match “${memberFilter}”.`
                        : 'No member details have been received for this group.'
                    }
                    icon="user"
                    V={V}
                    t={t}
                    canEject={canEject}
                    canAssignRoles={canAssignRoles}
                    onEjectMember={(member) => setEjectTarget(member)}
                    onEditRoles={(member) => setRolesTarget(member)}
                    currentAgentId={currentAgentId}
                    type="members"
                  />
                </div>
              ) : null}
              {section === 'ROLES' ? (
                <div style={{ display: 'grid', gap: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 14px',
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                      background: V.surf,
                    }}
                  >
                    <strong style={{ fontSize: 13, letterSpacing: '.06em' }}>
                      {roles.length} ROLE{roles.length === 1 ? '' : 'S'}
                    </strong>
                    {canAssignRoles ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '2px 8px',
                          borderRadius: 4,
                          background: V.priC || 'rgba(99, 102, 241, 0.15)',
                          color: V.onpriC || V.pri,
                          fontSize: 11,
                          fontWeight: 700,
                          letterSpacing: '.05em',
                        }}
                      >
                        <Icon name="shield" size={13} />
                        ROLE ASSIGNMENT ENABLED
                      </span>
                    ) : null}
                  </div>
                  <GroupDetailList
                    items={roles}
                    empty="No role details have been received for this group."
                    icon="shield"
                    V={V}
                    t={t}
                    type="roles"
                  />
                </div>
              ) : null}
              {section === 'NOTICES' ? (
                <div style={{ display: 'grid', gap: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 14px',
                      border: `1px solid ${V.outv}`,
                      borderRadius: V.rs,
                      background: V.surf,
                    }}
                  >
                    <strong style={{ fontSize: 13, letterSpacing: '.06em' }}>
                      {notices.length} NOTICE{notices.length === 1 ? '' : 'S'}
                    </strong>
                    {canSendNotices ? (
                      <button
                        type="button"
                        onClick={() => setShowNoticeModal(true)}
                        aria-label="Create Notice"
                        style={{
                          ...button,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          background: V.pri,
                          borderColor: V.pri,
                          color: V.onpri,
                        }}
                      >
                        <Icon name="plus" size={14} />
                        CREATE NOTICE
                      </button>
                    ) : null}
                  </div>
                  <GroupNoticesDetailList
                    notices={[...notices].reverse()}
                    groupId={selected.id}
                    V={V}
                    t={t}
                    detailStatus={detailStatus}
                    onRetry={() => setDetailRefresh((c) => c + 1)}
                  />
                </div>
              ) : null}
            </div>
          </>
        )}
      </main>
      {showInviteModal && selected ? (
        <InviteMemberModal
          isOpen={showInviteModal}
          onClose={() => setShowInviteModal(false)}
          groupId={selected.id}
          groupName={selected.name}
          roles={roles}
          onInviteSuccess={() => setDetailRefresh((c) => c + 1)}
          V={V}
          t={t}
        />
      ) : null}

      {showNoticeModal && selected ? (
        <CreateGroupNoticeModal
          isOpen={showNoticeModal}
          onClose={() => setShowNoticeModal(false)}
          groupId={selected.id}
          groupName={selected.name}
          onNoticeSuccess={() => {
            setDetailRefresh((c) => c + 1);
            refreshNotices((c) => c + 1);
          }}
          V={V}
          t={t}
        />
      ) : null}

      {ejectTarget && selected ? (
        <EjectConfirmModal
          isOpen={Boolean(ejectTarget)}
          onClose={() => setEjectTarget(null)}
          groupId={selected.id}
          groupName={selected.name}
          member={ejectTarget}
          onEjectSuccess={() => setDetailRefresh((c) => c + 1)}
          V={V}
          t={t}
        />
      ) : null}

      {rolesTarget && selected ? (
        <EditMemberRolesModal
          isOpen={Boolean(rolesTarget)}
          onClose={() => setRolesTarget(null)}
          groupId={selected.id}
          groupName={selected.name}
          member={rolesTarget}
          roles={roles}
          onRolesSuccess={() => setDetailRefresh((c) => c + 1)}
          V={V}
          t={t}
        />
      ) : null}

      {showAdminFloater && selected && (
        <GroupAdminFloater
          groupId={selected.id}
          group={selected}
          onClose={() => setShowAdminFloater(false)}
        />
      )}
    </div>
  );
}

function GroupNoticesDetailList({ notices, groupId, V, t, detailStatus, onRetry }) {
  const [openId, setOpenId] = useState(null);

  const isError = Boolean(detailStatus && !detailStatus.startsWith('Loading'));
  const isLoading = Boolean(detailStatus && detailStatus.startsWith('Loading'));

  const toggleNotice = async (notice) => {
    const next = openId === notice.id ? null : notice.id;
    setOpenId(next);
    if (next) {
      if (app.groups && typeof app.groups.fetchGroupNoticeDetail === 'function') {
        try {
          await app.groups.fetchGroupNoticeDetail(notice.id, groupId);
        } catch {}
      }
    }
  };

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {isError ? (
        <div
          role="alert"
          style={{
            padding: '12px 14px',
            border: `1px solid ${V.err}`,
            borderRadius: V.rs,
            background: V.surf,
            color: V.err,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            fontSize: 13,
          }}
        >
          <span>{detailStatus}</span>
          <button
            type="button"
            onClick={onRetry}
            style={{
              minHeight: 28,
              padding: '0 12px',
              border: `1px solid ${V.err}`,
              borderRadius: V.rs,
              background: 'transparent',
              color: V.err,
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      {isLoading ? <SecondaryViewLoader layout="inline" label={detailStatus} /> : null}

      {!notices.length && !detailStatus ? (
        <div
          style={{
            padding: 18,
            border: `1px dashed ${V.outv}`,
            borderRadius: V.rs,
            color: V.ink2,
            fontSize: 13,
          }}
        >
          No notices have been received for this group.
        </div>
      ) : null}

      {notices.map((notice) => {
        const open = openId === notice.id;
        const hasAttachment = Boolean(
          notice.attachment?.hasAttachment ||
          notice.hasAttachment ||
          notice.attachmentName ||
          notice.attachmentItemId,
        );
        return (
          <article
            key={notice.id}
            style={{
              padding: '11px 13px',
              border: `1px solid ${open ? V.pri : V.outv}`,
              borderRadius: V.rs,
              background: V.surf,
            }}
          >
            <button
              type="button"
              aria-expanded={open}
              onClick={() => toggleNotice(notice)}
              style={{
                all: 'unset',
                cursor: 'pointer',
                display: 'block',
                width: '100%',
                boxSizing: 'border-box',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <strong style={{ fontSize: 13.5, color: V.ink }}>{notice.subject}</strong>
                {hasAttachment ? (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 7px',
                      borderRadius: V.rs,
                      background: V.priC || V.bg,
                      color: V.pri,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    <Icon name="paperclip" size={12} />
                    <span>Attachment</span>
                  </span>
                ) : null}
              </div>
              <small style={{ display: 'block', marginTop: 4, color: V.ink2, fontSize: 11.5 }}>
                {[notice.from || 'Group Admin', new Date(notice.timestamp).toLocaleString()]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </button>
            {open ? (
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 10,
                  borderTop: `1px solid ${V.outv}`,
                  display: 'grid',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    font: `400 12.5px/1.6 ${t.font}`,
                    color: V.ink2,
                  }}
                >
                  {notice.message || 'No message body.'}
                </div>
                {hasAttachment ? <NoticeAttachmentBanner notice={notice} V={V} t={t} /> : null}
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

function GroupDetailList({
  items,
  empty,
  icon,
  V,
  t: propT,
  canEject = false,
  canAssignRoles = false,
  onEjectMember,
  onEditRoles,
  currentAgentId = '',
  type,
}) {
  const theme = useTheme();
  const t = propT || theme?.t;
  if (!items.length)
    return (
      <div
        style={{
          padding: 18,
          border: `1px dashed ${V.outv}`,
          borderRadius: V.rs,
          color: V.ink2,
          fontSize: 13,
        }}
      >
        {empty}
      </div>
    );

  const isMembers = type === 'members' || Boolean(onEjectMember || onEditRoles);

  const actionBtnStyle = {
    minHeight: 28,
    padding: '0 10px',
    border: `1px solid ${V.outv}`,
    borderRadius: V.rs,
    background: V.bg,
    color: V.ink,
    cursor: 'pointer',
    fontSize: 11,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
  };

  return (
    <div style={{ display: 'grid', gap: 7 }}>
      {items.map((item, index) => {
        const isNotice = Boolean(item.subject || item.groupId || item.hasAttachment);
        const isSelf = Boolean(
          currentAgentId && item.id && item.id.toLowerCase() === currentAgentId.toLowerCase(),
        );
        const cannotEject = Boolean(item.isOwner || isSelf);

        return (
          <article
            key={item.id || index}
            style={{
              padding: '11px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              border: `1px solid ${V.outv}`,
              borderRadius: V.rs,
              background: V.surf,
            }}
          >
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <Icon name={icon} size={16} style={{ color: V.pri, flexShrink: 0, marginTop: 2 }} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>
                    {isMembers
                      ? item.name || '—'
                      : item.name || item.subject || item.title || item.id || 'Group record'}
                  </strong>
                  {item.isOwner ? (
                    <span
                      style={{
                        padding: '1px 5px',
                        borderRadius: 3,
                        background: V.pri,
                        color: V.onpri,
                        fontSize: 9,
                        fontWeight: 700,
                        letterSpacing: '.06em',
                      }}
                    >
                      OWNER
                    </span>
                  ) : null}
                  {isSelf ? (
                    <span
                      style={{
                        padding: '1px 5px',
                        borderRadius: 3,
                        background: V.bg,
                        border: `1px solid ${V.outv}`,
                        color: V.ink2,
                        fontSize: 9,
                        fontWeight: 600,
                      }}
                    >
                      YOU
                    </span>
                  ) : null}
                  {item.onlineStatus ? (
                    <span style={{ fontSize: 11, color: V.ink2 }}>({item.onlineStatus})</span>
                  ) : null}
                </div>
                {item.from ? (
                  <small style={{ display: 'block', color: V.ink2, marginTop: 2 }}>
                    From: {item.from}
                    {item.timestamp ? ` · ${new Date(item.timestamp).toLocaleString()}` : ''}
                  </small>
                ) : null}
                {item.description ||
                item.message ||
                (isMembers ? item.title : item.title && item.name) ? (
                  <small
                    style={{
                      display: 'block',
                      marginTop: 4,
                      color: V.ink2,
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.45,
                    }}
                  >
                    {item.description || item.message || item.title}
                  </small>
                ) : null}
                {isMembers && item.id ? (
                  <small
                    style={{
                      display: 'block',
                      color: V.ink2,
                      marginTop: 2,
                      fontFamily: 'monospace',
                      fontSize: 11,
                    }}
                  >
                    {item.id}
                  </small>
                ) : null}
              </div>

              {isMembers && (canAssignRoles || canEject) ? (
                <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
                  {canAssignRoles && onEditRoles ? (
                    <button
                      type="button"
                      onClick={() => onEditRoles(item)}
                      aria-label={`Edit roles for ${item.name || item.id}`}
                      style={actionBtnStyle}
                      title="Edit assigned roles"
                    >
                      <Icon name="shield" size={13} />
                      <span>Roles</span>
                    </button>
                  ) : null}
                  {canEject && onEjectMember ? (
                    <button
                      type="button"
                      onClick={() => onEjectMember(item)}
                      disabled={cannotEject}
                      aria-label={`Eject ${item.name || item.id} from group`}
                      title={
                        item.isOwner
                          ? 'Cannot eject group owner'
                          : isSelf
                            ? 'Cannot eject yourself'
                            : 'Eject member from group'
                      }
                      style={{
                        ...actionBtnStyle,
                        color: cannotEject ? V.ink2 : V.err || '#e53e3e',
                        borderColor: cannotEject ? V.outv : V.err || '#e53e3e',
                        cursor: cannotEject ? 'not-allowed' : 'pointer',
                        opacity: cannotEject ? 0.45 : 1,
                      }}
                    >
                      <Icon name="user-x" size={13} />
                      <span>Eject</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            {isNotice && (item.hasAttachment || item.attachment) ? (
              <NoticeAttachmentBanner notice={item} V={V} t={t} />
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

export function NoticesScreen() {
  const { state } = useApp();
  const sub = state.tabs?.Notices || 'NOTICES';
  // The sub-tab is chosen here, before any hooks run, so switching tabs never changes the hook order.
  return sub === 'CALENDAR' ? <CalendarScreen /> : <NoticesList />;
}

export function NoticeAttachmentBanner({ notice, V: propV = undefined, t: propT = undefined }) {
  const theme = useTheme();
  const V = propV || theme.V;
  const t = propT || theme.t;
  const [saving, setSaving] = useState(false);
  const attachment =
    notice.attachment ||
    (notice.hasAttachment
      ? {
          hasAttachment: true,
          attachmentName: notice.attachmentName,
          attachmentItemId: notice.attachmentItemId,
          attachmentType: notice.attachmentType,
          attachmentOwnerId: notice.attachmentOwnerId,
          savedToInventoryAt: notice.savedToInventoryAt,
        }
      : null);

  const hasAttachment = Boolean(attachment?.hasAttachment || notice.hasAttachment);
  if (!hasAttachment) return null;

  const attName = attachment?.attachmentName || notice.attachmentName || 'Attached Item';
  const attType = attachment?.attachmentType ?? notice.attachmentType ?? null;
  const savedAt = attachment?.savedToInventoryAt ?? notice.savedToInventoryAt ?? null;
  const isSaved = Boolean(savedAt);
  const isLandmark = attType === 3 || attType === '3' || attType === 'landmark';

  let iconName = 'package';
  let typeLabel = 'Attachment';
  if (isLandmark) {
    iconName = 'map-pin';
    typeLabel = 'Landmark';
  } else if (attType === 7 || attType === '7' || attType === 'notecard') {
    iconName = 'file-text';
    typeLabel = 'Notecard';
  } else if (attType === 6 || attType === '6' || attType === 'object') {
    iconName = 'box';
    typeLabel = 'Object';
  } else if (attType === 0 || attType === '0' || attType === 'texture') {
    iconName = 'image';
    typeLabel = 'Texture';
  } else if (attType === 1 || attType === '1' || attType === 'sound') {
    iconName = 'volume-2';
    typeLabel = 'Sound';
  }

  const handleSave = async () => {
    if (saving || isSaved) return;
    setSaving(true);
    try {
      if (app.protocol && typeof app.protocol.acceptGroupNoticeAttachment === 'function') {
        await app.protocol.acceptGroupNoticeAttachment({
          id: notice.id,
          noticeId: notice.id,
          groupId: notice.groupId,
          attachmentItemId: attachment?.attachmentItemId || notice.attachmentItemId,
          attachmentOwnerId: attachment?.attachmentOwnerId || notice.attachmentOwnerId,
        });
      }
      app.notices.markAttachmentSaved(notice.id);
      Utils.showToast(`${attName} saved to inventory`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'Transfer failed');
      Utils.showToast(`Failed to save attachment: ${msg}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTeleport = async () => {
    if (!app.protocol) return;
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    const isValidAssetId = (id) =>
      typeof id === 'string' && UUID_RE.test(id.trim()) && id.trim() !== ZERO_UUID;
    const label = (attName || notice.subject || 'Landmark').trim();
    const itemId = attachment?.attachmentItemId || notice.attachmentItemId;
    let assetId =
      attachment?.assetId ||
      notice.assetId ||
      attachment?.attachmentAssetId ||
      notice.attachmentAssetId ||
      (itemId ? app.inventory?.getItem?.(itemId)?.assetId : null) ||
      null;

    try {
      if (!isSaved || !isValidAssetId(assetId)) {
        if (typeof app.protocol.acceptGroupNoticeAttachment === 'function') {
          const accepted = await app.protocol.acceptGroupNoticeAttachment({
            id: notice.id,
            noticeId: notice.id,
            groupId: notice.groupId,
            attachmentItemId: itemId,
            attachmentOwnerId: attachment?.attachmentOwnerId || notice.attachmentOwnerId,
          });
          app.notices.markAttachmentSaved(notice.id);
          const acceptedAssetId =
            accepted?.assetId ||
            (accepted?.attachmentItemId
              ? app.inventory?.getItem?.(accepted.attachmentItemId)?.assetId
              : null) ||
            (itemId ? app.inventory?.getItem?.(itemId)?.assetId : null);
          if (isValidAssetId(acceptedAssetId)) {
            assetId = acceptedAssetId.trim();
          }
        }
      }
      if (!isValidAssetId(assetId)) {
        throw new Error('Landmark asset ID is unavailable for this notice attachment');
      }
      await app.protocol.teleportLandmark(assetId, label);
      Utils.showToast(`Teleporting to ${label}...`, 'info');
    } catch (err) {
      if (!app.interactions.teleportSession) {
        const msg = err instanceof Error ? err.message : String(err || 'Teleport failed');
        Utils.showToast(`Teleport failed: ${msg}`, 'error');
      }
    }
  };

  const btnStyle = {
    minHeight: 32,
    padding: '0 12px',
    border: `1px solid ${V.outv}`,
    borderRadius: V.rs,
    background: V.surf,
    color: V.pri,
    cursor: 'pointer',
    font: `700 10.5px/1 ${t.font}`,
    letterSpacing: '.08em',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  };

  return (
    <div
      aria-label="Notice Attachment"
      style={{
        margin: '8px 0',
        padding: '10px 12px',
        border: `1px solid ${V.pri}`,
        borderRadius: V.rs,
        background: V.priC || V.surf,
        display: 'grid',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name={iconName} size={18} style={{ color: V.pri, flexShrink: 0 }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <strong
            style={{
              display: 'block',
              fontSize: 13,
              color: V.ink,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {attName}
          </strong>
          <small style={{ color: V.ink2, fontSize: 11 }}>
            ATTACHMENT · {typeLabel.toUpperCase()}
          </small>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <AccessibleButton
          as="button"
          type="button"
          disabled={saving || isSaved}
          aria-busy={saving ? 'true' : undefined}
          onClick={handleSave}
          style={{
            ...btnStyle,
            background: isSaved ? V.surf : V.pri,
            color: isSaved ? V.ink2 : V.onpri,
            borderColor: isSaved ? V.outv : V.pri,
            opacity: saving ? 0.7 : 1,
            cursor: saving || isSaved ? 'default' : 'pointer',
          }}
        >
          {saving ? (
            <CrystalLoader size={13} variant="inline" />
          ) : (
            <Icon name={isSaved ? 'check' : 'download'} size={13} />
          )}
          {saving ? 'SAVING...' : isSaved ? 'SAVED TO INVENTORY' : 'SAVE TO INVENTORY'}
        </AccessibleButton>

        {isLandmark ? (
          <button
            type="button"
            onClick={handleTeleport}
            style={{
              ...btnStyle,
              background: V.surf,
              color: V.pri,
              borderColor: V.pri,
            }}
          >
            <Icon name="navigation" size={13} />
            TELEPORT TO LANDMARK
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function NoticeHistoryUnavailableBanner({ V, onClose }) {
  return (
    <div
      role="alert"
      style={{
        padding: '10px 12px',
        background: V.surf,
        border: `1px solid ${V.err}`,
        borderRadius: V.rs,
        color: V.err,
        fontSize: 12.5,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="alert-triangle" size={16} style={{ color: V.err, flexShrink: 0 }} />
        <span>Notice history is currently unavailable from the grid server.</span>
      </div>
      <button
        type="button"
        aria-label="Dismiss notice"
        onClick={onClose}
        style={{
          background: 'none',
          border: 'none',
          color: V.err,
          cursor: 'pointer',
          fontWeight: 'bold',
        }}
      >
        ✕
      </button>
    </div>
  );
}

function NoticesList() {
  const { V, t } = useTheme();
  const { actions } = useApp();
  const [notices, setNotices] = useState(() => app.notices.list());
  const [others, setOthers] = useState(() =>
    app.notifications.items.filter((item) => item.kind !== 'notice'),
  );
  const [openId, setOpenId] = useState(null);
  const [historyUnavailable, setHistoryUnavailable] = useState(() =>
    app.notices.isHistoryUnavailable(),
  );

  useEffect(() => {
    const onNotices = (list) => setNotices(list);
    const onOthers = () =>
      setOthers(app.notifications.items.filter((item) => item.kind !== 'notice'));
    const onStatus = ({ isAnyUnavailable }) => setHistoryUnavailable(Boolean(isAnyUnavailable));

    app.notices.on('notices_changed', onNotices);
    app.notices.on('notice_history_status', onStatus);
    app.notifications.on('notification_received', onOthers);
    app.notifications.on('cleared', onOthers);
    setNotices(app.notices.list());
    setHistoryUnavailable(app.notices.isHistoryUnavailable());

    // Trigger background re-validation for groups with expired notice cache
    const userGroups = app.groups?.getGroups ? app.groups.getGroups() : [];
    for (const group of userGroups) {
      if (group && group.id && !app.notices.isGroupCacheValid(group.id)) {
        app.groups.requestGroupNotices(group.id).catch(() => {});
      }
    }

    return () => {
      app.notices.off('notices_changed', onNotices);
      app.notices.off('notice_history_status', onStatus);
      app.notifications.off('notification_received', onOthers);
      app.notifications.off('cleared', onOthers);
    };
  }, []);

  const groupName = (id) =>
    (id
      ? app.groups.getGroups().find((group) => group.id === id || group.groupId === id)?.name
      : null) || null;
  const button = {
    minHeight: 32,
    padding: '0 12px',
    border: `1px solid ${V.outv}`,
    borderRadius: V.rs,
    background: V.surf,
    color: V.pri,
    cursor: 'pointer',
    font: `700 10.5px/1 ${t.font}`,
    letterSpacing: '.08em',
  };

  if (!notices.length && !others.length) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: 12,
          display: 'grid',
          gap: 8,
          alignContent: 'start',
          background: V.bg,
          color: V.ink,
        }}
      >
        {historyUnavailable ? (
          <NoticeHistoryUnavailableBanner V={V} onClose={() => setHistoryUnavailable(false)} />
        ) : null}
        <Empty icon="bell">
          No group notices have been received. Notices you receive are kept on this device.
        </Empty>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        padding: 12,
        display: 'grid',
        gap: 8,
        alignContent: 'start',
        background: V.bg,
        color: V.ink,
      }}
    >
      {historyUnavailable ? (
        <NoticeHistoryUnavailableBanner V={V} onClose={() => setHistoryUnavailable(false)} />
      ) : null}
      {notices.map((notice) => {
        const open = openId === notice.id;
        const hasAttachment = Boolean(notice.attachment?.hasAttachment || notice.hasAttachment);
        return (
          <article
            key={notice.id}
            style={{
              padding: '10px 12px',
              background: V.surf,
              border: `1px solid ${open ? V.pri : V.outv}`,
              borderRadius: V.rs,
            }}
          >
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpenId(open ? null : notice.id)}
              style={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%' }}
            >
              <strong style={{ display: 'block', fontSize: 13 }}>{notice.subject}</strong>
              <small style={{ color: V.ink2 }}>
                {[
                  groupName(notice.groupId),
                  notice.from,
                  new Date(notice.timestamp).toLocaleString(),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                {notice.calendar ? ' · in calendar' : ''}
                {hasAttachment ? ' · 📎 Attachment' : ''}
              </small>
            </button>
            {open ? (
              <div style={{ marginTop: 8, display: 'grid', gap: 8 }}>
                <div
                  style={{
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    font: `400 12.5px/1.6 ${t.font}`,
                    color: V.ink2,
                  }}
                >
                  {notice.message || 'No message.'}
                </div>
                {hasAttachment ? <NoticeAttachmentBanner notice={notice} V={V} t={t} /> : null}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    style={{ ...button, background: V.pri, color: V.onpri, borderColor: V.pri }}
                    onClick={() => {
                      app.notices.focus(notice.id);
                      actions.setScreen('Calendar');
                    }}
                  >
                    ADD TO CALENDAR
                  </button>
                  <button
                    type="button"
                    style={{ ...button, color: V.err }}
                    onClick={() => {
                      app.notices.remove(notice.id);
                      setOpenId(null);
                    }}
                  >
                    DELETE
                  </button>
                </div>
              </div>
            ) : null}
          </article>
        );
      })}
      {others.length ? <Rows rows={others} icon="bell" /> : null}
      {others.length ? (
        <button className="screen-action" onClick={() => app.notifications.clear()}>
          Clear other notifications
        </button>
      ) : null}
    </div>
  );
}

export function MuteListScreen() {
  const { state } = useApp();
  const sub = state.tabs?.['Mute List'] || 'AVATARS';
  const [entry, setEntry] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    app.muteList.on('changed', refresh);
    return () => {
      app.muteList.off('changed', refresh);
    };
  }, []);

  const snapshot = useMemo(() => app.muteList.snapshot(), [revision]);

  const { agents, objects, groups, legacy } = useMemo(() => {
    const ag = [];
    const ob = [];
    const gr = [];
    for (const m of snapshot.mutes) {
      if (m.type === MuteType.OBJECT) ob.push(m);
      else if (m.type === MuteType.GROUP) gr.push(m);
      else ag.push(m);
    }
    return {
      agents: ag,
      objects: ob,
      groups: gr,
      legacy: snapshot.legacy.map((name) => ({ id: name, name, type: MuteType.BY_NAME, flags: 0 })),
    };
  }, [snapshot]);

  const activeEntries = useMemo(() => {
    if (sub === 'OBJECTS') return objects;
    if (sub === 'GROUPS') return groups;
    if (sub === 'BY NAME' || sub === 'LEGACY') return legacy;
    if (sub === 'ALL') return [...agents, ...objects, ...groups, ...legacy];
    return agents;
  }, [sub, agents, objects, groups, legacy]);

  const add = () => {
    if (!entry.trim()) return;
    if (sub === 'OBJECTS') {
      app.chatExtended.muteObject(entry.trim());
    } else {
      app.chatExtended.muteUser(entry.trim());
    }
    setEntry('');
    setRevision((n) => n + 1);
  };

  const remove = (item) => {
    if (item.type === MuteType.OBJECT) {
      app.chatExtended.unmuteObject(item.id || item.name);
    } else {
      app.chatExtended.unmuteUser(item.id || item.name);
    }
    setRevision((n) => n + 1);
  };

  const renderFlags = (item) => {
    if (item.type === MuteType.BY_NAME) {
      return <span className="mute-flag-badge">All Properties (By Name)</span>;
    }
    const f = item.flags;
    const isChatMuted = !(f & MuteFlag.TEXT_CHAT);
    const isVoiceMuted = !(f & MuteFlag.VOICE_CHAT);
    const isParticlesMuted = !(f & MuteFlag.PARTICLES);
    const isSoundsMuted = !(f & MuteFlag.OBJECT_SOUNDS);

    if (isChatMuted && isVoiceMuted && isParticlesMuted && isSoundsMuted) {
      return <span className="mute-flag-badge">All Properties Muted</span>;
    }

    const badges = [];
    if (isChatMuted) badges.push('Chat');
    if (isVoiceMuted) badges.push('Voice');
    if (isParticlesMuted) badges.push('Particles');
    if (isSoundsMuted) badges.push('Sounds');

    if (badges.length === 0) return <span className="mute-flag-badge">None</span>;
    return <span className="mute-flag-badge">Muted: {badges.join(', ')}</span>;
  };

  const getTypeName = (type) => {
    switch (type) {
      case MuteType.AGENT:
        return 'Avatar';
      case MuteType.OBJECT:
        return 'Object';
      case MuteType.GROUP:
        return 'Group';
      case MuteType.BY_NAME:
        return 'By Name';
      default:
        return 'Entity';
    }
  };

  return (
    <div className="tool-screen">
      <div className="inline-tool">
        <input
          aria-label="Avatar UUID or name to mute"
          value={entry}
          onChange={(e) => setEntry(e.target.value)}
          placeholder={sub === 'OBJECTS' ? 'Object or HUD name (e.g. Box)' : 'Avatar UUID or Name'}
        />
        <button onClick={add}>Mute {sub === 'OBJECTS' ? 'Object' : 'Avatar'}</button>
      </div>
      {activeEntries.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
          {activeEntries.map((item) => (
            <div
              key={item.id || item.name}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 12px',
                background: 'rgba(255,255,255,0.04)',
                borderRadius: 4,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{item.name || item.id}</span>
                  <small style={{ opacity: 0.6, fontSize: 11 }}>[{getTypeName(item.type)}]</small>
                </div>
                {item.id && item.id !== item.name ? (
                  <small style={{ opacity: 0.5, fontSize: 10, fontFamily: 'monospace' }}>
                    {item.id}
                  </small>
                ) : null}
                <div style={{ fontSize: 11, color: 'var(--color-text-secondary, #aaa)' }}>
                  {renderFlags(item)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => remove(item)}
                style={{
                  padding: '3px 8px',
                  fontSize: 11,
                  background: 'transparent',
                  border: '1px solid rgba(255,255,255,0.2)',
                  borderRadius: 4,
                  cursor: 'pointer',
                }}
              >
                Unmute
              </button>
            </div>
          ))}
        </div>
      ) : (
        <Empty icon="volume-x">No muted entries found in {sub.toLowerCase()}.</Empty>
      )}
    </div>
  );
}

export function GenericInventoryScreen({ kind }) {
  const [isLoading, setIsLoading] = useState(() => app.inventory.isLoading);
  const [, setRevision] = useState(0);

  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    const startLoading = () => setIsLoading(true);
    const stopLoading = () => setIsLoading(false);

    app.inventory.on('inventory_loaded', refresh);
    app.inventory.on('inventory_updated', refresh);
    app.inventory.on('inventory_loading_start', startLoading);
    app.inventory.on('inventory_loading_end', stopLoading);

    return () => {
      app.inventory.off('inventory_loaded', refresh);
      app.inventory.off('inventory_updated', refresh);
      app.inventory.off('inventory_loading_start', startLoading);
      app.inventory.off('inventory_loading_end', stopLoading);
    };
  }, []);

  const wearableTypes = new Set([5, 13, 18, 19, 20, 21, 22, 23, 24]);
  const values = Array.from(app.inventory.items.values()).filter((item) =>
    kind === 'wearable' ? wearableTypes.has(Number(item.assetType)) : Number(item.assetType) === 6,
  );

  if (isLoading && values.length === 0) {
    return <SkeletonLoader type="row" count={5} />;
  }

  return values.length ? (
    <Rows rows={values} icon="package" />
  ) : (
    <Empty icon="package">No {kind.toLowerCase()} data has been loaded from inventory.</Empty>
  );
}

export function ConnectionScreen({ title }) {
  return (
    <Empty icon="plug">
      {app.auth.isLoggedIn()
        ? `${title} is waiting for data from the current grid.`
        : `Connect to a grid to use ${title.toLowerCase()}.`}
    </Empty>
  );
}

export function SearchScreen() {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const matches = app.friends.getFriends().filter((friend) =>
    String(friend.name || friend.id)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const request = async () => {
    if (!query.trim()) return;
    try {
      await app.friends.sendFriendRequest(query.trim());
      setStatus('Friend request queued.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to queue friend request.');
    }
  };
  return (
    <div className="tool-screen">
      <div className="inline-tool">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Resident UUID or loaded name"
          aria-label="Resident search"
        />
        <button onClick={() => void request()}>Add</button>
      </div>
      {status ? <p className="tool-status">{status}</p> : null}
      {query && matches.length ? (
        <Rows rows={matches} icon="user" />
      ) : (
        <Empty icon="search">
          Search checks residents received in this session. Enter a resident UUID to send a request.
        </Empty>
      )}
    </div>
  );
}

export function sanitizeModerationError(error, defaultMsg = 'Action failed. Please try again.') {
  if (!error) return defaultMsg;
  const raw = typeof error === 'string' ? error : error?.message || '';
  if (!raw) return defaultMsg;
  if (/uuid|guid/i.test(raw)) {
    return 'Invalid avatar ID format. Please provide a valid 36-character UUID.';
  }
  if (/circuit|network|not connected|disconnected/i.test(raw)) {
    return 'Simulator connection unavailable. Please check your connection and try again.';
  }
  if (/permission|forbidden|powers|denied/i.test(raw)) {
    return 'You do not have the required group powers to perform this action.';
  }
  if (/timeout|timed out/i.test(raw)) {
    return 'The request timed out. The simulator did not respond in time.';
  }
  if (/packet|buffer|overflow|0x[0-9a-f]+/i.test(raw)) {
    return 'Simulator protocol error occurred. Please try again.';
  }
  return raw;
}

/**
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {string} props.groupId
 * @param {string} props.groupName
 * @param {Array<{ id: string, name: string }>} [props.roles]
 * @param {(result: any) => void} [props.onInviteSuccess]
 * @param {any} props.V
 * @param {any} [props.t]
 */
export function InviteMemberModal({
  isOpen,
  onClose,
  groupId,
  groupName,
  roles = [],
  onInviteSuccess,
  V,
  t: _t,
}) {
  const [avatarId, setAvatarId] = useState('');
  const [roleId, setRoleId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting || submittingRef.current) return;
    const cleanId = avatarId.trim();
    if (!cleanId) {
      setError('Please provide an Avatar UUID.');
      return;
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(cleanId)) {
      setError('Invalid UUID format. Must be 8-4-4-4-12 hexadecimal format.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      await app.inviteGroupMember(groupId, cleanId, roleId || undefined);
      Utils.showToast(`Invitation sent to ${cleanId}.`, 'success');
      onInviteSuccess?.();
      onClose();
    } catch (err) {
      const sanitized = sanitizeModerationError(err, 'Failed to send group invitation.');
      setError(sanitized);
      Utils.showToast(sanitized, 'error');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <FocusTrap active={isOpen} onEscape={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-member-dialog-title"
        aria-describedby="invite-member-dialog-desc"
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0, 0, 0, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: 16,
        }}
      >
        <div
          style={{
            background: V?.surf || '#ffffff',
            color: V?.ink || '#000000',
            border: `1px solid ${V?.outv || '#cccccc'}`,
            borderRadius: V?.rs || '8px',
            maxWidth: 440,
            width: '100%',
            padding: 22,
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5)',
            display: 'grid',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 id="invite-member-dialog-title" style={{ margin: 0, fontSize: 16, color: V?.pri }}>
              Invite Member
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close invite modal"
              style={{
                border: 0,
                background: 'transparent',
                color: V?.ink2 || '#666666',
                cursor: 'pointer',
                padding: 4,
              }}
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <p
            id="invite-member-dialog-desc"
            style={{ margin: 0, fontSize: 12.5, color: V?.ink2 || '#666666', lineHeight: 1.45 }}
          >
            Send an invitation to join <strong>{groupName || 'this group'}</strong>.
          </p>

          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
            <label style={{ display: 'grid', gap: 5, fontSize: 12, fontWeight: 600 }}>
              <span>Avatar UUID:</span>
              <input
                id="invite-avatar-id"
                type="text"
                value={avatarId}
                onChange={(e) => {
                  setAvatarId(e.target.value);
                  if (error) setError('');
                }}
                placeholder="00000000-0000-0000-0000-000000000000"
                autoFocus
                style={{
                  boxSizing: 'border-box',
                  width: '100%',
                  minHeight: 34,
                  padding: '0 10px',
                  border: `1px solid ${error ? V?.err || '#e53e3e' : V?.outv || '#cccccc'}`,
                  borderRadius: V?.rs || 4,
                  background: V?.bg || '#f9f9f9',
                  color: V?.ink || '#000000',
                  fontSize: 13,
                  fontFamily: 'monospace',
                }}
              />
            </label>

            <label style={{ display: 'grid', gap: 5, fontSize: 12, fontWeight: 600 }}>
              <span>Initial Role (optional):</span>
              <select
                id="invite-role-id"
                value={roleId}
                onChange={(e) => setRoleId(e.target.value)}
                style={{
                  boxSizing: 'border-box',
                  width: '100%',
                  minHeight: 34,
                  padding: '0 10px',
                  border: `1px solid ${V?.outv || '#cccccc'}`,
                  borderRadius: V?.rs || 4,
                  background: V?.bg || '#f9f9f9',
                  color: V?.ink || '#000000',
                  fontSize: 13,
                }}
              >
                <option value="">Default / Everyone</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name || r.title || r.id}
                  </option>
                ))}
              </select>
            </label>

            {error ? (
              <div
                role="alert"
                style={{
                  color: V?.err || '#e53e3e',
                  fontSize: 12,
                  lineHeight: 1.4,
                  padding: '6px 10px',
                  background: 'rgba(239, 68, 68, 0.1)',
                  borderRadius: V?.rs || 4,
                }}
              >
                {error}
              </div>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                style={{
                  minHeight: 34,
                  padding: '0 14px',
                  border: `1px solid ${V?.outv || '#cccccc'}`,
                  borderRadius: V?.rs || 4,
                  background: 'transparent',
                  color: V?.ink || '#000000',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !avatarId.trim()}
                style={{
                  minHeight: 34,
                  padding: '0 16px',
                  border: `1px solid ${V?.pri || '#6366f1'}`,
                  borderRadius: V?.rs || 4,
                  background: V?.pri || '#6366f1',
                  color: V?.onpri || '#ffffff',
                  cursor: submitting || !avatarId.trim() ? 'not-allowed' : 'pointer',
                  opacity: submitting || !avatarId.trim() ? 0.6 : 1,
                  fontSize: 12,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {submitting ? (
                  <>
                    <CrystalLoader size={14} variant="inline" />
                    <span>Sending…</span>
                  </>
                ) : (
                  'Send Invite'
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    </FocusTrap>
  );
}

/**
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {string} props.groupId
 * @param {string} props.groupName
 * @param {any} props.member
 * @param {() => void} [props.onEjectSuccess]
 * @param {any} props.V
 * @param {any} [props.t]
 */
export function EjectConfirmModal({
  isOpen,
  onClose,
  groupId,
  groupName,
  member,
  onEjectSuccess,
  V,
  t: _t,
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);

  if (!isOpen || !member) return null;

  const handleConfirm = async () => {
    if (submitting || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      await app.ejectGroupMember(groupId, member.id);
      Utils.showToast(`Ejected ${member.name || member.id} from group.`, 'success');
      onEjectSuccess?.();
      onClose();
    } catch (err) {
      const sanitized = sanitizeModerationError(err, 'Failed to eject member from group.');
      setError(sanitized);
      Utils.showToast(sanitized, 'error');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <FocusTrap active={isOpen} onEscape={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="eject-member-dialog-title"
        aria-describedby="eject-member-dialog-desc"
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0, 0, 0, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: 16,
        }}
      >
        <div
          style={{
            background: V?.surf || '#ffffff',
            color: V?.ink || '#000000',
            border: `1px solid ${V?.outv || '#cccccc'}`,
            borderRadius: V?.rs || '8px',
            maxWidth: 440,
            width: '100%',
            padding: 22,
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5)',
            display: 'grid',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3
              id="eject-member-dialog-title"
              style={{
                margin: 0,
                fontSize: 16,
                color: V?.err || '#e53e3e',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Icon name="alert-triangle" size={17} />
              Confirm Member Ejection
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close ejection dialog"
              style={{
                border: 0,
                background: 'transparent',
                color: V?.ink2 || '#666666',
                cursor: 'pointer',
                padding: 4,
              }}
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <div
            id="eject-member-dialog-desc"
            style={{ display: 'grid', gap: 8, fontSize: 13, lineHeight: 1.5 }}
          >
            <p style={{ margin: 0 }}>
              Are you sure you want to eject <strong>{member.name || member.id}</strong> from{' '}
              <strong>{groupName || 'this group'}</strong>?
            </p>
            <p style={{ margin: 0, color: V?.ink2 || '#666666', fontSize: 12 }}>
              This destructive action will immediately remove the member and revoke all their group
              roles and powers.
            </p>
          </div>

          {error ? (
            <div
              role="alert"
              style={{
                color: V?.err || '#e53e3e',
                fontSize: 12,
                lineHeight: 1.4,
                padding: '6px 10px',
                background: 'rgba(239, 68, 68, 0.1)',
                borderRadius: V?.rs || 4,
              }}
            >
              {error}
            </div>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                minHeight: 34,
                padding: '0 14px',
                border: `1px solid ${V?.outv || '#cccccc'}`,
                borderRadius: V?.rs || 4,
                background: 'transparent',
                color: V?.ink || '#000000',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={submitting}
              aria-label={`Confirm ejection of ${member.name || member.id}`}
              style={{
                minHeight: 34,
                padding: '0 16px',
                border: `1px solid ${V?.err || '#e53e3e'}`,
                borderRadius: V?.rs || 4,
                background: V?.err || '#e53e3e',
                color: '#ffffff',
                cursor: submitting ? 'not-allowed' : 'pointer',
                opacity: submitting ? 0.6 : 1,
                fontSize: 12,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {submitting ? (
                <>
                  <CrystalLoader size={14} variant="inline" />
                  <span>Ejecting…</span>
                </>
              ) : (
                <>
                  <Icon name="user-x" size={14} />
                  <span>Confirm Eject</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}

/**
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {string} props.groupId
 * @param {string} props.groupName
 * @param {any} props.member
 * @param {Array<{ id: string, name: string }>} [props.roles]
 * @param {() => void} [props.onRolesSuccess]
 * @param {any} props.V
 * @param {any} [props.t]
 */
export function EditMemberRolesModal({
  isOpen,
  onClose,
  groupId,
  groupName,
  member,
  roles = [],
  onRolesSuccess,
  V,
  t: _t,
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);

  const initialAssignedIds = useMemo(() => {
    const set = new Set();
    if (!member) return set;
    if (Array.isArray(member.roles)) {
      for (const r of member.roles) {
        const id = typeof r === 'string' ? r : r?.id || r?.roleId;
        if (id) set.add(id.toLowerCase());
      }
    }
    for (const role of roles) {
      if (Array.isArray(role.members)) {
        if (
          role.members.some((m) => {
            const mId = typeof m === 'string' ? m : m?.id;
            return mId && mId.toLowerCase() === member.id?.toLowerCase();
          })
        ) {
          set.add(role.id.toLowerCase());
        }
      }
    }
    return set;
  }, [member, roles]);

  const [selectedRoleIds, setSelectedRoleIds] = useState(() => new Set(initialAssignedIds));

  useEffect(() => {
    setSelectedRoleIds(new Set(initialAssignedIds));
    setError('');
  }, [initialAssignedIds]);

  if (!isOpen || !member) return null;

  const toggleRole = (roleId) => {
    const next = new Set(selectedRoleIds);
    const lower = roleId.toLowerCase();
    if (next.has(lower)) {
      next.delete(lower);
    } else {
      next.add(lower);
    }
    setSelectedRoleIds(next);
  };

  const changes = [];
  for (const role of roles) {
    const lower = role.id.toLowerCase();
    const wasAssigned = initialAssignedIds.has(lower);
    const isAssigned = selectedRoleIds.has(lower);
    if (!wasAssigned && isAssigned) {
      changes.push({ roleId: role.id, memberId: member.id, change: 0 });
    } else if (wasAssigned && !isAssigned) {
      changes.push({ roleId: role.id, memberId: member.id, change: 1 });
    }
  }

  const handleSave = async () => {
    if (submitting || submittingRef.current) return;
    if (changes.length === 0) {
      onClose();
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      await app.modifyGroupRole(groupId, changes);
      Utils.showToast(`Updated roles for ${member.name || member.id}.`, 'success');
      onRolesSuccess?.();
      onClose();
    } catch (err) {
      const sanitized = sanitizeModerationError(err, 'Failed to update member roles.');
      setError(sanitized);
      Utils.showToast(sanitized, 'error');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <FocusTrap active={isOpen} onEscape={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-roles-dialog-title"
        aria-describedby="edit-roles-dialog-desc"
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0, 0, 0, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: 16,
        }}
      >
        <div
          style={{
            background: V?.surf || '#ffffff',
            color: V?.ink || '#000000',
            border: `1px solid ${V?.outv || '#cccccc'}`,
            borderRadius: V?.rs || '8px',
            maxWidth: 480,
            width: '100%',
            maxHeight: '85vh',
            display: 'flex',
            flexDirection: 'column',
            padding: 22,
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 12,
            }}
          >
            <h3
              id="edit-roles-dialog-title"
              style={{
                margin: 0,
                fontSize: 16,
                color: V?.pri,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Icon name="shield" size={17} />
              Manage Roles
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close roles dialog"
              style={{
                border: 0,
                background: 'transparent',
                color: V?.ink2 || '#666666',
                cursor: 'pointer',
                padding: 4,
              }}
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <p
            id="edit-roles-dialog-desc"
            style={{
              margin: '0 0 12px',
              fontSize: 12.5,
              color: V?.ink2 || '#666666',
              lineHeight: 1.45,
            }}
          >
            Assign or remove group roles for <strong>{member.name || member.id}</strong> in{' '}
            <strong>{groupName || 'this group'}</strong>.
          </p>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              border: `1px solid ${V?.outv || '#cccccc'}`,
              borderRadius: V?.rs || 4,
              background: V?.bg || '#f9f9f9',
              padding: '6px 12px',
              display: 'grid',
              gap: 8,
              marginBottom: 12,
            }}
          >
            {roles.length === 0 ? (
              <div
                style={{
                  padding: 14,
                  textAlign: 'center',
                  color: V?.ink2 || '#666666',
                  fontSize: 12,
                }}
              >
                No roles found in this group.
              </div>
            ) : (
              roles.map((role) => {
                const isChecked = selectedRoleIds.has(role.id.toLowerCase());
                return (
                  <label
                    key={role.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: '8px 4px',
                      cursor: 'pointer',
                      borderBottom: `1px solid ${V?.outv || '#cccccc'}`,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleRole(role.id)}
                      style={{ marginTop: 3 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong style={{ display: 'block', fontSize: 13 }}>
                        {role.name || role.title || role.id}
                      </strong>
                      {role.description ? (
                        <small
                          style={{
                            display: 'block',
                            color: V?.ink2 || '#666666',
                            marginTop: 2,
                            fontSize: 11.5,
                          }}
                        >
                          {role.description}
                        </small>
                      ) : null}
                    </div>
                  </label>
                );
              })
            )}
          </div>

          {error ? (
            <div
              role="alert"
              style={{
                color: V?.err || '#e53e3e',
                fontSize: 12,
                lineHeight: 1.4,
                padding: '6px 10px',
                background: 'rgba(239, 68, 68, 0.1)',
                borderRadius: V?.rs || 4,
                marginBottom: 10,
              }}
            >
              {error}
            </div>
          ) : null}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span style={{ fontSize: 12, color: V?.ink2 || '#666666' }}>
              {changes.length === 0
                ? 'No changes'
                : `${changes.length} change${changes.length === 1 ? '' : 's'} pending`}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                style={{
                  minHeight: 34,
                  padding: '0 14px',
                  border: `1px solid ${V?.outv || '#cccccc'}`,
                  borderRadius: V?.rs || 4,
                  background: 'transparent',
                  color: V?.ink || '#000000',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={submitting || changes.length === 0}
                style={{
                  minHeight: 34,
                  padding: '0 16px',
                  border: `1px solid ${V?.pri || '#6366f1'}`,
                  borderRadius: V?.rs || 4,
                  background: V?.pri || '#6366f1',
                  color: V?.onpri || '#ffffff',
                  cursor: submitting || changes.length === 0 ? 'not-allowed' : 'pointer',
                  opacity: submitting || changes.length === 0 ? 0.6 : 1,
                  fontSize: 12,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {submitting ? (
                  <>
                    <CrystalLoader size={14} variant="inline" />
                    <span>Saving…</span>
                  </>
                ) : (
                  'Save Roles'
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}

export { CreateGroupNoticeModal };
