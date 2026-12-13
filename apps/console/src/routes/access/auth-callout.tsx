import type { JSX } from 'react';

/** A note above a signed-out form, in the preview's callout: a hairline box with a red rule. */
export function AuthCallout(props: { children: string }): JSX.Element {
  return (
    <p
      role="alert"
      className="m-0 rounded-control border border-border border-l-2 border-l-danger-solid bg-danger-subtle px-3.5 py-3 text-sm text-danger-text"
    >
      {props.children}
    </p>
  );
}
