import React from 'react';

export function slugifyTabPart(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function getTabIds(screen: string, label: string): { tabId: string; panelId: string } {
  const screenSlug = slugifyTabPart(screen);
  const labelSlug = slugifyTabPart(label);
  return {
    tabId: `tab-${screenSlug}-${labelSlug}`,
    panelId: `panel-${screenSlug}-${labelSlug}`,
  };
}

export interface TabPanelProps extends React.HTMLAttributes<HTMLElement> {
  screen: string;
  label: string;
  as?: 'div' | 'article' | 'section';
  children?: React.ReactNode;
}

/**
 * Shared accessible tabpanel container bound to a SegmentedTabs tab via getTabIds.
 *
 * Complies with WCAG 2.2 SC 4.1.2 (Name, Role, Value) and WAI-ARIA APG Tabs Pattern:
 * - Technique G108: Using markup features to expose the name and role
 * - Technique ARIA16: Using aria-labelledby to provide a name for user interface controls
 */
export function TabPanel({
  screen,
  label,
  as = 'div',
  tabIndex = 0,
  children,
  ...rest
}: TabPanelProps) {
  const { tabId, panelId } = getTabIds(screen, label);
  const Component = as;

  return (
    <Component role="tabpanel" id={panelId} aria-labelledby={tabId} tabIndex={tabIndex} {...rest}>
      {children}
    </Component>
  );
}

export default TabPanel;
