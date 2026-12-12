# Linq private messaging

The [Linq endpoint](../../api/linq.js) connects one private chat to a guest request through the [event service](../guest-bridge.js). Guests can use their own numbers on the production site. [Linq requires each guest to message first](https://docs.linqapp.com/channel/imessage/error/codes/2xxx/2008/) in sandbox mode.

## Guest flow

**Join.** Send the prepared `JOIN <event.secret>` message from the host invitation. FindMe links the verified sender and private chat to one event. The reply explains who sees the selfie, how to consent and how to withdraw. The selfie window lasts up to ten minutes. Replies contain no web links.

**Selfie in Messages.** Send `I AGREE` and your first and last name in one text, for example `I AGREE Alex Smith`. Wait for FindMe to ask for a selfie. Only then send one JPEG or PNG without a caption by iMessage or MMS. The [consumer](direct.js) checks the grant, consent, message order and private chat before fetching the attachment. The [attachment client](attachments.js) reads at most 10 MiB from the Linq CDN. The [server](face.js) measures one face, encrypts the measurements for the organiser and requests deletion of the Linq attachment. Linq may retain it until deletion.

**Browser option.** Use the organiser’s invitation separately to measure one or two selfies on your device. Only the encrypted measurements go to FindMe.

**Delivery.** The organiser keeps the event open, verifies the guest and selects photos to share. The [bridge](../guest-bridge.js) checks the event, grant and approval before each delivery. Chat replies attach up to three photos. Reply `MORE 2` for the second batch and follow the prompts for later batches. Linq can fetch the approved JPEGs for ten minutes after approval. A separate single-photo test allows automatic release for a matching request from one designated phone. A guest cannot enable this option.

`ALERTS ON` opts into later approved releases for this event. Alerts default to off. `ALERTS OFF` disables them. `STOP` (also UNSUBSCRIBE, CANCEL, END or QUIT) stops replies, closes linked access and removes the search. A new JOIN is required afterwards. `DELETE` also removes the request and grant and clears associated inbox and outbox records. STOP and DELETE take precedence over attachments and other text. FindMe sends no reply after STOP. The provider may acknowledge it independently.

FindMe skips downloads for unsolicited attachments and sends consent instructions. FindMe ignores groups and outbound messages. Before each send it checks the chat still has the same single recipient. It also rechecks cancellation and host approval. STOP cannot recall a message Linq has already accepted. DELETE cannot remove saved copies or provider messages.

## Durability and privacy

- Verify Standard Webhooks HMAC over original bytes, version `2026-02-03`, signed delivery ID and a five-minute timestamp window. Limit bodies to 256 KiB. Return coarse errors only.
- Atomically create an encrypted private inbox record per delivery. Deduplicate consumer work by chat/message ID. After consumption replace content with an authenticated tombstone until the original 24-hour acceptance window ends.
- AES-256-GCM encrypt sessions, claims, immutable reply plans and dispatch receipts; authenticate path and expiry. Paths contain keyed hashes. No plaintext contact handles are persisted. Conditional writes and expiring claims prevent stale owners overwriting current work.
- Set `message.idempotency_key` in the request body. After a lost response, retry with the original payload and key. Cancel expired selfie prompts. The event service uses the same operation ID across retries.
- STOP and DELETE compare the signed command time with the current JOIN. DELETE can upgrade STOP for that session. The encrypted session records pending erasure before external work. Access stays blocked until the bridge confirms erasure and inbox and outbox cleanup finishes. The triggering delivery remains retryable through operation cleanup. A private drain can resume the same deletion after a restart.
- Inbox cleanup uses the original deletion or revocation time, so a newer queued JOIN survives a retry. Alert preferences are ordered by command time within each grant. OFF wins a tie. A new opt-in applies only to new approvals.
- Event changes save outstanding file IDs and revocations before cleanup starts. A deleted event keeps only those identifiers and revocation times until cleanup succeeds. Access ends immediately. The API returns `cleanupPending: true` if an immediate attempt fails.
- State expires logically after 24 hours plus webhook skew. Blob TTL requests eventual cleanup: one day for inbox, two for state. This is not a physical deletion SLA or proof about backups. Cleanup failures remain retryable. Never log payloads, gallery links, contact handles, vectors or provider exceptions/SDK objects.
- The pilot bounds each conversation to 256 retained operations. Safety commands bypass that limit. No event-to-event matching occurs.

## Server wiring

`api/linq.js` constructs `createDeploymentRuntime()` only when `LINQ_CONSUMER_ENABLED=true`. It connects `lib/guest-bridge.js` and `lib/event-store.js`. Production also requires the canonical FindMe origin. Preview deployments accept only the configured test sender. The private single-photo test also checks its own sender before granting access. Intake-only mode remains available for isolated synthetic webhook tests.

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
| `LINQ_MODE` | `sandbox` for inbound testing without user counts, or `live` for a provisioned line |
| `LINQ_TEST_SENDER_HASH` | Required for previews. The sender digest of the test phone in E.164 format excludes that phone from live counts. |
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

Run `npm test` and `npm run build`. Tests cover the actual signed handler, crypto, conditional writes, concurrent callbacks, lost responses, same-face scoring, group/recipient changes, cancellation races, deletion retries and expiry. The integration test creates a synthetic event, joins through the real bridge, submits a synthetic encrypted search, approves a gallery, opts into a late release, stops, rejoins and deletes. The test uses simulated storage and messaging. It needs no photos or phones.

Before a closed preview pilot, confirm sponsor access and the actual UK number/device/protocol path. Test JOIN, consent, an unsolicited image, one authorised selfie, approval, photo delivery, late opt-in, STOP/DELETE and retries on real devices. Record only random references, counts, timing and coarse outcomes. A valid +44 number or mocked iMessage response is not evidence of successful UK texting. No UK delivery capability is verified here.

See [worker/README.md](../../worker/README.md) for sandbox consent, configuration, model review and synthetic execution. The deployed app uses a separate [Luxor task](../shot-groups.js) to group similar shots. Linq sends inbound messages to the production URL. The sandbox can still limit delivery. Check the line and subscription in the Linq dashboard.

References: [Linq webhooks](https://docs.linqapp.com/channel/imessage/guides/webhooks/), [Linq sends/idempotency](https://docs.linqapp.com/channel/imessage/guides/messaging/sending-messages), [Linq v3 schemas](https://docs.linqapp.com/channel/imessage/llms-full.txt), [Vercel Blob SDK](https://github.com/vercel/storage/tree/main/packages/blob). The pinned Blob SDK source was checked for conditional writes and uncached reads.
