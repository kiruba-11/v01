import { useEffect, useLayoutEffect, useRef } from 'react';
import '../styles/stepTransition.css';

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// Slide-and-fade adapted from React Bits Stepper. Keep the active pane mounted.
export function useStepTransition<T extends HTMLElement = HTMLDivElement>(step: string, rank: number, visible = true, distance = 36) {
  const pane = useRef<T>(null);
  const previous = useRef({ step, rank, visible });
  useClientLayoutEffect(() => {
    const before = previous.current;
    previous.current = { step, rank, visible };
    const element = pane.current;
    if (!visible || (before.visible && before.step === step) || !element?.animate) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const offset = rank < before.rank ? -distance : distance;
    const slide = element.animate(
      [{ transform: `translateX(${offset}px)` }, { transform: 'none' }],
      { duration: 560, easing: 'cubic-bezier(.2,.75,.25,1)' },
    );
    const fade = element.animate(
      [{ opacity: .3 }, { opacity: 1 }],
      { duration: 320, easing: 'ease-out' },
    );
    return () => { slide.cancel(); fade.cancel(); };
  }, [step, rank, visible, distance]);
  return pane;
}
