import { AlertDialog } from '@base-ui/react/alert-dialog';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type JSX,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { buttonClass } from './button.js';
import { DIALOG_BACKDROP, dialogPopup } from './dialog-frame.js';

/**
 * A modal form that starts something (REQ-251): a title, what will happen, the fields, and a
 * submit button. Nothing is sent until it's pressed. Cancel or Escape returns focus to the button
 * that opened it; after a submit (`returnFocus` false) the page places focus itself once the
 * request answers, so the closing dialog can't take it back.
 */
export function FormDialog(props: {
  open: boolean;
  title: string;
  description: ReactNode;
  submit: string;
  submitDisabled?: boolean;
  /** Said beside a disabled submit: what turns it on. */
  submitHint?: string | undefined;
  onCancel: () => void;
  onSubmit: () => void;
  returnFocus: boolean;
  /** A request is on its way: Cancel and Escape wait, so its answer has somewhere to show. */
  busy?: boolean;
  children: ReactNode;
}): JSX.Element {
  const { open, onCancel, onSubmit } = props;
  const busy = props.busy === true;
  const hintId = useId();
  const hint = props.submitDisabled === true ? props.submitHint : undefined;
  const submit = (e: SyntheticEvent<HTMLFormElement>): void => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={DIALOG_BACKDROP} />
        <AlertDialog.Popup finalFocus={props.returnFocus} className={dialogPopup({ width: 'md' })}>
          {open && (
            <form onSubmit={submit} className="grid gap-3" noValidate>
              <AlertDialog.Title className="m-0 text-base">{props.title}</AlertDialog.Title>
              <AlertDialog.Description className="m-0 text-sm text-fg-muted">
                {props.description}
              </AlertDialog.Description>
              {props.children}
              {hint !== undefined && (
                <p id={hintId} className="m-0 text-right text-sm text-fg-muted">
                  {hint}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <AlertDialog.Close disabled={busy} className={buttonClass('secondary')}>
                  Cancel
                </AlertDialog.Close>
                <button
                  type="submit"
                  disabled={props.submitDisabled}
                  aria-describedby={hint === undefined ? undefined : hintId}
                  className={buttonClass('primary')}
                >
                  {props.submit}
                </button>
              </div>
            </form>
          )}
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/**
 * A settings form in a dialog, opened from a button in its panel's header (D-3300): the app
 * preview's "+ Create key" pattern. Unlike `FormDialog`, the form inside keeps its own fields,
 * checks and status line, so a refusal is read where focus is; the form names itself by
 * `titleId` and ends with `DialogCancel` beside its submit. Escape or Cancel closes it, except
 * while the form says a request is in flight (`useDialogBusy`): closing then would drop the
 * answer, and with it a refusal, a success line or a key shown only once.
 */
export function PanelFormDialog(props: {
  open: boolean;
  titleId: string;
  title: string;
  description?: ReactNode;
  /** False when what the form made takes focus itself as the dialog closes. */
  returnFocus?: boolean;
  onClose: () => void;
  children: ReactNode;
}): JSX.Element {
  const { onClose } = props;
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog.Root
      open={props.open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={DIALOG_BACKDROP} />
        <AlertDialog.Popup
          finalFocus={props.returnFocus ?? true}
          className={dialogPopup({ width: 'md' })}
        >
          <AlertDialog.Title id={props.titleId} className="m-0 text-base">
            {props.title}
          </AlertDialog.Title>
          {props.description !== undefined && (
            <AlertDialog.Description className="m-0 text-sm text-fg-muted">
              {props.description}
            </AlertDialog.Description>
          )}
          {/* Settings fields cap their width on a page; in the dialog they fill it. */}
          <div className="grid min-w-0 [&_label]:max-w-none">
            {/* Unmounted as it closes, so a second Enter during the exit can't send again. */}
            {props.open && (
              <BusyContext.Provider value={setBusy}>{props.children}</BusyContext.Provider>
            )}
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

const BusyContext = createContext<(busy: boolean) => void>(() => undefined);

/** Tells the `PanelFormDialog` around a form that a request is in flight, so it stays open. */
export function useDialogBusy(busy: boolean): void {
  const setBusy = useContext(BusyContext);
  useEffect(() => {
    setBusy(busy);
    return () => {
      setBusy(false);
    };
  }, [setBusy, busy]);
}

/** `useDialogBusy` for a form written inline in its `PanelFormDialog`: renders nothing. */
export function DialogBusy({ busy }: { busy: boolean }): null {
  useDialogBusy(busy);
  return null;
}

/** The Cancel beside a `PanelFormDialog` form's submit; off while its request is in flight. */
export function DialogCancel(props: { disabled?: boolean; label?: string }): JSX.Element {
  return (
    <AlertDialog.Close disabled={props.disabled ?? false} className={buttonClass('secondary')}>
      {props.label ?? 'Cancel'}
    </AlertDialog.Close>
  );
}

/** The row at the foot of a dialog's form: Cancel, then the submit. */
export const DIALOG_ACTIONS = 'flex justify-end gap-2';

/** A JSON object input with its parse error tied to it, for trigger and re-run input. */
export function JsonField(props: {
  id: string;
  label: string;
  value: string;
  error: string | null;
  onChange: (text: string) => void;
}): JSX.Element {
  const errorId = `${props.id}-error`;
  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={props.id}>{props.label}</label>
      <textarea
        id={props.id}
        value={props.value}
        rows={8}
        spellCheck={false}
        className="font-mono text-xs"
        aria-invalid={props.error !== null}
        aria-describedby={props.error === null ? undefined : errorId}
        onChange={(e) => {
          props.onChange(e.currentTarget.value);
        }}
      />
      {props.error !== null && (
        <p id={errorId} className="m-0 text-danger-text">
          {props.error}
        </p>
      )}
    </div>
  );
}
