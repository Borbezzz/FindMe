# FindMe

You want the photo of your team on stage. The organiser wants to send it without sharing the whole album.

With FindMe, you ask by text and choose a selfie in your browser. The organiser checks the suggested photos. A private download link comes back in the same chat.

**[Try the finder without an invite](https://findme-shipmas.vercel.app/finder.html)** · [Open an invitation](https://findme-shipmas.vercel.app/#join) · [Host an event](https://findme-shipmas.vercel.app/event.html)

[![FindMe home page with a glass camera over a Scottish loch at dusk](docs/images/findme.jpg)](https://findme-shipmas.vercel.app/)

## Try it on your device

The [photo finder](https://findme-shipmas.vercel.app/finder.html) needs no account or event code. Use only photos of adults who agreed to face matching.

1. Add a photo of yourself and a photo of an empty room.
2. Choose a **different** photo for your selfie. Pick a clear shot of just your face.
3. Tick the consent box and choose **Find my photos**. Check that only the photo of you comes back.

The first search downloads the face model. Your files stay in the browser. With a short video, you can tap a timestamp to jump to a possible match.

## How guests get their photos

Only the organiser can upload event photos. They use a host code to [create an event](https://findme-shipmas.vercel.app/event.html). **Invite guests** gives them a QR code and a link to share.

| Open the invite | Request your photos | Save the selection |
| :---: | :---: | :---: |
| ![Find your event dialog with a field for the invitation link](docs/images/invitation.jpg) | ![Guest form asking for a name and selfie](docs/images/request.jpg) | ![Private gallery with a download button and expiry time](docs/images/gallery.jpg) |

*We used a sample event and the site's cover image to keep guest photos private.*

**Text replies currently work only on our registered Linq test phone.** On that phone, **Start by text** prepares a `JOIN` message. Linq replies with a private link for one request, valid for up to ten minutes. Other guests can use the invitation directly in their browser.

With your consent, the browser measures your face using one or two selfies. It encrypts those measurements for the organiser. Your selfie stays on your device.

The organiser chooses **Suggest matches** and reviews the results in their browser. They verify who you are in person and select each photo before sharing. You can save individual shots or download a ZIP.

## Merry Shipmas London

| Challenge | What we built | Code and tests |
| --- | --- | --- |
| Linq · One Text Away | Linq connects the request and the approved gallery to the same private chat. Sending `STOP` ends replies and revokes access. | [Messaging](lib/linq/README.md) · [Delivery tests](test/linq-consumer.test.js) |
| Luxor Agent Cloud | **Find similar shots** groups near duplicates. The browser computes contrast and differences between shots. A temporary Luxor sandbox groups the scores without seeing photos or face data. | [Scoring](web/similarity.js) · [Sandbox](lib/shot-groups.js) · [Tests](test/shot-groups.test.js) |
| Shelled AI | We used Shelled Cloud to draft a test for revoked galleries. The old photo link returns a 404 while the organiser can still open the original. | [Revocation test](test/events.test.js#L161-L173) |

## How matching works

[Face API](https://github.com/vladmandic/face-api) describes each face with 128 numbers. In group photos, FindMe checks each face separately. With two selfies, it averages both distances to the **same face**. This prevents two people in a crowd from contributing to one match.

The [ranking code](web/descriptor.js) suggests photos with a distance below 0.51. Lower values mean a closer match. A match can be wrong. [Check accuracy](https://findme-shipmas.vercel.app/accuracy.html) with labelled photos to count false matches and missed appearances on your own device.

## Privacy and limits

| Feature | What to expect |
| --- | --- |
| Local finder | Up to 500 files, 40 MB each. JPG, PNG, WebP and browser-playable MP4, MOV or WebM clips up to 60 seconds. Sampling every two seconds can miss brief appearances. |
| Hosted album | Up to 30 photos in private Vercel Blob storage. Access ends after 24 hours. Storage cleanup can take longer. |
| Face measurements | These can identify you. The browser [encrypts them](web/private-search.js) using P-256 and AES-GCM. Matching access lasts up to an hour. Approval or withdrawal ends access and requests deletion. |
| Gallery | Anyone with the link can view it for up to an hour. **Revoke shared links** blocks guest and gallery links. People keep any copies they already saved. |

## Run locally

Use Node.js 22 or newer and Python 3. Tests run with simulated services.

```sh
npm ci
npm test
npm run dev
```

Open the [local finder](http://127.0.0.1:4173/finder.html). The server builds once and serves static files. Restart it after edits.

<details>
<summary>Hosted events and sponsor setup</summary>

Vercel runs `npm run build` and serves `dist`. Configure a private Blob store and set `FINDME_HOST_CODE` on the server. Keep the host address private. The browser resizes uploads to fit within 1,800 pixels per side. Each JPEG must fit the 3 MB limit.

Follow the [Linq setup](lib/linq/README.md#server-configuration) for messaging. For photo grouping, set `LUXOR_API_KEY` and `LUXOR_GROUPS_ENABLED=true` on the server. Each event allows three checks. The [experimental matching worker](worker/README.md) stays disabled for guest searches. Shelled Cloud was a development tool and needs no app credentials.

</details>

[Product brief](PRD.md) · [Matching design](docs/private-search.md) · [Cover art and credits](docs/cover.md) · [Face API licence](https://findme-shipmas.vercel.app/face-api-LICENSE.txt)

Built with help from Codex and Shelled Cloud.
