import { useEffect, useState, type JSX } from 'react';
import type { SystemHealth, SystemHealthCheck } from '@relay/contract';
import { QUEUE_SAMPLE_MS, useSidebarHealth } from '../hooks/use-sidebar-health.js';
import { Badge } from './badge.js';

/** Ten samples, one every 30 s: the label's five minutes (D-3131). */
const SAMPLES = 10;
const W = 120;
const H = 22;

function detail(check: SystemHealthCheck | undefined, key: string): number | null {
  const value = check?.details[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function find(health: SystemHealth, name: SystemHealthCheck['name']) {
  return health.checks.find((c) => c.name === name);
}

/** The preview's oscilloscope: a step line over a 10% fill, scaled to the window's highest depth. */
function stepPath(samples: readonly number[]): string {
  const top = Math.max(1, ...samples);
  const y = (v: number) => (H - (v / top) * (H - 2)).toFixed(1);
  const step = W / SAMPLES;
  let d = `M0 ${y(samples[0] ?? 0)}`;
  samples.forEach((v, i) => {
    d += `V${y(v)}H${((i + 1) * step).toFixed(1)}`;
  });
  return d;
}

/**
 * The sidebar's queue footer (REQ-375, D-3131): queue depth sampled every 30 s from
 * `GET /ops/health` while the tab is visible and live updates run, the last ten kept here, then
 * the live workers and stale leases. Mounted only for an owner or admin on the production profile;
 * a failed or refused read hides it, with no banner in the chrome.
 */
export function QueueFooter(): JSX.Element | null {
  // Its query starts after the shell's first commit: built while the shell renders, the new cache
  // entry woke the shell's cache readers mid-render and held the page's first paint back.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) setMounted(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return mounted ? <QueueFooterBody /> : null;
}

function QueueFooterBody(): JSX.Element | null {
  const health = useSidebarHealth();
  const [samples, setSamples] = useState<{ at: number; depth: number }[]>([]);
  const data = health.data;
  const depth = data === undefined ? null : detail(find(data, 'queue'), 'due');
  const at = health.dataUpdatedAt;
  if (data !== undefined && at !== samples.at(-1)?.at) {
    // A pause leaves a gap, so samples from before it would pass for the last five minutes.
    const since = at - SAMPLES * QUEUE_SAMPLE_MS;
    setSamples([...samples.filter((s) => s.at > since), { at, depth: depth ?? 0 }].slice(-SAMPLES));
  }
  if (health.isError || data === undefined || depth === null) return null;
  const workersCheck = find(data, 'workers');
  const workers = detail(workersCheck, 'live') ?? 0;
  const stale = detail(find(data, 'leases'), 'expired') ?? 0;
  const path = stepPath(samples.length === 0 ? [depth] : samples.map((s) => s.depth));
  return (
    // A named region, so its words sit in a landmark like the rest of the frame.
    <section
      aria-label="Queue and workers"
      data-queue-footer=""
      className="hidden gap-2 border-t border-border px-4 py-3 text-xs text-fg-muted md:grid"
    >
      <p className="m-0 label-caps text-fg-subtle">Queue · last 5 min</p>
      <p className="m-0 flex items-center gap-2">
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${String(W)} ${String(H)}`}
          preserveAspectRatio="none"
          className="h-5.5 min-w-0 flex-1"
        >
          <path d={`${path}V${String(H)}H0Z`} className="fill-accent opacity-10" />
          <path
            d={path}
            className="fill-none stroke-accent"
            strokeWidth={1.2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span className="sr-only">Queue depth </span>
        <span data-queue-depth="" className="font-mono">
          {depth}
        </span>
      </p>
      <p className="m-0 flex items-center gap-2">
        <Badge
          tone={workersCheck?.status === 'ok' ? 'ok' : 'warn'}
          look="soft"
          size="none"
          data-workers=""
          className="inline-flex h-4.5 items-center gap-1 px-1.5"
        >
          <span aria-hidden="true" className="size-1.5 rounded-control bg-current" />
          {workers === 1 ? '1 worker' : `${String(workers)} workers`}
        </Badge>
        <span data-stale-leases="">
          {stale === 1 ? '1 stale lease' : `${String(stale)} stale leases`}
        </span>
      </p>
    </section>
  );
}
