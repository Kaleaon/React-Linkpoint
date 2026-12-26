// Dialogs are populated from live simulator events. Static fabricated session
// offers are never invented; this module defines structural descriptors and
// live-event dialog builders used by SystemDialog for scripted prompts.

export const DIALOGS = {
  'script-question': {
    kind: 'SCRIPT PERMISSION',
    icon: 'shield-alert',
    title: 'Script Permission Request',
    body: 'A scripted object is requesting permissions to act on your avatar or account.',
    meta: null,
    buttons: [
      { label: 'GRANT', primary: true },
      { label: 'DENY', dim: true },
    ],
  },
  'load-url': {
    kind: 'EXTERNAL LINK',
    icon: 'external-link',
    title: 'Open External HTTPS URL',
    body: 'A scripted object wants to open an external website. Only HTTPS links are permitted and require your explicit confirmation.',
    meta: null,
    buttons: [
      { label: 'OPEN LINK', primary: true },
      { label: 'CANCEL', dim: true },
    ],
  },
  'script-teleport': {
    kind: 'SCRIPT TELEPORT',
    icon: 'compass',
    title: 'Script Teleport Request',
    body: 'A scripted object is offering to teleport your avatar to another region.',
    meta: null,
    buttons: [
      { label: 'TELEPORT', primary: true },
      { label: 'DECLINE', dim: true },
    ],
  },
  'script-dialog': {
    kind: 'OBJECT DIALOG',
    icon: 'message-square',
    title: 'Scripted Object Dialog',
    body: 'A scripted object sent a dialog prompt.',
    meta: null,
    buttons: [{ label: 'IGNORE', dim: true }],
  },
};

/**
 * Build a SystemDialog descriptor dynamically from a live simulator prompt payload.
 */
export function buildLiveSystemDialog(kind, payload = {}) {
  const base = DIALOGS[kind];
  if (!base) return null;
  if (kind === 'script-question') {
    const objectName = payload.objectName || 'Scripted Object';
    const ownerName = payload.ownerName ? `Owned by ${payload.ownerName}` : '';
    const permissions = Array.isArray(payload.permissions) ? payload.permissions : [];
    const hasDebit = Boolean(payload.hasDebit);
    return {
      ...base,
      title: `${objectName} requests permissions`,
      body: hasDebit
        ? 'WARNING: This script requests PERMISSION_DEBIT (take Linden dollars L$ from your account). Only grant this to trusted objects.'
        : permissions.length
          ? `Requested permissions: ${permissions.join(', ')}.`
          : base.body,
      meta: [ownerName, payload.taskId ? `Object: ${payload.taskId}` : '']
        .filter(Boolean)
        .join(' · '),
      highRisk: hasDebit,
    };
  }
  if (kind === 'load-url') {
    const url = String(payload.url || '');
    const httpsAllowed = Boolean(payload.httpsAllowed);
    return {
      ...base,
      title: `${payload.objectName || 'Scripted Object'} wants to open a link`,
      body: httpsAllowed
        ? payload.message || 'Confirm before opening this external HTTPS link.'
        : 'Blocked: this URL does not use https:// and cannot be opened.',
      meta: url || null,
      buttons: httpsAllowed ? base.buttons : [{ label: 'CLOSE', dim: true }],
    };
  }
  if (kind === 'script-teleport') {
    const pos = Array.isArray(payload.simPosition)
      ? payload.simPosition.map((n) => Math.round(n)).join(', ')
      : '';
    return {
      ...base,
      title: `${payload.objectName || 'Scripted Object'} offers a teleport`,
      body: payload.simName
        ? `Destination: ${payload.simName}${pos ? ` (${pos})` : ''}`
        : base.body,
      meta: payload.simName ? `Region: ${payload.simName}` : null,
    };
  }
  return {
    ...base,
    title: payload.title || payload.objectName || base.title,
    body: payload.body || payload.message || base.body,
    meta: payload.meta || null,
  };
}
