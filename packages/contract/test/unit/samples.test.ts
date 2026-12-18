import { describe, expect, it } from 'vitest';
import {
  CaptureBody,
  PinRequest,
  SampleCreateRequest,
  SampleUpdateRequest,
} from '../../src/samples.js';

const bodies = (data: Record<string, unknown>) => [
  SampleCreateRequest.safeParse({ name: 'n', data }),
  SampleUpdateRequest.safeParse({ name: 'n', data, contains_personal_data: false }),
  PinRequest.safeParse({ data }),
  CaptureBody.safeParse(data),
];

describe('sample data (REQ-334)', () => {
  it('REQ-334: data Postgres cannot store as jsonb is refused on every write, pairs are kept', () => {
    for (const data of [
      { x: '\ud800' },
      { nested: ['ok', { y: 'a\udc00' }] },
      { ['\ud83d']: 1 },
      { x: 'a\u0000b' },
    ]) {
      expect(bodies(data).map((r) => r.success)).toEqual([false, false, false, false]);
    }
    expect(bodies({ x: '\ud83d\ude00', ['\ud83d\ude00']: 'é' }).map((r) => r.success)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});
