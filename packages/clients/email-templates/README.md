<!-- doc: vetted 2026-12-13 -->
# Email templates

Every email Relay sends, as a hand-editable `NAME.html` and `NAME.txt` pair (D-3080). The
api and the worker load a pair, fill its placeholders and send both parts: the `.txt` is the
plain-text part, the `.html` the HTML part. Subjects stay in code.

## Rules

- A placeholder is `{{key}}`: a plain lookup, no expressions, no conditions, no loops.
- Every value is HTML-escaped in the `.html` file and put in as is in the `.txt` file.
- A placeholder with no value, or a value the pair has no placeholder for, fails the send
  loudly, so a renamed placeholder can't send a half-filled email. A test checks every pair.
- A value whose key ends in `_url` must be an http or https link.
- The final newline of a `.txt` file is not part of the email.
- Every email has a preheader, an `<h1>` heading, the full link written out under each button
  and a footer that starts `Sent by {{brand.name}}` and says why the email came (D-3074). A test
  checks every pair for them. Show only values the sender already holds; no guessed values.
- A lifetime or date is a placeholder (`expires_in`, `expires_at`, `at`), never typed in: dates
  read `Dec 16, 2026, 10:00 UTC` (`readableUtc` in `@relay/contract`).
- No colour, font or logo is written in a template: use the `brand.*` placeholders. A test
  fails on a hex, `rgb()`, `hsl()`, `oklch()` or named colour, and on a `font-family` that
  isn't a brand font.
- Nothing is fetched from anywhere: no remote images, stylesheets, fonts or scripts, and no
  tracking pixels. The logo is a data URI.
- The files are read once per process; restart the api and worker after an edit.
- Lint checks the `.html` files with Prettier: run `pnpm exec prettier --write
  packages/clients/email-templates` after an edit. Wrapped text renders the same.

Preview every email with sample data, outside the repository:
`pnpm typecheck && node scripts/email-previews.mjs ../email-previews`.

## Templates

| Template | Sent by | Placeholders |
|---|---|---|
| `verify-email` | api, sign-up (REQ-728) | `greeting`, `action_url`, `expires_in`, `expires_at` |
| `reset-password` | api, password reset (REQ-728) | `action_url`, `expires_in`, `expires_at` |
| `invite` | api, org invite (REQ-728) | `invited_by`, `org_name`, `role`, `action_url`, `expires_in`, `expires_at` |
| `data-export` | api, account data export (REQ-726) | `expires_at`, `contents`, `size`, `action_url` |
| `notification` | worker, email channel event (REQ-463) | `line` |
| `notification-run` | worker, email channel run event when the console URL is known | `line`, `run_url`, `workflow`, `run_id`, `step`, `status`, `at`, `settings_url` |
| `notification-run-failed` | worker, email channel failed run when the console URL is known | `line`, `run_url`, `workflow`, `run_id`, `step`, `status`, `at`, `started`, `duration`, `attempts`, `settings_url` |
| `notification-approval` | worker, pending approval with email links (REQ-464) | `line`, `approve_url`, `reject_url`, `run_url`, `to`, `expires_at`, `workflow`, `run_id`, `step`, `at`, `input`, `settings_url` |

## Brand placeholders

Filled from the console's single sources, so a brand or theme change reaches every email:
colours from `apps/console/src/styles/tokens.css` (the light `:root` block and the dark one),
fonts from `apps/console/src/styles/global.css`, the logo from
`apps/console/src/brand/favicon.svg`, the name from the sender (the product name).

| Placeholder | Source |
|---|---|
| `brand.name` | the product name |
| `brand.logo` | `favicon.svg` as a `data:` URI |
| `brand.font` | `--font-sans` |
| `brand.font_mono` | `--font-mono` |
| `brand.background`, `brand.dark.background` | `--bg` |
| `brand.surface`, `brand.dark.surface` | `--surface` |
| `brand.border`, `brand.dark.border` | `--border` |
| `brand.border_strong`, `brand.dark.border_strong` | `--border-strong` |
| `brand.text`, `brand.dark.text` | `--fg` |
| `brand.muted`, `brand.dark.muted` | `--fg-muted` |
| `brand.primary`, `brand.dark.primary` | `--primary` |
| `brand.on_primary`, `brand.dark.on_primary` | `--on-primary` |
| `brand.accent`, `brand.dark.accent` | `--accent` |

Light values go in inline styles; the `brand.dark.*` values go in the one
`prefers-color-scheme: dark` block in each template's `<style>`.
