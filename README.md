# FindMe

The hackathon ends. Someone shares a Google Drive folder with 327 photos. You want the two of your team on stage.

Open the FindMe link to browse every shot. For a shortcut, send a selfie in Messages and get your photos back in the same chat. The organiser checks each selection before sending it. You can also use your browser.

**[Try the finder without an invite](https://findme-shipmas.vercel.app/finder.html)** · [Open an invitation](https://findme-shipmas.vercel.app/#join) · [Host an event](https://findme-shipmas.vercel.app/event.html)

[![FindMe home page with a glass camera over a Scottish loch at dusk](docs/images/findme.jpg)](https://findme-shipmas.vercel.app/)

## Try it on your device

The [photo finder](https://findme-shipmas.vercel.app/finder.html) needs no account or event code. Use only photos of adults who agreed to face matching.

1. Add a photo of yourself and a photo of an empty room.
2. Choose a **different** photo for your selfie. Pick a clear shot of just your face.
3. Tick the consent box and choose **Find my photos**. Check that only the photo of you comes back.

The first search downloads the face model. Your files stay in the browser. With a short video, you can tap a timestamp to jump to a possible match.

## How guests get their photos

[Host an event](https://findme-shipmas.vercel.app/event.html), enter a name and add an optional cover. Choose **Copy organiser link** and save it privately. Open it directly or paste it into **Previous event**. Older organiser codes still work.

Only organisers can add photos. Upload the files once and choose **Copy public link** or **Show QR**. Anyone with that link can browse and save every shot, including later uploads. Check that everyone pictured agrees before sharing. FindMe has no direct connection to Drive or Dropbox.

Guests can open the link directly or paste it into **Find my photos** on the homepage. They need no selfie to browse. A selfie is required for a personal selection. Keep the organiser page open to match requests.

| Open the invite | Request your photos | Save the selection |
| :---: | :---: | :---: |
| ![Find your event dialog with a field for the invitation link](docs/images/invitation.jpg) | ![Guest form asking for a name and selfie](docs/images/request.jpg) | ![Private gallery with a download button and expiry time](docs/images/gallery.jpg) |

*We used a sample event and the site's cover image to keep guest photos private.*

**By message** · Guests can start a private chat from their own phone. Linq requires the guest to message first. Use **Copy text message link** to share a direct route to Messages, or choose **Start by text** on the album page. Send the prepared `JOIN` message. It tells FindMe which event to search. If the draft is empty, use **Copy JOIN message**. Read the reply. If you agree, send `I AGREE Alex Smith` with your own first and last name in one text. Wait for FindMe to ask for a selfie. Only then send one JPEG or PNG by iMessage or MMS without a caption. SMS alone carries text.

**In the browser** · Anyone with an invitation can choose **Use a selfie in this browser**. Enter a name the organiser knows, select one or two selfies and consent to matching. Leave the request open to see the results.

The organiser’s browser compares new requests with the saved album index. It also checks new photos against active requests. The organiser verifies the guest in person and selects the shots to release. Messages delivers up to three photos at a time without a website link. For more photos, reply `MORE 2`, then `MORE 3` as prompted within ten minutes of approval. Browser guests can download individual files or a ZIP.

A separate one-photo test can send a match automatically to the registered phone. Regular events require approval for personal selections. Our automated tests simulate Linq. The full selfie exchange still needs a real phone test.

## Merry Shipmas London

| Challenge | What we built | Code and tests |
| --- | --- | --- |
| Linq · One Text Away | Guests can send a selfie and receive approved photos in one private chat. Sending `STOP` ends replies and revokes access. | [Messaging](lib/linq/README.md) · [Delivery tests](test/linq-consumer.test.js) |
| Luxor Agent Cloud | **Find similar shots** groups near duplicates in albums of 2 to 30 shots. The browser computes contrast and differences between shots. A temporary Luxor sandbox groups the scores without seeing photos or face data. | [Scoring](web/similarity.js) · [Sandbox](lib/shot-groups.js) · [Tests](test/shot-groups.test.js) |
| Shelled AI | We used Shelled Cloud to draft a test for revoked galleries. The old photo link returns a 404 while the organiser can still open the original. | [Revocation test](test/events.test.js#L161-L173) |

## How matching works

[Face API](https://github.com/vladmandic/face-api) describes each face with 128 numbers. In group photos, FindMe checks each face separately. With two selfies, it averages both distances to the **same face**. This prevents two people in a crowd from contributing to one match.

The [ranking code](web/descriptor.js) suggests photos with a distance below 0.51. Lower values mean a closer match. A match can be wrong. [Check accuracy](https://findme-shipmas.vercel.app/accuracy.html) with labelled photos to count false matches and missed appearances on your own device.

## Privacy and limits

| Feature | What to expect |
| --- | --- |
| Local finder | Up to 500 files, 40 MB each. JPG, PNG, WebP and browser-playable MP4, MOV or WebM clips up to 60 seconds. Sampling every two seconds can miss brief appearances. |
| Hosted album | Each event accepts up to 30 guest requests. Private Vercel Blob storage holds up to 500 resized photos, the optional cover and an [encrypted index](web/photo-index.js) for each photo. The organiser’s browser scans each photo once and loads the saved measurements when a selfie needs matching. It reuses them while the page stays open. Access ends after 24 hours. Storage cleanup can take longer. |
| Browser selfie | The selfie stays on your device. Your browser [encrypts the measurements](web/private-search.js) for the organiser. These measurements can identify you. |
| Chat selfie | Linq receives the image. After consent, FindMe downloads it, measures the face on the server and asks Linq to delete the attachment. Linq may retain media until deletion. FindMe stores the encrypted measurements and discards the selfie. |
| Matching | The organiser can use the guest’s measurements for up to an hour. Approval or withdrawal ends access and requests deletion. Reply `STOP` to stop messages or `DELETE` to withdraw. |
| Gallery | Anyone with the link can view it for up to an hour. **Revoke shared links** blocks album links, guest requests and personal galleries. People keep any copies they already saved. |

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

Vercel runs `npm run build` and serves `dist`. Configure a private Blob store and set `FINDME_HOST_CODE` and `FINDME_PRIVATE_ORIGIN` on the server. Set the origin to the exact HTTPS site address without a trailing slash. The server limits new events per day. Each event has its own private organiser code. The browser resizes uploads to fit within 1,800 pixels per side. Each JPEG must fit the 3 MB limit.

Follow the [Linq setup](lib/linq/README.md#server-configuration) for messaging. For photo grouping, set `LUXOR_API_KEY` and `LUXOR_GROUPS_ENABLED=true` on the server. Each event allows three checks. The [experimental matching worker](worker/README.md) stays disabled for guest searches. Shelled Cloud was a development tool and needs no app credentials.

</details>

[Product brief](PRD.md) · [Matching design](docs/private-search.md) · [Cover art and credits](docs/cover.md) · [Face API licence](https://findme-shipmas.vercel.app/face-api-LICENSE.txt)

Built with help from Codex and Shelled Cloud.
