import type { JSX } from 'react';

export interface DiffRow {
  field: string;
  before: unknown;
  after: unknown;
  changed: boolean;
}

const MAX_DEPTH = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A key that could read as a path ("a.b", "", brackets) is quoted, so no two paths share a label.
const segment = (key: string, first: boolean): string =>
  /^[^.[\]]+$/.test(key) ? (first ? key : `.${key}`) : `[${JSON.stringify(key)}]`;

/** An object's leaves keyed by path, three levels deep; deeper values stay whole. */
export function flatten(value: unknown, prefix = '', depth = 0): Record<string, unknown> {
  // No prototype, so a `__proto__` key is stored like any other rather than hitting the setter.
  const out: Record<string, unknown> = { __proto__: null };
  if (!isRecord(value) || depth === MAX_DEPTH) {
    out[prefix === '' ? 'value' : prefix] = value;
    return out;
  }
  for (const [key, inner] of Object.entries(value)) {
    const path = prefix + segment(key, prefix === '');
    if (isRecord(inner) && Object.keys(inner).length > 0)
      Object.assign(out, flatten(inner, path, depth + 1));
    else out[path] = inner;
  }
  return out;
}

/** Two JSON values side by side, one row per field path, sorted, changed rows marked (REQ-245). */
export function jsonDiff(before: unknown, after: unknown): DiffRow[] {
  const a = flatten(before);
  const b = flatten(after);
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return fields.map((field) => ({
    field,
    before: a[field],
    after: b[field],
    changed: JSON.stringify(a[field]) !== JSON.stringify(b[field]),
  }));
}

const show = (value: unknown): string => (value === undefined ? '' : JSON.stringify(value));

/** The rows as a table; a changed row says so in text as well as colour. */
export function JsonDiff(props: {
  rows: readonly DiffRow[];
  caption: string;
  beforeLabel: string;
  afterLabel: string;
}): JSX.Element {
  // break-words undoes the app shell's wrap-anywhere, which lets the long values squeeze the
  // Field column until its names break mid-word. The values take wrap-anywhere back: it breaks a
  // word only when the word can't fit, where break-all cut prose mid-word ("tw o days").
  return (
    <table className="w-full text-sm break-words">
      <caption className="text-left font-medium">{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">{props.beforeLabel}</th>
          <th scope="col">{props.afterLabel}</th>
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.field} className={row.changed ? 'bg-warning-subtle' : ''}>
            <th scope="row" className="font-mono text-xs">
              {row.field}
              {row.changed && <span className="visually-hidden"> (changed)</span>}
            </th>
            <td className="font-mono text-xs wrap-anywhere">{show(row.before)}</td>
            <td className="font-mono text-xs wrap-anywhere">{show(row.after)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
