import TouchTarget from './TouchTarget.tsx';

/**
 * @param {{
 *   children?: import('react').ReactNode,
 *   onPrimaryClick?: import('react').MouseEventHandler<HTMLButtonElement>,
 *   primaryLabel?: string,
 *   primaryTitle?: string,
 *   pressed?: boolean,
 *   disabled?: boolean,
 *   primaryStyle?: import('react').CSSProperties,
 *   primaryClassName?: string,
 *   onSecondaryClick?: import('react').MouseEventHandler<HTMLButtonElement>,
 *   secondaryContent?: import('react').ReactNode,
 *   secondaryLabel?: string,
 *   secondaryTitle?: string,
 *   secondaryDisabled?: boolean,
 *   secondaryMinSize?: number,
 *   secondaryPadding?: string | number,
 *   secondaryStyle?: import('react').CSSProperties,
 *   secondaryClassName?: string,
 *   style?: import('react').CSSProperties,
 *   className?: string,
 * }} props
 */
export default function SplitActionChip({
  children,
  onPrimaryClick,
  primaryLabel,
  primaryTitle,
  pressed,
  disabled = false,
  primaryStyle,
  primaryClassName,
  onSecondaryClick,
  secondaryContent,
  secondaryLabel,
  secondaryTitle,
  secondaryDisabled = false,
  secondaryMinSize = 24,
  secondaryPadding = 0,
  secondaryStyle,
  secondaryClassName,
  style,
  className,
}) {
  const hasSecondary = typeof onSecondaryClick === 'function';

  return (
    <div
      data-split-action-chip="true"
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        ...style,
      }}
    >
      <button
        type="button"
        onClick={onPrimaryClick}
        aria-label={primaryLabel}
        title={primaryTitle}
        aria-pressed={pressed}
        disabled={disabled}
        className={primaryClassName}
        style={{
          background: 'transparent',
          border: 0,
          margin: 0,
          padding: 0,
          color: 'inherit',
          font: 'inherit',
          cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          ...primaryStyle,
        }}
      >
        {children}
      </button>
      {hasSecondary ? (
        <TouchTarget
          type="button"
          onClick={onSecondaryClick}
          aria-label={secondaryLabel}
          title={secondaryTitle ?? secondaryLabel}
          disabled={secondaryDisabled}
          minSize={secondaryMinSize}
          padding={secondaryPadding}
          className={secondaryClassName}
          style={{
            background: 'transparent',
            border: 0,
            margin: 0,
            color: 'inherit',
            ...secondaryStyle,
          }}
        >
          {secondaryContent}
        </TouchTarget>
      ) : null}
    </div>
  );
}
