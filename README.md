# FindMe

Open [FindMe](https://findme-shipmas.vercel.app). Choose **Find my photos** to paste the organiser’s private invitation link. You can also scan the event QR code. See the [cover image and original prompt](docs/cover.md).

## Local development

Use Node 22+ and Python 3. Run `npm ci`, `npm test` and `npm run dev`. Open http://127.0.0.1:4173. Rebuild after edits. Vercel runs `npm run build` and serves `dist`.

## Scope

The local finder accepts up to 500 images and short videos, each up to 40 MB. Use JPG, PNG, WebP or a browser-playable MP4, MOV or WebM clip of up to 60 seconds. It samples every two seconds and groups neighbouring matches. Tap a timestamp to play the original from that point. Brief appearances can be missed.

The finder compares faces in browser memory. It does not upload files. Use only media of consenting adults. A face match can be wrong and cannot prove identity. Start over clears page selections. Hosted events use separate private storage.

[Linq messaging](lib/linq/README.md) is connected to the deployed app in sandbox mode. Only the designated test phone receives replies. Open a guest invite and choose **Start by text** or **Copy JOIN message**. Send the prepared message to the indicated line. The reply contains a private browser link. After the organiser checks the selection, Linq sends a private gallery link.

With at least two uploaded photos, the organiser can choose **Find similar shots**. The [Luxor Sandbox integration](lib/shot-groups.js) groups similar photos using only contrast scores and pairwise differences. Face matching stays in the browser. Each event allows three checks. The separate [experimental matching worker](worker/README.md) remains disabled for real users.

[Shelled Cloud](https://app.shelled.ai/cloud) helped write the gallery revocation regression test in [test/events.test.js](test/events.test.js). It runs during development and needs no application secret.

Built with Codex. Face detection, landmarks and embeddings use [@vladmandic/face-api](https://github.com/vladmandic/face-api) and its bundled models. The build copies its MIT licence to /face-api-LICENSE.txt.

See the [product requirements and A/B ownership](PRD.md).

## Private event pilot

Open [Host event](https://findme-shipmas.vercel.app/event.html). Only hosts need the host code. Keep the generated host address private. Only the organiser can upload photos. Use **Invite guests** to create a private selfie link. Select photos manually or suggest matches from a guest selfie with permission. Check every selection. A gallery link works for anyone holding it for up to an hour. Revoke shared links invalidates all guest and gallery links. Delete event removes access and requests deletion of its photos.

Guests can scan a separate QR code from **Invite guests**. They enter their name, choose one or two selfies and consent to matching. Their browser processes the selfies locally. Only encrypted face measurements leave the guest device for matching. They keep the private request address. The host selects a request, reviews suggested or manually selected photos, verifies the guest and approves the selection. The guest checks for photos and can download them individually or as a ZIP. Matching access ends within an hour. Approval or withdrawal requests deletion of encrypted measurements. A host can remove a request or delete specific photos.

The local static server supports the on-device finder. The hosted pilot requires a Vercel Node function, a private Blob store, and a strong production secret named `FINDME_HOST_CODE`. Never expose credentials through client-side variables. The host page uses browser JPEG conversion, up to 1800 px, with a 3 MB transport cap. The event limit is 30 photos. Access expires after 24 hours. Blob TTL cleanup runs later and can take more than 24 hours after the last write. Use approved test media until the privacy review and retrieval gates in PRD.md are complete.

[Check accuracy locally](https://findme-shipmas.vercel.app/accuracy.html) on labelled photos. See the [matching design, privacy boundaries and model comparison](docs/private-search.md).
