# Linq private messaging

Messaging implementation for [issue 1](https://github.com/Borbezzz/FindMe/issues/1#issuecomment-7651700811). Continues `174f8ee`, uses A's `guestBridge` and shared descriptor scorer, and requires an explicit mode and a trusted origin. Local tests do not establish Linq delivery, UK texting or real Luxor execution.

## Guest flow

Send `JOIN <guest URL>` or `JOIN <event.secret>` using the host-issued invite. The verified sender and private chat are bound to one active event. The reply contains a retry-stable, one-request browser link lasting at most ten minutes. The browser handles adult opt-in, local capture, encrypted measurements and manual review. Messaging neither collects selfies nor establishes identity.

A guest request requires a selfie search and consent through the private browser link. The host independently verifies the guest and approves a release. B retrieves that release from A, checks the event/grant/approval binding, and sends only the approved private URL. Caller-provided URLs and approval booleans are never used.

`ALERTS ON` opts into later approved releases for this event; alerts default off. `ALERTS OFF` disables late alerts. `STOP` (also UNSUBSCRIBE, CANCEL, END or QUIT) stops replies/alerts, closes linked access and removes the search through A's cancellation fence. A new JOIN is required afterward. `DELETE` additionally removes the request/grant and scrubs B's inbox/outbox. STOP/DELETE take precedence over attachments and other text parts. No reply is attempted after STOP; the provider may independently acknowledge it.

Attachments receive instructions for the private selfie link. Their URLs, IDs, filenames and sizes are discarded at parsing; no media is fetched. Group and outbound messages are ignored. Before every send B rereads Linq's chat, requires the same single external recipient, and rechecks cancellation and host approval. A send already accepted by Linq cannot be recalled by a later STOP. DELETE cannot remove saved device copies or provider-side messages.

## Durability and privacy

- Verify Standard Webhooks HMAC over original bytes, version `2026-02-03`, signed delivery ID and a five-minute timestamp window. Limit bodies to 256 KiB. Return coarse errors only.
- Atomically create an encrypted private inbox record per delivery. Deduplicate consumer work by chat/message ID. After consumption replace content with an authenticated tombstone until the original 24-hour acceptance window ends.
- AES-256-GCM encrypt sessions, claims, immutable reply plans and dispatch receipts; authenticate path and expiry. Paths contain keyed hashes. No plaintext contact handles are persisted. Conditional writes and expiring claims prevent stale owners overwriting current work.
- Use `message.idempotency_key`, not an HTTP header. A lost response retries the original payload/key. Expired camera replies are cancelled rather than replaced under the same key. A's methods remain idempotent with B's operation IDs.
- STOP and DELETE compare the signed command time with the current JOIN. DELETE can upgrade STOP for that session. The encrypted session records pending erasure before external work. Access stays blocked until the bridge confirms erasure and inbox and outbox cleanup finishes. The triggering delivery remains retryable through operation cleanup. A private drain can resume the same deletion after a restart.
- Inbox cleanup uses the original deletion or revocation time, so a newer queued JOIN survives a retry. Alert preferences are ordered by command time within each grant. OFF wins a tie. A new opt-in applies only to new approvals.
- Event changes save outstanding file IDs and revocations before cleanup starts. A deleted event keeps only those identifiers and revocation times until cleanup succeeds. Access ends immediately. The API returns `cleanupPending: true` if an immediate attempt fails.
- State expires logically after 24 hours plus webhook skew. Blob TTL requests eventual cleanup: one day for inbox, two for state. This is not a physical deletion SLA or proof about backups. Cleanup failures remain retryable. Never log payloads, gallery links, contact handles, vectors or provider exceptions/SDK objects.
- The pilot bounds each conversation to 256 retained operations. Safety commands bypass that limit. No event-to-event matching occurs.

## Server wiring

`api/linq.js` constructs `createDeploymentRuntime()` only when `LINQ_CONSUMER_ENABLED=true`. It connects A's `lib/guest-bridge.js` and `lib/event-store.js`. Production also requires the canonical FindMe origin. Sandbox mode allows only the configured test sender. Intake-only mode remains available for isolated synthetic webhook tests.

`api/event.js` passes the deployment callbacks to the event service:

```js
import {notifyApproved, revoke} from '../lib/linq/deployment.js'
const request = events(store, hostCode, Date.now, {notifyApproved, revoke})
```

`notifyApproved({eventId,grantId,approvalId,late})` persists a dispatch receipt before attempting delivery. `revoke({eventId,grantId,through})` queues cancellation and erasure with the original cutoff. They return `queued` if processing fails after persistence. The event service saves the pending notification with the verified release and clears it conditionally after durable handoff or expiry. Retrying the same selection preserves the original release and its first or late classification. Only newly approved asset IDs trigger alerts.

To renew an expired linked gallery, select the request marked **Gallery expired**, review the preselected photos, verify the guest and choose **Renew gallery**. The host receives a new private link and QR code to share with that guest. Renewal sends no alert.

`runtime.drain({cursor,limit})` resumes pending deletions, retries persisted dispatches with revocations first on each page, then scans event metadata for file cleanup, revocations and approvals. Pass its opaque cursor to the next call until exhausted. Run `node worker/drain.mjs` on a trusted server runner for a full pass. It reports counts and exits nonzero on failure. Schedule or repeat it privately for outage recovery.

For hosted albums without Linq, `node worker/drain.mjs --files-only` retries file cleanup using private Blob access. This mode never contacts Linq and leaves any pending revocations for the server runner.

## Server configuration

All values are server-only. Keep the three keys independent and stable while records exist.

| Variable | Required value |
| --- | --- |
| `VERCEL_ENV` | Vercel sets this automatically. Preview accepts sandbox mode only. |
| `LINQ_MODE` | `sandbox` for the registered test phone, or `live` after a real line is provisioned |
| `LINQ_TEST_SENDER_HASH` | Test phone in E.164 format hashed via the inbox key and the sender digest. Always excluded from the counter. |
| `LINQ_NUMBER` | Provisioned line in E.164 format for the guest invite |
| `MS_INGEST_KEY` | Only used for a successful live JOIN. Tests, retries and opt-outs are excluded. |
| `LINQ_INGRESS_ENABLED` | Explicitly `true` |
| `LINQ_CONSUMER_ENABLED` | Explicitly `true` after callback/recovery wiring |
| `LINQ_WEBHOOK_SECRET` | Subscription's `whsec_` plus canonical base64 32-byte key |
| `LINQ_INBOX_KEY` | Separate canonical base64 random 32-byte inbox/state key |
| `LINQ_BRIDGE_KEY` | Separate canonical base64 random 32-byte bridge key |
| `LINQ_API_V3_API_KEY` | Linq chat lookup/reply credential |
| `FINDME_PRIVATE_ORIGIN` | Trusted HTTPS origin without trailing slash. Production uses https://findme-shipmas.vercel.app |
| `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` | Existing private Blob configuration; store-ID authentication also needs Vercel OIDC |

Subscribe to `message.received` at `https://<host>/api/linq?version=2026-02-03`. `200 queued/duplicate` acknowledges durable intake and, when enabled, completed/cancelled processing. Consumer outages return `503` for retry. Do not subscribe real guests to a disabled endpoint: disabling intake does not pause provider retry deadlines.

## Verification and remaining evidence

Run `npm test` and `npm run build`. Tests cover the actual signed handler, crypto, conditional writes, concurrent callbacks, lost responses, same-face scoring, group/recipient changes, cancellation races, deletion retries and expiry. The A/B integration test creates a synthetic event, joins through the real bridge, submits a synthetic encrypted search, approves a gallery, opts into a late release, stops, rejoins and deletes. Blob/Linq are fake adapters; no real photos or phones are used.

Before a closed preview pilot, confirm sponsor access and the actual UK number/device/protocol path. Test JOIN, synthetic attachment rejection, approval, late opt-in, STOP/DELETE, repeated callbacks and outages on real devices. Record only random references, counts, timing and coarse outcomes. A valid +44 number or mocked iMessage response is not evidence of successful UK texting. No UK delivery capability is verified here.

See [worker/README.md](../../worker/README.md) for sandbox consent, configuration, model review and synthetic execution. The deployed app uses a separate [Luxor task](../shot-groups.js) to group similar shots. Linq receives sandbox messages at the production URL. Enabling public messaging requires a provisioned line and a matching subscription.

References: [Linq webhooks](https://docs.linqapp.com/channel/imessage/guides/webhooks/), [Linq sends/idempotency](https://docs.linqapp.com/channel/imessage/guides/messaging/sending-messages), [Linq v3 schemas](https://docs.linqapp.com/channel/imessage/llms-full.txt), [Vercel Blob SDK](https://github.com/vercel/storage/tree/main/packages/blob). The pinned Blob SDK source was checked for conditional writes and uncached reads.
