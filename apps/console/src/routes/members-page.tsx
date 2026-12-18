import type { InviteCreated, WorkspaceMember, WorkspaceRole } from '@relay/contract';
import { useEffect, useId, useRef, useState, type JSX, type SubmitEvent } from 'react';
import { ApiError } from '../api/api-fetch.js';
import { confirmLeavingDuringInvitation, MEMBER_INVITATION } from '../app/settings.js';
import { Button } from '../components/button.js';
import { ConfirmDialog } from '../components/confirm-dialog.js';
import { CopyButton } from '../components/copy-button.js';
import { ErrorBanner } from '../components/error-banner.js';
import {
  DIALOG_ACTIONS,
  DialogBusy,
  DialogCancel,
  PanelFormDialog,
} from '../components/form-dialog.js';
import { ICON, Plus } from '../components/icons.js';
import { Loading } from '../components/loading.js';
import { Panel } from '../components/panel.js';
import { Time } from '../components/time.js';
import { Avatar } from '../components/user-menu.js';
import { useCredentialNavigationGuard } from '../hooks/use-credential-navigation-guard.js';
import {
  useInviteMember,
  useMemberChange,
  useMembers,
  type MemberChange,
} from '../hooks/use-members.js';

const ROLES: readonly WorkspaceRole[] = ['viewer', 'approver', 'editor', 'admin', 'owner'];
const CONTROL = 'min-h-8 rounded-control border border-border-strong bg-surface px-2';
// The preview's quiet role pill: hairline, subtle fill, small text.
const CHIP =
  'inline-block rounded-control border border-border bg-subtle px-1.5 text-xs text-fg-muted';

function RoleField({
  label,
  role,
  allowOwner,
}: {
  label: string;
  role: WorkspaceRole;
  allowOwner: boolean;
}): JSX.Element {
  return (
    <select name="role" aria-label={label} defaultValue={role} className={CONTROL}>
      {ROLES.filter((option) => allowOwner || option !== 'owner').map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

function selectedRole(fields: FormData): WorkspaceRole | undefined {
  return ROLES.find((role) => role === fields.get('role'));
}

export function MembersPage(): JSX.Element {
  const roster = useMembers();
  const [confirm, setConfirm] = useState<WorkspaceMember | null>(null);
  const [issued, setIssued] = useState<InviteCreated | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const inviteTitleId = useId();
  const tokenField = useRef<HTMLInputElement>(null);
  const visit = useRef<symbol | null>(null);
  useCredentialNavigationGuard(MEMBER_INVITATION, confirmLeavingDuringInvitation);
  useEffect(() => {
    // The invite dialog closes onto the token, so focus lands where the next step is.
    if (issued !== null) tokenField.current?.focus();
  }, [issued]);

  useEffect(() => {
    function startVisit(): void {
      visit.current ??= Symbol();
    }
    function leaveDocument(): void {
      visit.current = null;
      setIssued(null);
    }
    startVisit();
    window.addEventListener('pagehide', leaveDocument);
    window.addEventListener('pageshow', startVisit);
    return () => {
      visit.current = null;
      window.removeEventListener('pagehide', leaveDocument);
      window.removeEventListener('pageshow', startVisit);
    };
  }, []);

  const change = useMemberChange(({ role }) => {
    setNotice(role === null ? 'Member removed.' : 'Role saved.');
  });
  // The token shows only if the person is still on the visit that sent the invitation.
  const issue = useInviteMember(
    () => visit.current,
    (invite, sentDuring) => {
      if (sentDuring !== null && sentDuring === visit.current) {
        setIssued(invite);
        setInviting(false);
      }
    },
  );

  function submitInvite(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = fields.get('email');
    const role = selectedRole(fields);
    if (typeof email !== 'string' || role === undefined) return;
    change.reset();
    setNotice(null);
    issue.mutate({ email, role });
  }

  function saveRole(event: SubmitEvent<HTMLFormElement>, member: WorkspaceMember): void {
    event.preventDefault();
    const role = selectedRole(new FormData(event.currentTarget));
    if (role !== undefined && role !== member.role) submitChange({ member, role });
  }

  function submitChange(update: MemberChange): void {
    issue.reset();
    setNotice(null);
    change.mutate(update);
  }

  if (roster.isPending) return <Loading />;
  if (roster.error instanceof ApiError && roster.error.status === 403)
    return <p>Only admins and owners can manage members.</p>;
  if (roster.data === undefined)
    return <ErrorBanner error={roster.error} onRetry={() => void roster.refetch()} />;

  const { members, current_user_id } = roster.data;
  const owner = members.some(
    (member) => member.user_id === current_user_id && member.role === 'owner',
  );
  const multipleOwners = members.filter((member) => member.role === 'owner').length > 1;
  const pending = change.isPending || issue.isPending;
  // An invite's refusal shows in its dialog, which stays open until the invite answers.
  const error = change.error;

  const people = members.length === 1 ? '1 person' : `${String(members.length)} people`;

  return (
    <>
      {notice !== null && <p role="status">{notice}</p>}
      {error !== null && <ErrorBanner error={error} />}
      <Panel
        titleId="members-roster"
        title="Members"
        flush
        actions={
          <>
            <span className="text-sm text-fg-subtle">{people}</span>
            <a href="#/settings/audit?area=members" className="text-sm">
              Member audit log
            </a>
            <Button
              disabled={pending || issued !== null}
              onClick={() => {
                issue.reset();
                change.reset();
                setNotice(null);
                setInviting(true);
              }}
            >
              <Plus {...ICON} />
              Invite member
            </Button>
          </>
        }
      >
        <div className="table-scroll" role="region" aria-label="Workspace roster" tabIndex={0}>
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Role</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => {
                const editable = member.role !== 'owner' || (owner && multipleOwners);
                const you = member.user_id === current_user_id;
                return (
                  <tr key={member.user_id} className="border-t border-border">
                    <th scope="row" className="py-2.5 pr-3 font-normal">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={member.email} />
                        <span className="min-w-0 break-all">{member.email}</span>
                        {you && <span className={CHIP}>you</span>}
                      </span>
                    </th>
                    <td className="py-2.5 pr-3 text-fg-muted">{member.role}</td>
                    <td className="py-2.5">
                      {editable && (
                        <form
                          key={member.role}
                          onSubmit={(event) => {
                            saveRole(event, member);
                          }}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <RoleField
                            label={`Role for ${member.email}`}
                            role={member.role}
                            allowOwner={owner}
                          />
                          <Button type="submit" variant="secondary" disabled={pending}>
                            Save role
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={pending}
                            onClick={() => {
                              setConfirm(member);
                            }}
                          >
                            Remove
                          </Button>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      {issued !== null && (
        <section
          aria-label="Invitation created"
          className="grid justify-items-start gap-2 rounded-control border border-border p-3"
        >
          <p role="status">
            Copy the token now and share it privately with the invitee. It expires{' '}
            <Time value={issued.expires_at} />.
          </p>
          <input
            ref={tokenField}
            aria-label="Invitation token"
            readOnly
            value={issued.token}
            className={`w-full font-mono ${CONTROL}`}
          />
          <div className="flex flex-wrap gap-2">
            <CopyButton value={issued.token} label="Copy invitation token" />
            <Button
              variant="secondary"
              onClick={() => {
                setIssued(null);
              }}
            >
              Dismiss token
            </Button>
          </div>
        </section>
      )}
      <PanelFormDialog
        open={inviting}
        titleId={inviteTitleId}
        title="Invite a member"
        // The token takes the page's attention once it arrives.
        returnFocus={issued === null}
        onClose={() => {
          issue.reset();
          setInviting(false);
        }}
      >
        <DialogBusy busy={issue.isPending} />
        <form
          aria-labelledby={inviteTitleId}
          onSubmit={submitInvite}
          // A refusal names the old address; a request still on its way is left alone.
          onChange={() => {
            if (issue.isError) issue.reset();
          }}
          className="grid gap-3"
        >
          <label className="grid min-w-0 gap-1 text-sm">
            Invite email
            <input name="email" type="email" required maxLength={254} className={CONTROL} />
          </label>
          <label className="grid gap-1 text-sm">
            Role
            <RoleField label="Invite role" role="viewer" allowOwner={owner} />
          </label>
          {issue.error !== null && <ErrorBanner error={issue.error} />}
          <div className={DIALOG_ACTIONS}>
            <DialogCancel disabled={issue.isPending} />
            <Button type="submit" disabled={pending}>
              Create invitation
            </Button>
          </div>
        </form>
      </PanelFormDialog>
      <ConfirmDialog
        copy={
          confirm === null
            ? null
            : {
                title: 'Remove member?',
                description: `Remove workspace access and workflow grants for ${confirm.email}.`,
                confirm: 'Confirm removal',
                destructive: true,
              }
        }
        onCancel={() => {
          setConfirm(null);
        }}
        onConfirm={() => {
          if (confirm === null) return;
          submitChange({ member: confirm, role: null });
          setConfirm(null);
        }}
      />
    </>
  );
}
