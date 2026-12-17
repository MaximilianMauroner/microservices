# Tools

Tests in `test/platform/security/policy.test.ts` and
`test/platform/server-function-auth.test.ts` enforce route and authentication
boundaries. `test/app/repository-boundaries.test.ts` checks respondent privacy.

## Decisions that the code does not show

- Set `AUTH_ALLOWED_GOOGLE_EMAIL` only in the server environment.
- A lost `BODYSHOP_ENCRYPTION_KEY` or `FEEDBACK_ENCRYPTION_KEY` makes the encrypted
  records unreadable. Do not rotate either key without a re-encryption migration.
- Changing `BETTER_AUTH_SECRET` ends every session.
- Keep Document Share browser recent-document and display-setting keys stable
  so saved links and preferences survive an upgrade.
- LaTeX documents share and download `.tex` source. Compiler hosting is not decided.
- Watch Together calls connect browsers directly and fall back to a TURN relay only
  when their networks allow nothing else. Without relay settings, calls use public
  STUN only. For a self-hosted coturn with `use-auth-secret`, set `WATCH_TURN_URLS`
  (comma-separated `turn:`/`turns:` URLs) and `WATCH_TURN_SECRET` (its
  `static-auth-secret`). For Cloudflare Realtime TURN, set `CLOUDFLARE_TURN_KEY_ID`
  and `CLOUDFLARE_TURN_API_TOKEN`. Both may be set; rooms get logins for every relay.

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
