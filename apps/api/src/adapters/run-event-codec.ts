import type { EventCodec } from '@relay/adapters-redis';
import { RunStatusSchema } from '@relay/contract';
import type { RunEvent } from '@relay/db';
import { z } from 'zod';

const XID8_MAX = 2n ** 64n - 1n;
const BIGINT_MAX = 2n ** 63n - 1n;

// The same bounds as Last-Event-ID: a cursor Postgres can't cast would break the fallback read.
const upTo = (max: bigint) =>
  z
    .string()
    .regex(/^\d{1,20}$/)
    .refine((v) => /^\d{1,20}$/.test(v) && BigInt(v) <= max);
const Position = z.strictObject({ xactId: upTo(XID8_MAX), eventId: upTo(BIGINT_MAX) });

const WireRunEvent = z.strictObject({
  position: Position,
  workspaceId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200),
  workflowId: z.string().min(1).max(200),
  seq: z.number().int().nonnegative(),
  fromStatus: RunStatusSchema.nullable(),
  toStatus: RunStatusSchema,
  currentNodeId: z.string().max(200).nullable(),
  errorCode: z.string().max(200).nullable(),
  createdAt: z.iso.datetime(),
  timeline: z.number().int().min(1).max(2_147_483_647).optional(),
});

/**
 * REQ-587a: run events on the Redis feed. Anyone who can reach Redis can publish, so a message
 * that isn't exactly a run event is refused and the replica reads Postgres instead.
 */
export const runEventCodec: EventCodec<RunEvent> = {
  encode: (event) => ({ ...event, createdAt: event.createdAt.toISOString() }),
  decode: (raw) => {
    const parsed = WireRunEvent.safeParse(raw);
    if (!parsed.success) return null;
    const { timeline, ...rest } = parsed.data;
    return {
      ...rest,
      createdAt: new Date(parsed.data.createdAt),
      ...(timeline === undefined ? {} : { timeline }),
    };
  },
};
