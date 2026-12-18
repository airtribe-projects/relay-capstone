import { SavedMark } from '../components/saved-mark.js';
import { useId, useState, type JSX } from 'react';
import {
  RUNTIME_SETTINGS,
  type BootSetting,
  type RuntimeSettingKey,
  type SettingWrite,
  type WorkspaceSetting,
} from '@relay/contract/settings';
import { Button } from '../components/button.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Panel, PANEL_LIST } from '../components/panel.js';
import { Loading } from '../components/loading.js';
import { Time } from '../components/time.js';
import { useActorName } from '../hooks/use-members.js';
import { sentenceName } from '../app/spend-anomaly.js';
import { useRuntimeSettings } from '../hooks/use-runtime-settings.js';
import { SettingHistoryPanel } from './setting-history-panel.js';

export const SETTING_LABELS: Record<RuntimeSettingKey, string> = {
  hook_ip: 'Hooks per client address',
  hook_workflow: 'Hooks per workflow',
  api_key: 'Requests per API key',
  session_idle_minutes: 'Session idle timeout (minutes)',
  session_absolute_hours: 'Maximum session lifetime (hours)',
  require_totp_for_admins: 'Require TOTP for admins and owners',
  publish_requires_review: 'Require an approved review before publishing',
};

export const SETTING_SOURCES: Record<WorkspaceSetting['source'], string> = {
  env: 'Environment variable',
  workspace: 'Workspace',
  org: 'Organization',
  default: 'Default',
};

const BOOT_NAMES: Record<BootSetting['key'], string> = {
  profile: 'RELAY_PROFILE',
  rate_window_seconds: 'RELAY_RATE_WINDOW_SECONDS',
};

function HistoryToggle({
  setting,
  all,
  section,
  busy,
}: {
  setting: WorkspaceSetting;
  all: readonly WorkspaceSetting[];
  section: 'limits' | 'security';
  busy: boolean;
}): JSX.Element {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    // Its parts sit in the setting's row grid: the button in the last column, history below.
    <div className="contents">
      <Button
        variant="secondary"
        className="justify-self-start"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        {open ? 'Hide history' : 'Show history'}
      </Button>
      <div id={id} className="lg:col-span-3 empty:hidden">
        {open && <SettingHistoryPanel setting={setting} all={all} section={section} busy={busy} />}
      </div>
    </div>
  );
}

function SettingEditor({
  setting,
  busy,
  saved,
  save,
}: {
  setting: WorkspaceSetting;
  busy: boolean;
  /** This setting's save just landed: the editor shows the mark beside Save (D-2272). */
  saved: boolean;
  save: (write: SettingWrite) => void;
}): JSX.Element {
  const id = useId();
  const [value, setValue] = useState(String(setting.value));
  const { bounds, schema } = RUNTIME_SETTINGS[setting.key];
  const parsed = schema.safeParse(Number(value));
  // Save waits for a change: the value in force sent back would only pin it (D-3256).
  const canSave = parsed.success && !busy && parsed.data !== setting.value;

  const control =
    setting.key === 'require_totp_for_admins' ? (
      <select
        id={id}
        aria-describedby={`${id}-range`}
        className="rounded-control border border-border-strong bg-surface px-2 py-1"
        value={value}
        disabled={busy}
        onChange={(event) => {
          setValue(event.currentTarget.value);
        }}
      >
        <option value="0">Off</option>
        <option value="1">On</option>
      </select>
    ) : (
      <input
        id={id}
        aria-describedby={`${id}-range`}
        className="w-36 rounded-control border border-border-strong bg-surface px-2 py-1"
        type="number"
        required
        min={bounds.min}
        max={bounds.max}
        step={1}
        value={value}
        disabled={busy}
        onChange={(event) => {
          setValue(event.currentTarget.value);
        }}
      />
    );
  return (
    <form
      className="grid justify-items-start gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) save({ version: setting.version, value: parsed.data });
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-fg-muted">
          New value
        </label>
        {control}
        <Button type="submit" variant="secondary" disabled={!canSave}>
          Save
        </Button>
        {/* A number would pin the inherited value here; null hands the setting back to the next level. */}
        {setting.workspace_value !== null && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              save({ version: setting.version, value: null });
            }}
          >
            Clear workspace value
          </Button>
        )}
        {/* The page's status line announces it; the mark only shows which setting. */}
        <SavedMark show={saved} />
      </div>
      <p id={`${id}-range`} className="m-0 text-xs text-fg-muted">
        {setting.key === 'require_totp_for_admins' ? (
          'Admins and owners without Relay TOTP will need to enrol before they can use the workspace.'
        ) : (
          <>
            Whole number from {bounds.min.toLocaleString()} to {bounds.max.toLocaleString()}
          </>
        )}
      </p>
    </form>
  );
}

export function RuntimeSettingsPage({ section }: { section: 'limits' | 'security' }): JSX.Element {
  const { settings, save, rollingBack } = useRuntimeSettings();
  const nameOf = useActorName();

  if (settings.isError) {
    return (
      <>
        {save.data === 'conflict' && <p role="status">A setting changed before you could save.</p>}
        <ErrorBanner error={settings.error} onRetry={() => void settings.refetch()} />
      </>
    );
  }
  if (settings.data === undefined) return <Loading />;

  const busy = settings.isFetching || save.isPending || rollingBack;
  const savedKey = save.isSuccess && save.data !== 'conflict' ? save.variables.key : null;
  const sectionSettings = settings.data.filter(
    (setting): setting is WorkspaceSetting =>
      setting.scope === 'workspace' && RUNTIME_SETTINGS[setting.key].section === section,
  );

  return (
    <div className="grid gap-5">
      {save.isError && <ErrorBanner error={save.error} />}
      {save.data === 'conflict' && (
        <p role="status">
          A setting changed before you could save. The latest settings were loaded. Review the
          current value before saving again.
        </p>
      )}
      {save.isSuccess && save.data !== 'conflict' && <p role="status">Setting saved.</p>}
      <Panel
        titleId={`runtime-${section}`}
        // The page's h1 names the section (D-3219), so the panel says what it holds.
        title="Settings in effect"
        flush
      >
        <div className={PANEL_LIST}>
          {sectionSettings.map((setting) => {
            const title = `setting-${setting.key}`;
            // Name whoever set the value in effect: an inherited, environment or default value isn't
            // the workspace author's, even when a workspace value sits under it.
            const fromOrg = setting.source === 'org';
            const fromWorkspace = setting.source === 'workspace';
            const changedBy = fromOrg
              ? setting.org_changed_by
              : fromWorkspace
                ? setting.changed_by
                : null;
            const changedAt = fromOrg
              ? setting.org_changed_at
              : fromWorkspace
                ? setting.changed_at
                : null;
            return (
              <article
                key={setting.key}
                aria-labelledby={title}
                // One row per setting (D-3301): what's in effect, the editor, then its history.
                className="grid gap-x-6 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center"
              >
                <div className="grid min-w-0 gap-1">
                  <h3 id={title} className="m-0 text-sm font-semibold">
                    {SETTING_LABELS[setting.key]}
                  </h3>
                  <dl className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-sm [&_dt]:text-fg-subtle">
                    <div className="flex gap-1.5">
                      <dt>Current value</dt>
                      <dd className="m-0 font-mono">
                        {setting.key === 'require_totp_for_admins'
                          ? setting.value === 1
                            ? 'On'
                            : 'Off'
                          : setting.value}
                      </dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt>Source</dt>
                      <dd className="m-0">{SETTING_SOURCES[setting.source]}</dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt>Changed by</dt>
                      <dd className="m-0 wrap-anywhere">{sentenceName(nameOf(changedBy))}</dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt>Changed at</dt>
                      <dd className="m-0">
                        <Time value={changedAt} empty="—" />
                      </dd>
                    </div>
                  </dl>
                </div>
                {setting.source === 'env' ? (
                  <p className="m-0 text-sm text-fg-muted">
                    Change{' '}
                    <code className="wrap-anywhere">{RUNTIME_SETTINGS[setting.key].env}</code> in
                    the API environment.
                  </p>
                ) : setting.readonly ? (
                  <p className="m-0 text-sm text-fg-muted">
                    {setting.source === 'org' && !setting.workspace_override
                      ? 'Set by the organization. Workspaces cannot override it.'
                      : 'Read-only'}
                  </p>
                ) : (
                  <SettingEditor
                    key={`${String(setting.version)}-${String(setting.value)}`}
                    setting={setting}
                    busy={busy}
                    saved={savedKey === setting.key}
                    save={(write) => {
                      save.mutate({ key: setting.key, write });
                    }}
                  />
                )}
                <HistoryToggle
                  setting={setting}
                  all={sectionSettings}
                  section={section}
                  busy={busy}
                />
              </article>
            );
          })}
        </div>
      </Panel>
      {section === 'limits' && (
        <Panel titleId="boot-limits-title" title="Boot settings">
          <p className="m-0 text-sm text-fg-muted">Read-only. Changes require an API restart.</p>
          <dl className="m-0 grid gap-2">
            {settings.data
              .filter((setting) => setting.scope === 'boot')
              .map((setting) => (
                <div key={setting.key}>
                  <dt>
                    <code className="wrap-anywhere">{BOOT_NAMES[setting.key]}</code>
                  </dt>
                  <dd className="m-0">{setting.value}</dd>
                  <dd className="m-0 text-fg-muted">{SETTING_SOURCES[setting.source]}</dd>
                </div>
              ))}
          </dl>
        </Panel>
      )}
    </div>
  );
}
