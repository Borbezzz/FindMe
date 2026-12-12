# FindMe

Find photos of yourself in a small event album. Choose **Try a sample event** for a real search with fictional guests. Or select a folder or up to 500 JPG, PNG or WebP images (40 MB each), add a selfie, confirm consent and choose **Find my photos**. Open a match to download it.

## Local development

Use Node 22+ and Python 3. Run `npm ci`, `npm test` and `npm run dev`. Open http://127.0.0.1:4173. Rebuild after edits. Vercel runs `npm run build` and serves `dist`.

## Scope

The MVP runs on one device. The browser downloads the models from the same origin, detects faces and compares descriptors in memory. It processes no video. Similarity can be wrong and does not prove identity. Use only photos of consenting adults. Start over clears the page state. No shared photo storage, Linq or Luxor connection ships in this build.

Built with Codex. Synthetic event photos generated with OpenAI. Face detection, landmarks and embeddings use [@vladmandic/face-api](https://github.com/vladmandic/face-api) and its bundled models. The build copies its MIT licence to /face-api-LICENSE.txt.

See the [product requirements and A/B ownership](PRD.md).

## Private event pilot

Open [Host event](https://findme-shipmas.vercel.app/event.html). Only hosts need the host code. Keep the generated host address private. Give contributors the upload link. Use Refresh photos to load new contributions. Select photos manually or suggest matches from a guest selfie with permission. Check every selection. A gallery link works for anyone holding it for up to an hour. Revoke shared links invalidates all guest and upload links. Delete event removes access and requests deletion of its photos.

The local static server supports the on-device finder. The hosted pilot requires a Vercel Node function, a private Blob store, and a strong production secret named `FINDME_HOST_CODE`. Never expose credentials through client-side variables. The host page uses browser JPEG conversion, up to 1800 px, with a 3 MB transport cap. The event limit is 30 photos. Access expires after 24 hours. Blob TTL cleanup runs later and can take more than 24 hours after the last write. Use synthetic test media until the privacy review and retrieval gates in PRD.md are complete.
