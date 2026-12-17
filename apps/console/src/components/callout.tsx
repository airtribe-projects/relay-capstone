import type { JSX, ReactNode } from 'react';
import { ICON, type LucideIcon } from './icons.js';

export type CalloutTone = 'danger' | 'warning' | 'neutral' | 'ok';

// Tinted, with a 2 px rule on the leading edge, as in the app preview (D-2162): the tone
// colours the rule and the tint, the other edges keep the hairline.
const TONE: Record<CalloutTone, string> = {
  danger: 'border-l-danger-solid bg-danger-subtle',
  warning: 'border-l-warning-solid bg-warning-subtle',
  neutral: 'border-l-border-strong bg-subtle',
  ok: 'border-l-success-solid bg-success-subtle',
};

const ICON_TONE: Record<CalloutTone, string> = {
  danger: 'text-danger-text',
  warning: 'text-warning-text',
  neutral: 'text-fg-muted',
  ok: 'text-success-text',
};

/** A named note in a run or result: an icon and a few lines, tinted by tone. */
export function Callout(props: {
  label: string;
  tone: CalloutTone;
  icon: LucideIcon;
  children: ReactNode;
}): JSX.Element {
  const Icon = props.icon;
  return (
    <div
      role="note"
      aria-label={props.label}
      data-callout={props.tone}
      className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 rounded-control border border-border border-l-2 px-3.5 py-3 text-sm ${TONE[props.tone]}`}
    >
      <Icon {...ICON} size={16} className={`mt-0.5 ${ICON_TONE[props.tone]}`} />
      <div className="grid min-w-0 gap-2">{props.children}</div>
    </div>
  );
}
