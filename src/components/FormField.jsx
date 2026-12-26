import React, { useId } from 'react';
import { useTheme } from '../context/ThemeContext.jsx';
import AccessibleInput from './AccessibleInput';
import AccessibleSelect from './AccessibleSelect';

function isControlElement(element) {
  if (!React.isValidElement(element)) return false;
  if (typeof element.type === 'string') {
    return ['input', 'select', 'textarea'].includes(element.type);
  }
  if (element.type === AccessibleInput || element.type === AccessibleSelect) {
    return true;
  }
  const type = element.type;
  const name =
    (typeof type === 'function' ? type.displayName || type.name : '') ||
    (typeof type === 'object' && type !== null
      ? type.displayName || type.name || type.render?.displayName || type.render?.name
      : '');
  if (
    typeof name === 'string' &&
    (/^(Accessible)?(Input|Select|Textarea)/i.test(name) ||
      name.toLowerCase().includes('input') ||
      name.toLowerCase().includes('select') ||
      name.toLowerCase().includes('textarea'))
  ) {
    return true;
  }
  return false;
}

function findControlId(child, fallbackId) {
  if (!React.isValidElement(child)) return fallbackId;
  if (child.props && child.props.id) return child.props.id;
  if (isControlElement(child)) {
    return child.props.id || fallbackId;
  }
  if (child.props && child.props.children) {
    const childrenArray = React.Children.toArray(child.props.children);
    for (const c of childrenArray) {
      if (React.isValidElement(c)) {
        const id = findControlId(c, null);
        if (id) return id;
      }
    }
  }
  return fallbackId;
}

function cloneControlWithAria(element, ariaProps) {
  if (!React.isValidElement(element)) return element;

  const computedAriaLabel = element.props['aria-label'] || ariaProps['aria-label'];

  if (isControlElement(element)) {
    return React.cloneElement(element, {
      id: element.props.id || ariaProps.id,
      'aria-label': computedAriaLabel,
      'aria-invalid': ariaProps['aria-invalid'],
      'aria-errormessage': ariaProps['aria-errormessage'],
      'aria-describedby': element.props['aria-describedby']
        ? `${element.props['aria-describedby']} ${ariaProps['aria-describedby'] || ''}`.trim()
        : ariaProps['aria-describedby'],
    });
  }

  if (element.props && element.props.children) {
    let applied = false;
    const processChildren = (children) => {
      return React.Children.map(children, (child) => {
        if (!applied && React.isValidElement(child)) {
          if (isControlElement(child)) {
            applied = true;
            return cloneControlWithAria(child, ariaProps);
          }
          if (child.props && child.props.children) {
            const updated = processChildren(child.props.children);
            if (applied) {
              return React.cloneElement(child, {}, updated);
            }
          }
        }
        return child;
      });
    };

    const updatedChildren = processChildren(element.props.children);
    if (applied) {
      return React.cloneElement(element, {}, updatedChildren);
    }
  }

  return React.cloneElement(element, {
    id: ariaProps.id,
    'aria-label': computedAriaLabel,
    'aria-invalid': ariaProps['aria-invalid'],
    'aria-errormessage': ariaProps['aria-errormessage'],
    'aria-describedby': element.props['aria-describedby']
      ? `${element.props['aria-describedby']} ${ariaProps['aria-describedby'] || ''}`.trim()
      : ariaProps['aria-describedby'],
  });
}

/**
 * Returns ARIA error-binding attributes for associating one or more form controls
 * with a shared validation error element ID (WCAG 2.2 SC 3.3.1, ARIA21 / ARIA19).
 *
 * @param {string} errorId
 * @param {boolean} hasError
 * @param {string} [existingDescribedBy]
 */
export function getErrorBindingProps(errorId, hasError, existingDescribedBy = undefined) {
  if (!hasError) {
    return {
      'aria-invalid': undefined,
      'aria-errormessage': undefined,
      'aria-describedby': existingDescribedBy || undefined,
    };
  }
  const describedBy = [existingDescribedBy, errorId].filter(Boolean).join(' ') || undefined;
  return {
    'aria-invalid': 'true',
    'aria-errormessage': errorId,
    'aria-describedby': describedBy,
  };
}

/**
 * Shared inline validation error alert element linked by ID from one or more inputs.
 *
 * @param {object} props
 * @param {string} props.id
 * @param {React.ReactNode} [props.error]
 * @param {'div' | 'span' | 'p'} [props.as]
 * @param {React.CSSProperties} [props.style]
 * @param {string} [props['data-testid']]
 */
export function FormFieldError({
  id,
  error = undefined,
  as: ErrorTag = 'div',
  style = undefined,
  'data-testid': dataTestId = undefined,
}) {
  const theme = useTheme();
  const V = theme?.V || {};
  if (!error) return null;

  return (
    <ErrorTag
      id={id}
      role="alert"
      data-testid={dataTestId}
      style={{ color: V.err || '#ff4d4d', fontSize: 12, marginTop: 2, ...style }}
    >
      {error}
    </ErrorTag>
  );
}

/**
 * @param {object} props
 * @param {React.ReactNode} [props.label]
 * @param {string} [props.aria-label]
 * @param {React.ReactNode} [props.error]
 * @param {'div' | 'span' | 'p'} [props.errorAs]
 * @param {string} [props.errorTestId]
 * @param {React.ReactNode} [props.helpText]
 * @param {React.ReactNode} [props.children]
 * @param {React.CSSProperties} [props.style]
 */
export default function FormField({
  label = undefined,
  'aria-label': ariaLabel = undefined,
  error = undefined,
  errorAs = 'div',
  errorTestId = undefined,
  helpText = undefined,
  children = undefined,
  style = undefined,
}) {
  if (process.env.NODE_ENV !== 'production' && !label && !ariaLabel) {
    console.warn('FormField requires either a `label` or `aria-label` prop for accessibility.');
  }

  const theme = useTheme();
  const V = theme?.V || {};
  const typography = theme?.t || {};
  const fontStyle = typography.font || 'sans-serif';

  const fieldId = useId();
  const hasError = Boolean(error);

  const childId = findControlId(children, fieldId);
  const errorId = `${childId}-error`;
  const helpId = `${childId}-help`;

  const describedBy =
    [helpText ? helpId : null, hasError ? errorId : null].filter(Boolean).join(' ') || undefined;

  const childWithAria = React.isValidElement(children)
    ? cloneControlWithAria(children, {
        id: childId,
        'aria-label': ariaLabel,
        'aria-invalid': hasError ? 'true' : undefined,
        'aria-errormessage': hasError ? errorId : undefined,
        'aria-describedby': describedBy,
      })
    : children;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, ...style }}>
      {label ? (
        <label
          htmlFor={childId}
          style={{ font: `600 10px/1 ${fontStyle}`, letterSpacing: '.16em', color: V.pri }}
        >
          {label}
        </label>
      ) : null}
      {childWithAria}
      {helpText ? (
        <small id={helpId} style={{ color: V.ink2, fontSize: 11 }}>
          {helpText}
        </small>
      ) : null}
      {hasError ? (
        <FormFieldError id={errorId} error={error} as={errorAs} data-testid={errorTestId} />
      ) : null}
    </div>
  );
}
