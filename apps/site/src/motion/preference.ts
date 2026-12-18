/*
 * The effective Reduce motion preference: the footer's own switch (D-3054) or the system's. Every
 * script that moves something reads it here, so the two sources never disagree.
 */

const QUERY = '(prefers-reduced-motion: reduce)';

/** Whether motion is reduced right now, by the page's switch or the system. */
export function motionReduced(): boolean {
  return (
    document.documentElement.dataset['motion'] === 'reduce' ||
    // A browser without matchMedia can't say, so it gets the still page.
    typeof window.matchMedia !== 'function' ||
    window.matchMedia(QUERY).matches
  );
}

/** Calls `onChange` whenever either preference changes; returns the unsubscribe. */
export function watchMotion(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-motion'],
  });
  const query = typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null;
  query?.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    query?.removeEventListener('change', onChange);
  };
}
