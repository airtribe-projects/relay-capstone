// node scripts/email-previews.mjs <out-dir> (D-3080): renders every email Relay sends from
// packages/clients/email-templates/, with sample data, to one HTML and one text file each, so a
// template edit can be checked in a browser or a mail client test. It reads the built output,
// so run `pnpm typecheck` (tsc -b) first. The folder must be outside the repository: rendered
// previews are never committed.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = process.argv[2];
if (out === undefined) throw new Error('usage: node scripts/email-previews.mjs <out-dir>');
const dir = resolve(out);
const inside = relative(root, dir);
if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside)))
  throw new Error(`write previews outside the repository, not ${dir}`);

const built = (path) => {
  const file = join(root, path);
  if (!existsSync(file)) throw new Error(`${path} is not built: run pnpm typecheck first`);
  return import(pathToFileURL(file).href);
};
const { loadEmailTemplates } = await built('packages/clients/dist/index.js');
const { renderAccountEmail } = await built('apps/api/dist/lib/account-email-templates.js');
const { notificationEmail, notificationText } = await built(
  'apps/worker/dist/services/notification-format.js',
);

const templates = loadEmailTemplates(pathToFileURL(`${root}/`));
const opts = {
  publicUrl: 'https://relay.example.com',
  product: 'Relay',
  templates,
  now: () => new Date('2026-12-13T09:30:00Z'),
};
const token = 'A'.repeat(43);
const account = {
  verify_email: { template: 'verify_email', token, displayName: 'Ann Example' },
  reset_password: { template: 'reset_password', token },
  invite: {
    template: 'invite',
    token: `rly_inv_${token}`,
    orgName: 'Acme <Payments> & Co',
    invitedBy: 'Bo Example',
    role: 'member',
  },
  data_export: {
    template: 'data_export',
    exportId: 'exp_0f8fad5b-d9cb-469f-a165-70867728950e',
    expiresAt: new Date('2026-12-20T10:00:00Z'),
    bytes: 48_213,
  },
};

// Every run event carries its time; the run emails show it (REQ-728).
const run = (status, extra = {}) => ({
  type: `run.${status}`,
  timestamp: '2026-12-13T09:41:00.000Z',
  data: { run_id: 'run_42', workflow_id: 'wf_invoice_sync', to_status: status, ...extra },
});
const links = {
  approve: 'https://relay.example.com/console/#/approvals/confirm?t=sample.approve',
  reject: 'https://relay.example.com/console/#/approvals/confirm?t=sample.reject',
  to: 'ops@example.com',
  expiresAt: '2026-12-16T10:00:00.000Z',
};
// What the run row adds to a failed run or approval email; `card` is listed for redaction.
const facts = {
  startedAt: new Date('2026-12-13T09:38:12.000Z'),
  finishedAt: new Date('2026-12-13T09:41:00.000Z'),
  input: { invoice: 'INV-2041', amount: 1280.5, card: '4111 1111 1111 1111', lines: [1, 2, 3] },
  redaction: { paths: ['trigger.body.card'], patterns: ['email', 'phone', 'card'] },
  stepAttempt: 3,
};
const notifications = {
  'notification-run-failed': [
    run('failed', { current_node_id: 'charge', error_code: 'http_5xx' }),
    opts.publicUrl,
    null,
  ],
  'notification-approval': [
    run('waiting_approval', { current_node_id: 'manager_ok' }),
    opts.publicUrl,
    links,
  ],
  'notification-run-succeeded': [run('succeeded'), opts.publicUrl, null],
  'notification-no-console-url': [run('succeeded'), null, null],
  'notification-test': [{ type: 'notification.test', data: {} }, opts.publicUrl, null],
};

mkdirSync(dir, { recursive: true });
const written = [];
const write = (name, subject, text, html) => {
  writeFileSync(join(dir, `${name}.html`), html);
  writeFileSync(join(dir, `${name}.txt`), `Subject: ${subject}\n\n${text}`);
  written.push(`${name}.html`, `${name}.txt`);
};
for (const [name, email] of Object.entries(account)) {
  const r = renderAccountEmail(email, opts);
  write(`account-${name}`, r.subject, r.text, r.html);
}
for (const [name, [payload, consoleUrl, l]] of Object.entries(notifications)) {
  const mail = notificationEmail(payload, { templates, consoleUrl, links: l, facts });
  write(name, `Relay: ${notificationText(payload)}`, mail.text, mail.html);
}
console.log(`wrote ${String(written.length)} files to ${dir}\n${written.join('\n')}`);
