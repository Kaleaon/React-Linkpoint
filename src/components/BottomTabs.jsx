import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { NAV_ALL, TABS_NAV_IDS } from '../data/content.js';
import Icon from './Icon.jsx';
import TouchTarget from './TouchTarget';
import { navActive } from '../theme/look.js';

/**
 * BottomTabs component provides accessible bottom landmark navigation.
 *
 * Complies with WCAG 2.2 Level A & AA standards:
 * - WCAG 2.2 SC 2.1.1 Keyboard (https://www.w3.org/TR/WCAG22/#keyboard)
 * - WCAG 2.2 SC 2.4.3 Focus Order (https://www.w3.org/TR/WCAG22/#focus-order)
 * - WCAG 2.2 SC 4.1.2 Name, Role, Value (https://www.w3.org/TR/WCAG22/#name-role-value)
 * - WCAG 2.2 SC 1.3.1 Info and Relationships (https://www.w3.org/TR/WCAG22/#info-and-relationships)
 * - WCAG 2.2 SC 2.4.7 Focus Visible (https://www.w3.org/TR/WCAG22/#focus-visible)
 * - WCAG 2.2 SC 2.5.8 Target Size (Minimum) (https://www.w3.org/TR/WCAG22/#target-size-minimum)
 *
 * Applicable W3C Techniques:
 * - G108: Using markup features to expose the name and role (https://www.w3.org/WAI/WCAG22/Techniques/general/G108)
 * - H101: Using semantic HTML elements to identify regions of a page (https://www.w3.org/WAI/WCAG22/Techniques/html/H101)
 * - ARIA11: Using ARIA landmarks to identify regions of a page (https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA11)
 * - G115: Using semantic elements to mark up structure (https://www.w3.org/WAI/WCAG22/Techniques/general/G115)
 */
export default function BottomTabs() {
  const { state, actions } = useApp();
  const { V, t, nav } = useTheme();

  const items = NAV_ALL.filter((n) => TABS_NAV_IDS.includes(n.id));

  // Navigation stays visible on the 3D View too. Hiding it left no way out of the
  // scene on phones and tablets (the 3D screen has no header or back button).
  if (nav !== 'tabs') return null;

  return (
    <nav
      aria-label="Bottom Navigation"
      style={{
        flex: 'none',
        display: 'flex',
        background: V.surf,
        borderTop: '1px solid ' + V.outv,
        padding: '6px 0 10px',
      }}
    >
      {items.map((n) => {
        const active = navActive(state.screen, n.id);
        return (
          <TouchTarget
            key={n.id}
            data-nav={n.id}
            aria-label={n.label}
            aria-current={active ? 'page' : undefined}
            onClick={() => actions.setScreen(n.id)}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '4px',
              padding: '6px 0',
              cursor: 'pointer',
              color: active ? V.pri : V.ink2,
              position: 'relative',
              background: 'transparent',
              border: 'none',
              font: 'inherit',
            }}
          >
            <Icon name={n.icon} size={22} aria-hidden="true" />
            <span style={{ font: '600 9px/1 ' + t.font, letterSpacing: '.14em' }}>{n.label}</span>
            {n.badge ? (
              <span
                style={{
                  position: 'absolute',
                  top: '2px',
                  right: '24%',
                  minWidth: '16px',
                  height: '16px',
                  padding: '0 4px',
                  borderRadius: '8px',
                  background: V.bdg,
                  color: V.onbdg,
                  font: '700 9px/16px ' + t.font,
                  textAlign: 'center',
                }}
              >
                {n.badge}
              </span>
            ) : null}
          </TouchTarget>
        );
      })}
    </nav>
  );
}
