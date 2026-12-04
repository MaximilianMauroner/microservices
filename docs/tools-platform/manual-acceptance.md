# Manual browser acceptance

The three manual gates in the verification receipt require Max's acceptance
before merge. Record passed, failed, blocked, and unrun separately. Record the
reviewed revision, owned fixture, browser origin, actual actions, HTTP results,
and relevant state before and after each gate. Keep capability URLs, OAuth
credentials, browser sessions, and private captures out of shared evidence.

## Prepare an owned browser fixture

Use a clean worktree with an unused loopback origin, disposable PostgreSQL,
and private object storage. The local stack command assigns its own ports
and supplies these dependencies for public journeys. Its placeholder Google
credentials cannot prove login.

For the private gates, prepare a separate owned build and stack with a real
authorized local Google OAuth client and test account. Use a unique Compose
project with unused loopback ports. Supply the local OAuth values in the
private host environment, with `PUBLIC_ORIGIN` set to the registered callback
origin. The local stack command does not import OAuth settings from the shell.
Use the same browser-reachable loopback storage endpoint for signing and
reading. Keep the encryption key in that private environment until records
are removed. Never save unredacted configuration in evidence. The admin must match both
the allowed Google subject and email. Require both `/live` and `/health`
to succeed. Require the signed-storage HTTP check and confirm the browser
can reach the signed URL without rewriting its hostname. If the OAuth or
storage prerequisite is unavailable, record the affected gate as blocked.
Do not use production credentials or data.

## Authenticated upload link

1. Open Publisher in a clean browser context. Confirm the private page
   redirects to sign-in. Complete the real local OAuth flow.
2. In **Receive files**, create an owned guest upload link. Record the
   `POST /api/upload-links` response. Require 201 JSON with a usable guest URL.
3. Open the link in an independent anonymous browser context. Upload a
   synthetic file. Record the signed browser PUT result and readable
   `ETag`. Confirm the file appears in Library and its bytes can be read.
4. Revoke the guest link and confirm a later upload is denied. Remove the
   owned file and sign out. Confirm private page access is removed.

## Authenticated cross-origin denial

Use the same reviewed revision with a real local session. With a separately
owned local browser origin, verify that the protected upload-link operation
denies cross-origin requests even with an authenticated session. Compare
the owned link inventory before and after. Record the denial and unchanged
canonical state with the revision and fixture.

## Historical upload-link comparison

Repeat authenticated upload-link creation in separately owned built stacks
for the parent of `98f7ca5`, `98f7ca5`, and the reviewed revision. Record
the actual before and after HTTP responses and the browser evidence for
each revision and fixture. An HTTP response from an anonymous request or
a mocked login cannot establish the historical browser behavior.

## Cleanup

Revoke owned test capabilities and remove owned test files through product
controls. Sign out each test account and stop only the instances and
dependency projects created for these gates. Confirm their listeners close.
Keep volumes and the encryption keys for recovery until Max authorizes
deletion. Retain redacted evidence for review.
