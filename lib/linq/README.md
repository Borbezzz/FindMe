# Linq intake — first B increment

Implements the callback verification and durable deduplication part of [issue 1](https://github.com/Borbezzz/FindMe/issues/1), following the ownership and interface agreement in [PRD.md](../../PRD.md). This is an inbox, not the guest messaging release. `api/linq.js` returns `503` by default. It sends no replies and runs no matching jobs.

## Behaviour

- Accept only JSON POSTs, with a 256 KiB limit enforced on the stream. Vercel body parsing is disabled so signatures cover the original bytes.
- Verify Linq Standard Webhooks HMAC-SHA256 signatures and a five-minute timestamp window before JSON parsing. Require the signed header ID to match `event_id`. Do not fall back to deprecated headers.
- Pin the subscription to webhook version `2026-02-03`. Queue only private, inbound `message.received` events. Acknowledge group chats, outbound events and other event types without storing or acting on them.
- Project only the message IDs, chat ID, sender hash, text and attachment metadata needed by a future consumer. Drop other provider fields. No attachment URL is fetched; the URL is untrusted even when its webhook is signed.
- Encrypt the projected content with AES-256-GCM. The phone/email sender handle is replaced by a keyed hash before encryption. Unencrypted metadata contains a random job reference, a hash of the random delivery ID, timestamps and cipher parameters. No payloads or provider exception details are logged or returned.
- Atomically create one private Blob at `linq/inbox/<sha256(event_id)>.json`, with overwrites disabled. Only acknowledge after persistence. After a failed write, acknowledge a duplicate only if an uncached read confirms the original authenticated record. This covers concurrent callbacks, a restarted function, and a lost write response. Storage failures otherwise return `503` for provider retry.
- Expire records 24 hours after the provider event's creation. `openMessage` enforces expiry and authenticates the metadata. Old events cannot enqueue again after cleanup. Blob `ttlDays: 1` requests eventual deletion; it does **not** guarantee physical deletion at 24 hours.

The inbox provides one durable job per delivery within its retention window. It does not promise exactly-once execution or outgoing delivery. A future consumer must keep a durable claim/outbox, use stable delivery IDs, and handle crashes without repeating side effects. Keep deduplication tombstones when removing consumed content until the event can no longer be accepted.

## Configuration and handoff to A

Keep intake disabled for the public pilot until the consumer, consent, access, STOP/DELETE and deletion checks below are implemented. For an isolated synthetic-message smoke test, A can configure these **server-only** variables in a preview environment:

| Variable | Value |
| --- | --- |
| `LINQ_INGRESS_ENABLED` | Explicitly `true`; otherwise the endpoint returns `503` |
| `LINQ_WEBHOOK_SECRET` | The subscription's `whsec_` signing secret, containing a base64-encoded 32-byte key |
| `LINQ_INBOX_KEY` | A separate random 32-byte key, base64-encoded; never reuse the signing secret |
| `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` | Credentials/configuration for the existing private Blob store; store-ID authentication also needs Vercel OIDC |

Configure a Linq subscription for `message.received` at `https://<preview-host>/api/linq?version=2026-02-03`. This PR does not create the subscription, provision a number, change Vercel configuration, or deploy. Keep the inbox key stable while pending records or sender grants exist; rotation requires draining/erasing records and a coordinated sender-hash migration. Losing it makes the pending content unreadable.

`200 queued` means a durable inbox record exists, not that the guest received a reply. `200 duplicate` confirms that same record. `200 ignored` means no processing is scheduled. `400`, `401`, `413` and `415` are permanent request failures; `503` requests a retry. Turning intake off does not pause Linq's retry deadline, so do not subscribe real guests to a disabled endpoint.

## Remaining work before guest use

- Confirm Linq account/number access, signing credentials, a private preview store and the actual UK device path. Confirm Luxor access and credit/billing terms separately. No live sponsor access or execution has been verified by this PR.
- Connect A's proposed `redeemGuest`, `listApproved`, `readAsset`, `queueReview`, `issueGallery` and `erase` interfaces; they are not exported by the current `lib/events.js`. No shared contract changes are included here.
- Add a durable consumer with event-scoped chat state, explicit consent, selfie/fallback handling and host review. Verify attachment origin and redirects, type, byte size and decoded-image limits before downloading anything. Require consent and entitlement before processing.
- Implement opt-in alerts, private replies, STOP priority/cancellation and DELETE cancellation, link revocation and verified physical deletion. Consumed inbox content and failed deletion retries need explicit lifecycle handling; TTL alone is insufficient.
- Run the Luxor matcher with consenting test images. Keep only redacted execution evidence. Test the real incoming-message/selfie/reply/late-upload round trip and provider failures.

## Verification

Run `npm ci`, `npm test` and `npm run build`. The Linq tests use generated signing keys, synthetic messages and a storage adapter that enforces atomic create. They exercise the actual handler, crypto and inbox code without contacting Linq or Vercel. They do not substitute for preview deployment, provider delivery logs or a live Blob concurrency check. A real smoke test should confirm one inbox record for a repeated provider delivery, then remove its synthetic records and disable the test subscription.

Protocol sources checked during implementation:

- [Linq webhook signatures, versions and delivery guarantees](https://docs.linqapp.com/channel/imessage/guides/webhooks/)
- [Linq message event schemas](https://docs.linqapp.com/channel/imessage/guides/webhooks/events/)
- [Vercel raw webhook bodies](https://vercel.com/docs/headers/request-headers)
- [Vercel Blob SDK](https://github.com/vercel/storage/tree/main/packages/blob) — the pinned `@vercel/blob` 2.9.0 source was also checked locally for `put`, `get`, overwrite and error behaviour.
