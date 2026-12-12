# FindMe | Product requirements

**One selfie finds your photos from one event.** Guests receive a private reply when new photos arrive. Organisers and other guests can contribute.

**Decision** — Choose Linq for the main challenge. Use Shelled AI during development and Luxor for real processing jobs. These are targets. Only claim integrations after the proof below exists.

**Starting point** — [First release](https://github.com/Borbezzz/FindMe/commit/cb30b2ff04cae9dc33ebaa3db8b1d26ac2ed2707) works in one browser. It has a synthetic sample, consent check, album selection, local face matching, preview and download. It has no shared storage or messaging. Keep the sample available without login or sponsor credentials.

## Current pilot

- [On-device finder](https://findme-shipmas.vercel.app/) supports folder selection, progressive results and early stopping. No local photo upload is required.
- [Host page](https://findme-shipmas.vercel.app/event.html) uses a host code. It supports contribution links, host review, local selfie suggestions, expiring galleries and revocation.
- Messaging and sandbox work remain with B. No external service should receive selfies until consent, access and retention checks pass.

## Who needs this

| Person | Job | Success |
|---|---|---|
| Event organiser | Collect media without publishing an open album | Creates one event, controls contributions, approves access and can erase it |
| Guest with a camera | Get useful photos to people they may not know | Uploads once with permission, sees progress and can flag mistakes |
| Guest in a photo | Find their own appearances, including late uploads | Sends one selfie after joining and gets a private set of likely matches |
| Guest declining recognition | Get pictures without providing a face sample | Can ask the host for manual sharing |

Start with a small, closed event of consenting adults. Use fictional faces for the public demonstration. Keep editing, reels, face search across events, naming strangers, public album browsing and commerce outside scope.

## Release sequence

1. **Local proof** — Show the synthetic selfie and three event photos. Find the stage and group shots. Exclude the DJ. Replace all four with consenting test images. Clear everything with Start over.
2. **Host and contributors** — A creates a closed event, private storage and separate upload invitations. An invite can contribute without seeing other uploads. The host reviews the album and selects photos to share. A time-limited gallery opens on another device.
3. **One Text Away** — B receives an event invitation and selfie through Linq. A verifies the invitation. B finds candidates with Luxor. The host approves the delivery. The guest receives only their approved matches.
4. **Late photos** — Process new uploads once. Send only new approved matches to subscribed guests. A guest can stop updates or delete their search.
5. **Video retrieval** — After photos work, sample short videos, merge adjacent matching frames, then return a timestamped link to the original. Never produce an edited movie.

## Two equal workstreams

Each side owns 10 estimated effort points. These estimates guide ownership, not prize weights. A integrates releases. [B's handoff](https://github.com/Borbezzz/FindMe/issues/1) is assigned to @Syanhlu.

| A · @Borbezzz | Points | B · @Syanhlu | Points |
|---|---:|---|---:|
| Local matcher, sample and accessible web flow | 2 | Linq number, verified inbound requests, deduplication | 2 |
| Event creation, private access and upload invitations | 2 | Chat state, consent, selfie and fallback handling | 2 |
| Private media, contributor intake and deletion | 2 | Luxor job, face comparison and candidate ranking | 3 |
| Host review, selected gallery, expiry and download | 2 | Private replies, late arrivals, STOP and DELETE | 2 |
| Vercel deployment, end-to-end tests and feedback fixes | 2 | Sponsor proof and messaging failure tests | 1 |

A owns `web/`, `api/event.js`, `lib/events.js`, deployment and the shared interfaces. B owns `api/linq.js`, `lib/linq/`, `worker/` and related tests. Branch from current main. Submit small pull requests. Coordinate contract changes on issue 1. Never commit participant data, provider secrets or raw payloads.

## Intended guest experience

1. The host distributes a private guest invite. A separate contributor link accepts uploads only. A public event name grants no access.
2. The guest opens a prepared message to the event number. They send JOIN and a short-lived invitation. Confirm event name, privacy terms and an option for manual help.
3. Ask for consent before accepting a selfie. Accept one face. Reject zero, several, blurred or unreadable faces with a plain retry instruction.
4. Verify entitlement separately from facial similarity. For the pilot, the host verifies the guest in person and checks selections. An uploaded picture alone cannot verify a guest.
5. Reply with a match count and an expiring private gallery. If delivery supports text only, offer a secure upload link. Send no media to group chats.
6. On no results, offer another selfie or opt-in alerts. Explain when an event closes. Keep notifications off until requested.
7. STOP cancels alerts immediately. DELETE cancels work, removes the query and revokes its links. Explain that copies already saved on a phone remain there.

## Interface agreement for A and B

Use server-side modules. Only Linq's verified callback reaches B's public endpoint. No browser receives storage credentials. The following is the proposed integration contract for the messaging release.

| Call | Input | Output and invariant |
|---|---|---|
| A · redeemGuest | invitation, hashed sender ID, delivery ID | One event-scoped grant. A replay cannot reassign the guest |
| A · listApproved | event ID, grant | Eligible asset IDs only. Exclude removed and unreviewed files |
| A · readAsset | event ID, asset ID, grant | Bounded image bytes for the authorised job only |
| B · findCandidates | job ID, selfie bytes, approved assets | Ranked asset IDs, model version and optional video time ranges. No raw face vectors in the response |
| A · queueReview | grant, job ID, candidate IDs | Host review request. Never publish automatically |
| A · issueGallery | host approval, grant, selected IDs | Revocable link to that subset only |
| B · deliver | delivery ID, chat ID, gallery link and count | One private reply per approved batch |
| A + B · erase | scoped grant or host request | Close access immediately. Retry physical deletion on failure |

Use stable delivery IDs to deduplicate retries. Validate provider signatures against the original request bytes before parsing. Do not fetch arbitrary URLs supplied in chat. Verify attachment origin, type, size and decode limits. Return the same unavailable response for unknown and expired grants.

## Storage and trust boundaries

- Keep the local demo in memory. Download its models from the same origin. No selfie, photo or face vector should leave the device.
- Separate the hosted pilot from local mode. Label uploads before transfer. Use private Vercel Blob and server-side access checks. Disable hosted actions if storage is missing.
- Give host, contributor and gallery links separate random secrets. Keep secrets in URL fragments and send them in request bodies. A forwarded gallery link grants access. Warn the host before sharing.
- Start with JPEG, PNG and WebP. Limit the local finder to 500 photos at 40 MB each. Process large folders sequentially and allow early stopping. For web contributions, resize and remove metadata before upload. Reject files over 3 MB after conversion.
- Keep the pilot small. Aim for 30 photos per event, one hour per gallery and 24 hours per event. Check expiry on every read. Schedule deletion separately and verify cleanup.
- Record only random job references, timing, counts and coarse error codes. Exclude message bodies, faces, private links, phone numbers and media from logs and analytics.
- Use only permissioned adult photos. Require explicit consent from everyone processed, including people in the background. Quarantine uncertain uploads. Offer manual distribution and withdrawal.
- Before wider testing, document the lawful basis and special-category condition. Review provider retention, data transfers, false matches and deletion. Follow [ICO biometric guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/biometric-data-guidance-biometric-recognition/how-do-we-process-biometric-data-lawfully/).

## Acceptance tests and measurement

| Scenario | Passing result |
|---|---|
| Public sample on phone and desktop | No login. Two expected results and no DJ. Open and save either image |
| Personal photo mode | No processing without consent. No requests carrying image bytes. Reset clears selections |
| Bad input or offline model load | Actionable error, no stale matches, controls recover |
| Contributor and guest permissions | Contributors cannot list the album. A gallery cannot read an unselected photo or another event |
| Host removes event | Every old link fails, even if a client retries |
| Linq duplicate or invalid callback | One response for a replay. No processing for invalid signatures |
| Luxor timeout | Clear retry path. No invented matches or duplicate messages |
| New approved photo | One notification for an opted-in guest. None after STOP |
| Withdrawal | No future delivery. Access closes and deletion is verified |

Pilot targets are goals, not measured claims. Test ten consenting guests across two phones and a laptop. Record time to first correct result, missed matches, mistaken matches, failures and the number who finish unaided. Aim for eight of ten unaided completions. Treat any wrong-person disclosure as a release blocker. Evaluate recall separately from delivery safety.

## Evidence for the hackathon

- **Linq** — Capture a real private incoming message, selfie, matching reply and second upload. Verify the actual UK device path. Record a fallback for unsupported attachments.
- **Shelled AI** — Use it for a reviewed host feature or tests. Keep the resulting change and build evidence. Provide the required private three-line feedback directly to the organisers.
- **Luxor** — Execute real work in a sandbox. Keep a redacted run reference and reproducible code or live proof. Check credit and billing terms before enabling paid processing.
- **General** — Publish a usable public demo. Complete the two outgoing and two incoming feedback checks. Document one change based on that feedback. Separate peer testers from outside users. The builder handles final submission.
- Review the [event rules](https://merryshipmas.com/rules) and in-app challenge briefs before claiming any prize. Never use real participant photos in public evidence.
