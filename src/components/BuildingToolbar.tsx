import React, { useState, useEffect, useId } from 'react';
import { FocusRing } from '@linkpoint/design-system';
import { useTheme } from '../context/ThemeContext.jsx';
import { useRovingTabindex } from '../hooks/useRovingTabindex';
import { app } from '../linkpoint/app';
import { canModifyObject as evaluateCanModifyObject } from '../linkpoint/permissions';
import FocusTrap from './FocusTrap.jsx';
import Icon from './Icon.jsx';
import TouchTarget from './TouchTarget';

export const PRIM_SHAPES = [
  { id: 'box', label: 'Box', icon: 'box' },
  { id: 'cylinder', label: 'Cylinder', icon: 'cylinder' },
  { id: 'prism', label: 'Prism', icon: 'pyramid' },
  { id: 'sphere', label: 'Sphere', icon: 'circle' },
  { id: 'torus', label: 'Torus', icon: 'circle-dot' },
  { id: 'tube', label: 'Tube', icon: 'square' },
  { id: 'ring', label: 'Ring', icon: 'disc' },
] as const;

export type PrimShapeType = (typeof PRIM_SHAPES)[number]['id'];

const PRIM_SHAPE_IDS: readonly PrimShapeType[] = PRIM_SHAPES.map((shape) => shape.id);

const TOOLBAR_MODES = [
  { id: 'create', label: 'REZ PRIM' },
  { id: 'edit', label: 'SHAPE PARAMS' },
  { id: 'linkset', label: 'LINKSET & DEREZ' },
] as const;

type ToolbarMode = (typeof TOOLBAR_MODES)[number]['id'];

const TOOLBAR_MODE_IDS: readonly ToolbarMode[] = TOOLBAR_MODES.map((mode) => mode.id);

export interface BuildingToolbarProps {
  selectedObject?: any;
  selectedObjects?: any[];
  simulatorName?: string | null;
  onRez?: (shape: PrimShapeType, pos?: number[]) => void | Promise<any>;
  onLink?: (objectLocalIds: number[]) => void | Promise<any>;
  onDelink?: (objectLocalIds: number[]) => void | Promise<any>;
  onDerez?: (objectLocalIds: number[]) => void | Promise<any>;
  onUpdateShape?: (params: any) => void | Promise<any>;
  compact?: boolean;
  style?: React.CSSProperties;
  className?: string;
}

function getObjectIdentityKey(obj: any): string | null {
  if (!obj) return null;
  const rawLocalId = obj.localId ?? Number(obj.id);
  const localIdPart =
    typeof rawLocalId === 'number' && Number.isInteger(rawLocalId) && rawLocalId > 0
      ? String(rawLocalId)
      : '';
  const idPart = obj.id ?? obj.uuid ?? '';
  if (!idPart && !localIdPart) return null;
  return `${String(idPart)}::${localIdPart}`;
}

function resolvePrimShapeLabel(obj: any, fallbackShape: PrimShapeType): string {
  const rawShape = obj?.shape ?? obj?.shapeParams?.shape ?? obj?.primParams?.shape ?? fallbackShape;
  const normalized = typeof rawShape === 'string' ? rawShape.trim() : String(rawShape || '').trim();
  const matched = PRIM_SHAPES.find((s) => s.id === normalized.toLowerCase());
  if (matched) return matched.label;
  if (normalized) {
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
  return 'Primitive';
}

function resolveSimulatorName(propSimName?: string | null, obj?: any): string | null {
  const candidates = [
    propSimName,
    obj?.simulatorName,
    obj?.regionName,
    obj?.simName,
    obj?.simulator,
    (app.world as any)?.regionName,
    app.world?.region?.name,
    (app.protocol as any)?.authReply?.sim_name,
    app.protocol?.getDiagnostics?.()?.simName,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed && trimmed.toLowerCase() !== 'unknown region') {
        return trimmed;
      }
    }
  }
  return null;
}

export const BuildingToolbar: React.FC<BuildingToolbarProps> = ({
  selectedObject: propSelectedObject,
  selectedObjects: propSelectedObjects,
  simulatorName,
  onRez,
  onLink,
  onDelink,
  onDerez,
  onUpdateShape,
  compact = false,
  style,
  className,
}) => {
  const { V, t } = useTheme();
  const shapeSelectId = useId();
  const derezTitleId = `${shapeSelectId}-derez-confirm-title`;
  const derezDescId = `${shapeSelectId}-derez-confirm-desc`;
  const [selectedShape, setSelectedShape] = useState<PrimShapeType>('box');
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError?: boolean } | null>(
    null,
  );
  const [activeTab, setActiveTab] = useState<ToolbarMode>('create');
  const [showDerezConfirm, setShowDerezConfirm] = useState<boolean>(false);
  const [confirmTargetKey, setConfirmTargetKey] = useState<string | null>(null);

  const modeRoving = useRovingTabindex<ToolbarMode>({
    tabs: TOOLBAR_MODE_IDS,
    activeTab,
    onSelect: setActiveTab,
    orientation: 'horizontal',
  });

  const shapeRoving = useRovingTabindex<PrimShapeType>({
    tabs: PRIM_SHAPE_IDS,
    activeTab: selectedShape,
    onSelect: setSelectedShape,
    orientation: 'both',
  });

  // Local object selection tracking if not supplied via props
  const [currentObject, setCurrentObject] = useState<any>(
    () => propSelectedObject || app.world.selectedObject,
  );
  const [selectedList, setSelectedList] = useState<any[]>(() => {
    if (propSelectedObjects && propSelectedObjects.length > 0) return propSelectedObjects;
    const selectedSet = app.objects?.getSelectedObjects?.();
    if (selectedSet && selectedSet.size > 0) {
      return Array.from(selectedSet).map((id) => ({
        id,
        localId: Number(id) || app.world.objects.find((o) => o.id === id)?.localId,
      }));
    }
    return propSelectedObject || app.world.selectedObject
      ? [propSelectedObject || app.world.selectedObject]
      : [];
  });

  // Shape editor parameter state
  const [scaleX, setScaleX] = useState<number>(0.5);
  const [scaleY, setScaleY] = useState<number>(0.5);
  const [scaleZ, setScaleZ] = useState<number>(0.5);
  const [pathBegin, setPathBegin] = useState<number>(0);
  const [pathEnd, setPathEnd] = useState<number>(1);
  const [profileHollow, setProfileHollow] = useState<number>(0);
  const [pathTwist, setPathTwist] = useState<number>(0);

  const activeObject = propSelectedObject !== undefined ? propSelectedObject : currentObject;

  const canModifyTarget = (obj: any): boolean => {
    if (!obj) return false;
    if (typeof app.world?.canModifyObject === 'function') {
      return app.world.canModifyObject(obj);
    }
    return evaluateCanModifyObject(obj);
  };

  const canModifyActive = activeObject ? canModifyTarget(activeObject) : false;

  useEffect(() => {
    if (propSelectedObject !== undefined) {
      setCurrentObject(propSelectedObject);
    }
  }, [propSelectedObject]);

  useEffect(() => {
    if (propSelectedObjects !== undefined) {
      setSelectedList(propSelectedObjects);
    }
  }, [propSelectedObjects]);

  useEffect(() => {
    const handleSelectionChange = (obj: any) => {
      if (propSelectedObject === undefined) {
        setCurrentObject(obj);
      }
      setShowDerezConfirm((prevOpen) => {
        if (!prevOpen) return false;
        if (getObjectIdentityKey(obj) !== confirmTargetKey) {
          setConfirmTargetKey(null);
          return false;
        }
        return prevOpen;
      });
    };
    app.world.on('selection_changed', handleSelectionChange);
    return () => {
      app.world.off('selection_changed', handleSelectionChange);
    };
  }, [propSelectedObject, confirmTargetKey]);

  useEffect(() => {
    if (!showDerezConfirm) return;
    const currentKey = getObjectIdentityKey(activeObject);
    if (!currentKey || currentKey !== confirmTargetKey) {
      setShowDerezConfirm(false);
      setConfirmTargetKey(null);
    }
  }, [activeObject, showDerezConfirm, confirmTargetKey]);

  // Synchronize shape editor state with selected object parameters
  useEffect(() => {
    if (currentObject) {
      const scale = currentObject.scale || [0.5, 0.5, 0.5];
      setScaleX(scale[0] ?? 0.5);
      setScaleY(scale[1] ?? 0.5);
      setScaleZ(scale[2] ?? 0.5);

      const shapeParams = currentObject.shapeParams || {};
      setPathBegin(shapeParams.pathBegin ?? 0);
      setPathEnd(shapeParams.pathEnd ?? 1);
      setProfileHollow(shapeParams.profileHollow ?? 0);
      setPathTwist(shapeParams.pathTwist ?? 0);

      if (shapeParams.shape) {
        const found = PRIM_SHAPES.find((s) => s.id === String(shapeParams.shape).toLowerCase());
        if (found) setSelectedShape(found.id);
      }
    }
  }, [currentObject]);

  const showStatus = (text: string, isError = false) => {
    setStatusMessage({ text, isError });
    setTimeout(() => {
      setStatusMessage((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const handleRez = async () => {
    try {
      setStatusMessage(null);
      // Determine rez location in front of camera or avatar
      let position = [128, 128, 25];
      if (app.world?.camera3d?.position) {
        const camPos = app.world.camera3d.position;
        position = [
          Math.round((camPos[0] + 1.5) * 100) / 100,
          Math.round((camPos[1] + 1.5) * 100) / 100,
          Math.round((camPos[2] ?? 25) * 100) / 100,
        ];
      } else if (currentObject?.position) {
        position = [
          currentObject.position[0] + 0.5,
          currentObject.position[1] + 0.5,
          currentObject.position[2],
        ];
      }

      if (onRez) {
        await onRez(selectedShape, position);
      } else {
        await app.objects.addObject({
          shape: selectedShape,
          position,
          scale: [scaleX, scaleY, scaleZ],
        });
      }
      showStatus(`Instantiated new ${selectedShape} primitive in world.`);
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Failed to instantiate primitive', true);
    }
  };

  const handleLink = async () => {
    try {
      setStatusMessage(null);
      // Collect selected objects
      const targets =
        selectedList.length >= 2
          ? selectedList
          : app.objects?.getSelectedObjects?.().size >= 2
            ? Array.from(app.objects.getSelectedObjects()).map((id) => ({
                id,
                localId: Number(id) || app.world.objects.find((o) => o.id === id)?.localId,
              }))
            : [];

      if (targets.length < 2) {
        showStatus(
          'Selection Safety: Linking requires two or more selected primitives. The last selected object acts as the root parent.',
          true,
        );
        return;
      }

      const lockedTarget = targets.find((t) => !canModifyTarget(t));
      if (lockedTarget) {
        showStatus(
          'Permission denied: all selected primitives must grant PERM_MODIFY to link.',
          true,
        );
        return;
      }

      const localIds = targets
        .map((o) => o.localId || Number(o.id))
        .filter((id) => Number.isInteger(id) && id > 0);

      if (localIds.length < 2) {
        showStatus('Two or more valid primitive local IDs are required for linking.', true);
        return;
      }

      if (onLink) {
        await onLink(localIds);
      } else {
        await app.objects.linkObjects({ objectLocalIds: localIds });
      }
      showStatus(
        `Linked ${localIds.length} objects into linkset (Root: ${localIds[localIds.length - 1]}).`,
      );
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Linking failed', true);
    }
  };

  const handleDelink = async () => {
    try {
      setStatusMessage(null);
      const targets =
        selectedList.length > 0
          ? selectedList
          : currentObject
            ? [currentObject]
            : Array.from(app.objects?.getSelectedObjects?.() || []).map((id) => ({ id }));

      const localIds = targets
        .map((o) => o.localId || Number(o.id))
        .filter((id) => Number.isInteger(id) && id > 0);

      if (localIds.length === 0) {
        showStatus('Select at least one object to delink.', true);
        return;
      }

      const lockedTarget = targets.find((t) => !canModifyTarget(t));
      if (lockedTarget) {
        showStatus('Permission denied: object does not grant PERM_MODIFY to delink.', true);
        return;
      }

      if (onDelink) {
        await onDelink(localIds);
      } else {
        await app.objects.delinkObjects({ objectLocalIds: localIds });
      }
      showStatus(`Delinked ${localIds.length} object(s).`);
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Delinking failed', true);
    }
  };

  const handleDerez = async () => {
    try {
      setStatusMessage(null);
      const localId = activeObject?.localId || Number(activeObject?.id);
      if (!localId || !Number.isInteger(localId)) {
        showStatus('Select an object to derez / delete.', true);
        return;
      }
      if (!canModifyTarget(activeObject)) {
        showStatus('Permission denied: object does not grant PERM_MODIFY to derez.', true);
        return;
      }

      if (onDerez) {
        await onDerez([localId]);
      } else {
        await app.objects.deleteObject({ localId });
      }
      showStatus(`Derezzed object ${localId}.`);
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Derez failed', true);
    }
  };

  const handleRequestDerez = () => {
    setStatusMessage(null);
    const localId = activeObject?.localId || Number(activeObject?.id);
    const targetKey = getObjectIdentityKey(activeObject);
    if (!localId || !Number.isInteger(localId) || !targetKey) {
      showStatus('Select an object to derez / delete.', true);
      return;
    }
    if (!canModifyTarget(activeObject)) {
      showStatus('Permission denied: object does not grant PERM_MODIFY to derez.', true);
      return;
    }
    setConfirmTargetKey(targetKey);
    setShowDerezConfirm(true);
  };

  const handleCancelDerez = () => {
    setShowDerezConfirm(false);
    setConfirmTargetKey(null);
  };

  const handleConfirmDerez = async () => {
    const currentKey = getObjectIdentityKey(activeObject);
    if (!confirmTargetKey || currentKey !== confirmTargetKey) {
      handleCancelDerez();
      return;
    }
    handleCancelDerez();
    await handleDerez();
  };

  const handleApplyShape = async () => {
    try {
      setStatusMessage(null);
      const targetObj = activeObject || currentObject;
      const localId = targetObj?.localId || Number(targetObj?.id);
      if (!localId || !Number.isInteger(localId)) {
        showStatus('Select an object to update shape parameters.', true);
        return;
      }
      if (!canModifyTarget(targetObj)) {
        showStatus('Permission denied: object does not grant PERM_MODIFY to edit shape.', true);
        return;
      }

      const params = {
        localId,
        shape: selectedShape,
        scale: [scaleX, scaleY, scaleZ],
        pathBegin,
        pathEnd,
        profileHollow,
        pathTwist,
      };

      if (onUpdateShape) {
        await onUpdateShape(params);
      } else {
        await app.objects.updatePrimParams(params);
      }
      showStatus('Primitive shape parameters updated.');
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Failed to update prim params', true);
    }
  };

  const toolbarStyle: React.CSSProperties = {
    background: V.bg,
    border: `1px solid ${V.outv}`,
    borderRadius: V.rs,
    padding: compact ? '8px' : '10px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    color: V.ink,
    fontFamily: t.font,
    fontSize: '11px',
    boxSizing: 'border-box',
    ...style,
  };

  const tabBtnStyle = (active: boolean): React.CSSProperties => ({
    flex: 1,
    minWidth: '24px',
    minHeight: '26px',
    padding: '3px 8px',
    background: active ? V.pri : V.surf2 || V.surf,
    color: active ? V.onpri : V.ink,
    border: `1px solid ${active ? V.pri : V.outv}`,
    borderRadius: V.rs,
    fontSize: '10px',
    fontWeight: 700,
    cursor: 'pointer',
    textAlign: 'center',
    transition: 'all 0.15s ease',
  });

  const actionBtnStyle = (color?: string, bg?: string): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '5px',
    minHeight: '30px',
    padding: '4px 10px',
    background: bg || V.surf2 || V.surf,
    color: color || V.ink,
    border: `1px solid ${bg || V.outv}`,
    borderRadius: V.rs,
    fontSize: '10px',
    fontWeight: 700,
    cursor: 'pointer',
    flex: 1,
  });

  return (
    <div
      role="toolbar"
      aria-label="Building Controls Toolbar"
      className={className}
      style={toolbarStyle}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: `1px solid ${V.outv}`,
          paddingBottom: '6px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Icon name="hammer" size={14} color={V.pri} />
          <strong
            style={{
              fontSize: '11px',
              color: V.pri,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}
          >
            Building Controls
          </strong>
        </div>
        {currentObject && (
          <span
            style={{
              fontSize: '9px',
              color: V.ink2,
              fontFamily: 'monospace',
              background: V.surf,
              padding: '2px 5px',
              borderRadius: '3px',
              border: `1px solid ${V.outv}`,
            }}
          >
            ID: {currentObject.localId || currentObject.id?.slice?.(0, 8) || 'Selected'}
          </span>
        )}
      </div>

      {statusMessage && (
        <div
          role="status"
          style={{
            padding: '6px 8px',
            borderRadius: V.rs,
            fontSize: '10px',
            background: `${statusMessage.isError ? V.err : V.ok}14`,
            border: `1px solid ${statusMessage.isError ? V.err : V.ok}`,
            color: statusMessage.isError ? V.err : V.ok,
            fontWeight: 600,
          }}
        >
          {statusMessage.text}
        </div>
      )}

      {/* Mode navigation */}
      <div style={{ display: 'flex', gap: '4px' }}>
        {TOOLBAR_MODES.map((mode) => {
          const isActive = activeTab === mode.id;
          return (
            <FocusRing key={mode.id} ringColor={V.pri} borderRadius={V.rs}>
              <button
                ref={modeRoving.getTabRef(mode.id)}
                type="button"
                tabIndex={modeRoving.getTabIndex(mode.id)}
                onClick={() => modeRoving.handleClick(mode.id)}
                onKeyDown={(e) => modeRoving.handleKeyDown(e, mode.id)}
                style={tabBtnStyle(isActive)}
                aria-pressed={isActive}
              >
                {mode.label}
              </button>
            </FocusRing>
          );
        })}
      </div>

      {/* Tab: Rez Primitive Shape */}
      {activeTab === 'create' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div>
            <div
              style={{
                fontSize: '10px',
                color: V.ink2,
                fontWeight: 600,
                marginBottom: '4px',
                textTransform: 'uppercase',
              }}
            >
              Select Primitive Shape:
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: '4px',
              }}
            >
              {PRIM_SHAPES.map((shape) => {
                const isSelected = selectedShape === shape.id;
                return (
                  <FocusRing key={shape.id} ringColor={V.pri} borderRadius={V.rs}>
                    <button
                      ref={shapeRoving.getTabRef(shape.id)}
                      type="button"
                      tabIndex={shapeRoving.getTabIndex(shape.id)}
                      onClick={() => shapeRoving.handleClick(shape.id)}
                      onKeyDown={(e) => shapeRoving.handleKeyDown(e, shape.id)}
                      aria-label={`Select ${shape.label} shape`}
                      aria-pressed={isSelected}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: '24px',
                        minHeight: '24px',
                        padding: '6px 4px',
                        background: isSelected ? V.pri : V.surf,
                        color: isSelected ? V.onpri : V.ink,
                        border: `1px solid ${isSelected ? V.pri : V.outv}`,
                        borderRadius: V.rs,
                        fontSize: '9px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        gap: '3px',
                      }}
                    >
                      <Icon name={shape.icon} size={13} />
                      <span>{shape.label}</span>
                    </button>
                  </FocusRing>
                );
              })}
            </div>
          </div>

          <TouchTarget
            onClick={handleRez}
            aria-label={`Rez ${selectedShape} in world`}
            style={{
              ...actionBtnStyle(V.onpri, V.pri),
              width: '100%',
              minHeight: '34px',
            }}
          >
            <Icon name="plus" size={14} />
            <span>REZ {selectedShape.toUpperCase()} IN WORLD</span>
          </TouchTarget>
        </div>
      )}

      {/* Tab: Primitive Shape Geometry Editor */}
      {activeTab === 'edit' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label
              htmlFor={shapeSelectId}
              style={{ fontSize: '10px', color: V.ink2, fontWeight: 600 }}
            >
              Shape Type:
            </label>
            <select
              id={shapeSelectId}
              value={selectedShape}
              onChange={(e) => setSelectedShape(e.target.value as PrimShapeType)}
              style={{
                background: V.surf,
                color: V.ink,
                border: `1px solid ${V.outv}`,
                borderRadius: V.rs,
                fontSize: '10px',
                padding: '3px 6px',
              }}
            >
              {PRIM_SHAPES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          {/* Scale Sliders */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <span style={{ fontSize: '10px', color: V.ink2, fontWeight: 600 }}>
              Scale (X, Y, Z):
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px' }}>
              <div>
                <span style={{ fontSize: '9px', color: V.ink2 }}>X: {scaleX.toFixed(2)}</span>
                <input
                  type="range"
                  min="0.05"
                  max="10.0"
                  step="0.05"
                  value={scaleX}
                  aria-label="Scale X"
                  onChange={(e) => setScaleX(parseFloat(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <span style={{ fontSize: '9px', color: V.ink2 }}>Y: {scaleY.toFixed(2)}</span>
                <input
                  type="range"
                  min="0.05"
                  max="10.0"
                  step="0.05"
                  value={scaleY}
                  aria-label="Scale Y"
                  onChange={(e) => setScaleY(parseFloat(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <span style={{ fontSize: '9px', color: V.ink2 }}>Z: {scaleZ.toFixed(2)}</span>
                <input
                  type="range"
                  min="0.05"
                  max="10.0"
                  step="0.05"
                  value={scaleZ}
                  aria-label="Scale Z"
                  onChange={(e) => setScaleZ(parseFloat(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
            </div>
          </div>

          {/* Cut and Hollow */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <div>
              <span style={{ fontSize: '9px', color: V.ink2 }}>
                Cut End: {(pathEnd * 100).toFixed(0)}%
              </span>
              <input
                type="range"
                min="0.0"
                max="1.0"
                step="0.05"
                value={pathEnd}
                aria-label="Path Cut End"
                onChange={(e) => setPathEnd(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>
            <div>
              <span style={{ fontSize: '9px', color: V.ink2 }}>
                Hollow: {(profileHollow * 100).toFixed(0)}%
              </span>
              <input
                type="range"
                min="0.0"
                max="0.95"
                step="0.05"
                value={profileHollow}
                aria-label="Profile Hollow"
                onChange={(e) => setProfileHollow(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>
          </div>

          <TouchTarget
            onClick={handleApplyShape}
            disabled={Boolean(activeObject) && !canModifyActive}
            aria-label="Apply primitive shape parameters"
            style={{
              ...actionBtnStyle(V.onpri, V.pri),
              width: '100%',
              minHeight: '32px',
              opacity: Boolean(activeObject) && !canModifyActive ? 0.5 : 1,
            }}
          >
            <Icon name="check" size={12} />
            <span>APPLY SHAPE PARAMETERS</span>
          </TouchTarget>
        </div>
      )}

      {/* Tab: Linksets & Derez */}
      {activeTab === 'linkset' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '10px', color: V.ink2, lineHeight: '1.3' }}>
            Select primitives to link into a linkset. Standard SL semantics make the last selected
            object the root parent.
          </div>

          <div style={{ display: 'flex', gap: '6px' }}>
            <TouchTarget
              onClick={handleLink}
              disabled={selectedList.length >= 2 && selectedList.some((o) => !canModifyTarget(o))}
              aria-label="Link selected primitives into linkset"
              style={{
                ...actionBtnStyle(V.onpri, V.pri),
                opacity:
                  selectedList.length >= 2 && selectedList.some((o) => !canModifyTarget(o))
                    ? 0.5
                    : 1,
              }}
            >
              <Icon name="link" size={12} />
              <span>LINK PRIMITIVES</span>
            </TouchTarget>

            <TouchTarget
              onClick={handleDelink}
              disabled={Boolean(activeObject) && !canModifyActive}
              aria-label="Delink selected primitives"
              style={{
                ...actionBtnStyle(V.ink, V.surf2 || V.surf),
                opacity: Boolean(activeObject) && !canModifyActive ? 0.5 : 1,
              }}
            >
              <Icon name="unlink" size={12} />
              <span>DELINK</span>
            </TouchTarget>
          </div>

          <div style={{ borderTop: `1px solid ${V.outv}`, paddingTop: '6px', marginTop: '2px' }}>
            <TouchTarget
              onClick={handleRequestDerez}
              disabled={Boolean(activeObject) && !canModifyActive}
              aria-label="Derez selected object"
              style={{
                ...actionBtnStyle(V.onpri, V.err),
                width: '100%',
                minHeight: '32px',
                opacity: Boolean(activeObject) && !canModifyActive ? 0.5 : 1,
              }}
            >
              <Icon name="trash-2" size={12} />
              <span>DEREZ SELECTED OBJECT</span>
            </TouchTarget>
          </div>
        </div>
      )}

      {showDerezConfirm &&
        confirmTargetKey !== null &&
        getObjectIdentityKey(activeObject) === confirmTargetKey &&
        (() => {
          const derezLocalIdRaw = activeObject?.localId || Number(activeObject?.id);
          const derezLocalId =
            typeof derezLocalIdRaw === 'number' &&
            Number.isInteger(derezLocalIdRaw) &&
            derezLocalIdRaw > 0
              ? derezLocalIdRaw
              : null;
          const derezShapeLabel = resolvePrimShapeLabel(activeObject, selectedShape);
          const customObjectName =
            typeof activeObject?.name === 'string' ? activeObject.name.trim() : '';
          const derezObjectName =
            customObjectName ||
            (derezLocalId !== null ? `${derezShapeLabel} #${derezLocalId}` : derezShapeLabel);
          const derezSimulatorName = resolveSimulatorName(simulatorName, activeObject) || '—';

          return (
            <FocusTrap
              active={true}
              onEscape={handleCancelDerez}
              onClick={(e: React.MouseEvent<HTMLDivElement>) => {
                if (e.target === e.currentTarget) {
                  handleCancelDerez();
                }
              }}
              style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(0, 0, 0, 0.75)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1100,
                padding: '16px',
                boxSizing: 'border-box',
                backdropFilter: 'blur(2px)',
              }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={derezTitleId}
                aria-describedby={derezDescId}
                style={{
                  background: V.bg,
                  color: V.ink,
                  fontFamily: t.font,
                  border: `1px solid ${V.err}`,
                  borderRadius: V.rs,
                  padding: '14px',
                  width: '100%',
                  maxWidth: '300px',
                  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.65)',
                  boxSizing: 'border-box',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    marginBottom: '6px',
                  }}
                >
                  <Icon name="trash-2" size={14} color={V.err} />
                  <h3
                    id={derezTitleId}
                    style={{
                      fontSize: '12px',
                      fontWeight: 700,
                      color: V.ink,
                      margin: 0,
                    }}
                  >
                    Confirm Object Derez
                  </h3>
                </div>

                <p
                  id={derezDescId}
                  style={{
                    fontSize: '10px',
                    color: V.ink2,
                    margin: '0 0 10px 0',
                    lineHeight: 1.4,
                  }}
                >
                  This action removes the selected object from the simulator and cannot be undone.
                </p>

                <div
                  style={{
                    background: V.surf,
                    border: `1px solid ${V.outv}`,
                    borderRadius: V.rs,
                    padding: '8px 10px',
                    marginBottom: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '5px',
                    fontSize: '10px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: V.ink2 }}>Object:</span>
                    <span
                      data-testid="derez-target-name"
                      style={{
                        color: V.ink,
                        fontWeight: 700,
                        textAlign: 'right',
                        wordBreak: 'break-word',
                      }}
                    >
                      {derezObjectName}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: V.ink2 }}>Primitive:</span>
                    <span style={{ color: V.ink, fontWeight: 600 }}>{derezShapeLabel}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: V.ink2 }}>Local ID:</span>
                    <span
                      data-testid="derez-target-local-id"
                      style={{ color: V.ink, fontFamily: 'monospace', fontWeight: 600 }}
                    >
                      {derezLocalId !== null ? derezLocalId : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: V.ink2 }}>Simulator:</span>
                    <span
                      data-testid="derez-target-simulator"
                      style={{
                        color: V.ink,
                        fontWeight: 600,
                        textAlign: 'right',
                        wordBreak: 'break-word',
                      }}
                    >
                      {derezSimulatorName}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <TouchTarget
                    onClick={handleCancelDerez}
                    aria-label="Cancel object derez"
                    style={{
                      ...actionBtnStyle(V.ink, V.surf2 || V.surf),
                      minHeight: '32px',
                    }}
                  >
                    <span>Cancel</span>
                  </TouchTarget>
                  <TouchTarget
                    onClick={handleConfirmDerez}
                    aria-label="Confirm object derez"
                    style={{
                      ...actionBtnStyle(V.onpri, V.err),
                      minHeight: '32px',
                    }}
                  >
                    <Icon name="trash-2" size={12} />
                    <span>Confirm Derez</span>
                  </TouchTarget>
                </div>
              </div>
            </FocusTrap>
          );
        })()}
    </div>
  );
};

export default BuildingToolbar;
