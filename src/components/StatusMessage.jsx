import React, { useEffect, useRef } from 'react';
import { liveRegionAnnouncer } from '../services/LiveRegionAnnouncer';

/**
 * Recursively extracts readable text from React children, skipping aria-hidden subtrees.
 * @param {React.ReactNode} node
 * @returns {string}
 */
function extractAccessibleText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    return node
      .map((child) => extractAccessibleText(child))
      .filter(Boolean)
      .join(' ');
  }
  if (React.isValidElement(node)) {
    const props = /** @type {Record<string, any>} */ (node.props || {});
    if (props['aria-hidden'] === true || props['aria-hidden'] === 'true') {
      return '';
    }
    return extractAccessibleText(props.children);
  }
  return '';
}

/**
 * Shared inline status/error message component (WCAG 2.2 SC 4.1.3).
 *
 * Displays visible status or error text without adding `aria-live` or `role="alert"`/`role="status"`
 * on the visible node itself, and instead routes meaningful text transitions through the persistent
 * `liveRegionAnnouncer` service (`status` channel for polite ARIA22 updates, `alert` channel for
 * assertive ARIA19 errors). This prevents both conditional-mount drops and duplicate announcements.
 *
 * @param {object} props
 * @param {React.ReactNode} [props.children]
 * @param {string} [props.message]
 * @param {string} [props.announcement]
 * @param {'status' | 'alert'} [props.channel]
 * @param {'polite' | 'assertive'} [props.priority]
 * @param {boolean} [props.announce]
 * @param {keyof React.JSX.IntrinsicElements} [props.as]
 * @param {React.CSSProperties} [props.style]
 * @param {string} [props.className]
 * @param {string} [props.id]
 * @param {string} [props['data-testid']]
 */
export default function StatusMessage({
  children = undefined,
  message = undefined,
  announcement = undefined,
  channel = 'status',
  priority = undefined,
  announce = true,
  as: Tag = 'div',
  style = undefined,
  className = undefined,
  id = undefined,
  'data-testid': dataTestId = undefined,
}) {
  const lastAnnouncedKeyRef = useRef('');

  const resolvedChannel = channel === 'alert' ? 'alert' : 'status';
  const resolvedPriority = priority || (resolvedChannel === 'alert' ? 'assertive' : 'polite');

  const content = children !== undefined && children !== null ? children : message;
  const rawAnnouncement =
    typeof announcement === 'string'
      ? announcement
      : typeof message === 'string'
        ? message
        : extractAccessibleText(children);
  const normalizedAnnouncement = rawAnnouncement.replace(/\s+/g, ' ').trim();

  useEffect(() => {
    if (!announce || !normalizedAnnouncement) {
      lastAnnouncedKeyRef.current = '';
      return;
    }
    const key = `${resolvedChannel}:${normalizedAnnouncement}`;
    if (lastAnnouncedKeyRef.current !== key) {
      lastAnnouncedKeyRef.current = key;
      liveRegionAnnouncer.announce(normalizedAnnouncement, resolvedPriority, resolvedChannel);
    }
  }, [announce, normalizedAnnouncement, resolvedChannel, resolvedPriority]);

  if (content === undefined || content === null || content === '') {
    return null;
  }

  return (
    <Tag id={id} className={className} style={style} data-testid={dataTestId}>
      {content}
    </Tag>
  );
}
