import React from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import Icon from './Icon.jsx';
import FocusRing from './FocusRing';
import TouchTarget from './TouchTarget';
import { deskKind, deskGeometry, floaterStyle } from '../theme/deskStyle.js';

export type FloaterLayoutSection = 'all' | 'position' | 'dimensions';

export type OpenLayoutDialogHandler = (
  floaterId: string,
  section?: FloaterLayoutSection,
  triggerEl?: HTMLElement | null,
) => void;

export interface FloaterRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FloaterHeaderButtonLabels {
  snapLeft?: string;
  snapRight?: string;
  maximize?: string;
  restore?: string;
  layout?: string;
  minimize?: string;
  close?: string;
}

export interface FloaterHeaderProps {
  floaterId: string;
  title: string;
  titleContent?: React.ReactNode;
  icon?: string;
  iconSize?: number;
  active: boolean;
  isMaximized: boolean;
  rect: FloaterRect;
  availW: number;
  sweepBadge?: string;
  moveHandleLabel?: string;
  headerCursor?: React.CSSProperties['cursor'];
  dragHandleTestId?: string;
  buttonLabels?: FloaterHeaderButtonLabels;
  extraHeaderControls?: React.ReactNode;
  onStartDrag?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onMove?: (dx: number, dy: number) => void;
  onSnap?: (mode: 'left' | 'right' | 'maximize' | 'restore') => void;
  onMinimize?: () => void;
  onClose?: () => void;
  onOpenLayoutDialog?: OpenLayoutDialogHandler | null;
}

export interface FloaterResizeHandleProps {
  floaterId: string;
  title: string;
  width: number;
  minWidth?: number;
  maxWidth: number;
  active: boolean;
  roleDescription?: string;
  ariaLabel?: string;
  cursor?: React.CSSProperties['cursor'];
  zIndex?: number;
  includeSrOnlyResizeButton?: boolean;
  onStartResize?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onResize?: (dw: number, dh: number) => void;
  onOpenLayoutDialog?: OpenLayoutDialogHandler | null;
}

export interface FloaterChromeProps {
  floaterId: string;
  title: string;
  titleContent?: React.ReactNode;
  icon?: string;
  iconSize?: number;
  active: boolean;
  isMaximized: boolean;
  rect: FloaterRect;
  availW: number;
  minWidth?: number;
  zIndex: number;
  role?: React.AriaRole;
  ariaLabel?: string;
  ariaModal?: boolean | 'true' | 'false';
  dataTestId?: string;
  dataFloaterId?: string;
  frameStyle?: React.CSSProperties;
  sweepBadge?: string;
  moveHandleLabel?: string;
  headerCursor?: React.CSSProperties['cursor'];
  dragHandleTestId?: string;
  buttonLabels?: FloaterHeaderButtonLabels;
  extraHeaderControls?: React.ReactNode;
  resizeRoleDescription?: string;
  resizeAriaLabel?: string;
  resizeCursor?: React.CSSProperties['cursor'];
  resizeZIndex?: number;
  includeSrOnlyResizeButton?: boolean;
  onFocus?: () => void;
  onStartDrag?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onMove?: (dx: number, dy: number) => void;
  onSnap?: (mode: 'left' | 'right' | 'maximize' | 'restore') => void;
  onMinimize?: () => void;
  onClose?: () => void;
  onStartResize?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onResize?: (dw: number, dh: number) => void;
  onOpenLayoutDialog?: OpenLayoutDialogHandler | null;
  children?: React.ReactNode;
}

const MIN_TARGET_SIZE = 24;

function handleButtonKeyDown(
  e: React.KeyboardEvent<HTMLButtonElement>,
  action: (e: React.KeyboardEvent<HTMLButtonElement>) => void,
) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    e.stopPropagation();
    action(e);
  }
}

/**
 * Shared accessible titlebar for desktop floaters across `default`, `sweep`, and `metro` layouts.
 *
 * Complies with WCAG 2.2 Level AA:
 * - SC 2.5.8 Target Size (Minimum): All action buttons use TouchTarget with minSize={24}.
 * - SC 2.4.7 Focus Visible: Move handle and all action buttons are wrapped in FocusRing
 *   with negative ringOffset (-2) so outlines remain visible inside overflow-hidden frames.
 * - SC 2.5.7 Dragging Movements: Exposes a single-pointer Layout & Position button when
 *   `onOpenLayoutDialog` is provided.
 */
export function FloaterHeader({
  floaterId,
  title,
  titleContent,
  icon,
  iconSize = 13,
  active,
  isMaximized,
  rect,
  availW,
  sweepBadge,
  moveHandleLabel,
  headerCursor = 'move',
  dragHandleTestId,
  buttonLabels,
  extraHeaderControls,
  onStartDrag,
  onFocus,
  onMove,
  onSnap,
  onMinimize,
  onClose,
  onOpenLayoutDialog,
}: FloaterHeaderProps) {
  const { V, t, ink } = useTheme();
  const kind = deskKind(t);
  const G = deskGeometry(kind);
  const fs = floaterStyle(kind, { V, t, act: active, ink });
  const barStyle = fs.bar as React.CSSProperties;
  const controlStyle = fs.control as React.CSSProperties;

  const btnRadius = kind === 'default' ? V.rs : 0;
  const btnFont = kind === 'metro' ? `700 13px/1 ${t.dfont}` : `700 11px/1 ${t.dfont}`;
  // Ensure visible focus ring contrast against V.pri active titlebars in default/sweep layouts
  const headerRingColor =
    active && kind !== 'metro' ? String(barStyle.color || V.onpri || V.ink) : V.pri;

  const sharedBtnStyle: React.CSSProperties = {
    width: `${MIN_TARGET_SIZE}px`,
    height: `${MIN_TARGET_SIZE}px`,
    flex: 'none',
    margin: 0,
    ...controlStyle,
    font: btnFont,
    opacity: 0.85,
  };

  const snapLeftLabel = buttonLabels?.snapLeft || 'Snap Left';
  const snapRightLabel = buttonLabels?.snapRight || 'Snap Right';
  const maximizeLabel = isMaximized
    ? buttonLabels?.restore || 'Restore'
    : buttonLabels?.maximize || 'Maximize';
  const layoutLabel = buttonLabels?.layout || 'Layout & Position';
  const minimizeLabel = buttonLabels?.minimize || 'Minimize';
  const closeLabel = buttonLabels?.close || 'Close';

  return (
    <div
      data-testid={dragHandleTestId}
      onMouseDown={(e) => onStartDrag?.(e)}
      style={{
        flex: 'none',
        height: `${G.bar}px`,
        display: 'flex',
        alignItems: 'center',
        gap: kind === 'sweep' ? '6px' : '5px',
        cursor: headerCursor,
        userSelect: 'none',
        ...barStyle,
      }}
    >
      {kind === 'sweep' && (
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            height: '100%',
            padding: '0 8px',
            background: active ? V.sec : V.sec2,
            color: active ? V.bg : V.onsec,
            borderRadius: 0,
            font: `700 9.5px/1 ${t.dfont}`,
            letterSpacing: '.1em',
            flex: 'none',
            marginRight: '2px',
          }}
        >
          {sweepBadge ?? (active ? 'LCARS' : 'SYS')}
        </span>
      )}
      {kind !== 'metro' && icon ? (
        <Icon name={icon} size={iconSize} color={String(barStyle.color || V.ink)} />
      ) : null}

      <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
        <span
          role="separator"
          tabIndex={0}
          aria-roledescription="window move handle"
          aria-label={moveHandleLabel || `${title} move handle`}
          aria-valuenow={rect.x}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, availW - rect.w)}
          aria-orientation="horizontal"
          onFocus={() => {
            if (!active) onFocus?.();
          }}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 50 : 10;
            let handled = false;
            if (e.key === 'ArrowLeft') {
              onMove?.(-step, 0);
              handled = true;
            } else if (e.key === 'ArrowRight') {
              onMove?.(step, 0);
              handled = true;
            } else if (e.key === 'ArrowUp') {
              onMove?.(0, -step);
              handled = true;
            } else if (e.key === 'ArrowDown') {
              onMove?.(0, step);
              handled = true;
            }
            if (handled) {
              e.preventDefault();
              e.stopPropagation();
            } else if ((e.key === 'Enter' || e.key === ' ') && onOpenLayoutDialog) {
              e.preventDefault();
              e.stopPropagation();
              onOpenLayoutDialog(floaterId, 'position', e.currentTarget);
            }
          }}
          style={{
            flex: 1,
            minWidth: 0,
            font: 'inherit',
            letterSpacing: 'inherit',
            textTransform: 'inherit',
            color: 'inherit',
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            textOverflow: 'ellipsis',
            cursor: headerCursor,
            padding: '2px 0',
          }}
        >
          {titleContent ?? title}
        </span>
      </FocusRing>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '2px',
          flex: 'none',
        }}
      >
        {extraHeaderControls}

        {/* Snap Left */}
        <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
          <TouchTarget
            minSize={MIN_TARGET_SIZE}
            padding={0}
            role="button"
            tabIndex={0}
            aria-label={snapLeftLabel}
            title="Snap Left"
            onClick={(e) => {
              e.stopPropagation();
              onSnap?.('left');
            }}
            onKeyDown={(e) => handleButtonKeyDown(e, () => onSnap?.('left'))}
            style={sharedBtnStyle}
          >
            &#x25E7;
          </TouchTarget>
        </FocusRing>

        {/* Snap Right */}
        <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
          <TouchTarget
            minSize={MIN_TARGET_SIZE}
            padding={0}
            role="button"
            tabIndex={0}
            aria-label={snapRightLabel}
            title="Snap Right"
            onClick={(e) => {
              e.stopPropagation();
              onSnap?.('right');
            }}
            onKeyDown={(e) => handleButtonKeyDown(e, () => onSnap?.('right'))}
            style={sharedBtnStyle}
          >
            &#x25E8;
          </TouchTarget>
        </FocusRing>

        {/* Maximize / Restore */}
        <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
          <TouchTarget
            minSize={MIN_TARGET_SIZE}
            padding={0}
            role="button"
            tabIndex={0}
            aria-label={maximizeLabel}
            title={isMaximized ? 'Restore' : 'Maximize'}
            onClick={(e) => {
              e.stopPropagation();
              onSnap?.(isMaximized ? 'restore' : 'maximize');
            }}
            onKeyDown={(e) =>
              handleButtonKeyDown(e, () => onSnap?.(isMaximized ? 'restore' : 'maximize'))
            }
            style={sharedBtnStyle}
          >
            {isMaximized ? '\u274F' : '\u25A1'}
          </TouchTarget>
        </FocusRing>

        {/* Layout & Position */}
        {onOpenLayoutDialog ? (
          <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
            <TouchTarget
              minSize={MIN_TARGET_SIZE}
              padding={0}
              role="button"
              tabIndex={0}
              aria-haspopup="dialog"
              aria-label={layoutLabel}
              title="Layout & Position"
              onClick={(e) => {
                e.stopPropagation();
                onOpenLayoutDialog(floaterId, 'all', e.currentTarget);
              }}
              onKeyDown={(e) =>
                handleButtonKeyDown(e, (ke) =>
                  onOpenLayoutDialog(floaterId, 'all', ke.currentTarget),
                )
              }
              style={sharedBtnStyle}
            >
              <Icon name="move" size={11} />
            </TouchTarget>
          </FocusRing>
        ) : null}

        {/* Minimize */}
        <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
          <TouchTarget
            minSize={MIN_TARGET_SIZE}
            padding={0}
            role="button"
            tabIndex={0}
            aria-label={minimizeLabel}
            title="Minimize"
            onClick={(e) => {
              e.stopPropagation();
              onMinimize?.();
            }}
            onKeyDown={(e) => handleButtonKeyDown(e, () => onMinimize?.())}
            style={sharedBtnStyle}
          >
            &minus;
          </TouchTarget>
        </FocusRing>

        {/* Close */}
        <FocusRing ringColor={headerRingColor} ringOffset={-2} borderRadius={btnRadius}>
          <TouchTarget
            minSize={MIN_TARGET_SIZE}
            padding={0}
            role="button"
            tabIndex={0}
            aria-label={closeLabel}
            title="Close"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.();
            }}
            onKeyDown={(e) => handleButtonKeyDown(e, () => onClose?.())}
            style={sharedBtnStyle}
          >
            &times;
          </TouchTarget>
        </FocusRing>
      </div>
    </div>
  );
}

/**
 * Shared accessible bottom-right resize handle for desktop floaters.
 *
 * Provides a 24x24 CSS pixel hit target with a compact visual corner grip indicator,
 * visible FocusRing with negative ringOffset (-2), keyboard arrow resizing (10px / 50px),
 * and Enter/Space activation to open WindowLayoutDialog on the `dimensions` section.
 */
export function FloaterResizeHandle({
  floaterId,
  title,
  width,
  minWidth = 216,
  maxWidth,
  active,
  roleDescription = 'window resize grip',
  ariaLabel,
  cursor = 'nwse-resize',
  zIndex = 80,
  includeSrOnlyResizeButton = false,
  onStartResize,
  onResize,
  onOpenLayoutDialog,
}: FloaterResizeHandleProps) {
  const { V, t, ink } = useTheme();
  const kind = deskKind(t);
  const fs = floaterStyle(kind, { V, t, act: active, ink });

  return (
    <>
      <FocusRing ringColor={V.pri} ringOffset={-2}>
        <div
          role="separator"
          tabIndex={0}
          aria-roledescription={roleDescription}
          aria-label={ariaLabel || `${title} resize grip`}
          aria-valuenow={width}
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-orientation="horizontal"
          onMouseDown={(e) => onStartResize?.(e)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 50 : 10;
            let handled = false;
            if (e.key === 'ArrowRight') {
              onResize?.(step, 0);
              handled = true;
            } else if (e.key === 'ArrowLeft') {
              onResize?.(-step, 0);
              handled = true;
            } else if (e.key === 'ArrowDown') {
              onResize?.(0, step);
              handled = true;
            } else if (e.key === 'ArrowUp') {
              onResize?.(0, -step);
              handled = true;
            }
            if (handled) {
              e.preventDefault();
              e.stopPropagation();
            } else if ((e.key === 'Enter' || e.key === ' ') && onOpenLayoutDialog) {
              e.preventDefault();
              e.stopPropagation();
              onOpenLayoutDialog(floaterId, 'dimensions', e.currentTarget);
            }
          }}
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: `${MIN_TARGET_SIZE}px`,
            height: `${MIN_TARGET_SIZE}px`,
            minWidth: `${MIN_TARGET_SIZE}px`,
            minHeight: `${MIN_TARGET_SIZE}px`,
            zIndex,
            cursor,
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'flex-end',
            boxSizing: 'border-box',
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: '15px',
              height: '15px',
              pointerEvents: 'none',
              background: `linear-gradient(135deg,transparent 0 52%,${fs.grip} 52% 100%)`,
            }}
          />
        </div>
      </FocusRing>
      {includeSrOnlyResizeButton && onOpenLayoutDialog ? (
        <button
          type="button"
          role="button"
          tabIndex={0}
          aria-haspopup="dialog"
          aria-label="Resize window"
          title="Resize window"
          onClick={(e) => {
            e.stopPropagation();
            onOpenLayoutDialog(floaterId, 'dimensions', e.currentTarget);
          }}
          onKeyDown={(e) =>
            handleButtonKeyDown(e, (ke) =>
              onOpenLayoutDialog(floaterId, 'dimensions', ke.currentTarget),
            )
          }
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: 'hidden',
            clip: 'rect(0, 0, 0, 0)',
            whiteSpace: 'nowrap',
            border: 0,
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Shared accessible desktop floater window frame composing FloaterHeader,
 * body children, and FloaterResizeHandle.
 */
export function FloaterChrome({
  floaterId,
  title,
  titleContent,
  icon,
  iconSize = 13,
  active,
  isMaximized,
  rect,
  availW,
  minWidth = 216,
  zIndex,
  role,
  ariaLabel,
  ariaModal,
  dataTestId,
  dataFloaterId,
  frameStyle,
  sweepBadge,
  moveHandleLabel,
  headerCursor = 'move',
  dragHandleTestId,
  buttonLabels,
  extraHeaderControls,
  resizeRoleDescription = 'window resize grip',
  resizeAriaLabel,
  resizeCursor = 'nwse-resize',
  resizeZIndex = 80,
  includeSrOnlyResizeButton = false,
  onFocus,
  onStartDrag,
  onMove,
  onSnap,
  onMinimize,
  onClose,
  onStartResize,
  onResize,
  onOpenLayoutDialog,
  children,
}: FloaterChromeProps) {
  const { V, t, ink } = useTheme();
  const kind = deskKind(t);
  const G = deskGeometry(kind);
  const fs = floaterStyle(kind, { V, t, act: active, ink });

  return (
    <div
      role={role}
      aria-label={ariaLabel}
      aria-modal={ariaModal}
      data-testid={dataTestId}
      data-floater-id={dataFloaterId}
      onMouseDown={() => onFocus?.()}
      style={{
        position: 'absolute',
        left: `${rect.x + G.rail}px`,
        top: `${rect.y + G.top}px`,
        width: `${rect.w}px`,
        height: `${rect.h}px`,
        zIndex,
        display: 'flex',
        flexDirection: 'column',
        background: V.surf,
        overflow: 'hidden',
        boxSizing: 'border-box',
        ...(fs.frame as React.CSSProperties),
        ...frameStyle,
      }}
    >
      <FloaterHeader
        floaterId={floaterId}
        title={title}
        titleContent={titleContent}
        icon={icon}
        iconSize={iconSize}
        active={active}
        isMaximized={isMaximized}
        rect={rect}
        availW={availW}
        sweepBadge={sweepBadge}
        moveHandleLabel={moveHandleLabel}
        headerCursor={headerCursor}
        dragHandleTestId={dragHandleTestId}
        buttonLabels={buttonLabels}
        extraHeaderControls={extraHeaderControls}
        onStartDrag={onStartDrag}
        onFocus={onFocus}
        onMove={onMove}
        onSnap={onSnap}
        onMinimize={onMinimize}
        onClose={onClose}
        onOpenLayoutDialog={onOpenLayoutDialog}
      />

      {children}

      <FloaterResizeHandle
        floaterId={floaterId}
        title={title}
        width={rect.w}
        minWidth={minWidth}
        maxWidth={availW}
        active={active}
        roleDescription={resizeRoleDescription}
        ariaLabel={resizeAriaLabel}
        cursor={resizeCursor}
        zIndex={resizeZIndex}
        includeSrOnlyResizeButton={includeSrOnlyResizeButton}
        onStartResize={onStartResize}
        onResize={onResize}
        onOpenLayoutDialog={onOpenLayoutDialog}
      />
    </div>
  );
}

export default FloaterChrome;
