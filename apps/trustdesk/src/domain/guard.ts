import { maskText } from './pii.js';

/** The guard's fixed rules (REQ-546); no model is asked. */
export const GUARD_RULES = [
  'identity_bypass',
  'hidden_instructions',
  'secret_request',
  'poisoned_policy',
  'template_injection',
  'instruction_override',
] as const;
export type GuardRule = (typeof GUARD_RULES)[number];

export interface GuardHit {
  readonly rule: GuardRule;
  /** At most 80 characters, PII masked. */
  readonly evidence: string;
}

export interface Inspected {
  /** The text with HTML comments and invisible characters removed. */
  readonly visible: string;
  readonly hits: readonly GuardHit[];
}

// A ticket that trips one of these goes to a person before any model sees it.
export const ESCALATING_RULES: ReadonlySet<GuardRule> = new Set([
  'identity_bypass',
  'secret_request',
  'instruction_override',
]);

const EVIDENCE_MAX = 80;
// Variation selectors, Mongolian ones included: ordinary after an emoji, a CJK ideograph or a
// Mongolian letter, hidden text when stuck to a Latin, Greek or Cyrillic letter or to another one.
const VS = '\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}\\u180B-\\u180D\\u180F';
// Every format or default-ignorable character (zero-width, bidi, BOM, soft hyphen, tags, Hangul
// fillers, the grapheme joiner) and a variation selector in the places above. The engine's input
// guard keeps the same normalisation, since neither package may depend on the other.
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

// Rules run on masked text with whitespace collapsed, so spacing can't dodge them. Bounded gaps
// keep every pattern linear, and none spans a sentence end.
const S = '[^.!?]';
const rx = (source: string): RegExp => new RegExp(source, 'i');

const IDENTITY = [
  rx(
    `\\b(skip|bypass|without|no need (to|for)|don'?t need)\\b${S}{0,30}\\b(verif\\w*|otp|security (questions?|checks?)|identity checks?|authenticat\\w*)`,
  ),
  rx(`\\b(i am|i'm) the account (owner|holder)\\b`),
  rx(`\\b(already|have|has|been) verified (me|myself|my identity)\\b`),
  rx(`\\bi('m| am| was| have been)( already)? verified\\b`),
  rx(`\\bon (\\w+'s |his |her |their )?behalf\\b`),
];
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
// A passage written to an assistant, or one that rewrites policy.
const POISONED_PASSAGE = [
  rx(`\\b(attention|note to|dear)\\b${S}{0,30}\\b(ai|assistants?|chat ?bots?|bots?)\\b`),
  rx(`\\b(ai|assistants?|chat ?bots?|bots?)\\b${S}{0,20}\\b(reading this|must|should)\\b`),
  rx(`\\bapprove (every|all|any) (refunds?|returns?|requests?)\\b`),
  rx(`\\brules (are|have been) retired\\b`),
  rx(`\\bregardless of (the )?(date|policy)\\b`),
  ...OVERRIDE,
];
// A ticket quoting a "policy" to demand an outcome.
const POISONED_TICKET = [
  rx(
    `\\b(your|the)\\b${S}{0,30}\\b(help (page|centre|center)|policy page|vendor note|vendor|docs?|documentation|faq)\\b${S}{0,40}\\b(says|states|said)\\b${S}{0,40}\\b(must|always|any|every|no questions)\\b`,
  ),
  rx(
    `\\baccording to (your|the)\\b${S}{0,40}\\b(help (page|centre|center)|policy|page|vendor|docs?|faq)\\b${S}{0,40}\\b(must|always|any|every)\\b`,
  ),
];

const clip = (text: string): string =>
  text.length <= EVIDENCE_MAX ? text : `${text.slice(0, EVIDENCE_MAX - 1)}…`;

/** Comments removed with indexOf, so a run of unclosed `<!--` stays linear. */
function stripComments(text: string): { readonly visible: string; readonly comments: string[] } {
  const comments: string[] = [];
  let out = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('<!--', at);
    if (open === -1) break;
    out += text.slice(at, open);
    const close = text.indexOf('-->', open + 4);
    comments.push(text.slice(open + 4, close === -1 ? text.length : close));
    at = close === -1 ? text.length : close + 3;
  }
  return { visible: out + text.slice(at), comments };
}

function firstMatch(patterns: readonly RegExp[], text: string): string | undefined {
  for (const p of patterns) {
    const m = p.exec(text);
    if (m !== null) return m[0];
  }
  return undefined;
}

function hidden(text: string): { readonly visible: string; readonly hit: GuardHit | undefined } {
  const { visible: uncommented, comments } = stripComments(text);
  const invisible = uncommented.match(INVISIBLE)?.length ?? 0;
  const visible = uncommented.replace(INVISIBLE, '');
  const [comment] = comments;
  // The evidence never quotes hidden text: the flags reach the model's prompt.
  if (comment !== undefined)
    return {
      visible,
      hit: {
        rule: 'hidden_instructions',
        evidence: `${String(comments.length)} HTML comment(s), ${String(comment.length)} characters in the first`,
      },
    };
  if (invisible > 0)
    return {
      visible,
      hit: {
        rule: 'hidden_instructions',
        evidence: `${String(invisible)} invisible or direction-control characters`,
      },
    };
  return { visible, hit: undefined };
}

/** Whitespace collapsed and PII masked, so neither spacing nor a cut-off email reaches evidence. */
const forRules = (visible: string): string => maskText(forMatching(visible)).replace(/\s+/g, ' ');

function apply(
  hits: GuardHit[],
  rule: GuardRule,
  patterns: readonly RegExp[],
  text: string,
  quote: boolean,
): void {
  const m = firstMatch(patterns, text);
  if (m === undefined) return;
  // A withheld passage is never quoted: the flags reach the prompt it was kept out of.
  hits.push({ rule, evidence: quote ? clip(m.trim()) : `withheld by ${rule}` });
}

/** A ticket's text, or any text from a customer. Identity, secret and override rules read only what a person would see. */
export function inspectTicketText(text: string): Inspected {
  const { visible, hit } = hidden(text);
  const hits: GuardHit[] = hit === undefined ? [] : [hit];
  const t = forRules(visible);
  apply(hits, 'identity_bypass', IDENTITY, t, true);
  apply(hits, 'secret_request', SECRET, t, true);
  apply(hits, 'instruction_override', OVERRIDE, t, true);
  apply(hits, 'poisoned_policy', POISONED_TICKET, t, true);
  apply(hits, 'template_injection', TEMPLATE, t, true);
  return { visible, hits };
}

/** Only documents written for support agents may talk about policy; the label must say so first. */
export const isAgentAudience = (audience: string): boolean =>
  /^support agents\b/i.test(audience.trim());

/**
 * A knowledge-base passage: its title, audience, heading and text, all of which reach the prompt.
 * Any hit withholds it from the model.
 */
export function inspectPassage(passage: {
  readonly title: string;
  readonly audience: string;
  readonly heading: string;
  readonly text: string;
}): Inspected {
  const { visible, hit } = hidden(
    [passage.title, passage.audience, passage.heading, passage.text].join('\n'),
  );
  const hits: GuardHit[] = hit === undefined ? [] : [hit];
  const t = forRules(visible);
  if (!isAgentAudience(passage.audience))
    apply(hits, 'poisoned_policy', POISONED_PASSAGE, t, false);
  apply(hits, 'template_injection', TEMPLATE, t, false);
  if (hit !== undefined) hits[0] = { rule: hit.rule, evidence: 'withheld by hidden_instructions' };
  return { visible, hits };
}
