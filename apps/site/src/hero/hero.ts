/*
 * The hero's script side (D-3041): the header's hairline once the page scrolls, pointer parallax
 * on the run card and its chips, and the integrations loop with its pause button. Everything that
 * moves stays still under reduced motion; the stylesheet carries the rest.
 */

import { motionReduced, watchMotion } from '../motion/preference.js';

/** What the hero needs from the browser, so a test can drive it by hand. */
export interface HeroHost {
  readonly reduced: () => boolean;
  readonly scrollY: () => number;
  readonly size: () => { readonly width: number; readonly height: number };
  readonly frame: (cb: () => void) => number;
  /** Calls back when Reduce motion changes, on the page or the system; returns the unsubscribe. */
  readonly watchMotion: (onChange: () => void) => () => void;
}

function browserHost(): HeroHost {
  return {
    reduced: motionReduced,
    scrollY: () => window.scrollY,
    size: () => ({ width: window.innerWidth, height: window.innerHeight }),
    frame: (cb) => window.requestAnimationFrame(cb),
    watchMotion,
  };
}

/** How far the pointer moves a layer: the stylesheet multiplies this by the layer's depth. */
export function pointerShift(
  x: number,
  y: number,
  size: { readonly width: number; readonly height: number },
): { readonly px: number; readonly py: number } {
  const clamp = (v: number): number => Math.max(-0.5, Math.min(0.5, v));
  // Depth is at most 24, so -0.5..0.5 keeps every shift within ADR-0013's 12 px reading cap.
  return {
    px: Number((-clamp(x / size.width - 0.5) * 2).toFixed(3)) / 2,
    py: Number((-clamp(y / size.height - 0.5) * 2).toFixed(3)) / 2,
  };
}

export function mountHero(doc: Document, host: HeroHost = browserHost()): () => void {
  const listeners = new AbortController();
  const { signal } = listeners;
  const view = doc.defaultView;
  const bar = doc.querySelector<HTMLElement>('.bar');
  if (bar !== null && view !== null) {
    const stick = (): void => {
      bar.classList.toggle('stuck', host.scrollY() > 8);
    };
    stick();
    view.addEventListener('scroll', stick, { passive: true, signal });
  }
  // Motion follows the preference as it changes; the header's hairline above does not.
  let moving = false;

  // On the hero itself, so the glow behind the copy follows the pointer as well as the stage.
  const hero = doc.querySelector<HTMLElement>('.hero');
  if (hero !== null && view !== null) {
    let queued = false;
    let last = { px: 0, py: 0 };
    view.addEventListener(
      'pointermove',
      (event) => {
        if (!moving) return;
        last = pointerShift(event.clientX, event.clientY, host.size());
        if (queued) return;
        queued = true;
        host.frame(() => {
          queued = false;
          // Reduce motion may have turned on while this frame waited.
          if (!moving) return;
          hero.style.setProperty('--px', String(last.px));
          hero.style.setProperty('--py', String(last.py));
        });
      },
      { passive: true, signal },
    );
  }

  const marquee = doc.querySelector<HTMLElement>('.marquee');
  const pause = marquee?.querySelector<HTMLButtonElement>('.marquee-pause');
  if (marquee && pause) {
    pause.addEventListener(
      'click',
      () => {
        const paused = marquee.classList.toggle('paused');
        // One label with a pressed state, so a screen reader hears "Pause, pressed".
        pause.setAttribute('aria-pressed', String(paused));
      },
      { signal },
    );
  }
  const apply = (): void => {
    moving = !host.reduced();
    if (marquee && pause) marquee.classList.toggle('playing', moving);
    if (!moving) {
      hero?.style.removeProperty('--px');
      hero?.style.removeProperty('--py');
    }
  };
  apply();
  const unwatch = host.watchMotion(apply);
  signal.addEventListener('abort', unwatch);
  return () => {
    listeners.abort();
  };
}
