/*
 * The hero's script side (D-3041): the header's hairline once the page scrolls, pointer parallax
 * on the run card and its chips, and the integrations loop with its pause button. Everything that
 * moves stays still under reduced motion; the stylesheet carries the rest.
 */

/** What the hero needs from the browser, so a test can drive it by hand. */
export interface HeroHost {
  readonly reduced: () => boolean;
  readonly scrollY: () => number;
  readonly size: () => { readonly width: number; readonly height: number };
  readonly frame: (cb: () => void) => number;
}

function browserHost(): HeroHost {
  return {
    reduced: () =>
      document.documentElement.dataset['motion'] === 'reduce' ||
      (document.documentElement.dataset['motion'] !== 'full' &&
        // A browser without matchMedia can't say, so it gets the still page.
        (typeof window.matchMedia !== 'function' ||
          window.matchMedia('(prefers-reduced-motion: reduce)').matches)),
    scrollY: () => window.scrollY,
    size: () => ({ width: window.innerWidth, height: window.innerHeight }),
    frame: (cb) => window.requestAnimationFrame(cb),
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
  if (host.reduced()) {
    return () => {
      listeners.abort();
    };
  }

  // On the hero itself, so the glow behind the copy follows the pointer as well as the stage.
  const hero = doc.querySelector<HTMLElement>('.hero');
  if (hero !== null && view !== null) {
    let queued = false;
    let last = { px: 0, py: 0 };
    view.addEventListener(
      'pointermove',
      (event) => {
        last = pointerShift(event.clientX, event.clientY, host.size());
        if (queued) return;
        queued = true;
        host.frame(() => {
          queued = false;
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
    marquee.classList.add('playing');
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
  return () => {
    listeners.abort();
  };
}
