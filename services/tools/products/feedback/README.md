# Forms

Tests in `test/products/feedback` check the form, response, sharing, encryption,
and schema-exchange behavior.

## Decisions

- Infrastructure keeps ordinary request logs, so public form copy must not
  promise complete anonymity.
- Losing or changing `FEEDBACK_ENCRYPTION_KEY` makes encrypted responses
  unreadable. Do not rotate it without a separate re-encryption migration.

## Encrypting existing responses

Configure the key, deploy, and wait for older instances to stop. Then run the
guarded backfill against the intended database:

```bash
FEEDBACK_ENCRYPT_EXISTING_CONFIRM=encrypt-existing-feedback pnpm --dir services/tools run feedback:encrypt-existing
```
