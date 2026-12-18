import { useId, useRef, type JSX, type KeyboardEvent, type Ref } from 'react';
import { FIELD_DIGIT } from './field.js';

export const CODE_LENGTH = 6;

/** Six positions, a space where no digit is typed yet. */
function slots(value: string): string[] {
  return Array.from({ length: CODE_LENGTH }, (_, i) => {
    const ch = value.charAt(i);
    return /\d/.test(ch) ? ch : ' ';
  });
}

/** The digits typed so far, or null until all six are there. */
export function completeCode(value: string): string | null {
  return /^\d{6}$/.test(value) ? value : null;
}

/**
 * The one-time code as six single-digit boxes, as the sign-in code screen draws it. One group
 * label names the whole code; each box says which digit it holds. A paste or an autofill of all
 * six digits fills every box from the one it lands in, so a password manager still works.
 * Shared by sign-in and two-step set-up.
 */
export function CodeBoxes(props: {
  label: string;
  /** Positional digits, a space for an empty box; '' clears them all. */
  value: string;
  onChange: (value: string) => void;
  /** The error line under the boxes, shown in red and read with the group. */
  error?: string | null;
  disabled?: boolean;
  firstRef?: Ref<HTMLInputElement>;
}): JSX.Element {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const errorId = useId();
  const digits = slots(props.value);
  const error = props.error ?? null;

  const focusBox = (index: number): void => {
    boxes.current[Math.max(0, Math.min(CODE_LENGTH - 1, index))]?.focus();
  };

  const put = (index: number, typed: string, pasted = false): void => {
    const next = [...digits];
    let incoming = typed.replace(/\D/g, '');
    const old = digits[index] ?? ' ';
    // A box whose digit wasn't selected gets the new text beside the old digit, on either side
    // of it: keep the new digit, or the last six of a longer code.
    if (!pasted && incoming.length === 2 && old !== ' ' && incoming.includes(old)) {
      incoming = incoming.charAt(0) === old ? incoming.charAt(1) : incoming.charAt(0);
    } else if (incoming.length > CODE_LENGTH) {
      incoming = incoming.slice(-CODE_LENGTH);
    }
    if (incoming === '') {
      // Pasting text with no digits leaves the box as it was.
      if (pasted) return;
      next[index] = ' ';
      props.onChange(next.join('').trimEnd());
      return;
    }
    // A full code pasted into any box starts from the first.
    const start = incoming.length >= CODE_LENGTH ? 0 : index;
    const chars = incoming.slice(0, CODE_LENGTH - start).split('');
    chars.forEach((ch, offset) => {
      next[start + offset] = ch;
    });
    props.onChange(next.join('').trimEnd());
    focusBox(start + chars.length);
  };

  const keyDown = (index: number, event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Backspace' && digits[index] === ' ' && index > 0) {
      event.preventDefault();
      const next = [...digits];
      next[index - 1] = ' ';
      props.onChange(next.join('').trimEnd());
      focusBox(index - 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focusBox(index - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      focusBox(index + 1);
    }
  };

  return (
    <div className="grid gap-1.5">
      <div
        role="group"
        aria-label={props.label}
        aria-describedby={error === null ? undefined : errorId}
        className="grid grid-cols-6 gap-1.5"
      >
        {digits.map((digit, index) => (
          <input
            // Six fixed positions that never reorder.
            key={index}
            ref={(el) => {
              boxes.current[index] = el;
              if (index !== 0 || props.firstRef === undefined) return;
              if (typeof props.firstRef === 'function') props.firstRef(el);
              else if (props.firstRef !== null) props.firstRef.current = el;
            }}
            aria-label={`Digit ${String(index + 1)} of ${String(CODE_LENGTH)}`}
            aria-invalid={error === null ? undefined : true}
            className={FIELD_DIGIT}
            type="text"
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            disabled={props.disabled}
            value={digit === ' ' ? '' : digit}
            onFocus={(event) => {
              event.target.select();
            }}
            onChange={(event) => {
              put(index, event.target.value);
            }}
            // A paste is read alone: merged with the box's old digit, a caret before that digit
            // would push it onto the end of the code.
            onPaste={(event) => {
              event.preventDefault();
              put(index, event.clipboardData.getData('text'), true);
            }}
            onKeyDown={(event) => {
              keyDown(index, event);
            }}
          />
        ))}
      </div>
      {error !== null && (
        <p id={errorId} role="alert" className="m-0 text-xs text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}
