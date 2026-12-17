import { useLayoutEffect, type RefObject } from 'react';

/**
 * Keeps `--page-top` on the element at where it starts on the page, in CSS pixels, as the
 * window resizes and as anything above it comes or goes (D-3010). The builder's panes take the
 * window's height less this, so a tip or notice above them never pushes the canvas past the
 * window's bottom edge.
 */
export function usePageTop(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const measure = (): void => {
      const el = ref.current;
      if (el === null) return;
      const top = Math.round(el.getBoundingClientRect().top + window.scrollY);
      el.style.setProperty('--page-top', `${String(top)}px`);
    };
    measure();
    // Anything above the panes appearing or going changes the page's height first.
    const watch = new ResizeObserver(measure);
    watch.observe(document.body);
    window.addEventListener('resize', measure);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [ref]);
}
