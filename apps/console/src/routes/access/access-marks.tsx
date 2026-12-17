import { useEffect, useRef, type JSX } from 'react';
import { animate } from '../../motion/animate.js';
import { prefersReducedMotion } from '../../motion/reduced.js';
import { tabHidden } from '../../motion/visibility.js';

/** The preview's envelope above "Check your inbox"; its flap draws in once (cut by Reduced motion). */
export function Envelope(): JSX.Element {
  return (
    <svg width="72" height="56" viewBox="0 0 72 56" aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="70"
        height="54"
        rx="2"
        className="fill-surface stroke-border-strong"
      />
      <path
        className="auth-flap stroke-accent"
        pathLength={1}
        d="M1 2L36 30L71 2"
        fill="none"
        strokeWidth="2"
      />
    </svg>
  );
}

/**
 * The preview's big check above a finished step. It renders drawn, and draws itself once through
 * the motion wrapper (D-2298), so the Motion setting, Reduced motion and a hidden tab cut it.
 */
export function BigCheck(): JSX.Element {
  const path = useRef<SVGPathElement>(null);
  useEffect(() => {
    const node = path.current;
    if (node === null || prefersReducedMotion() || tabHidden()) return;
    node.setAttribute('stroke-dashoffset', '1');
    animate(node, { strokeDashoffset: [1, 0] }, { speed: 'base' });
  }, []);
  return (
    <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
      <circle
        cx="32"
        cy="32"
        r="30"
        className="fill-status-succeeded-bg stroke-status-succeeded-dot"
        strokeWidth="2"
      />
      <path
        ref={path}
        className="stroke-status-succeeded-dot"
        pathLength={1}
        strokeDasharray="1"
        strokeDashoffset={0}
        d="M19 33l9 9 17-19"
        fill="none"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
