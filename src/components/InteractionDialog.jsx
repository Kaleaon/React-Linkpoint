import { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { app } from '../linkpoint/app';
import { TEXT_BOX_MARKER } from '../linkpoint/interactions';
import { decodeScriptPermissionMask, includesDebitPermission } from '../data/slTypes';
import FocusTrap from './FocusTrap.jsx';
import CrystalLoader from './CrystalLoader.jsx';

/**
 * Second Life llDialog buttons are laid out in a 3-column grid filled bottom-up:
 * indices [0,1,2] form the bottom row, [3,4,5] the row above, etc.
 */
function orderDialogButtonsBottomUp(entries) {
  const rows = [];
  for (let i = 0; i < entries.length; i += 3) {
    rows.push(entries.slice(i, i + 3));
  }
  rows.reverse();
  return rows.flat();
}

// Requests the simulator is waiting on: object dialogs (llDialog), text boxes
// (llTextBox) and teleport offers. Shows the oldest unanswered one as a sheet.
// Nothing appears unless the grid sent it, and the sheet leaves only when the
// request is answered, dismissed, or the session ends.
export default function InteractionDialog() {
  const { actions } = useApp();
  const { V, t } = useTheme();
  const [items, setItems] = useState(() => [...app.interactions.items]);
  const [hasTeleport, setHasTeleport] = useState(() => Boolean(app.interactions.teleportSession));
  const [, setBusyTick] = useState(0);
  const [errors, setErrors] = useState({});
  const [text, setText] = useState('');
  const firstRef = useRef(null);
  const current = items[0] || null;

  useEffect(() => {
    const manager = app.interactions;
    const onChanged = (list) => {
      setItems([...list]);
      setHasTeleport(Boolean(manager.teleportSession));
      setBusyTick((n) => n + 1);
    };
    const onInteractionChanged = ({ teleportSession }) => {
      setHasTeleport(Boolean(teleportSession));
    };
    const onFailed = ({ id, message }) => setErrors((previous) => ({ ...previous, [id]: message }));
    const onAccepted = () => actions.notify('Teleport accepted');
    manager.on('interactions_changed', onChanged);
    manager.on('interaction_changed', onInteractionChanged);
    manager.on('interaction_failed', onFailed);
    manager.on('lure_accepted', onAccepted);
    setItems([...manager.items]);
    setHasTeleport(Boolean(manager.teleportSession));
    return () => {
      manager.off('interactions_changed', onChanged);
      manager.off('interaction_changed', onInteractionChanged);
      manager.off('interaction_failed', onFailed);
      manager.off('lure_accepted', onAccepted);
    };
  }, [actions]);

  // A new request starts with an empty text box, and focus moves into it.
  const currentId = current ? current.id : null;
  useEffect(() => {
    setText('');
    if (currentId && firstRef.current) firstRef.current.focus();
  }, [currentId]);

  if (!current) return null;

  const busy = app.interactions.isBusy(current.id);
  const error = errors[current.id];
  const waiting = items.length - 1;
  const isLure = current.kind === 'lure';
  const isInventoryOffer = current.kind === 'inventory-offer';
  const isGroupInvite = current.kind === 'group-invite';
  const isScriptQuestion = current.kind === 'script-question';
  const isLoadUrl = current.kind === 'load-url';
  const isScriptTeleport = current.kind === 'script-teleport';
  const isDialog =
    !isLure &&
    !isInventoryOffer &&
    !isGroupInvite &&
    !isScriptQuestion &&
    !isLoadUrl &&
    !isScriptTeleport;
  const isTextBox = isDialog && current.textBox;

  const decodedPermissions = isScriptQuestion
    ? decodeScriptPermissionMask(current.questions || 0)
    : [];
  const hasDebitWarning = isScriptQuestion && includesDebitPermission(current.questions || 0);

  const button = {
    flex: '1 1 40%',
    minHeight: 46,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: V.outv,
    borderRadius: V.rs,
    background: 'transparent',
    font: `700 11px/1 ${t.font}`,
    letterSpacing: '.1em',
    color: V.ink,
    textAlign: 'center',
    padding: '0 8px',
    cursor: busy ? 'default' : 'pointer',
    opacity: busy ? 0.55 : 1,
  };
  const primary = { ...button, background: V.pri, color: V.onpri, borderColor: V.pri };
  const dim = { ...button, color: V.ink2 };

  const where =
    isLure && current.position
      ? `Position ${current.position.map((n) => Math.round(n)).join(', ')}${current.gridX != null && current.gridY != null ? ` · grid ${current.gridX}, ${current.gridY}` : ''}`
      : isScriptTeleport
        ? `Destination: ${current.simName || 'Unknown region'}${
            Array.isArray(current.simPosition)
              ? ` (${current.simPosition.map((n) => Math.round(n)).join(', ')})`
              : ''
          }`
        : null;

  const heading = isLure
    ? `${current.fromName || 'A resident'} offers to teleport you`
    : isInventoryOffer
      ? `${current.fromName || 'A resident'} offered you an item`
      : isGroupInvite
        ? `${current.fromName || 'A resident'} invited you to join a group`
        : isScriptQuestion
          ? `${current.objectName || 'A scripted object'} requests script permissions`
          : isLoadUrl
            ? `${current.objectName || 'A scripted object'} wants to open a web link`
            : isScriptTeleport
              ? `${current.objectName || 'A scripted object'} requests a teleport`
              : current.objectName || 'Object';

  const kind = isLure
    ? 'TELEPORT OFFER'
    : isInventoryOffer
      ? 'INVENTORY OFFER'
      : isGroupInvite
        ? 'GROUP INVITATION'
        : isScriptQuestion
          ? hasDebitWarning
            ? 'HIGH-RISK SCRIPT PERMISSION'
            : 'SCRIPT PERMISSION'
          : isLoadUrl
            ? 'EXTERNAL WEB LINK'
            : isScriptTeleport
              ? 'SCRIPT TELEPORT'
              : isTextBox
                ? 'TEXT INPUT'
                : 'OBJECT DIALOG';

  const visibleButtons =
    !isDialog || isTextBox
      ? []
      : orderDialogButtonsBottomUp(
          (current.buttons || [])
            .map((label, index) => ({ label, index }))
            .filter((entry) => entry.label !== TEXT_BOX_MARKER),
        );

  // Starting a new attempt clears the previous failure for this request.
  const attempt = (run) => {
    setErrors(({ [current.id]: _cleared, ...rest }) => rest);
    void run();
  };
  const submitText = () => {
    if (!busy && text.trim()) attempt(() => app.interactions.answerText(current.id, text));
  };

  return (
    <FocusTrap
      active={!!current && !hasTeleport}
      onEscape={() => {
        if (currentId) void app.interactions.dismiss(currentId);
      }}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 70,
        background: 'rgba(0,0,0,.62)',
        display: 'flex',
        alignItems: 'flex-end',
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="interaction-title"
        aria-describedby="interaction-body"
        style={{
          width: '100%',
          background: V.surf,
          borderTop: `1px solid ${V.pri}`,
          borderRadius: `${V.rl} ${V.rl} 0 0`,
          padding: '18px 16px 22px',
          maxHeight: '86%',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 10 }}>
          <span
            style={{ flex: 1, font: `600 12px/1 ${t.font}`, letterSpacing: '.2em', color: V.pri }}
          >
            {kind}
          </span>
          {waiting > 0 ? (
            <span style={{ font: `400 11px/1 ${t.font}`, color: V.ink2 }}>
              {waiting} more waiting
            </span>
          ) : null}
        </div>
        <div id="interaction-title" style={{ font: `600 15px/1.35 ${t.font}`, color: V.ink }}>
          {heading}
        </div>
        {!isLure && current.ownerName ? (
          <div style={{ font: `400 11px/1.4 ${t.font}`, color: V.ink2, marginTop: 2 }}>
            Owned by {current.ownerName}
          </div>
        ) : null}
        <div
          id="interaction-body"
          style={{
            font: `400 12.5px/1.65 ${t.font}`,
            color: V.ink2,
            marginTop: 8,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          }}
        >
          {isScriptQuestion
            ? `This object is asking for the following runtime permissions (${decodedPermissions.length}):`
            : current.message || (isLure ? 'No message.' : '')}
        </div>
        {hasDebitWarning ? (
          <div
            role="alert"
            data-testid="permission-debit-warning"
            style={{
              marginTop: 10,
              padding: '10px 12px',
              borderRadius: V.rs,
              background: 'rgba(220, 38, 38, 0.14)',
              border: `1.5px solid ${V.err}`,
              color: V.err,
              font: `700 12px/1.45 ${t.font}`,
            }}
          >
            SCAM WARNING — PERMISSION_DEBIT (L$): Granting this allows this object to withdraw
            Linden Dollars (L$) from your account without further confirmation. Only grant if you
            completely trust the owner.
          </div>
        ) : null}
        {isScriptQuestion && decodedPermissions.length > 0 ? (
          <ul
            aria-label="Requested script permissions"
            style={{
              margin: '10px 0 0',
              padding: '8px 12px 8px 24px',
              borderRadius: V.rs,
              border: `1px solid ${V.outv}`,
              background: V.bg,
              font: `400 11.5px/1.5 ${t.font}`,
              color: V.ink,
            }}
          >
            {decodedPermissions.map((perm) => (
              <li
                key={perm.key}
                style={{
                  color: perm.highRisk ? V.err : V.ink,
                  fontWeight: perm.highRisk ? 700 : 400,
                }}
              >
                <strong>{perm.label}</strong> — {perm.description}
              </li>
            ))}
          </ul>
        ) : null}
        {isLoadUrl ? (
          <div
            style={{
              marginTop: 10,
              padding: '9px 10px',
              borderRadius: V.rs,
              border: `1px solid ${current.httpsAllowed ? V.outv : V.err}`,
              background: V.bg,
              font: `400 11.5px/1.5 monospace`,
              color: current.httpsAllowed ? V.ink : V.err,
              wordBreak: 'break-all',
            }}
          >
            {current.url || '(empty URL)'}
            {!current.httpsAllowed ? (
              <div style={{ marginTop: 6, fontFamily: t.font, fontWeight: 700 }}>
                Blocked: Only HTTPS links may be opened from scripted objects.
              </div>
            ) : null}
          </div>
        ) : null}
        {where ? (
          <div
            style={{
              marginTop: 10,
              border: `1px dashed ${V.outv}`,
              borderRadius: V.rs,
              padding: 9,
              font: `400 11px/1.6 ${t.font}`,
              color: V.ink2,
            }}
          >
            {where}
          </div>
        ) : null}

        {isTextBox ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submitText();
            }}
            style={{ marginTop: 12 }}
          >
            <input
              ref={firstRef}
              aria-label="Your reply"
              value={text}
              maxLength={255}
              disabled={busy}
              onChange={(event) => setText(event.target.value)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                minHeight: 44,
                padding: '0 10px',
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                background: V.bg,
                color: V.ink,
                font: `400 13px/1 ${t.font}`,
              }}
            />
          </form>
        ) : null}

        {error ? (
          <div
            role="alert"
            style={{ marginTop: 10, color: V.err, font: `500 11.5px/1.4 ${t.font}` }}
          >
            {error}
          </div>
        ) : null}
        {busy ? (
          <div
            role="status"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginTop: 10,
              color: V.ink2,
              font: `400 11.5px/1.4 ${t.font}`,
            }}
          >
            <CrystalLoader size={16} variant="inline" />
            <span>{isLure ? 'Teleporting…' : 'Waiting for the grid…'}</span>
          </div>
        ) : null}

        <div
          style={
            isDialog && !isTextBox && visibleButtons.length > 0
              ? {
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: 8,
                  marginTop: 14,
                }
              : { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }
          }
        >
          {isLure ? (
            <>
              <button
                type="button"
                ref={firstRef}
                disabled={busy}
                style={primary}
                onClick={() => attempt(() => app.interactions.acceptLure(current.id))}
              >
                ACCEPT
              </button>
              <button
                type="button"
                disabled={busy}
                style={dim}
                onClick={() => attempt(() => app.interactions.declineLure(current.id))}
              >
                DECLINE
              </button>
            </>
          ) : isInventoryOffer ? (
            <>
              <button
                type="button"
                ref={firstRef}
                disabled={busy}
                style={primary}
                onClick={() => attempt(() => app.interactions.acceptInventoryOffer(current.id))}
              >
                ACCEPT
              </button>
              <button
                type="button"
                disabled={busy}
                style={dim}
                onClick={() => attempt(() => app.interactions.declineInventoryOffer(current.id))}
              >
                DECLINE
              </button>
            </>
          ) : isGroupInvite ? (
            <>
              <button
                type="button"
                ref={firstRef}
                disabled={busy}
                style={primary}
                onClick={() => attempt(() => app.interactions.acceptGroupInvite(current.id))}
              >
                ACCEPT
              </button>
              <button
                type="button"
                disabled={busy}
                style={dim}
                onClick={() => attempt(() => app.interactions.declineGroupInvite(current.id))}
              >
                DECLINE
              </button>
            </>
          ) : isScriptQuestion ? (
            <>
              <button
                type="button"
                ref={hasDebitWarning ? undefined : firstRef}
                disabled={busy}
                style={
                  hasDebitWarning
                    ? { ...button, background: V.err, color: V.onpri || '#fff', borderColor: V.err }
                    : primary
                }
                onClick={() =>
                  attempt(() => app.interactions.answerScriptQuestion(current.id, true))
                }
              >
                {hasDebitWarning ? 'GRANT L$ DEBIT' : 'GRANT'}
              </button>
              <button
                type="button"
                ref={hasDebitWarning ? firstRef : undefined}
                disabled={busy}
                style={dim}
                onClick={() =>
                  attempt(() => app.interactions.answerScriptQuestion(current.id, false))
                }
              >
                DENY
              </button>
            </>
          ) : isLoadUrl ? (
            <>
              <button
                type="button"
                ref={current.httpsAllowed ? firstRef : undefined}
                disabled={busy || !current.httpsAllowed}
                style={current.httpsAllowed ? primary : { ...dim, opacity: 0.5, cursor: 'default' }}
                onClick={() =>
                  attempt(async () => {
                    const res = await app.interactions.confirmLoadURL(current.id);
                    if (res?.url && typeof window !== 'undefined') {
                      window.open(res.url, '_blank', 'noopener,noreferrer');
                    }
                  })
                }
              >
                OPEN HTTPS LINK
              </button>
              <button
                type="button"
                ref={current.httpsAllowed ? undefined : firstRef}
                disabled={busy}
                style={dim}
                onClick={() => void app.interactions.dismiss(current.id)}
              >
                CANCEL
              </button>
            </>
          ) : isScriptTeleport ? (
            <>
              <button
                type="button"
                ref={firstRef}
                disabled={busy}
                style={primary}
                onClick={() => attempt(() => app.interactions.acceptScriptTeleport(current.id))}
              >
                TELEPORT
              </button>
              <button
                type="button"
                disabled={busy}
                style={dim}
                onClick={() => void app.interactions.dismiss(current.id)}
              >
                DECLINE
              </button>
            </>
          ) : isTextBox ? (
            <>
              <button
                type="button"
                disabled={busy || !text.trim()}
                style={
                  busy || !text.trim() ? { ...primary, opacity: 0.55, cursor: 'default' } : primary
                }
                onClick={submitText}
              >
                SEND
              </button>
              <button
                type="button"
                disabled={busy}
                style={dim}
                onClick={() => void app.interactions.dismiss(current.id)}
              >
                IGNORE
              </button>
            </>
          ) : (
            <>
              {visibleButtons.map((entry, position) => (
                <button
                  type="button"
                  key={entry.index}
                  ref={position === 0 ? firstRef : undefined}
                  disabled={busy}
                  style={button}
                  onClick={() =>
                    attempt(() => app.interactions.answerButton(current.id, entry.index))
                  }
                >
                  {entry.label}
                </button>
              ))}
              <button
                type="button"
                ref={visibleButtons.length ? undefined : firstRef}
                disabled={busy}
                style={visibleButtons.length > 0 ? { ...dim, gridColumn: '1 / -1' } : dim}
                onClick={() => void app.interactions.dismiss(current.id)}
              >
                {visibleButtons.length ? 'IGNORE' : 'OK'}
              </button>
            </>
          )}
        </div>
        {isLure ? (
          <div style={{ marginTop: 8, font: `400 10.5px/1.4 ${t.font}`, color: V.ink2 }}>
            Declining notifies the sender.
          </div>
        ) : null}
      </div>
    </FocusTrap>
  );
}
