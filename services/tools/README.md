# Tools

Tests in `test/app/repository-boundaries.test.ts`, `test/platform/security/policy.test.ts`,
and `test/platform/server-function-auth.test.ts` define the folder layout, the
route policy, and the authentication boundaries.

## Decisions that the code does not show

- Set `AUTH_ALLOWED_GOOGLE_EMAIL` only in the server environment.
- A lost `BODYSHOP_ENCRYPTION_KEY` or `FEEDBACK_ENCRYPTION_KEY` makes the encrypted
  records unreadable. Do not rotate either key without a re-encryption migration.
- Changing `BETTER_AUTH_SECRET` ends every session.
- LaTeX documents share and download `.tex` source. Compiler hosting is not decided.
- The manual verification gates (authenticated upload link, cross-origin denial,
  middleware comparison) block merge until Max accepts the evidence.

## Setup

Register this callback URL on the Google OAuth web client:

```text
${PUBLIC_ORIGIN}/api/auth/callback/google
```
