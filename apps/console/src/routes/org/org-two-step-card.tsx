import { useId, useState, type JSX } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog.js';
import { ErrorBanner } from '../../components/error-banner.js';
import { Loading } from '../../components/loading.js';
import { useOrgTwoStep } from '../../hooks/use-org-settings.js';
import { SETTINGS_CARD } from '../settings-controls.js';

const HINT =
  "Members of this organization must set up two-step sign-in before they can use any workspace. Admins and owners still follow each workspace's admin rule.";

const TURN_OFF = {
  title: 'Stop requiring two-step for members?',
  description:
    "This organization will no longer require two-step for members. Other sign-in rules, such as single sign-on or another organization's two-step rule, still apply.",
  confirm: 'Turn off',
} as const;

/**
 * Whether the org asks its members for two-step sign-in (REQ-725, D-3237): the owner has the
 * switch, and turning it off asks first; anyone else reads where it stands.
 */
export function OrgTwoStepCard(props: { orgSlug: string; owner: boolean }): JSX.Element | null {
  const { setting, save } = useOrgTwoStep(props.orgSlug);
  const [asking, setAsking] = useState(false);
  const ids = { heading: useId(), hint: useId() };
  if (setting.isPending) return <Loading />;
  if (setting.isError)
    return <ErrorBanner error={setting.error} onRetry={() => void setting.refetch()} />;
  // An api without the switch: the org keeps the rule, and there is nothing to show.
  if (setting.data === null) return null;
  const on = setting.data.requireMemberTotp;
  const change = (next: boolean): void => {
    save.mutate({ requireMemberTotp: next });
  };

  return (
    <section className={SETTINGS_CARD} aria-labelledby={ids.heading}>
      <h2 id={ids.heading} className="label-caps m-0">
        Two-step for members
      </h2>
      {props.owner ? (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            role="switch"
            checked={on}
            aria-describedby={ids.hint}
            disabled={save.isPending}
            onChange={(event) => {
              if (event.target.checked) change(true);
              else setAsking(true);
            }}
          />
          Require two-step for members
        </label>
      ) : (
        <p className="m-0">
          {on
            ? 'Members must set up two-step sign-in.'
            : 'This organization doesn’t require two-step for members.'}{' '}
          Only the organization owner can change this.
        </p>
      )}
      <p id={ids.hint} className="m-0 text-sm text-fg-muted">
        {HINT}
      </p>
      {save.isError && <ErrorBanner error={save.error} />}
      <ConfirmDialog
        copy={asking ? TURN_OFF : null}
        onCancel={() => {
          setAsking(false);
        }}
        onConfirm={() => {
          setAsking(false);
          change(false);
        }}
      />
    </section>
  );
}
