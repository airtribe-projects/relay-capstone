import type { MeterReportRepository, PendingMeterReport, StripeUsageMeter } from '@relay/db';
import type { Logger } from '../observability/logger.js';

/** The Stripe call metering needs; the clients package's Stripe client fits it (port). */
export interface MeterGateway {
  sendMeterEvent(event: {
    readonly eventName: string;
    readonly customerId: string;
    readonly value: number;
    readonly timestamp: number;
    readonly identifier: string;
  }): Promise<void>;
  /** Whether a failed send's error proves Stripe stored nothing (a refusal, not a timeout). */
  tookNothing(err: unknown): boolean;
}

export interface MeterReporter {
  /** Sends every pending closed counter once; how many Stripe took and how many failed. */
  pass(): Promise<{ readonly sent: number; readonly failed: number }>;
}

const DAY_MS = 86_400_000;
/** Stripe takes meter events up to 35 days old; stay inside that with room for a long outage. */
export const METER_LOOKBACK_DAYS = 30;
const BATCH = 100;
/** A pass stops here so one tick can't run unbounded; the next tick takes the rest. */
const MAX_PER_PASS = 1_000;

/**
 * Metered usage to Stripe (REQ-772, D-2078): each closed daily counter of a Stripe customer is
 * sent once as a meter event whose identifier is the (org, day, meter), so Stripe drops a repeat,
 * then recorded. Sends happen outside any transaction. A failed send is logged and retried on the
 * next pass; it doesn't stop the others. Each send is recorded as attempted first, and one whose
 * first attempt is past Stripe's dedupe window is never resent: it is logged until an operator
 * reconciles it (D-3455). A first send Stripe refused outright is forgotten, so only an unclear
 * outcome (a timeout, a 5xx) starts that clock. A pass that stops at its cap resumes after the last counter it took.
 */
export function createMeterReporter(opts: {
  readonly reports: MeterReportRepository;
  readonly gateway: MeterGateway;
  /** Stripe meter event name per Relay meter; a meter left out isn't reported. */
  readonly events: Readonly<Partial<Record<StripeUsageMeter, string>>>;
  readonly log: Logger;
  readonly now?: () => Date;
}): MeterReporter {
  const now = opts.now ?? (() => new Date());
  // Typed to the Stripe meters, so a meter that isn't billed (ai_operator_spend_micros) can't be added.
  const meters = (
    ['runs', 'steps', 'ai_spend_micros'] as const satisfies readonly StripeUsageMeter[]
  ).filter((m) => opts.events[m] !== undefined);

  async function send(r: PendingMeterReport, eventName: string): Promise<boolean> {
    // Recorded before the send, so a crash after Stripe took it can't lead to a resend past
    // the window, when Stripe would bill the same identifier again.
    const attempt = await opts.reports.attempt(r);
    if (attempt === 'expired') {
      opts.log.error(
        { org_id: r.orgId, day: r.day, meter: r.meter },
        "stripe meter event first sent past Stripe's dedupe window; not sent again",
      );
      return false;
    }
    try {
      await opts.gateway.sendMeterEvent({
        eventName,
        customerId: r.customerId,
        value: r.value,
        // The day's last second, so Stripe books it in the period the day belongs to.
        timestamp: Date.parse(`${r.day}T23:59:59Z`) / 1000,
        identifier: `relay-${r.orgId}-${r.day}-${r.meter}`,
      });
    } catch (err) {
      // A refused first send leaves nothing in Stripe, so its clock goes. After an earlier send
      // that ended unclear, Stripe may hold that one, so the clock stays whatever this one got.
      const cleared = attempt === 'first' && opts.gateway.tookNothing(err);
      if (cleared) await opts.reports.clearAttempt(r);
      opts.log.error(
        { err, org_id: r.orgId, day: r.day, meter: r.meter, cleared },
        'stripe meter event failed',
      );
      return false;
    }
    await opts.reports.reported(r);
    return true;
  }

  const keyOf = (r: PendingMeterReport) => `${r.day}|${r.orgId}|${r.meter}`;
  // Where the last capped pass stopped, so failing counters at the front can't starve the rest.
  let resume: PendingMeterReport | undefined;

  return {
    async pass() {
      if (meters.length === 0) return { sent: 0, failed: 0 };
      const since = new Date(now().getTime() - METER_LOOKBACK_DAYS * DAY_MS)
        .toISOString()
        .slice(0, 10);
      const unresolved = await opts.reports.unresolved(since);
      if (unresolved.length > 0) {
        opts.log.error(
          {
            unresolved: unresolved.map((r) => ({ org_id: r.orgId, day: r.day, meter: r.meter })),
          },
          'stripe meter events need reconciling',
        );
      }
      let sent = 0;
      let failed = 0;
      // Keyset paging: a counter that keeps failing is passed over, not re-read, so it can't
      // hold back the counters after it. From a resumed place it wraps once to the start and
      // stops at the first counter this pass already took.
      let after = resume;
      let wrapped = after === undefined;
      const seen = new Set<string>();
      let circled = false;
      while (!circled && sent + failed < MAX_PER_PASS) {
        const batch = await opts.reports.pending(since, meters, BATCH, after);
        if (batch.length === 0) {
          if (wrapped) break;
          wrapped = true;
          after = undefined;
          continue;
        }
        for (const r of batch) {
          if (sent + failed >= MAX_PER_PASS) break;
          if (seen.has(keyOf(r))) {
            circled = true;
            break;
          }
          seen.add(keyOf(r));
          after = r;
          const eventName = opts.events[r.meter];
          if (eventName === undefined) continue;
          if (await send(r, eventName)) sent += 1;
          else failed += 1;
        }
      }
      resume = sent + failed >= MAX_PER_PASS ? after : undefined;
      if (sent + failed > 0) opts.log.info({ sent, failed }, 'stripe meter events sent');
      return { sent, failed };
    },
  };
}
