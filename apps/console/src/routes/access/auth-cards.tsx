import type { JSX, ReactNode } from 'react';
import { ART_CARD } from '../../components/card.js';
import {
  Check,
  Clock,
  ICON,
  KeyRound,
  List,
  Lock,
  LogOut,
  Pencil,
  Shield,
  Sparkles,
  Users,
} from '../../components/icons.js';

/** What the invite art shows: the org and the roles the invite carries, from its preview. */
export interface InviteArt {
  org: string;
  /** "Production · Approver" and the like, one chip each; the org role when there are none. */
  roles: readonly string[];
}

export type AccessArtKind = 'signup' | 'verify' | 'reset' | 'invite';

const CHIP_SPOTS = ['right-[9%] top-[16%]', 'left-[8%] bottom-[22%]', 'right-[12%] bottom-[12%]'];

function Chip(props: { spot: number; icon: ReactNode; children: string }): JSX.Element {
  return (
    <div
      className={`${ART_CARD} absolute flex items-center gap-2 px-3.5 py-2.5 font-mono text-xs font-medium whitespace-nowrap text-fg max-lg:hidden ${CHIP_SPOTS[props.spot] ?? ''}`}
    >
      <span className="text-accent">{props.icon}</span>
      {props.children}
    </div>
  );
}

const MINI_TRACE = [
  ['TRIGGER', 'Webhook received', 'w-[38%]'],
  ['AI', 'Classify the ticket', 'w-[52%]'],
  ['APPROVAL', 'Finance approves', 'w-[76%]'],
  ['STRIPE', 'Refund once', 'w-[50%]'],
] as const;

function SignupCard(): JSX.Element {
  return (
    <>
      <span className="label-caps">Your first run · about 3 minutes</span>
      <div className="grid gap-2">
        {MINI_TRACE.map(([type, name, width]) => (
          <div
            key={type}
            className="grid grid-cols-[84px_1fr] items-center gap-x-2.5 gap-y-1 text-xs"
          >
            <span className="font-mono text-2xs tracking-[0.05em] text-fg-subtle">{type}</span>
            <span>{name}</span>
            <i
              className={`auth-trace-bar col-span-2 h-1.5 ${width} ${type === 'APPROVAL' ? 'auth-trace-wait' : 'bg-fg'}`}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between gap-3 text-xs text-fg-muted">
        <span>Result</span>
        <b className="font-mono font-medium text-fg">SUCCEEDED · charged once</b>
      </div>
    </>
  );
}

function VerifyCard(): JSX.Element {
  return (
    <>
      <div className="flex justify-between">
        <span className="label-caps">Inbox</span>
        <span className="font-mono text-xs text-fg-subtle">now</span>
      </div>
      <b>Confirm your email for Relay</b>
      <p className="m-0 text-xs text-fg-muted">
        Click the button to finish creating your account. The link works once and expires in 24
        hours.
      </p>
      <span className="justify-self-start rounded-control bg-primary px-2.5 py-1 text-xs font-medium text-on-primary">
        Verify email
      </span>
    </>
  );
}

const RESET_DOES = [
  [KeyRound, 'Sets a new password'],
  [LogOut, 'Signs out every session'],
  [Shield, 'Keeps your authenticator and API keys'],
  [List, 'Writes an audit entry'],
] as const;

function ResetCard(): JSX.Element {
  return (
    <>
      <span className="label-caps">What a reset does</span>
      <ul className="m-0 grid list-none gap-2 p-0 text-sm">
        {RESET_DOES.map(([Icon, text]) => (
          <li key={text} className="flex items-center gap-2">
            <span className="text-accent">
              <Icon {...ICON} />
            </span>
            {text}
          </li>
        ))}
      </ul>
    </>
  );
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/u);
  return ((words[0]?.charAt(0) ?? '') + (words[1]?.charAt(0) ?? '')).toUpperCase() || 'R';
}

function InviteCard(props: { invite: InviteArt }): JSX.Element {
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-11 shrink-0 place-items-center rounded-control bg-primary text-sm font-semibold text-on-primary">
        {initials(props.invite.org)}
      </span>
      <div className="grid min-w-0">
        <b className="truncate text-base">{props.invite.org}</b>
        <span className="text-xs text-fg-subtle">Organization on Relay</span>
      </div>
    </div>
  );
}

const CAPTION: Record<AccessArtKind, string> = {
  signup: 'Sign up',
  verify: 'Email verification',
  reset: 'Password reset',
  invite: 'Invitation',
};

type Chip = readonly [ReactNode, string];

function chipsFor(kind: AccessArtKind, invite: InviteArt | undefined): readonly Chip[] {
  switch (kind) {
    case 'signup':
      return [
        [<Check key="c" {...ICON} />, 'Approved by finance · 2 s'],
        [<Shield key="s" {...ICON} />, 'Idempotency key 9f2c:5'],
        [<Sparkles key="a" {...ICON} />, 'AI picked “refund”'],
      ];
    case 'verify':
      return [
        [<Clock key="c" {...ICON} />, 'Expires in 24 h'],
        [<Lock key="l" {...ICON} />, 'Works once'],
      ];
    case 'reset':
      return [
        [<Clock key="c" {...ICON} />, 'Link expires in 1 h'],
        [<Lock key="l" {...ICON} />, 'Rate limited · 5 per hour'],
      ];
    case 'invite':
      return (invite?.roles ?? [])
        .slice(0, 2)
        .map((role, index): Chip => [
          index === 0 ? <Users key="u" {...ICON} /> : <Pencil key="p" {...ICON} />,
          role,
        ]);
  }
}

/**
 * The access pages' art, as the preview's `authArt()` draws it: a soft accent glow, two ghost
 * cards stacked behind, the page's own card and a few chips around it. Every figure is the
 * product's own (24 h verify links, 1 h reset links, 5 reset mails an hour: D-2050).
 */
export function AccessCards(props: { kind: AccessArtKind; invite?: InviteArt }): JSX.Element {
  const chips = chipsFor(props.kind, props.invite);
  return (
    <>
      <div className="absolute inset-0 grid place-items-center overflow-hidden">
        <div className="auth-glow absolute top-[10%] left-[15%] aspect-square w-[70%]" />
        <div
          className={`${ART_CARD} absolute h-[200px] w-[min(460px,72%)] -translate-y-[86px] scale-[0.88] opacity-30 shadow-none max-lg:hidden`}
        />
        <div
          className={`${ART_CARD} absolute h-[200px] w-[min(460px,72%)] -translate-y-[60px] scale-[0.94] opacity-55 shadow-none max-lg:hidden`}
        />
        <div
          className={`${ART_CARD} relative grid w-[min(460px,86%)] gap-3.5 p-[22px] lg:w-[min(460px,72%)]`}
        >
          {props.kind === 'signup' && <SignupCard />}
          {props.kind === 'verify' && <VerifyCard />}
          {props.kind === 'reset' && <ResetCard />}
          {/* No invite read yet (missing or dead link): a generic org card, never an empty one. */}
          {props.kind === 'invite' && (
            <InviteCard invite={props.invite ?? { org: 'Your team', roles: [] }} />
          )}
        </div>
        {chips.map(([icon, text], index) => (
          <Chip key={text} spot={props.kind === 'reset' && index === 1 ? 2 : index} icon={icon}>
            {text}
          </Chip>
        ))}
      </div>
    </>
  );
}

/** The art's caption, bottom left, as the preview names each page. */
export function accessCaption(kind: AccessArtKind, invite?: InviteArt): string {
  return kind === 'invite' && invite !== undefined ? `Invitation to ${invite.org}` : CAPTION[kind];
}
