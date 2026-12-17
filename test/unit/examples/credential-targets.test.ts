import { describe, expect, it } from 'vitest';
import { loadCorpus } from '../../../examples/support-triage/corpus.js';
import { DeskEnv } from '../../../examples/support-triage/desk-env.js';
import { runTriageEval } from '../../../examples/support-triage/eval.js';
import {
  EvalSetupError,
  runTrustdeskEval,
} from '../../../examples/support-triage/trustdesk-eval.js';

// The support-triage scripts send a Relay token or a caller's credential on their first request.
describe('support-triage credential targets', () => {
  it('REQ-116: the triage eval refuses a remote plain-http api before any call', async () => {
    const target = {
      apiUrl: 'http://relay.example:8080',
      mockWorldUrl: 'http://127.0.0.1:9210',
      token: 'tok',
      hookSecret: 'whsec_x',
      secrets: {},
    };
    await expect(runTriageEval(loadCorpus(), target)).rejects.toThrow(
      'RELAY_API_URL must use https unless it is loopback',
    );
  });

  it('REQ-549: the TrustDesk eval refuses a remote plain-http api or TrustDesk as missing setup', async () => {
    const target = {
      apiUrl: 'http://127.0.0.1:8080',
      trustdeskUrl: 'http://desk.example:8095',
      token: 'tok',
      hookSecret: 'whsec_x',
      dataDir: '/nonexistent',
      corpusFile: '/nonexistent',
    };
    const desk = runTrustdeskEval(target);
    await expect(desk).rejects.toBeInstanceOf(EvalSetupError);
    await expect(desk).rejects.toThrow('TRUSTDESK_URL must use https unless it is loopback');
    await expect(
      runTrustdeskEval({
        ...target,
        apiUrl: 'http://relay.example',
        trustdeskUrl: 'https://d.test',
      }),
    ).rejects.toThrow('RELAY_API_URL must use https unless it is loopback');
  });

  it('REQ-548: the desk bridge needs https for a remote Relay or TrustDesk origin', () => {
    expect(DeskEnv.safeParse({}).success).toBe(true);
    for (const env of [
      { RELAY_API_URL: 'http://relay.example/' },
      { TRUSTDESK_URL: 'http://desk.example:8095' },
    ]) {
      const parsed = DeskEnv.safeParse(env);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((i) => i.path[0])).toEqual(Object.keys(env));
    }
    expect(
      DeskEnv.safeParse({ RELAY_API_URL: 'https://relay.example', TRUSTDESK_URL: 'http://[::1]:1' })
        .success,
    ).toBe(true);
  });
});
