import { loadEmailTemplates } from '@relay/clients';
import { describe, expect, it } from 'vitest';
import {
  approvalGateOf,
  inputSummary,
  notificationEmail,
  notificationText,
  readableDuration,
  renderBody,
  type RunEmailFacts,
} from '../../../src/services/notification-format.js';

const event = (data: Record<string, unknown>, type = 'run.failed') => ({
  type,
  timestamp: '2026-12-05T00:00:00.000Z',
  data: {
    run_id: 'run_9',
    workflow_id: 'wf_pay',
    current_node_id: null,
    error_code: null,
    ...data,
  },
});

describe('notification text', () => {
  it('REQ-440: names the run, workflow, step and error for a failure, and the step for an approval wait', () => {
    expect(
      notificationText(
        event({ to_status: 'failed', current_node_id: 'charge', error_code: 'http_5xx' }),
      ),
    ).toBe('Run run_9 of workflow wf_pay failed at step charge (http_5xx).');
    expect(
      notificationText(event({ to_status: 'waiting_approval', current_node_id: 'gate' })),
    ).toBe('Run run_9 of workflow wf_pay is waiting for approval at step gate.');
    expect(notificationText(event({ to_status: 'succeeded' }, 'run.succeeded'))).toBe(
      'Run run_9 of workflow wf_pay is now succeeded.',
    );
    expect(notificationText({ type: 'notification.test', data: {} })).toBe(
      'Test notification from Relay: this channel is connected.',
    );
  });

  it('REQ-440: keeps chat markup and links out of ids taken from definitions and run data', () => {
    const text = notificationText(
      event({
        to_status: 'failed',
        workflow_id: '<!channel> [x](https://e.vil)',
        error_code: '*b*',
      }),
    );
    expect(text).toBe('Run run_9 of workflow __channel___x__https:__e_vil_ failed (_b_).');
    expect(
      notificationText(event({ to_status: 'failed', workflow_id: 'pay.evil-example.com' })),
    ).toBe('Run run_9 of workflow pay_evil-example_com failed.');
    expect(notificationText('not an object')).toBe(
      'Run unknown of workflow unknown is now unknown.',
    );
  });

  it('REQ-598: a spend anomaly says what, which day, against what usual, and why, as plain text', () => {
    const anomaly = (data: Record<string, unknown>) => ({
      type: 'ai.spend_anomaly',
      timestamp: '2026-12-08T00:10:00.000Z',
      data: {
        subject_kind: 'workflow',
        subject: 'wf_pay',
        day: '2026-12-07',
        metric: 'daily_spend',
        value_micros: '60004999',
        median_micros: '20000000',
        driver: 'more_runs',
        ...data,
      },
    });
    expect(notificationText(anomaly({}))).toBe(
      'AI spend anomaly: AI spend of workflow wf_pay on 2026-12-07 was $60.00 against a usual $20.00, mostly from more runs than usual.',
    );
    expect(
      notificationText(
        anomaly({
          subject_kind: 'model',
          subject: 'openai/gpt-6-luna',
          metric: 'cost_per_run',
          driver: 'pricier_model',
          value_micros: '5000',
        }),
      ),
    ).toBe(
      'AI spend anomaly: AI cost per run of model openai_gpt-6-luna on 2026-12-07 was $0.01 against a usual $20.00, mostly from a pricier model.',
    );
    // Markup, a bad day or amount and an unknown driver never reach the channel as given.
    expect(
      notificationText(
        anomaly({ subject: '<!channel>', day: '<b>', value_micros: '1e9', driver: 'unclear' }),
      ),
    ).toBe(
      'AI spend anomaly: AI spend of workflow __channel_ on an unknown day was an unknown amount against a usual $20.00.',
    );
    expect(JSON.parse(renderBody('slack', anomaly({})))).toEqual({
      text: 'AI spend anomaly: AI spend of workflow wf_pay on 2026-12-07 was $60.00 against a usual $20.00, mostly from more runs than usual.',
    });
  });

  it('REQ-376: a drift flag names the step, workflow and day with its share against the 7 days before', () => {
    const drift = (data: Record<string, unknown>) => ({
      type: 'ai.health_drift',
      timestamp: '2026-12-08T01:00:00.000Z',
      data: {
        workspace_id: 'ws_default',
        event_id: '0-1',
        drift_id: 'drift_1',
        workflow_id: 'wf_support_triage',
        node_id: 'classify',
        day: '2026-12-07',
        rate: 0.3,
        baseline_rate: 0.1,
        steps: 20,
        baseline_steps: 50,
        ...data,
      },
    });
    const line =
      'AI step drift: step classify of workflow wf_support_triage on 2026-12-07 had 30% of its 20 ended steps repaired or failing the schema, against 10% of 50 over the 7 days before.';
    expect(notificationText(drift({}))).toBe(line);
    expect(notificationText(drift({ rate: 0.125, baseline_rate: 0.004 }))).toBe(
      line.replace('30%', '13%').replace('10%', 'under 1%'),
    );
    // Markup in ids, a bad day and numbers outside their range never reach the channel as given.
    expect(
      notificationText(
        drift({
          node_id: '<!channel>',
          workflow_id: 'pay.evil-example.com',
          day: '<b>',
          rate: 2,
          baseline_rate: '0.1',
          steps: 1.5,
          baseline_steps: -1,
        }),
      ),
    ).toBe(
      'AI step drift: step __channel_ of workflow pay_evil-example_com on an unknown day had an unknown share of its ended steps repaired or failing the schema, against an unknown share over the 7 days before.',
    );
    expect(notificationText(drift({ rate: 1, baseline_rate: 0 }))).toBe(
      line.replace('30%', '100%').replace('10%', '0%'),
    );
    expect(
      notificationText(
        drift({
          node_id: undefined,
          workflow_id: undefined,
          rate: Number.NaN,
          baseline_rate: Infinity,
          steps: 0,
          baseline_steps: Number.MAX_SAFE_INTEGER + 2,
        }),
      ),
    ).toBe(
      'AI step drift: step unknown of workflow unknown on 2026-12-07 had an unknown share of its ended steps repaired or failing the schema, against an unknown share over the 7 days before.',
    );
    expect(JSON.parse(renderBody('slack', drift({})))).toEqual({ text: line });
    expect(renderBody('email', drift({}))).toBe(line);
    expect(renderBody('teams', drift({}))).toContain(JSON.stringify(line));
    expect(renderBody('teams_bot', drift({}))).toContain(JSON.stringify(line));
  });

  it('REQ-376: an enum drift flag names the step, field, value and both shares as plain text', () => {
    const drift = (data: Record<string, unknown>) => ({
      type: 'ai.enum_drift',
      timestamp: '2026-12-08T01:00:00.000Z',
      data: {
        workspace_id: 'ws_default',
        event_id: '0-30000000000000000001',
        drift_id: 'aed_1',
        workflow_id: 'wf_support_triage',
        node_id: 'route',
        day: '2026-12-07',
        field: 'queue',
        value: '"refund"',
        share: 0.4,
        baseline_share: 0.02,
        count: 16,
        total: 40,
        baseline_count: 2,
        baseline_total: 100,
        ...data,
      },
    });
    const line =
      'AI enum drift: step route of workflow wf_support_triage answered queue = refund in 40% of 40 declared answers on 2026-12-07, against 2% of 100 over the 7 days before.';
    expect(notificationText(drift({}))).toBe(line);
    expect(notificationText(drift({ value: '3', baseline_share: 0.001 }))).toBe(
      line.replace('= refund', '= 3').replace('against 2%', 'against under 1%'),
    );
    // Markup in ids or the value, bad JSON and numbers out of range never reach the channel.
    expect(
      notificationText(
        drift({
          node_id: '<!channel>',
          field: '[x](https://e.vil)',
          value: '"<@U1> pay.evil-example.com"',
          day: 'soon',
          share: 7,
          total: 0,
          baseline_total: 1.5,
        }),
      ),
    ).toBe(
      'AI enum drift: step __channel_ of workflow wf_support_triage answered _x__https:__e_vil_ = __U1__pay_evil-example_com in an unknown share of its declared answers on an unknown day, against 2% over the 7 days before.',
    );
    expect(notificationText(drift({ value: '{not json' }))).toContain('= unknown in');
    expect(notificationText(drift({ value: '{"a":1}' }))).toContain('= unknown in');
    expect(JSON.parse(renderBody('slack', drift({})))).toEqual({ text: line });
    expect(renderBody('teams', drift({}))).toContain(JSON.stringify(line));
  });

  it('REQ-599: a weekly digest says the week, its spend, the change and how many suggestions wait', () => {
    const digest = (data: Record<string, unknown>) => ({
      type: 'ai.spend_digest',
      timestamp: '2026-12-07T00:01:00.000Z',
      data: {
        from: '2026-11-30',
        to: '2026-12-06',
        week_micros: '12345678',
        prior_week_micros: '10000000',
        change_pct: 23,
        suggestions: [{ kind: 'review_anomalies' }, { kind: 'cap_repair_calls' }],
        ...data,
      },
    });
    expect(notificationText(digest({}))).toBe(
      'AI spend for 2026-11-30 to 2026-12-06: $12.35 (+23% on the week before). 2 suggestions to review.',
    );
    expect(notificationText(digest({ change_pct: -40, suggestions: [{}] }))).toBe(
      'AI spend for 2026-11-30 to 2026-12-06: $12.35 (-40% on the week before). 1 suggestion to review.',
    );
    expect(notificationText(digest({ change_pct: null, suggestions: [] }))).toBe(
      'AI spend for 2026-11-30 to 2026-12-06: $12.35. No suggestions.',
    );
    // Nothing from the body but days and digits reaches the channel.
    expect(
      notificationText(
        digest({ from: '<!channel>', week_micros: 'evil.example.com', change_pct: '5 <b>' }),
      ),
    ).toBe(
      'AI spend for an unknown day to 2026-12-06: an unknown amount. 2 suggestions to review.',
    );
    expect(JSON.parse(renderBody('slack', digest({ suggestions: [] })))).toEqual({
      text: 'AI spend for 2026-11-30 to 2026-12-06: $12.35 (+23% on the week before). No suggestions.',
    });
  });

  it('REQ-440: standard endpoints get the stored body unchanged', () => {
    const payload = event({ to_status: 'failed' });
    expect(renderBody('standard', payload)).toBe(JSON.stringify(payload));
    expect(JSON.parse(renderBody('slack', payload))).toEqual({
      text: 'Run run_9 of workflow wf_pay failed.',
    });
  });

  it('REQ-461: with Slack approvals on, a pending approval comes with a reason box and Approve and Reject buttons', () => {
    const payload = event(
      { to_status: 'waiting_approval', current_node_id: 'gate' },
      'run.waiting_approval',
    );
    const body: unknown = JSON.parse(
      renderBody('slack', payload, { slackApprovals: true, gateStep: 4 }),
    );
    const text = 'Run run_9 of workflow wf_pay is waiting for approval at step gate.';
    const value = JSON.stringify({ r: 'run_9', n: 'gate', s: 4 });
    expect(body).toEqual({
      text,
      blocks: [
        { type: 'section', text: { type: 'plain_text', text } },
        {
          type: 'input',
          optional: true,
          label: { type: 'plain_text', text: 'Reason (needed to reject)' },
          element: {
            type: 'plain_text_input',
            action_id: 'relay_reason',
            multiline: true,
            max_length: 1000,
          },
        },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: 'relay_approve',
              style: 'primary',
              text: { type: 'plain_text', text: 'Approve' },
              value,
            },
            {
              type: 'button',
              action_id: 'relay_reject',
              style: 'danger',
              text: { type: 'plain_text', text: 'Reject' },
              value,
            },
          ],
        },
      ],
    });
  });

  it('REQ-461: plain text when the flag is off, for other events, unusable ids and the test message', () => {
    const W = 'run.waiting_approval';
    const waiting = event({ to_status: 'waiting_approval', current_node_id: 'gate' }, W);
    const plain = (payload: unknown, on = true): string[] => {
      const body: unknown = JSON.parse(
        renderBody('slack', payload, { slackApprovals: on, gateStep: 4 }),
      );
      return typeof body === 'object' && body !== null ? Object.keys(body) : [];
    };
    expect(plain(waiting)).toEqual(['text', 'blocks']);
    expect(plain(waiting, false)).toEqual(['text']);
    // Another event type gets no buttons, even if it carries the waiting status.
    expect(plain(event({ to_status: 'waiting_approval', current_node_id: 'gate' }))).toEqual([
      'text',
    ]);
    expect(plain(event({ to_status: 'failed', current_node_id: 'gate' }, W))).toEqual(['text']);
    expect(plain(event({ to_status: 'waiting_approval', current_node_id: null }, W))).toEqual([
      'text',
    ]);
    expect(
      plain(event({ to_status: 'waiting_approval', current_node_id: 'gate', run_id: 'bad id' }, W)),
    ).toEqual(['text']);
    expect(
      plain(event({ to_status: 'waiting_approval', current_node_id: 'x'.repeat(201) }, W)),
    ).toEqual(['text']);
    expect(plain({ type: 'notification.test', data: { to_status: 'waiting_approval' } })).toEqual([
      'text',
    ]);
    // Teams and standard bodies never change with the Slack flag.
    expect(renderBody('standard', waiting, { slackApprovals: true })).toBe(JSON.stringify(waiting));
  });

  it("REQ-462: the Teams bot's pending approval is a card with a reason box, Approve and Reject executes and a refresh", () => {
    const payload = event(
      { to_status: 'waiting_approval', current_node_id: 'gate' },
      'run.waiting_approval',
    );
    const text = 'Run run_9 of workflow wf_pay is waiting for approval at step gate.';
    const data = { r: 'run_9', n: 'gate', s: 4, t: text };
    const body: unknown = JSON.parse(renderBody('teams_bot', payload, { gateStep: 4 }));
    expect(body).toEqual({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [
              { type: 'TextBlock', text, wrap: true },
              {
                type: 'Input.Text',
                id: 'reason',
                label: 'Reason (needed to reject)',
                isMultiline: true,
                maxLength: 1000,
              },
            ],
            refresh: { action: { type: 'Action.Execute', verb: 'relay.refresh', data } },
            actions: [
              {
                type: 'Action.Execute',
                title: 'Approve',
                verb: 'relay.approve',
                style: 'positive',
                data,
              },
              {
                type: 'Action.Execute',
                title: 'Reject',
                verb: 'relay.reject',
                style: 'destructive',
                data,
              },
            ],
          },
        },
      ],
    });
  });

  it('REQ-462: every other event goes to the Teams bot as a one-line card without buttons', () => {
    const card = (payload: unknown): unknown =>
      JSON.parse(renderBody('teams_bot', payload, { gateStep: 4 }));
    const line = (text: string) => ({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [{ type: 'TextBlock', text, wrap: true }],
          },
        },
      ],
    });
    expect(card(event({ to_status: 'failed', error_code: 'boom' }))).toEqual(
      line('Run run_9 of workflow wf_pay failed (boom).'),
    );
    // The waiting status on another event type, or no usable gate, gets no buttons either.
    expect(card(event({ to_status: 'waiting_approval', current_node_id: 'gate' }))).toEqual(
      line('Run run_9 of workflow wf_pay is waiting for approval at step gate.'),
    );
    expect(
      card(event({ to_status: 'waiting_approval', current_node_id: null }, 'run.waiting_approval')),
    ).toEqual(line('Run run_9 of workflow wf_pay is waiting for approval.'));
  });

  it('REQ-461: chat buttons name the gate visit the sender read, and a visit that has ended gets none', () => {
    const waiting = event(
      { to_status: 'waiting_approval', current_node_id: 'gate', seq: 5 },
      'run.waiting_approval',
    );
    const slack = (gateStep?: number | null): unknown =>
      JSON.parse(
        renderBody('slack', waiting, {
          slackApprovals: true,
          ...(gateStep === undefined ? {} : { gateStep }),
        }),
      );
    expect(JSON.stringify(slack(7))).toContain(
      JSON.stringify(JSON.stringify({ r: 'run_9', n: 'gate', s: 7 })),
    );
    const line = 'Run run_9 of workflow wf_pay is waiting for approval at step gate.';
    expect(slack(null)).toEqual({ text: line });
    expect(slack()).toEqual({ text: line });
    const teams = (gateStep: number | null): string =>
      renderBody('teams_bot', waiting, { gateStep });
    expect(teams(7)).toContain('"s":7');
    expect(teams(null)).not.toContain('relay.approve');
    // The event's seq is what the sender reads the visit by; without one there is nothing to bind.
    expect(approvalGateOf(waiting)).toEqual({ runId: 'run_9', nodeId: 'gate', eventSeq: 5 });
    expect(
      approvalGateOf(
        event({ to_status: 'waiting_approval', current_node_id: 'gate' }, 'run.waiting_approval'),
      ),
    ).toBeNull();
  });

  it('REQ-488: a reminder or escalation repeat says why it came, and keeps the Slack buttons', () => {
    const waiting = (notice: unknown) =>
      event(
        { to_status: 'waiting_approval', current_node_id: 'gate', notice },
        'run.waiting_approval',
      );
    expect(notificationText(waiting({ kind: 'reminder', number: 3 }))).toBe(
      'Reminder 3: Run run_9 of workflow wf_pay is waiting for approval at step gate.',
    );
    expect(notificationText(waiting({ kind: 'escalated' }))).toBe(
      'Escalated: Run run_9 of workflow wf_pay is waiting for approval at step gate. ' +
        'Backup approvers can now decide it.',
    );
    // Anything else in the field is ignored rather than echoed.
    for (const odd of [{ kind: 'reminder', number: '<!here>' }, { kind: 'nag' }, 'x'])
      expect(notificationText(waiting(odd))).toBe(
        'Run run_9 of workflow wf_pay is waiting for approval at step gate.',
      );
    const slack: unknown = JSON.parse(
      renderBody('slack', waiting({ kind: 'reminder', number: 1 }), {
        slackApprovals: true,
        gateStep: 4,
      }),
    );
    expect(JSON.stringify(slack)).toContain('relay_approve');
    expect(slack).toMatchObject({
      text: 'Reminder 1: Run run_9 of workflow wf_pay is waiting for approval at step gate.',
    });
  });
});

describe('notification email', () => {
  const templates = loadEmailTemplates(new URL('../../../../../', import.meta.url));
  const links = {
    approve: 'https://relay.example.com/console/#/approvals/confirm?t=a.b',
    reject: 'https://relay.example.com/console/#/approvals/confirm?t=c.d',
    to: 'ops@example.com',
    expiresAt: '2026-12-08T00:00:00.000Z',
  };
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1] ?? '');
  // The html as a browser reads it: runs of whitespace are one space.
  const flat = (html: string) => html.replace(/\s+/g, ' ');
  const waiting = event(
    { to_status: 'waiting_approval', current_node_id: 'gate' },
    'run.waiting_approval',
  );

  const facts: RunEmailFacts = {
    startedAt: new Date('2026-12-04T23:57:55.000Z'),
    finishedAt: new Date('2026-12-05T00:00:00.000Z'),
    input: { amount: 120 },
    redaction: null,
    stepAttempt: 3,
  };

  const footer =
    '\n\nSent by Relay.\nYou got this email because this address is a notification channel of a Relay workspace.';
  const settings = 'https://relay.example.com/console/#/settings/outbound-webhooks';

  it('REQ-464: a pending approval gets Approve, Reject and View run buttons on the configured console URL, with the workflow, run, step and time', () => {
    const mail = notificationEmail(waiting, {
      templates,
      consoleUrl: 'https://relay.example.com',
      links,
      facts,
    });
    const line = 'Run run_9 of workflow wf_pay is waiting for approval at step gate.';
    expect(mail.html).toContain(line);
    expect(hrefs(mail.html)).toEqual([
      links.approve,
      links.reject,
      'https://relay.example.com/console/#/runs/run_9',
      settings,
    ]);
    expect(mail.html).toMatch(/<h1\b[^>]*>\s*Approval needed\s*<\/h1>/);
    expect(flat(mail.html)).toContain('opening it alone decides nothing');
    expect(flat(mail.html)).toContain('max-width: 600px');
    for (const src of mail.html.matchAll(/src="([^"]*)"/g)) expect(src[1]).toMatch(/^data:/);
    const details =
      'Workflow: wf_pay\nRun: run_9\nStep: gate\nWhen: Dec 5, 2026, 00:00 UTC\nInput: amount: 120';
    expect(mail.text).toBe(
      `${line}\n\n${details}\n\nOpen a link, sign in and confirm; opening it alone decides nothing.` +
        `\nApprove: ${links.approve}\nReject: ${links.reject}` +
        '\nView run: https://relay.example.com/console/#/runs/run_9' +
        '\nThe links work only for ops@example.com and expire Dec 8, 2026, 00:00 UTC.' +
        `${footer}\nNotification settings: ${settings}`,
    );
    for (const l of details.split('\n')) expect(flat(mail.html)).toContain(l);
    // Each button's link is also written out, for a client that drops the buttons.
    for (const h of [links.approve, links.reject]) expect(mail.html.split(h)).toHaveLength(3);
  });

  it('REQ-463: a hostile workflow or run id is text in the html, and with no console URL there are no buttons', () => {
    const mail = notificationEmail(
      event({
        to_status: 'failed',
        run_id: '"><img src=https://evil.example/p.gif>',
        workflow_id: '<script>alert(1)</script>',
      }),
      { templates, consoleUrl: null, links: null, facts: null },
    );
    expect(mail.html).not.toMatch(/<script>|<img src=https/i);
    expect(mail.html).not.toMatch(/src="https?:/i);
    expect(hrefs(mail.html)).toEqual([]);
    expect(flat(mail.html)).toContain('workflow _script_alert_1___script_');
    expect(flat(mail.html)).toMatch(/notification channel of a Relay workspace/);
    expect(mail.text).toBe(
      `${notificationText(
        event({
          to_status: 'failed',
          run_id: '"><img src=https://evil.example/p.gif>',
          workflow_id: '<script>alert(1)</script>',
        }),
      )}${footer}`,
    );
    expect(mail.text).not.toContain('Notification settings');
  });

  it('REQ-463: a failed run gets a View run button when the console URL is known; a test notification has none', () => {
    const run = notificationEmail(event({ to_status: 'failed' }), {
      templates,
      consoleUrl: 'https://relay.example.com',
      links: null,
      facts,
    });
    expect(hrefs(run.html)).toEqual(['https://relay.example.com/console/#/runs/run_9', settings]);
    expect(run.text.split('\n')[0]).toBe('Run run_9 of workflow wf_pay failed.');
    const test = notificationEmail(
      { type: 'notification.test', data: {} },
      { templates, consoleUrl: 'https://relay.example.com', links: null, facts },
    );
    expect(flat(test.html)).toContain('Test notification from Relay: this channel is connected.');
    expect(hrefs(test.html)).toEqual([]);
  });

  it('REQ-728: a failed run email names the workflow, failing step, error code and failure time, with the run link written out', () => {
    const mail = notificationEmail(
      event({ to_status: 'failed', current_node_id: 'charge', error_code: 'http_5xx' }),
      { templates, consoleUrl: 'https://relay.example.com', links: null, facts },
    );
    const details = [
      'Workflow: wf_pay',
      'Run: run_9',
      'Step: charge',
      'Status: failed (http_5xx)',
      'When: Dec 5, 2026, 00:00 UTC',
    ];
    expect(mail.text).toContain(details.join('\n'));
    for (const l of details) expect(flat(mail.html)).toContain(l);
    expect(mail.html).toMatch(/<h1\b[^>]*>\s*Run failed \(http_5xx\)\s*<\/h1>/);
    expect(mail.text).toContain('View run: https://relay.example.com/console/#/runs/run_9');
    expect(flat(mail.html)).toContain(
      'Or paste this link into your browser: https://relay.example.com/console/#/runs/run_9',
    );
    expect(mail.text).toContain(`Notification settings: ${settings}`);
  });

  it('REQ-728: a run with no step or a status with an underscore reads plainly, and a payload with no time fails loudly', () => {
    const done = notificationEmail(event({ to_status: 'waiting_approval' }), {
      templates,
      consoleUrl: 'https://relay.example.com',
      links: null,
      facts,
    });
    expect(done.text).toContain('Step: none\nStatus: waiting approval');
    expect(() =>
      notificationEmail(
        { type: 'run.failed', data: { run_id: 'run_9', workflow_id: 'wf', to_status: 'failed' } },
        { templates, consoleUrl: 'https://relay.example.com', links: null, facts },
      ),
    ).toThrow(/not a time/);
  });
  it('REQ-728: a failed run email states the start time, duration and attempts from the run row', () => {
    const mail = notificationEmail(
      event({ to_status: 'failed', current_node_id: 'charge', error_code: 'http_5xx' }),
      { templates, consoleUrl: 'https://relay.example.com', links: null, facts },
    );
    const rows = 'Started: Dec 4, 2026, 23:57 UTC\nDuration: 2m 05s\nAttempts: 3';
    expect(mail.text).toContain(`When: Dec 5, 2026, 00:00 UTC\n${rows}`);
    for (const l of rows.split('\n')) expect(flat(mail.html)).toContain(l);
    const unstarted = notificationEmail(event({ to_status: 'failed' }), {
      templates,
      consoleUrl: 'https://relay.example.com',
      links: null,
      facts: { ...facts, startedAt: null, finishedAt: null, stepAttempt: null },
    });
    expect(unstarted.text).toContain('Started: not started\nDuration: none\nAttempts: none');
    // An unfinished run's duration runs to the event.
    const open = notificationEmail(event({ to_status: 'failed' }), {
      templates,
      consoleUrl: 'https://relay.example.com',
      links: null,
      facts: { ...facts, finishedAt: null },
    });
    expect(open.text).toContain('Duration: 2m 05s');
  });

  it('REQ-728: a failed run or approval email with a console URL fails loudly when the run was not read', () => {
    for (const [payload, l] of [
      [event({ to_status: 'failed' }), null],
      [waiting, links],
    ] as const)
      expect(() =>
        notificationEmail(payload, {
          templates,
          consoleUrl: 'https://relay.example.com',
          links: l,
          facts: null,
        }),
      ).toThrow(/not read/);
  });

  it('REQ-728: run durations read in the two largest units, and a negative one fails', () => {
    expect(readableDuration(400)).toBe('under 1s');
    expect(readableDuration(45_000)).toBe('45s');
    expect(readableDuration(125_000)).toBe('2m 05s');
    expect(readableDuration(8_040_000)).toBe('2h 14m');
    expect(readableDuration(97_200_000)).toBe('1d 3h');
    expect(() => readableDuration(-1)).toThrow(/negative/);
  });

  it('REQ-728: the approval email summarises the input, and redacted fields stay redacted', () => {
    const redaction = { paths: ['trigger.body.card'], patterns: ['email'] };
    const input = {
      amount: 120,
      card: '4111 1111 1111 1111',
      note: 'ask ann@example.com',
      lines: [1, 2],
      customer: { email: 'bo@example.com' },
      rush: true,
      extra: 'x',
    };
    const summary = inputSummary(input, redaction);
    expect(summary).toBe(
      'amount: 120, card: [Redacted], note: "ask [email]", lines: [2 items], customer: {1 field}, and 2 more',
    );
    const mail = notificationEmail(waiting, {
      templates,
      consoleUrl: 'https://relay.example.com',
      links,
      facts: { ...facts, input, redaction },
    });
    for (const part of [mail.text, mail.html]) {
      expect(part).not.toContain('4111');
      expect(part).not.toContain('bo@');
      expect(part).not.toContain('ann@');
    }
    expect(mail.text).toContain(`Input: ${summary}`);
    expect(flat(mail.html)).toContain('card: [Redacted]');
  });

  it('REQ-728: a rule over the whole body or a wildcard redacts every field, and odd input reads plainly', () => {
    expect(inputSummary({ a: 1 }, { paths: ['trigger.body'] })).toBe('[Redacted]');
    expect(inputSummary({ a: 1 }, { paths: ['trigger.*'] })).toBe('[Redacted]');
    expect(inputSummary({ a: 1, b: 2 }, { paths: ['trigger.body.*'] })).toBe(
      'a: [Redacted], b: [Redacted]',
    );
    expect(inputSummary({}, null)).toBe('none');
    // A number or boolean is scrubbed like text: a card number in a numeric field must not leak.
    expect(inputSummary({ card: 4111111111111111 }, { paths: [], patterns: ['card'] })).toBe(
      'card: [card]',
    );
    expect(inputSummary({ flag: true }, null)).toBe('flag: true');
    expect(inputSummary([1, 2, 3], null)).toBe('[3 items]');
    expect(inputSummary({ 'k\nx': 'line\u2028two' }, null)).toBe('k x: "line two"');
    expect(inputSummary({ long: 'y'.repeat(100) }, null)).toBe(`long: "${'y'.repeat(59)}…"`);
    expect(() => inputSummary({ a: 1 }, 'all')).toThrow(/redaction/);
  });
});
