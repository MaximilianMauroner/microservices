# Tools

Tests in `test/app/repository-boundaries.test.ts`, `test/platform/security/policy.test.ts`,
and `test/platform/server-function-auth.test.ts` define the folder layout, the
route policy, and the authentication boundaries.

## Decisions that the code does not show

- Set `AUTH_ALLOWED_GOOGLE_EMAIL` only in the server environment.
- A lost `BODYSHOP_ENCRYPTION_KEY` or `FEEDBACK_ENCRYPTION_KEY` makes the encrypted
  records unreadable. Do not rotate either key without a re-encryption migration.
- Changing `BETTER_AUTH_SECRET` ends every session.
- Keep Document Share browser recent-document and display-setting keys stable
  so saved links and preferences survive an upgrade.
- LaTeX documents share and download `.tex` source. Compiler hosting is not decided.
- The manual verification gates (authenticated upload link, cross-origin denial,
  middleware comparison) block merge until Max accepts the evidence. See
  the [manual acceptance runbook](../../docs/tools-platform/manual-acceptance.md).

## Document Share verification limits

The source limits are 500,000 characters and 900,000 UTF-8 bytes of
`JSON.stringify(JSON.stringify(source))`. A long offline edit can accumulate
protocol steps beyond the source budget. Single-edit limit tests do not
prove offline multi-step batch behavior. This needs separate browser evidence.

## Setup

Register this callback URL on the Google OAuth web client:

```text
${PUBLIC_ORIGIN}/api/auth/callback/google
```
