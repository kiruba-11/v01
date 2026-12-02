import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { clampPanelWidth } from '../hooks/usePanelSizing';

interface ResizeHandleProps {
  label: string;
  controls: string;
  layout: RefObject<HTMLElement>;
  property: `--${string}`;
  direction: 1 | -1;
  size: number;
  min: number;
  max: number;
  onCommit: (width: number) => void;
  collapse?: { threshold: number; onCollapse: () => void };
}

interface Drag {
  pointerId: number;
  origin: number;
  initialSize: number;
  layout: HTMLElement;
  originalProperty: string;
}

export default function PanelResizeHandle({ label, controls, layout, property, direction, size, min, max, onCommit, collapse }: ResizeHandleProps) {
  const drag = useRef<Drag>();

  useEffect(() => () => {
    if (!drag.current) return;
    drag.current.layout.style.setProperty(property, drag.current.originalProperty);
    drag.current.layout.removeAttribute('data-collapsing-panel');
    drag.current = undefined;
    document.documentElement.removeAttribute('data-panel-resizing');
  }, [property]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || !layout.current ||
        document.documentElement.hasAttribute('data-panel-resizing')) return;
    event.preventDefault();
    const element = event.currentTarget;
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      origin: event.clientX,
      initialSize: size,
      layout: layout.current,
      originalProperty: layout.current.style.getPropertyValue(property),
    };
    document.documentElement.setAttribute('data-panel-resizing', '');
    element.setAttribute('data-dragging', '');
  }

  function applyWidth(event: PointerEvent<HTMLDivElement>, active: Drag) {
    const raw = active.initialSize + (event.clientX - active.origin) * direction;
    const next = clampPanelWidth(raw, min, max);
    const hidden = Boolean(collapse && raw <= collapse.threshold);
    if (hidden) active.layout.setAttribute('data-collapsing-panel', controls);
    else active.layout.removeAttribute('data-collapsing-panel');
    active.layout.style.setProperty(property, `${hidden ? 0 : next}px`);
    event.currentTarget.setAttribute('aria-valuenow', String(next));
    return { next, hidden };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (active?.pointerId === event.pointerId) applyWidth(event, active);
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;

    drag.current = undefined;
    document.documentElement.removeAttribute('data-panel-resizing');
    event.currentTarget.removeAttribute('data-dragging');
    if (cancelled) {
      active.layout.removeAttribute('data-collapsing-panel');
      active.layout.style.setProperty(property, `${size}px`);
      event.currentTarget.setAttribute('aria-valuenow', String(size));
      return;
    }
    const { next, hidden } = applyWidth(event, active);
    if (hidden && collapse) {
      active.layout.removeAttribute('data-collapsing-panel');
      active.layout.style.setProperty(property, `${size}px`);
      collapse.onCollapse();
    } else if (next !== size) onCommit(next);
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (drag.current) return;
    let next: number;
    switch (event.key) {
      case 'Enter':
        if (collapse) { event.preventDefault(); collapse.onCollapse(); }
        return;
      case 'ArrowLeft': next = size - 16 * direction; break;
      case 'ArrowRight': next = size + 16 * direction; break;
      case 'Home': next = min; break;
      case 'End': next = max; break;
      default: return;
    }
    event.preventDefault();
    const bounded = clampPanelWidth(next, min, max);
    if (bounded !== size) onCommit(bounded);
  }

  return (
    <div
      className={`panel-resize-handle panel-resize-handle--${direction === 1 ? 'end' : 'start'}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      title={collapse ? 'Drag to resize or press Enter to hide' : undefined}
      aria-orientation="vertical"
      aria-controls={controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={event => finish(event, false)}
      onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => finish(event, true)}
      onKeyDown={resizeWithKeyboard}
    />
  );
}
