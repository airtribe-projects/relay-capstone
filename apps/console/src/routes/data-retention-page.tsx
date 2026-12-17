import { useState, type SubmitEvent, type JSX } from 'react';
import { Button } from '../components/button.js';
import { ErrorBanner } from '../components/error-banner.js';
import {
  DIALOG_ACTIONS,
  DialogCancel,
  PanelFormDialog,
  useDialogBusy,
} from '../components/form-dialog.js';
import { Loading } from '../components/loading.js';
import {
  RetentionSettings,
  SubjectErasureRequest,
  useRetention,
  useRetentionWrites,
} from '../hooks/use-retention.js';
import { SETTINGS_INPUT, SETTINGS_LABEL } from './settings-controls.js';
import { Panel } from '../components/panel.js';

type WriteAccess = () => Promise<boolean>;

function RetentionForm({
  days,
  verifyWriteAccess,
}: {
  days: number | null;
  verifyWriteAccess: WriteAccess;
}): JSX.Element {
  const { save: saveRetention } = useRetentionWrites();
  const [draft, setDraft] = useState<{ retainForever: boolean; input: string }>();
  const retainForever = draft?.retainForever ?? days === null;
  const input = draft?.input ?? (days === null ? '' : String(days));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const setting = RetentionSettings.safeParse({
    run_retention_days: retainForever ? null : Number(input),
  });

  async function save(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (saving || !setting.success) return;
    setSaving(true);
    setError(undefined);
    try {
      if (await verifyWriteAccess()) {
        await saveRetention(setting.data);
        setDraft(undefined);
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <p role="status" className="m-0">
        Current retention <strong>{days === null ? 'Indefinitely' : `${String(days)} days`}</strong>
      </p>
      <form
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <fieldset disabled={saving} className="m-0 grid min-w-0 gap-2 border-0 p-0">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={retainForever}
              onChange={(event) => {
                setDraft({ retainForever: event.target.checked, input });
              }}
            />
            Keep finished runs indefinitely
          </label>
          <label className={SETTINGS_LABEL}>
            Retention days
            <input
              type="number"
              min={1}
              max={3650}
              step={1}
              required
              className={SETTINGS_INPUT}
              disabled={retainForever}
              value={input}
              onChange={(event) => {
                setDraft({ retainForever, input: event.target.value });
              }}
            />
          </label>
          <Button
            type="submit"
            className="justify-self-start"
            disabled={!setting.success || setting.data.run_retention_days === days}
          >
            {saving ? 'Saving…' : 'Save retention'}
          </Button>
        </fieldset>
        {error !== undefined && <ErrorBanner error={error} />}
      </form>
    </>
  );
}

const ERASURES = {
  run: {
    title: 'Erase by run ID',
    opener: 'Erase a run',
    summary: 'Delete one finished run, with its steps and approvals.',
  },
  subject: {
    title: 'Erase by subject',
    opener: 'Erase by subject',
    summary: 'Delete every finished run whose stored data contains a subject, in batches.',
  },
} as const;

function ErasureForm({
  kind,
  titleId,
  verifyWriteAccess,
}: {
  kind: 'run' | 'subject';
  titleId: string;
  verifyWriteAccess: WriteAccess;
}): JSX.Element {
  const writes = useRetentionWrites();
  const [target, setTarget] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  // Kept for the dialog's life: once anything was deleted there is nothing left to cancel.
  const [erasedAny, setErasedAny] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<{
    message: string;
    batch?: { held: number; live: number; more: boolean };
  }>();
  const batch = result?.batch;
  const run = kind === 'run';
  const runId = target.trim();
  const subject = SubjectErasureRequest.safeParse({ subject: target, confirm: true });
  const ready = confirmation === 'ERASE' && (run ? runId !== '' : subject.success);
  // Held open while erasing, so the result or a refusal is read where it was asked.
  useDialogBusy(pending);
  const detailsId = `erase-${kind}-details`;

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending || !ready) return;
    setPending(true);
    setConfirmation('');
    setResult(undefined);
    setError(undefined);
    try {
      if (!(await verifyWriteAccess())) return;
      if (run) {
        const erased = await writes.eraseRun(runId);
        setResult({ message: `Run ${erased.run_id} was erased.` });
        setErasedAny(true);
        setTarget('');
      } else if (subject.success) {
        const { erased, held, live, more } = await writes.eraseSubject(subject.data);
        setResult({
          message: `Erased: ${String(erased)}. Held: ${String(held)}. Live: ${String(live)}.`,
          batch: { held, live, more },
        });
        if (erased > 0) setErasedAny(true);
        if (!more && held === 0 && live === 0) setTarget('');
      }
      writes.forgetErased();
    } catch (cause) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      className="grid gap-3"
      aria-labelledby={titleId}
    >
      <p className="m-0" id={detailsId}>
        {run
          ? 'Permanently delete one finished run, including its steps and approvals.'
          : 'Permanently delete finished runs, their steps and approvals when stored data contains the subject. Matching ignores case. Use a specific identifier, such as an email address or customer ID, with at least three characters.'}
      </p>
      <fieldset disabled={pending} className="m-0 grid min-w-0 gap-2 border-0 p-0">
        <label className={SETTINGS_LABEL}>
          {run ? 'Run ID' : 'Subject'}
          <input
            required
            autoComplete="off"
            spellCheck={false}
            className={SETTINGS_INPUT}
            aria-describedby={detailsId}
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
              setConfirmation('');
              setResult(undefined);
              setError(undefined);
            }}
          />
        </label>
        <label className={SETTINGS_LABEL}>
          Type ERASE to confirm
          <input
            required
            autoComplete="off"
            spellCheck={false}
            className={SETTINGS_INPUT}
            value={confirmation}
            onChange={(event) => {
              setConfirmation(event.target.value);
            }}
          />
        </label>
      </fieldset>
      <div role="status" className="wrap-anywhere">
        {pending && 'Erasing…'}
        {result !== undefined && <p className="m-0">{result.message}</p>}
        {batch?.more === true && <p className="m-0">Confirm again to erase the next batch.</p>}
        {batch !== undefined && batch.held > 0 && (
          <p className="m-0">Retry held runs after they’re released.</p>
        )}
        {batch !== undefined && batch.live > 0 && (
          <p className="m-0">Retry live runs after they finish.</p>
        )}
        {batch !== undefined && !batch.more && batch.held === 0 && batch.live === 0 && (
          <p className="m-0">No further batches indicated.</p>
        )}
      </div>
      {error !== undefined && <ErrorBanner error={error} />}
      <div className={DIALOG_ACTIONS}>
        <DialogCancel disabled={pending} label={erasedAny ? 'Close' : 'Cancel'} />
        <Button type="submit" variant="destructive" disabled={pending || !ready}>
          {run ? 'Erase run' : 'Erase matching runs'}
        </Button>
      </div>
    </form>
  );
}

/** One row per erasure (D-3304): what it deletes, and a button that opens its form. */
function Erasures({ verifyWriteAccess }: { verifyWriteAccess: WriteAccess }): JSX.Element {
  const [open, setOpen] = useState<'run' | 'subject' | null>(null);
  return (
    <Panel titleId="erase-title" title="Erase data">
      <p className="m-0 text-sm text-fg-muted">
        Erasure is permanent and can’t be undone. Each one asks you to type ERASE first.
      </p>
      {(['run', 'subject'] as const).map((kind) => (
        <article
          key={kind}
          aria-labelledby={`erase-${kind}-row`}
          className="grid gap-x-6 gap-y-2 border-t border-border pt-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"
        >
          <div className="grid min-w-0 gap-1">
            <h3 id={`erase-${kind}-row`} className="m-0 text-sm font-semibold">
              {ERASURES[kind].title}
            </h3>
            <p className="m-0 text-sm text-fg-muted">{ERASURES[kind].summary}</p>
          </div>
          <Button
            variant="secondary"
            className="justify-self-start"
            onClick={() => {
              setOpen(kind);
            }}
          >
            {ERASURES[kind].opener}
          </Button>
        </article>
      ))}
      {(['run', 'subject'] as const).map((kind) => (
        <PanelFormDialog
          key={kind}
          open={open === kind}
          titleId={`erase-${kind}-title`}
          title={ERASURES[kind].title}
          onClose={() => {
            setOpen(null);
          }}
        >
          <ErasureForm
            kind={kind}
            titleId={`erase-${kind}-title`}
            verifyWriteAccess={verifyWriteAccess}
          />
        </PanelFormDialog>
      ))}
    </Panel>
  );
}

export function DataRetentionPage({
  verifyWriteAccess,
}: {
  verifyWriteAccess: WriteAccess;
}): JSX.Element {
  const retention = useRetention();

  return (
    <>
      <Panel titleId="retention-title" title="Run retention">
        <p className="m-0">
          The purge permanently deletes finished runs older than the retention setting, along with
          their steps and approvals.
        </p>
        {retention.isPending && <Loading />}
        {retention.isError && (
          <ErrorBanner
            error={retention.error}
            onRetry={() => {
              void retention.refetch();
            }}
          />
        )}
        {retention.isSuccess && (
          <RetentionForm
            days={retention.data.run_retention_days}
            verifyWriteAccess={verifyWriteAccess}
          />
        )}
      </Panel>
      <Erasures verifyWriteAccess={verifyWriteAccess} />
    </>
  );
}
