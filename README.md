# FindMe

Find photos of yourself in a small event album. Choose **Try a sample event** for a real search with fictional guests. Or select up to 30 JPG, PNG or WebP images (15 MB each), add a selfie, confirm consent and choose **Find my photos**. Open a match to download it.

## Local development

Use Node 22+ and Python 3. Run `npm ci`, `npm test` and `npm run dev`. Open http://127.0.0.1:4173. Rebuild after edits. Vercel runs `npm run build` and serves `dist`.

## Scope

The MVP runs on one device. The browser downloads the models from the same origin, detects faces and compares descriptors in memory. It processes no video. Similarity can be wrong and does not prove identity. Use only photos of consenting adults. Start over clears the page state. No shared photo storage, Linq or Luxor connection ships in this build.

Built with Codex. Synthetic event photos generated with OpenAI. Face detection, landmarks and embeddings use [@vladmandic/face-api](https://github.com/vladmandic/face-api) and its bundled models. The build copies its MIT licence to /face-api-LICENSE.txt.

See the [product requirements and A/B ownership](PRD.md).
