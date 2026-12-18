import type { WorkspaceRole } from '@relay/contract';
import { useEffect, useId, useState, type JSX } from 'react';
import { ApiError } from '../../api/api-fetch.js';
import { Button, buttonClass } from '../../components/button.js';
import { CARD } from '../../components/card.js';
import { Loading } from '../../components/loading.js';
import { Time } from '../../components/time.js';
import { useAccessActions, useInvitePreview } from '../../hooks/use-access.js';
import { rememberInvite } from '../../app/pending-invite.js';
import { useSignedIn } from '../../app/use-signed-in.js';
import { useEntrance } from '../../motion/use-entrance.js';
import { BigCheck } from './access-marks.js';
import { AuthCallout } from './auth-callout.js';
import type { InviteArt } from './auth-cards.js';
import {
  AccessLayout,
  BackToSignIn,
  failureText,
  forgetToken,
  holdInvite,
  FailureLine,
} from './access-shared.js';

const ORG_ROLE_NAMES = { owner: 'Owner', admin: 'Admin', member: 'Member' } as const;
const ROLE_NAMES: Record<WorkspaceRole, string> = {
  viewer: 'Viewer',
  approver: 'Approver',
  editor: 'Editor',
  admin: 'Admin',
  owner: 'Owner',
};
const ROLE_WORDS: Record<WorkspaceRole, string> = {
  viewer: 'Viewers see workflows and runs.',
  approver: 'Approvers approve or reject runs.',
  editor: 'Editors build and run workflows.',
  admin: 'Admins manage the workspace and its members.',
  owner: 'Owners can do everything, including deleting the workspace.',
};

/** One line on what the invite's roles let the person do, as the preview's invite card ends. */
function roleExplainer(workspaces: readonly { role: WorkspaceRole }[]): string {
  const roles = [...new Set(workspaces.map((ws) => ws.role))];
  return [...roles.map((role) => ROLE_WORDS[role]), 'An admin can change this later.'].join(' ');
}

/** "expires in 6 days" in whole days; under a day it counts hours, so 2 h never reads "tomorrow". */
export function expiresIn(at: string, now = Date.now()): string {
  const ms = Date.parse(at) - now;
  if (ms <= 0) return 'expired';
  if (ms < 86_400_000) {
    const hours = Math.ceil(ms / 3_600_000);
    return hours === 1 ? 'expires within the hour' : `expires in ${String(hours)} h`;
  }
  return `expires in ${String(Math.ceil(ms / 86_400_000))} days`;
}

function RoleRow(props: { name: string; value: string }): JSX.Element {
  return (
    <div className="flex justify-between gap-3 text-xs text-fg-muted">
      <dt>{props.name}</dt>
      <dd className="m-0 font-mono font-medium text-fg">{props.value}</dd>
    </div>
  );
}

/** Why an accept was refused, by what the person can do about it (D-2294). */
type AcceptFailure =
  | { kind: 'line'; text: string }
  | { kind: 'unverified' }
  | { kind: 'member' }
  | { kind: 'sign_in' };

export function acceptFailure(error: unknown): AcceptFailure {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.code === 'email_unverified') return { kind: 'unverified' };
    if (error.status === 403) return { kind: 'sign_in' };
    if (error.status === 409 && error.code === 'already_member') return { kind: 'member' };
  }
  return { kind: 'line', text: failureText(error) };
}

/**
 * `#/invite/{token}` (REQ-732): who invited you, to which org and with which roles. An existing
 * account accepts while signed in; a new person signs up from here and gets no personal org.
 */
export function InvitePage(props: { token: string }): JSX.Element {
  const actions = useAccessActions();
  const signedIn = useSignedIn();
  const preview = useInvitePreview(props.token);
  const detailsTitleId = useId();
  const [state, setState] = useState<'idle' | 'busy' | 'joined' | 'member'>('idle');
  const [failure, setFailure] = useState<AcceptFailure | null>(null);
  const joinedEntrance = useEntrance();

  // The token stays in this page's memory; the address bar and history keep only #/invite.
  useEffect(() => {
    forgetToken('/invite');
  }, []);

  if (preview.isPending) return <Loading />;
  if (preview.isError) {
    const gone = preview.error instanceof ApiError && preview.error.status === 404;
    return (
      <AccessLayout
        title="This invite can't be used"
        art="invite"
        lead="Invites last 7 days and work once."
      >
        <AuthCallout>
          {gone
            ? 'It has expired, was revoked or was already accepted. Ask the person who invited you for a new one.'
            : failureText(preview.error)}
        </AuthCallout>
        <BackToSignIn />
      </AccessLayout>
    );
  }
  const invite = preview.data;
  const art: InviteArt = {
    org: invite.org_name,
    roles:
      invite.workspaces.length > 0
        ? invite.workspaces.map((ws) => `${ws.name} · ${ROLE_NAMES[ws.role]}`)
        : [`${invite.org_name} · ${ORG_ROLE_NAMES[invite.org_role]}`],
  };

  const accept = (): void => {
    if (state === 'busy') return;
    setState('busy');
    setFailure(null);
    actions
      .acceptInvite(props.token)
      .then(() => {
        setState('joined');
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401 && error.code === 'unauthorized') {
          // Not signed in: sign-in opens this invite again once it succeeds (REQ-732).
          rememberInvite(props.token);
          setState('idle');
          window.location.hash = '#/sign-in';
          return;
        }
        const refused = acceptFailure(error);
        // Another account's session: kept for the sign-in after that session ends.
        if (refused.kind === 'sign_in' && signedIn) rememberInvite(props.token);
        if (refused.kind === 'member') {
          setState('member');
          return;
        }
        setFailure(refused);
        setState('idle');
      });
  };

  if (state === 'joined') {
    return (
      <AccessLayout
        title={`You joined ${invite.org_name}`}
        art="invite"
        invite={art}
        mark={<BigCheck />}
      >
        <div ref={joinedEntrance} className="grid gap-3.5">
          <p role="status" className="m-0 text-fg-muted">
            Pick it from the organization menu at the top of the console.
          </p>
          <a className={buttonClass('primary', 'h-11 w-full')} href="#/">
            Open Relay
          </a>
        </div>
      </AccessLayout>
    );
  }
  // Same AccessLayout element as the main view, so the new heading takes focus.
  if (state === 'member') {
    return (
      <AccessLayout title={`You're already in ${invite.org_name}`} art="invite" invite={art}>
        <p role="status" className="m-0 text-fg-muted">
          Open Relay to use this organization.
        </p>
        <a className={buttonClass('primary', 'h-11 w-full')} href="#/">
          Open Relay
        </a>
      </AccessLayout>
    );
  }

  const verifyHref = `#/verify?email=${encodeURIComponent(invite.email)}`;
  const signInFailure = failure?.kind === 'sign_in';

  return (
    <AccessLayout
      title={`${invite.invited_by} invited you to ${invite.org_name}`}
      art="invite"
      invite={art}
      eyebrow={`Invitation · ${expiresIn(invite.expires_at)}`}
      lead={
        <>
          Sent to <b className="font-medium text-fg">{invite.email}</b>.
        </>
      }
    >
      <section aria-labelledby={detailsTitleId} className={`${CARD} grid gap-2.5 bg-bg p-3.5`}>
        <h2 id={detailsTitleId} className="sr-only">
          Invitation
        </h2>
        <dl className="m-0 grid gap-2.5">
          <RoleRow name="Organization role" value={ORG_ROLE_NAMES[invite.org_role]} />
          {invite.workspaces.map((ws) => (
            <RoleRow key={ws.name} name={ws.name} value={ROLE_NAMES[ws.role]} />
          ))}
        </dl>
        <p className="m-0 text-xs text-fg-subtle">{roleExplainer(invite.workspaces)}</p>
      </section>
      <FailureLine text={failure?.kind === 'line' ? failure.text : null} />
      {failure?.kind === 'unverified' && (
        <p role="alert">
          Verify {invite.email} first. The link is in the email Relay sent when the account was
          made. <a href={verifyHref}>Send it again</a>
        </p>
      )}
      {signInFailure && signedIn && (
        <p role="alert">
          This invite went to {invite.email}. You are signed in as another account: sign out from
          the account menu in <a href="#/">Relay</a>, then sign in as {invite.email}. The invite
          opens again once you do.
        </p>
      )}
      {signInFailure && !signedIn && (
        <p role="alert">
          This invite went to {invite.email}.{' '}
          <a
            href="#/sign-in"
            onClick={() => {
              rememberInvite(props.token);
            }}
          >
            Sign in
          </a>{' '}
          as that address to accept it.
        </p>
      )}
      {/* The preview doesn't say whether the email has an account, so both ways are offered. */}
      <div className="grid gap-2">
        {/* Back from sign-in there's no account to create: one primary Accept (extrapolated). */}
        {!signedIn && (
          <a
            className={buttonClass('primary', 'h-11 w-full')}
            href="#/signup"
            onClick={() => {
              holdInvite(props.token);
            }}
          >
            Accept and create my account
          </a>
        )}
        <Button
          variant={signedIn ? 'primary' : 'secondary'}
          className="h-11 w-full"
          aria-disabled={state === 'busy'}
          onClick={accept}
        >
          {state === 'busy'
            ? 'Joining...'
            : signedIn
              ? 'Accept invite'
              : 'Already have an account? Sign in'}
        </Button>
      </div>
      <p className="m-0 text-xs text-fg-subtle">
        Not you? Ignore the email: the invite lapses on <Time value={invite.expires_at} /> and
        nothing else happens.
      </p>
    </AccessLayout>
  );
}
