import { useTheme } from '../context/ThemeContext.jsx';

/**
 * @param {{
 *   isOnline?: boolean,
 *   size?: number,
 *   onlineColor?: string,
 *   offlineColor?: string,
 *   onlineLabel?: string,
 *   offlineLabel?: string,
 *   style?: import('react').CSSProperties,
 * }} props
 */
export default function PresenceIndicator({
  isOnline = false,
  size = 8,
  onlineColor,
  offlineColor,
  onlineLabel = 'Online',
  offlineLabel = 'Offline',
  style,
}) {
  const { V } = useTheme();
  const activeColor = onlineColor || V.ok;
  const inactiveColor = offlineColor || V.ink2;
  const statusLabel = isOnline ? onlineLabel : offlineLabel;

  return (
    <span
      data-presence={isOnline ? 'online' : 'offline'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        flex: 'none',
        ...style,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: `${size}px`,
          height: `${size}px`,
          borderRadius: '50%',
          flex: 'none',
          boxSizing: 'border-box',
          background: isOnline ? activeColor : 'transparent',
          border: isOnline ? `1.5px solid ${activeColor}` : `1.5px solid ${inactiveColor}`,
        }}
      />
      <span className="sr-only">{statusLabel}</span>
    </span>
  );
}
