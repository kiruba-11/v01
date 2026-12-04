import { useCallback, useRef, useState } from 'react';

export function clampPanelWidth(width: number, min: number, max: number) {
  return Math.round(Math.min(max, Math.max(min, width)));
}

export function useSavedPanelWidth(panel: 'navigation' | 'sources' | 'studio') {
  const key = `sourcepilot.panel-width.${panel}`;
  const [width, setWidth] = useState<number | undefined>(() => {
    try {
      const stored = Number(localStorage.getItem(key));
      return Number.isFinite(stored) && stored > 0 ? stored : undefined;
    } catch {
      return undefined;
    }
  });

  function saveWidth(next: number) {
    setWidth(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // The new width still applies for this session if storage is unavailable.
    }
  }

  return [width, saveWidth] as const;
}

export function useSavedPanelVisibility(panel: 'sources' | 'sources-compact' | 'studio' | 'studio-compact', defaultsToOpen: boolean) {
  const key = `sourcepilot.panel-visible.${panel}`;
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? defaultsToOpen : saved === 'true';
    } catch {
      return defaultsToOpen;
    }
  });
  const save = useCallback((next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // Visibility still applies for this session.
    }
  }, [key]);
  return [open, save] as const;
}

export function usePanelLayout() {
  const element = useRef<HTMLDivElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [width, setWidth] = useState(() => window.innerWidth);

  const observe = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    element.current = node;
    if (!node) return;

    setWidth(node.clientWidth);
    observer.current = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.current.observe(node);
  }, []);

  return { element, observe, width };
}
