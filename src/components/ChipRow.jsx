import { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { inkOn } from '@linkpoint/design-system/tokens';
import { app } from '../linkpoint/app';
import SplitActionChip from './SplitActionChip.jsx';
import PresenceIndicator from './PresenceIndicator.jsx';

// Ported from `chips`/`chipList`/`activeChip` — Chat's IM/GROUP thread picker.
// In Lumiya design, IMs ONLY show in-use chats, never the full friend list.
export default function ChipRow() {
  const { state, actions } = useApp();
  const { V, t, LK, scr, norm } = useTheme();
  const [, setRevision] = useState(0);

  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    app.chat.on('message_received', refresh);
    app.chat.on('message_sent', refresh);
    app.chat.on('sessions_changed', refresh);
    return () => {
      app.chat.off('message_received', refresh);
      app.chat.off('message_sent', refresh);
      app.chat.off('sessions_changed', refresh);
    };
  }, []);

  if (!norm || scr !== 'Chat' || LK.chips === false) return null;

  const curTab = state.tabs.Chat;
  const friends = app.friends.getFriends();
  const imThreads = app.chat.getIMThreads();
  const realGroups = app.groups.getGroups();

  // ONLY in-use chats are shown for the IM tab (Lumiya design)
  const inUseImContacts = imThreads.map((t) => t.contactName).filter(Boolean);
  const groupNames = realGroups.map((g) => g.name || g.title).filter(Boolean);

  if (curTab === 'IM' && !inUseImContacts.length) {
    return null;
  }

  const chipList = curTab === 'GROUP' ? groupNames : curTab === 'IM' ? inUseImContacts : [];
  if (!chipList.length) return null;

  const activeChip = chipList.includes(state.chip) ? state.chip : chipList[0];

  const consoleLayout = t.nav === 'SWEEP';
  const chipBase = {
    flex: 'none',
    height: '48px',
    padding: '0 10px',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    borderWidth: consoleLayout ? 0 : '1px',
    borderStyle: 'solid',
    borderColor: V.outv,
    borderRadius: consoleLayout ? 0 : V.rs,
    background: consoleLayout ? V.sec2 : V.surf,
    cursor: 'pointer',
    color: consoleLayout ? inkOn(V.sec2) : V.ink2,
  };

  const handleCloseSession = (e, name) => {
    e.stopPropagation();
    app.chat.closeSession(name);
    if (activeChip === name) {
      const remaining = inUseImContacts.filter((n) => n !== name);
      actions.setChip(remaining[0] || '');
    }
  };

  return (
    <div
      style={{
        flex: 'none',
        display: 'flex',
        gap: '6px',
        padding: '8px 12px',
        overflowX: 'auto',
        background: V.bg,
        borderBottom: consoleLayout ? 'none' : `1px solid ${V.outv}`,
      }}
    >
      {chipList.map((n) => {
        const active = activeChip === n;
        const friendObj = friends.find((f) => f.name === n);
        const isOnline = friendObj?.onlineStatus === 'online';
        const threadObj = imThreads.find((t) => t.contactName === n);
        const unreadCount = threadObj?.unreadCount || 0;

        return (
          <SplitActionChip
            key={n}
            onPrimaryClick={() => actions.setChip(n)}
            pressed={active}
            style={{
              ...chipBase,
              padding: curTab === 'IM' ? '0 6px 0 0' : 0,
              gap: '2px',
              cursor: 'default',
              ...(active ? { borderColor: V.pri, background: V.priC, color: V.onpriC } : null),
            }}
            primaryStyle={{
              height: '100%',
              padding: curTab === 'IM' ? '0 4px 0 10px' : '0 10px',
              gap: '6px',
              borderRadius: 'inherit',
            }}
            onSecondaryClick={curTab === 'IM' ? (e) => handleCloseSession(e, n) : undefined}
            secondaryLabel={curTab === 'IM' ? `Close conversation with ${n}` : undefined}
            secondaryTitle={curTab === 'IM' ? `Close conversation with ${n}` : undefined}
            secondaryMinSize={24}
            secondaryPadding={0}
            secondaryStyle={{
              fontSize: '12px',
              opacity: 0.65,
            }}
            secondaryContent={curTab === 'IM' ? '\u00d7' : null}
          >
            <PresenceIndicator isOnline={isOnline} />{' '}
            <span style={{ font: '500 11px/1 ' + t.font, whiteSpace: 'nowrap' }}>{n}</span>
            {unreadCount > 0 && (
              <>
                {' '}
                <span
                  style={{
                    padding: '1px 5px',
                    borderRadius: '10px',
                    fontSize: '9px',
                    fontWeight: 700,
                    background: V.bdg || '#ef4444',
                    color: '#fff',
                  }}
                >
                  {unreadCount}
                  <span className="sr-only"> unread</span>
                </span>
              </>
            )}
          </SplitActionChip>
        );
      })}
      {curTab === 'IM' && (
        <button
          type="button"
          onClick={() => actions.openSearch('Chat', 'FRIENDS')}
          aria-label="Start new Instant Message"
          style={{
            ...chipBase,
            borderStyle: consoleLayout ? 'none' : 'dashed',
            color: consoleLayout ? inkOn(V.sec2) : V.priText,
          }}
          title="Start conversation with friend or resident"
        >
          <span aria-hidden="true" style={{ font: '700 12px/1 ' + t.font, flex: 'none' }}>
            +
          </span>
          <span style={{ font: '600 11px/1 ' + t.font, whiteSpace: 'nowrap' }}>NEW IM</span>
        </button>
      )}
    </div>
  );
}
