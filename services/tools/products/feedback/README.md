# Forms

Tests in `test/products/feedback` check the form, response, sharing, encryption,
and schema-exchange behavior.

## Decisions

- Infrastructure keeps ordinary request logs, so public form copy must not
  promise complete anonymity.
- New forms start as empty drafts after the owner selects a language.
- Respondent share links remain readable until expiry or deletion of the
  response or form. The owner has no separate revoke control.
- The creator of a form can share it by email with people who can already open
  Forms. Sharing never grants product access. People it is shared with can
  edit, publish, and export the form and manage its responses. Only the creator
  can delete the form or change who it is shared with. Others can leave it.
- A save is refused when someone else saved the form after the editor opened
  it, so co-owners do not silently overwrite each other.
- Duplicating a form makes an unshared draft owned by the person who copied it.
- Losing or changing `FEEDBACK_ENCRYPTION_KEY` makes encrypted responses
  unreadable. Do not rotate it without a separate re-encryption migration.

## Encrypting existing responses

Generate a random 32-byte base64url key using
`node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.
Store it outside the database and back it up securely.

Configure the key, deploy, and wait for older instances to stop. Then run the
guarded backfill against the intended database:

```bash
FEEDBACK_ENCRYPT_EXISTING_CONFIRM=encrypt-existing-feedback pnpm --dir services/tools run feedback:encrypt-existing
```
