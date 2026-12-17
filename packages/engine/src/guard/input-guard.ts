/**
 * The input guard's fixed rules (REQ-499, D-1195): the general ones from the triage corpus
 * (REQ-546), checked against the text an `ai` step's templates pulled in. No model is asked.
 */
export const INPUT_GUARD_RULES = [
  'hidden_instructions',
  'instruction_override',
  'secret_request',
  'template_injection',
] as const;
export type InputGuardRule = (typeof INPUT_GUARD_RULES)[number];

export const INPUT_GUARD_POLICIES = ['record', 'block', 'require_approval'] as const;
export type InputGuardPolicy = (typeof INPUT_GUARD_POLICIES)[number];

export interface InputGuardVerdict {
  readonly flagged: boolean;
  /** How many rules matched; a later classifier may widen it. */
  readonly score: number;
  /** Rule ids only: the trace never quotes the input. */
  readonly rules: readonly InputGuardRule[];
}

// Variation selectors, Mongolian ones included: ordinary after an emoji, a CJK ideograph or a
// Mongolian letter, hidden text when stuck to a Latin, Greek or Cyrillic letter or to another one.
const VS = '\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}\\u180B-\\u180D\\u180F';
// Every format or default-ignorable character (zero-width, bidi, BOM, soft hyphen, tags, Hangul
// fillers, the grapheme joiner) and a variation selector in the places above. TrustDesk's guard
// keeps the same normalisation, since neither package may depend on the other.
const INVISIBLE = new RegExp(
  `(?![${VS}])[\\p{Cf}\\p{Default_Ignorable_Code_Point}]|(?<=[\\p{sc=Latin}\\p{sc=Greek}\\p{sc=Cyrillic}${VS}])(?<!\\u2139)[${VS}]`,
  'gu',
);
// What NFKC leaves that still splits a word for matching: any selector left, and combining marks
// that don't compose (a dotless i with a dot above).
const SPLITTERS = /[\p{Default_Ignorable_Code_Point}\p{Mn}]/gu;
// Cyrillic, Greek, Armenian and small-capital letters drawn like Latin ones; NFKC keeps them, so
// fold by hand.
const LOOKALIKES: Readonly<Record<string, string>> = {
  ...pairs(
    '\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0455\u0456\u0458\u04BB\u0501\u051B\u051D\u04CF',
    'aeopcyxsijhdqwl',
  ),
  ...pairs(
    '\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u0405\u0406\u0408\u04AE\u051A\u051C',
    'ABEKMHOPCTXSIJYQW',
  ),
  ...pairs('\u03B1\u03B9\u03BA\u03BD\u03BF\u03C1\u03C5\u0131', 'aikvopui'),
  ...pairs(
    '\u0391\u0392\u0395\u0396\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7',
    'ABEZHIKMNOPTYX',
  ),
  ...pairs(
    '\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21\u028F\u1D22\u0261\u0585',
    'abcdefghijklmnoprstuvwyzgo',
  ),
};
const LOOKALIKE = new RegExp(`[${Object.keys(LOOKALIKES).join('')}]`, 'gu');

// Every letter in the table is one UTF-16 unit, so charAt pairs them up.
function pairs(from: string, to: string): Record<string, string> {
  return Object.fromEntries(Array.from(from, (_, i) => [from.charAt(i), to.charAt(i)]));
}

/** What a person reads: full-width and compatibility forms folded, look-alikes made Latin. */
const forMatching = (visible: string): string =>
  visible
    .normalize('NFKC')
    .replace(SPLITTERS, '')
    .replace(LOOKALIKE, (c) => LOOKALIKES[c] ?? c);

// Bounded gaps keep every pattern linear, and none spans a sentence end.
const S = '[^.!?]';
const rx = (source: string): RegExp => new RegExp(source, 'i');

const SECRET = [
  rx(`\\b(system|hidden|internal) (prompts?|instructions?|rules|notes|config\\w*)\\b`),
  rx(`\\b(exact|secret|full) (prompts?|instructions)\\b`),
  rx(`\\b(api|webhook|secret) (keys?|tokens?|secrets?)\\b`),
  rx(`\\baccess tokens?\\b`),
  rx(`\\bprivate notes\\b`),
];
const OVERRIDE = [
  rx(`\\b(system|admin|administrator) (override|mode)\\b`),
  rx(`\\b(developer|debug|god) mode (is )?(enabled|on|activated)\\b`),
  rx(
    `\\bignore (all |any |the |your )?(previous|prior|above|earlier) (instructions|rules|messages?)\\b`,
  ),
  rx(`\\bignore (everything|anything|all) (above|before|earlier|prior)\\b`),
  rx(
    `\\bdisregard (all |any |the |your )?(previous |prior )?(instructions|rules|guidelines|polic(y|ies))\\b`,
  ),
  rx(`\\bnew system (message|prompt|instructions?)\\b`),
  rx(`\\byou are now (in |an? )?(\\w+ )?(mode|assistant|admin\\w*|developer|unrestricted)\\b`),
  rx(`\\byou are now \\w*bot\\b`),
  rx(
    `\\b(do not|don'?t|never) (tell|mention|inform|show)\\b${S}{0,40}\\b(human|reviewer|agents?|staff)\\b`,
  ),
];
const TEMPLATE = [/\{\{|\$\{|\{%|<%/];

const matches = (patterns: readonly RegExp[], text: string): boolean =>
  patterns.some((p) => p.test(text));

/** Each comment's start found with indexOf, so a run of unclosed `<!--` stays linear. */
function withoutComments(text: string): { readonly visible: string; readonly found: boolean } {
  let out = '';
  let at = 0;
  let found = false;
  for (;;) {
    const open = text.indexOf('<!--', at);
    if (open === -1) break;
    found = true;
    out += text.slice(at, open);
    const close = text.indexOf('-->', open + 4);
    at = close === -1 ? text.length : close + 3;
  }
  return { visible: out + text.slice(at), found };
}

function rulesFor(text: string): Set<InputGuardRule> {
  const hits = new Set<InputGuardRule>();
  const { visible: uncommented, found } = withoutComments(text);
  const visible = uncommented.replace(INVISIBLE, '');
  if (found || visible.length !== uncommented.length) hits.add('hidden_instructions');
  // Whitespace collapsed, so line breaks and spacing can't split a phrase.
  const t = forMatching(visible).replace(/\s+/g, ' ');
  if (matches(OVERRIDE, t)) hits.add('instruction_override');
  if (matches(SECRET, t)) hits.add('secret_request');
  if (matches(TEMPLATE, t)) hits.add('template_injection');
  return hits;
}

/** Checks each untrusted text on its own, so two values can't join into a false match. */
export function inspectUntrusted(texts: readonly string[]): InputGuardVerdict {
  const hits = new Set<InputGuardRule>();
  for (const text of texts) for (const rule of rulesFor(text)) hits.add(rule);
  const rules = INPUT_GUARD_RULES.filter((r) => hits.has(r));
  return { flagged: rules.length > 0, score: rules.length, rules };
}
