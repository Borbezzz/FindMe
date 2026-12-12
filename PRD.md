# FindMe | Product requirements

**One selfie finds your photos from one event.** The organiser uploads the album and approves each guest’s selection.

The pilot uses Linq for messaging and Luxor for grouping similar shots. We used Shelled Cloud during development. See the [demo and current limits](README.md) for what you can try.

**Starting point** — [First release](https://github.com/Borbezzz/FindMe/commit/cb30b2ff04cae9dc33ebaa3db8b1d26ac2ed2707) works in one browser. It has a consent check, album selection, local face matching, preview and download. It has no shared storage or messaging. Keep the finder available without login or sponsor credentials.

## Current pilot

[Private search plan, model decision and worker contract](docs/private-search.md)

- [On-device finder](https://findme-shipmas.vercel.app/finder.html) supports folder selection, progressive results, short video timestamps and early stopping. No local photo upload is required.
- The [host page](https://findme-shipmas.vercel.app/event.html) accepts a name and optional cover. It issues a private organiser link for that event. Previously saved codes still work. Only the organiser can upload photos. Anyone with the new guest link can browse the whole album. Guests can use a selfie to request a personal selection.
- Guests start a private chat from their own phones. Linq replies in the same chat. The host browser matches guests against the saved index. Only the separate registered phone test can automatically release its single photo. Luxor receives image comparison scores only.

## Who needs this

| Person | Job | Success |
|---|---|---|
| Event organiser | Share a revocable album link with attendees | Creates one event, uploads photos, approves access and can erase it |
| Guest in a photo | Find their own appearances, including late uploads | Sends a selfie by iMessage or MMS, or uses the browser. Gets back the approved photos. |
| Guest declining recognition | Browse without a face sample | Opens the guest link and saves individual shots |

Start with a small, closed event of consenting adults. Keep the public finder empty until a guest selects photos. Keep editing, reels, face search across events, naming strangers, public album indexing and commerce outside scope.

## Release sequence

1. **Local proof** — Choose an approved album and selfie. Confirm only expected photos appear. Clear everything with Start over.
2. **Host album**. The organiser uploads photos to private storage. A guest link opens the whole album for the event lifetime. A personal gallery contains only the selected photos and expires within an hour.
3. **One Text Away** — B receives JOIN through Linq and replies with consent instructions and a browser option. A verifies the invitation. Matching runs in the host browser. A future Luxor option needs separate consent. The host approves the delivery. The guest receives only their approved matches.
4. **Late photos** — Process new uploads once. Send only new approved matches to subscribed guests. A guest can stop updates or delete their search.
5. **Video retrieval** — After photos work, sample short videos, merge adjacent matching frames, then return a timestamped link to the original. Never produce an edited movie.

## Two equal workstreams

Each side owns 10 estimated effort points. These estimates guide ownership, not prize weights. A integrates releases. [B's handoff](https://github.com/Borbezzz/FindMe/issues/1) is assigned to @Syanhlu.

| A · @Borbezzz | Points | B · @Syanhlu | Points |
|---|---:|---|---:|
| Capture, quality checks, optional second angle | 3 | Verified JOIN and selfie prompt, deduplication | 3 |
| Encrypted measurements, expiry and revocation | 3 | Isolated vector comparison and redacted Luxor proof | 3 |
| Local indexing, ranking and manual approval | 2 | Approved photos, explicit late opt-in, STOP and DELETE | 2 |
| Evaluation, integration and rollout | 2 | UK device tests, failures and model review | 2 |

A owns `web/`, `api/event.js`, `lib/events.js`, deployment and the shared interfaces. B owns `api/linq.js`, `lib/linq/`, `worker/` and related tests. Branch from current main. Submit small pull requests. Coordinate contract changes on issue 1. Never commit participant data, provider secrets or raw payloads.

## Intended guest experience

1. The host shares the album link or QR code. Anyone with it can browse current and future photos. Only the organiser can upload photos. Old request links and the private phone test retain their original limits.
2. The guest can send the prepared JOIN message or open the invitation directly. In chat, require `I AGREE` and both names in one message. Accept one photo only after the confirmation reply. The browser also offers local capture.
3. With consent, measure chat selfies on the server and browser selfies on the guest device. Accept one face. Reject zero, several, blurred or unreadable faces with a plain retry instruction.
4. Verify entitlement separately from facial similarity. For the pilot, the host verifies the guest in person and checks selections. An uploaded picture alone cannot verify a guest.
5. Deliver up to three approved photos per chat reply. Offer additional batches by text without web links. Send no media to group chats.
6. On no results, offer another selfie or opt-in alerts. Explain when an event closes. Keep notifications off until requested.
7. STOP cancels alerts immediately. DELETE cancels work, removes the query and revokes its links. Explain that copies already saved on a phone remain there.

## Interface agreement for A and B

Use server-side modules. Only Linq's verified callback reaches B's public endpoint. No browser receives storage credentials. The following is the proposed integration contract for the messaging release.

| Call | Input | Output and invariant |
|---|---|---|
| A · redeemGuest | invitation, hashed sender ID, delivery ID | One event-scoped grant. A replay cannot reassign the guest |
| A · listApproved | event ID, grant | Eligible asset IDs only. Exclude removed and unreviewed files |
| A · index photos | Private host session | Store an encrypted per-photo index. Keep decrypted descriptors in host browser memory. |
| B · findCandidates | job ID, model, query and asset vectors with explicit permission | Ranked opaque asset IDs and distances only |
| A · queueReview | grant, job ID, candidate IDs | Host review request. Never publish automatically |
| A · issueGallery | host approval, grant, selected IDs | Revocable link to that subset only |
| B · deliver | delivery ID, chat ID, approved photos and count | One private reply per approved batch |
| A + B · erase | scoped grant or host request | Close access immediately. Retry physical deletion on failure |

Use stable delivery IDs to deduplicate retries. Validate provider signatures against the original request bytes before parsing. Fetch one eligible attachment only after explicit consent in a verified private chat. Request deletion after processing. Return the same unavailable response for unknown and expired grants.

## Storage and trust boundaries

- Keep the local demo in memory. Download its models from the same origin. No selfie, photo or face vector should leave the device.
- Separate the hosted pilot from local mode. Label uploads before transfer. Use private Vercel Blob and server-side access checks. Disable hosted actions if storage is missing.
- Give host, guest and gallery links separate random secrets. Keep secrets in URL fragments and send them in request bodies. A forwarded gallery link grants access. Warn the host before sharing.
- Start with JPEG, PNG and WebP. Limit the local finder to 500 photos at 40 MB each. Process large folders sequentially and allow early stopping. For web contributions, resize and remove metadata before upload. Reject files over 3 MB after conversion.
- Allow up to 500 photos per event, one hour per gallery and 24 hours per event. Limit Luxor grouping to 2–30 photos. Check expiry on every read. Schedule deletion separately and verify cleanup.
- Record only random job references, timing, counts and coarse error codes. Exclude message bodies, faces, private links, phone numbers and media from logs and analytics.
- Use only permissioned adult photos. Require explicit consent from everyone processed, including people in the background. Quarantine uncertain uploads. Offer manual distribution and withdrawal.
- Before wider testing, document the lawful basis and special-category condition. Review provider retention, data transfers, false matches and deletion. Follow [ICO biometric guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/biometric-data-guidance-biometric-recognition/how-do-we-process-biometric-data-lawfully/).

## Acceptance tests and measurement

| Scenario | Passing result |
|---|---|
| Public finder on phone and desktop | No login or preloaded photos. Choose an album, open a result and save it |
| Personal photo mode | No processing without consent. No requests carrying image bytes. Reset clears selections |
| Bad input or offline model load | Actionable error, no stale matches, controls recover |
| Host and guest permissions | Guests cannot upload or list the album. A gallery cannot read an unselected photo or another event |
| Host removes event | Every old link fails, even if a client retries |
| Linq duplicate or invalid callback | One response for a replay. No processing for invalid signatures |
| Luxor timeout | Clear retry path. No invented matches or duplicate messages |
| New approved photo | One notification for an opted-in guest. None after STOP |
| Withdrawal | No future delivery. Access closes and deletion is verified |

Pilot targets are goals, not measured claims. Test ten consenting guests across two phones and a laptop. Record time to first correct result, missed matches, mistaken matches, failures and the number who finish unaided. Aim for eight of ten unaided completions. Treat any wrong-person disclosure as a release blocker. Evaluate recall separately from delivery safety.

## Evidence for the hackathon

- **Linq** — Capture a real private incoming message, selfie prompt, approved photos and second upload. Verify the actual UK device path. Record a fallback for unsupported attachments.
- **Shelled AI** — Use it for a reviewed host feature or tests. Keep the resulting change and build evidence. Provide the required private three-line feedback directly to the organisers.
- **Luxor** — Execute real work in a sandbox. Keep a redacted run reference and reproducible code or live proof. Check credit and billing terms before enabling paid processing.
- **General** — Publish a usable public demo. Complete the two outgoing and two incoming feedback checks. Document one change based on that feedback. Separate peer testers from outside users. The builder handles final submission.
- Review the [event rules](https://merryshipmas.com/rules) and in-app challenge briefs before claiming any prize. Never use real participant photos in public evidence.
