# Matching on the organiser’s computer

Keep the organiser page open during searches. To close the page after uploading, run [the local matcher](host.mjs) on the organiser’s computer. Use Node 22 or newer. Save the private organiser link or code in a file that only you can read. Keep it outside the repository.

```sh
node worker/host.mjs < "$HOME/organiser-code.txt"
```

This command connects to the production FindMe site for one event. It waits for the upload to finish, reads the encrypted index and compares new selfies in memory. It sends only photo IDs as results. It never fetches original pictures. Guests get matches or a no-match message in their browser or private chat. The event service rejects stale results and duplicate deliveries.

Keep the computer awake and online. Press Ctrl+C to stop. The command stops when the event expires or is deleted. Use `--once` for one pass, which also sends any ready results.

## Experimental descriptor worker and Luxor adapter

`match.js` exports async `findCandidates({jobId,model,queries,assets})` and calls A's shared `web/descriptor.js`. Validate the agreed model, UUIDv4/48-hex random IDs, one or two finite 128-number query arrays, up to 30 asset records and up to 100 faces per asset. Duplicate asset IDs yield one best result. The shared scorer also rejects zero/implausible queries and ignores unusable candidate vectors. No normalization occurs.

Model `findme-faceapi-128-v1` uses Euclidean distance strictly below 0.42. Two consistent references are averaged against the **same face**. Return unique `{id,distance}` records ascending by distance. A small distance cannot prove identity. The experimental sandbox cannot send photos.

## Server-only sandbox adapter

`createLuxorMatcher()` returns `match(job,authorization)`. Authorization must come from a trusted event-scoped server verifier and contain `{jobId,eventId,grantId,assetIds,expiresAt,consent:true,adultsOnly:true}`. Check IDs/expiry before allocation. The authorization must attest separate sandbox permission from **every affected person**, including candidate group faces. Browser flags and host-only consent are insufficient. No public vector endpoint or transfer from the existing browser flow is introduced. Real-event comparisons remain on the organiser’s computer until authenticated consent and provider proof are available.

Install the pinned server-only SDK with `npm ci --prefix worker` (`@luxorai/sandbox` 1.12.0). The adapter creates a fresh 1-vCPU/512-MiB session with inbound/outbound networking, tailnet, default storage mounts, persistent volumes, OpenCode and sticky lifetime disabled. It writes only worker/scorer source. Descriptors travel over stdin, never shell arguments, environment, payload files or raw-image uploads. No credential is passed to the guest. Validate results against authorized asset IDs and scoring constraints.

Execution has a 60-second budget bounded by consent expiry. Always attempt termination, including admitted-session creation failures, malformed output and timeouts. Refuse all candidates if cleanup fails. Maximum lifetime is not deletion proof: Luxor can pause used sessions on expiry, so explicitly close them and request the shortest positive pause-retention fallback. Confirm provider-side retention independently. On unconfirmed cleanup inspect the trusted account and terminate the session; never publish payloads or SDK errors.

Live allocation requires all gates below:

| Variable | Value |
| --- | --- |
| `LUXOR_ENABLED` | Explicitly `true` |
| `LUXOR_CREDITS_CONFIRMED` | `true` only after confirming credits/billing |
| `LUXOR_RETENTION_CONFIRMED` | `true` only after reviewing payload/log retention |
| `LUXOR_API_KEY` | Authorized server-only `lx_`/`tk_` key |

These gates do not verify account balance or provider privacy. Keep them off for real events until the required checks pass. The worker has no automatic provider fallback.

## Synthetic smoke and proof

`node worker/smoke.mjs` uses generated, non-biometric coordinates. It still creates a potentially billable sandbox and requires every gate above. Success prints a redacted receipt: random job ID, hashed session reference, model, counts, elapsed time, termination confirmation and `fixture: synthetic`. No vectors, asset IDs, names, phone numbers, gallery secrets or provider exceptions are printed. Retain it only after an actual provider execution. Fake-adapter tests are not execution proof.

`node --test test/worker.test.js` checks scoring, input handling, consent, isolation, errors and cleanup without contacting Luxor.

The [test receipt](luxor-smoke.json) records a real Sandbox run with synthetic data. The worker compared one query with two assets, found the expected match and closed the session. This checks execution only. It does not measure face recognition accuracy.

The worker writes its three modules to the [default guest home](https://luxor.ai/docs/sandbox/base-image) with ordinary user permissions. Only synthetic coordinates went through standard input in this test.

To repeat the test from the project root, install the worker dependencies. Keep the key in the ignored `.env.local` file. After checking credits and data retention, set the three flags above for the test process only. Run `node --env-file=.env.local worker/smoke.mjs`.

## Model and accuracy review

Keep face-api as the mobile baseline pending held-out consented evidence. A's [accuracy page](../web/accuracy.html) and [measurement plan](../docs/private-search.md#measurement) compare one/two references with the real preprocessing. Synthetic tests use nonzero artificial coordinates to satisfy the shared scorer's validation.

For small group faces, compare full-frame plus overlapping crops and record missed detections separately. For profile views, compare an independently captured second reference; reject inconsistent references instead of relaxing the threshold. For low light, measure capture rejection/manual completion alongside retrieval recall. These are evaluation proposals, not measured improvements.

[OpenCV YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) and the [SFace example](https://github.com/opencv/opencv_zoo/blob/main/models/face_recognition_sface/demo.py) provide a practical challenger pipeline. A switch needs a new model ID, fresh descriptors, separate threshold calibration and device latency/memory testing. Never mix those embeddings with face-api's. No challenger runtime is shipped and no accuracy superiority is claimed.

Split tuning/evaluation by person and event. On held-out consented photos report TP, FP, FN, precision `TP/(TP+FP)` and recall `TP/(TP+FN)` at the deployed cutoff; undefined denominators are null. Count detection failures as misses on positives. Include group/profile/low-light/target-absent aggregates, latency and device memory. Keep images, identities and descriptors out of reports. LFW verification is not event-search accuracy. No real-event metrics can be claimed without the consented evaluation set.

References checked: [Luxor quickstart](https://luxor.ai/docs/sandbox/quickstart), [session lifecycle/networking/stdin](https://luxor.ai/docs/sandbox/sessions), installed 1.12.0 declarations. Context7 returned an unrelated Bitcoin-mining Luxor library, so the official Agent Cloud docs and pinned package were used for this adapter.
