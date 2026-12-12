# Private photo search

This is the original browser capture plan. See the [current workflow](../README.md#how-guests-get-their-photos) for the saved album index and [Linq guide](../lib/linq/README.md) for opt-in chat selfies.

[Run a local check](https://findme-shipmas.vercel.app/accuracy.html) · [Agent B handoff](https://github.com/Borbezzz/FindMe/issues/1#issuecomment-7651700811)

## Build plan and ownership

| A · browser and event service | Points | B · messaging and compute | Points |
|---|---:|---|---:|
| Capture, quality checks, optional second angle | 3 | Verified JOIN and private camera link, deduplication | 3 |
| Encrypted measurements, expiry and revocation | 3 | Isolated vector comparison and redacted Luxor proof | 3 |
| Local indexing, ranking and manual approval | 2 | Approved links, explicit late opt-in, STOP and DELETE | 2 |
| Evaluation, integration and rollout | 2 | UK device tests, failures and model review | 2 |

1. A ships self-contained private matching with QR invites. Keep manual selection available.
2. B connects Linq to the browser invitation. Agree on the authenticated session binding and notification interface on issue 1. Do not transfer a selfie via chat. Ignore attachments and give a clear private link instead.
3. B validates the worker on synthetic vectors. Both review provider access, retention and costs. Keep the host browser as the default. Sending measurements to a sandbox requires separate, explicit permission from each person affected. The present consent is for the host only.
4. A tests a merged private preview. Verify signature checks, replay resistance, consent, host approval, withdrawal, duplicate messages, expiry and STOP. Recheck grants before any notification. A late batch needs fresh measurements after expiry. Do not silently extend retention.
5. Test with consenting adults in a closed pilot. Resolve privacy, accuracy and delivery issues before inviting a larger audience.

## Current browser flow

- The host creates an event and clicks **Invite guests**. The browser creates a P-256 key pair. A key derived from the high-entropy host link with HKDF-SHA256 wraps the private key with AES-GCM. The public key is available to invited guests. Repeated invitations reuse the key until revocation.
- An invited guest chooses one or two selfies and consents to matching. The browser checks for a single detected face, sufficient size, detection score, lighting and detail. These heuristics can reject usable images and can miss other people. They cannot detect impersonation. A second sample must be within 0.51 of the first.
- Only encrypted measurements travel with the request and display name. A fresh ephemeral ECDH pair derives an AES-256-GCM key for each submission. The event, model and ephemeral public key bind the ciphertext. The browser clears input selections on success and overwrites temporary query arrays. Browser-managed copies may exist. Raw selfie requests are rejected. Old pending selfie requests require manual handling or a new search.
- Private storage holds the sealed payload separately. Host access to it lasts at most one hour and ends when the event expires. Approval, dismissal, withdrawal, link revocation and event deletion revoke access and request removal. Storage TTL cleanup is asynchronous. Expiry alone denies reads and does not guarantee physical erasure at that instant.
- The host browser decrypts the search on demand and caches event face descriptors only in page memory. It scans full frames and overlapping regions for smaller faces. Hosts must tap each photo, independently verify the guest and approve. Suggested photos never start selected. Approval grants a private one-hour link capped by event expiry.
- Treat every descriptor as sensitive biometric data. The host device sees plaintext measurements. The service receives the host secret during authentication. This protects a stored payload against disclosure by itself. A malicious service, compromised host, forwarded host address or previously saved data remain risks. Never claim anonymity or protection against a compromised server. Original event photographs still use private cloud storage.

## Model decision

| Candidate | Public evidence | Decision |
|---|---|---|
| [face-api ResNet-34](https://github.com/justadudewhohacks/face-api.js#face-recognition-model) | 99.38% LFW verification, 128 values | Keep as mobile baseline. The self-hosted detector, landmarks and recognition weights total about 13.6 MiB. No additional inference runtime. |
| [OpenCV YuNet and SFace](https://github.com/opencv/opencv/blob/5.x/doc/tutorials/dnn/dnn_face/dnn_face.markdown) | 99.60% LFW, 94.80% CFP-FP, 36.9 MB recognizer | Next challenger for side views. Benchmark the extra download, alignment, runtime and memory on actual phones before switching. |
| [InsightFace pretrained packs](https://github.com/deepinsight/insightface/blob/master/python-package/docs/model_zoo.md) | Pretrained weights have noncommercial research restrictions | Exclude from the deployment until usage rights are clear. |

These are published pair-verification results. They do not predict search precision in crowded albums, detection failures, or performance at our threshold. We have not established a universal winner. Never mix embeddings across models.

## Shared worker contract

Use the pure scoring implementation in `web/descriptor.js`. B exposes `findCandidates({jobId, model, queries, assets})` from `worker/match.js`. Check model, sizes, finite numbers, random identifiers and job expiry at the boundary. Accept at most 30 assets. Supply only the random job reference and the minimum vectors required. Do not include images, name, contact information, links or long-lived identifiers.

- Model `findme-faceapi-128-v1` uses @vladmandic/face-api 1.7.15, SSD MobileNet v1, 68 landmarks and an unnormalised 128-dimensional descriptor.
- Supply one or two query arrays. Each asset has an opaque id and a faces array. For each detected face, average its Euclidean distance to all queries. Retain the smallest mean per photo, strictly below 0.51. Return unique `{id,distance}` records in ascending order. Distances are not probabilities.
- The host must approve suggestions. Discard sandbox inputs after comparison. Require a short timeout, authenticated job binding, safe retry and no payload logging. Never automatically fall back to sending data elsewhere.

## Measurement

The accuracy page runs the same JPEG resize, detector, crop pass, consent and ranking logic as the host flow. It rejects byte-identical repeats. The first selfie and the optional two-selfie method use the same test set. A missed detection counts as a miss on a positive photo. Precision counts correct suggestions divided by all suggestions. Recall counts correct suggestions divided by all labelled positives. A group photo counts once if the target appears. Inspect which face matched separately when testing group shots.

For the pilot, hold out different photos from at least ten consenting adults. Use fresh angles, daylight, low light, glasses, group shots and people who resemble the target. Include events where the target is absent. Keep tuning and evaluation subjects separate. Record counts per condition, rejected selfies, false suggestions per query, time to first suggestion and peak memory. Test iOS Safari and Android Chrome. Never publish images or measurements. If a guest receives a wrong photo, stop delivery and investigate.

A local synthetic smoke test used one reference, two expected appearances and one absent photo from the original fictional fixture. Both positives were suggested and the negative was excluded. This checks wiring only. No real-event accuracy has been measured.

## Linq server bridge

Import `guestBridge` from `lib/guest-bridge.js` and `store` from `lib/event-store.js`. Instantiate with `{store, origin, signingKey}`. Use a trusted HTTPS origin without a trailing slash and a dedicated stable secret Buffer of 32 random bytes. The verified consumer supplies opaque string scope, senderHash and operationId. Times use Unix milliseconds. Never expose these methods as public HTTP actions.

- `redeemGuest({invitation,scope,senderHash,operationId,issuedAt})` accepts a guest invite URL or event.secret. It returns eventId, grantId and expiresAt. The messaging service verifies the sender and private chat. A forwarded browser link can be used by its holder.
- `getGrant({eventId,grantId})` returns current access or null. `cameraLink({...grant,operationId})` returns a one-request URL and expiresAt. It lasts at most ten minutes. The guest must consent and use a selfie. The host must verify the guest separately.
- `getApproval({eventId,grantId,approvalId})` returns the active, host-verified gallery release or null. Recheck before every delivery. Identical selections keep the existing release, including its expiry. Changing the selection or explicitly renewing a link invalidates the old release. Only additions trigger new-photo notifications.
- `cancelScope({scope,through,operationId,erase})` fences deliveries through the supplied timestamp. STOP closes access and removes the search. DELETE also removes the linked request and grant. The opaque cancellation fence prevents delayed replay. The messaging service separately erases its inbox and outbox data.
- The event service accepts `{notifyApproved,revoke}` after the clock argument. The API runs callbacks after storage changes when [messaging is enabled](../lib/linq/deployment.js). Preview supports sandbox mode only. Production requires the configured origin and an explicit messaging mode. The private recovery job can retry saved approvals with their original release IDs. See the [integration tests](../test/linq-consumer.test.js).
