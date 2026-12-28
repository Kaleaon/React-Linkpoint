import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { useRlvState, RLV_STRINGS } from '../hooks/useRlvState.ts';
import { app } from '../linkpoint/app';
import Icon from './Icon.jsx';
import FloaterChrome from './FloaterChrome.tsx';
import { deskKind, deskGeometry } from '../theme/deskStyle.js';
import {
  MAX_LANDMARK_DESC_BYTES,
  MAX_LANDMARK_NAME_BYTES,
  getUtf8ByteLength,
  truncateUtf8Bytes,
  formatMaturityRating,
} from '../linkpoint/landmark';

/**
 * Dedicated Firestorm-parity Create Landmark floater (`floater_create_landmark`).
 *
 * @param {{
 *   embedded?: boolean,
 *   onClose?: (() => void) | null,
 *   onCreate?: ((params: any) => Promise<any>) | null,
 *   onOpenLayoutDialog?: ((floaterId: string, section?: string, triggerEl?: HTMLElement | null) => void) | null,
 * }} props
 */
export default function LandmarkFloater({
  embedded = false,
  onClose: customClose = null,
  onCreate: customCreate = null,
  onOpenLayoutDialog = null,
}) {
  const { state, actions } = useApp();
  const { V, t, ink } = useTheme();
  const rlv = useRlvState();
  const locationRestricted = !rlv.canShowLocation;

  const kind = deskKind(t);
  const G = deskGeometry(kind);

  const r = actions?.flR ? actions.flR('CreateLandmark') : { x: 340, y: 96, w: 420, h: 420 };
  const isMaximized = Boolean(state?.flMax?.CreateLandmark);
  const act = state?.screen === 'CreateLandmark';

  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 900,
  }));
  const availW = Math.max(216, viewport.w - G.rail);
  const availH = Math.max(180, viewport.h - G.top - G.dock);
  const frameW = Math.max(216, Math.min(availW, r.w));
  const frameH = Math.max(180, Math.min(availH, r.h));
  const frameX = Math.max(0, Math.min(Math.max(0, availW - frameW), r.x));
  const frameY = Math.max(0, Math.min(Math.max(0, availH - frameH), r.y));

  const [, setWorldRev] = useState(0);
  const [folderOptions, setFolderOptions] = useState([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState('');
  const userChangedFolderRef = useRef(false);

  const [name, setName] = useState('');
  const userEditedNameRef = useRef(false);
  const [description, setDescription] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // Read live world / parcel context without fabricating values
  const region = app.world?.region || null;
  const parcel = region?.parcel || null;
  const rawParcelName =
    (typeof parcel?.name === 'string' && parcel.name.trim()) ||
    (typeof parcel?.Name === 'string' && parcel.Name.trim()) ||
    '';
  const rawRegionName =
    (typeof region?.name === 'string' && region.name.trim()) ||
    (typeof app.world?.regionName === 'string' && app.world.regionName.trim()) ||
    (typeof app.protocol?.authReply?.sim_name === 'string' &&
      app.protocol.authReply.sim_name.trim()) ||
    '';
  const parcelName = locationRestricted ? RLV_STRINGS.hiddenParcel : rawParcelName;
  const regionName = locationRestricted ? RLV_STRINGS.hiddenRegion : rawRegionName;
  const maturityRating = locationRestricted
    ? RLV_STRINGS.hiddenGeneric
    : formatMaturityRating(region);
  const avatarPosition = Array.isArray(app.world?.avatarPosition) ? app.world.avatarPosition : null;
  const coordsText = locationRestricted
    ? RLV_STRINGS.hiddenGeneric
    : avatarPosition &&
        avatarPosition.length >= 3 &&
        avatarPosition.slice(0, 3).every((n) => typeof n === 'number' && Number.isFinite(n))
      ? `${Math.round(avatarPosition[0])}, ${Math.round(avatarPosition[1])}, ${Math.round(avatarPosition[2])}`
      : '—';

  // Subscribe to live parcel / region / position and viewport updates
  useEffect(() => {
    const bump = () => setWorldRev((v) => v + 1);
    const events = ['region_changed', 'parcel_changed', 'avatar_moved'];
    events.forEach((ev) => app.world?.on?.(ev, bump));
    const onResize = () => {
      if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
        setViewport({ w: window.innerWidth, h: window.innerHeight });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onResize);
    }
    return () => {
      events.forEach((ev) => app.world?.off?.(ev, bump));
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onResize);
      }
    };
  }, []);

  // Pre-populate landmark name from live parcel/region when user hasn't typed a custom name
  useEffect(() => {
    if (userEditedNameRef.current) return;
    if (locationRestricted) {
      setName('');
      return;
    }
    const suggested = rawParcelName || rawRegionName;
    if (suggested) {
      setName(truncateUtf8Bytes(suggested, MAX_LANDMARK_NAME_BYTES));
    }
  }, [locationRestricted, rawParcelName, rawRegionName]);

  // Populate hierarchical folder selector asynchronously without blocking UI thread
  const refreshFolders = useCallback(() => {
    const controller = new AbortController();
    setFoldersLoading(true);

    void (async () => {
      try {
        if (typeof app.inventory?.getFolderHierarchyOptions === 'function') {
          const { options, defaultFolderId } = await app.inventory.getFolderHierarchyOptions({
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          setFolderOptions(options);
          setSelectedFolderId((prev) => {
            if (userChangedFolderRef.current && prev && options.some((o) => o.id === prev)) {
              return prev;
            }
            if (prev && options.some((o) => o.id === prev) && !defaultFolderId) {
              return prev;
            }
            return defaultFolderId || options[0]?.id || '';
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setFoldersLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, []);

  useEffect(() => {
    const abortInitial = refreshFolders();

    if (
      app.inventory &&
      app.inventory.folders?.size === 0 &&
      !app.inventory.isLoading &&
      app.auth?.isLoggedIn?.()
    ) {
      void app.inventory.load();
    }

    const onInventoryChange = () => {
      refreshFolders();
    };
    app.inventory?.on?.('inventory_loaded', onInventoryChange);
    app.inventory?.on?.('inventory_updated', onInventoryChange);

    return () => {
      abortInitial();
      app.inventory?.off?.('inventory_loaded', onInventoryChange);
      app.inventory?.off?.('inventory_updated', onInventoryChange);
    };
  }, [refreshFolders]);

  const descByteLength = useMemo(() => getUtf8ByteLength(description), [description]);

  const handleNameChange = (e) => {
    userEditedNameRef.current = true;
    setName(truncateUtf8Bytes(e.target.value, MAX_LANDMARK_NAME_BYTES));
  };

  const handleDescriptionChange = (e) => {
    setDescription(truncateUtf8Bytes(e.target.value, MAX_LANDMARK_DESC_BYTES));
  };

  const handleFolderChange = (e) => {
    userChangedFolderRef.current = true;
    setSelectedFolderId(e.target.value);
  };

  const handleClose = useCallback(() => {
    if (customClose) {
      customClose();
    } else if (actions?.closeLandmarkFloater) {
      actions.closeLandmarkFloater();
    } else if (actions?.flClose) {
      actions.flClose('CreateLandmark');
    }
  }, [customClose, actions]);

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (isSaving) return;
    if (locationRestricted) {
      setErrorMessage(
        'Blocked by RLV: creating landmarks is restricted while @showloc=n is active.',
      );
      return;
    }

    const trimmedName = truncateUtf8Bytes(
      name.trim() || parcelName || regionName || 'Landmark',
      MAX_LANDMARK_NAME_BYTES,
    );
    const trimmedDesc = truncateUtf8Bytes(description, MAX_LANDMARK_DESC_BYTES);
    const targetFolderId = selectedFolderId || app.inventory?.getLandmarksFolder?.()?.id || '';

    setIsSaving(true);
    setErrorMessage('');

    try {
      const payload = {
        name: trimmedName,
        description: trimmedDesc,
        folderId: targetFolderId,
        ...(avatarPosition && avatarPosition.length >= 3
          ? {
              position: [
                Number(avatarPosition[0]),
                Number(avatarPosition[1]),
                Number(avatarPosition[2]),
              ],
            }
          : {}),
        ...(region?.id ? { regionId: String(region.id) } : {}),
        ...(regionName ? { regionName } : {}),
        ...(parcelName ? { parcelName } : {}),
        ...(typeof parcel?.id === 'number'
          ? { parcelLocalId: parcel.id }
          : typeof parcel?.LocalID === 'number'
            ? { parcelLocalId: parcel.LocalID }
            : {}),
      };

      if (customCreate) {
        await customCreate(payload);
      } else if (typeof app.inventory?.createLandmark === 'function') {
        await app.inventory.createLandmark(payload);
      } else {
        throw new Error('Landmark creation is unavailable');
      }

      actions?.notify?.(`Landmark "${trimmedName}" saved.`);
      handleClose();
    } catch (err) {
      const msg = err?.message || 'Failed to create landmark.';
      setErrorMessage(msg);
      actions?.notify?.(`Could not create landmark: ${msg}`);
    } finally {
      setIsSaving(false);
    }
  };

  const maturityColor =
    maturityRating === 'Adult'
      ? V.err
      : maturityRating === 'Moderate'
        ? V.pri
        : maturityRating === 'General'
          ? V.ok
          : V.ink2;

  const bodyContent = (
    <form
      onSubmit={handleSubmit}
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '11px',
        background: V.surf,
        color: V.ink,
        fontFamily: t.font,
      }}
    >
      {/* Current Parcel & Region Information */}
      <section
        aria-label="Current parcel information"
        style={{
          padding: '9px 11px',
          background: V.surf2,
          border: `1px solid ${V.outv}`,
          borderRadius: kind === 'default' ? V.rs : 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span
            style={{
              font: '600 10px/1 ' + t.dfont,
              color: V.ink2,
              letterSpacing: '.08em',
              textTransform: 'uppercase',
            }}
          >
            Current Location
          </span>
          <span
            data-testid="landmark-maturity-badge"
            style={{
              padding: '2px 7px',
              font: '700 9.5px/1.2 ' + t.dfont,
              letterSpacing: '.06em',
              textTransform: 'uppercase',
              borderRadius: kind === 'default' ? V.rs : 0,
              border: `1px solid ${maturityColor}`,
              color: maturityColor,
              background: V.surf,
            }}
          >
            {maturityRating}
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '88px 1fr',
            rowGap: '4px',
            columnGap: '8px',
            fontSize: '11.5px',
            lineHeight: 1.35,
          }}
        >
          <span style={{ color: V.ink2 }}>Parcel:</span>
          <span
            data-testid="landmark-parcel-name"
            style={{
              color: V.ink,
              fontWeight: 600,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {parcelName || '—'}
          </span>

          <span style={{ color: V.ink2 }}>Region:</span>
          <span
            data-testid="landmark-region-name"
            style={{
              color: V.ink,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {regionName || '—'}
          </span>

          <span style={{ color: V.ink2 }}>Maturity:</span>
          <span data-testid="landmark-maturity-text" style={{ color: V.ink }}>
            {maturityRating}
          </span>

          <span style={{ color: V.ink2 }}>Position:</span>
          <span
            data-testid="landmark-coordinates"
            style={{ color: V.ink2, fontFamily: t.mfont || t.font }}
          >
            {coordsText}
          </span>
        </div>
      </section>

      {/* Landmark Name */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <label
          htmlFor="landmark-name-input"
          style={{
            font: '600 10.5px/1.2 ' + t.dfont,
            color: V.ink2,
            letterSpacing: '.05em',
          }}
        >
          Name
        </label>
        <input
          id="landmark-name-input"
          type="text"
          value={name}
          onChange={handleNameChange}
          placeholder="Landmark name"
          disabled={isSaving}
          style={{
            height: '30px',
            padding: '0 9px',
            background: V.bg,
            color: V.ink,
            border: `1px solid ${V.outv}`,
            borderRadius: kind === 'default' ? V.rs : 0,
            font: '400 12px/1 ' + t.font,
            boxSizing: 'border-box',
          }}
        />
      </div>

      {/* Hierarchical Folder Selector */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <label
            htmlFor="landmark-folder-select"
            style={{
              font: '600 10.5px/1.2 ' + t.dfont,
              color: V.ink2,
              letterSpacing: '.05em',
            }}
          >
            Save in Folder
          </label>
          {foldersLoading && (
            <span style={{ font: '400 10px/1 ' + t.font, color: V.ink2 }}>Loading folders…</span>
          )}
        </div>
        <select
          id="landmark-folder-select"
          aria-label="Save in Folder"
          value={selectedFolderId}
          onChange={handleFolderChange}
          disabled={isSaving}
          style={{
            height: '30px',
            padding: '0 8px',
            background: V.bg,
            color: V.ink,
            border: `1px solid ${V.outv}`,
            borderRadius: kind === 'default' ? V.rs : 0,
            font: '400 12px/1 ' + t.font,
            boxSizing: 'border-box',
          }}
        >
          {folderOptions.length === 0 ? (
            <option value="">Landmarks (Default)</option>
          ) : (
            folderOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.pathLabel}
              </option>
            ))
          )}
        </select>
      </div>

      {/* Description / Notes (127-byte UTF-8 limit) */}
      <div
        style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minHeight: '68px' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <label
            htmlFor="landmark-description-input"
            style={{
              font: '600 10.5px/1.2 ' + t.dfont,
              color: V.ink2,
              letterSpacing: '.05em',
            }}
          >
            Notes
          </label>
          <span
            data-testid="landmark-desc-bytes"
            style={{
              font: '400 10px/1 ' + t.font,
              color: descByteLength >= MAX_LANDMARK_DESC_BYTES ? V.pri : V.ink2,
            }}
          >
            {descByteLength} / {MAX_LANDMARK_DESC_BYTES} bytes
          </span>
        </div>
        <textarea
          id="landmark-description-input"
          value={description}
          onChange={handleDescriptionChange}
          placeholder="Optional notes (up to 127 bytes)"
          disabled={isSaving}
          rows={3}
          style={{
            flex: 1,
            minHeight: '56px',
            padding: '7px 9px',
            background: V.bg,
            color: V.ink,
            border: `1px solid ${V.outv}`,
            borderRadius: kind === 'default' ? V.rs : 0,
            font: '400 12px/1.35 ' + t.font,
            resize: 'none',
            boxSizing: 'border-box',
          }}
        />
      </div>

      {errorMessage && (
        <div
          role="alert"
          style={{
            padding: '6px 9px',
            background: V.surf2,
            borderLeft: `3px solid ${V.err}`,
            color: V.err,
            font: '500 11px/1.3 ' + t.font,
          }}
        >
          {errorMessage}
        </div>
      )}

      {/* Action Buttons */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: '8px',
          paddingTop: '4px',
        }}
      >
        <button
          type="button"
          onClick={handleClose}
          disabled={isSaving}
          style={{
            height: '30px',
            padding: '0 12px',
            background: V.surf2,
            color: V.ink,
            border: `1px solid ${V.outv}`,
            borderRadius: kind === 'default' ? V.rs : 0,
            font: '600 11px/1 ' + t.dfont,
            cursor: isSaving ? 'default' : 'pointer',
          }}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSaving}
          style={{
            height: '30px',
            padding: '0 14px',
            background: V.pri,
            color: ink(V.pri, [V.bg, V.onpri, V.ink]),
            border: `1px solid ${V.pri}`,
            borderRadius: kind === 'default' ? V.rs : 0,
            font: '700 11px/1 ' + t.dfont,
            letterSpacing: '.04em',
            cursor: isSaving ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <Icon name="map-pin" size={12} />
          {isSaving ? 'Saving…' : 'Create Landmark'}
        </button>
      </div>
    </form>
  );

  if (embedded) {
    return (
      <div
        role="region"
        aria-label="Create Landmark"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}
      >
        {bodyContent}
      </div>
    );
  }

  return (
    <FloaterChrome
      floaterId="CreateLandmark"
      title="Create Landmark"
      icon="map-pin"
      active={act}
      isMaximized={isMaximized}
      rect={{ x: frameX, y: frameY, w: frameW, h: frameH }}
      availW={availW}
      minWidth={216}
      zIndex={act ? 70 : 10 + Math.max(0, (state?.flZ || []).indexOf('CreateLandmark'))}
      role="dialog"
      ariaModal="false"
      ariaLabel="Create Landmark"
      dataTestId="landmark-floater"
      dragHandleTestId="landmark-floater-drag-handle"
      sweepBadge={act ? 'MARK' : 'SYS'}
      onFocus={() => actions?.flFocus?.('CreateLandmark')}
      onStartDrag={(e) => actions?.flDrag?.('CreateLandmark', e, 'move')}
      onMove={(dx, dy) => actions?.flMove?.('CreateLandmark', dx, dy)}
      onSnap={(mode) => actions?.flSnap?.('CreateLandmark', mode)}
      onMinimize={() => actions?.flToggle?.('CreateLandmark')}
      onClose={handleClose}
      onStartResize={(e) => actions?.flDrag?.('CreateLandmark', e, 'size')}
      onResize={(dw, dh) => actions?.flResize?.('CreateLandmark', dw, dh)}
      onOpenLayoutDialog={onOpenLayoutDialog}
    >
      {bodyContent}
    </FloaterChrome>
  );
}
