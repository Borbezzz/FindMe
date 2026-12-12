<h1 align="center">FindMe</h1>

<p align="center">
  <strong>Find your event photos with one selfie.</strong><br>
  Get them in the same chat or download them in your browser.
</p>

<p align="center">
  <a href="https://findme-shipmas.vercel.app/"><strong>Open FindMe on Vercel ↗</strong></a>
  &nbsp; · &nbsp;
  <a href="https://findme-shipmas.vercel.app/finder.html">Try without an invite</a>
  &nbsp; · &nbsp;
  <a href="https://findme-shipmas.vercel.app/event.html">Host an event</a>
</p>

[![FindMe on desktop with options to find photos or host an event](docs/images/findme.jpg)](https://findme-shipmas.vercel.app/)

<p align="center">
  <a href="#the-alfrd-hackathon">Walkthrough</a> &nbsp; / &nbsp;
  <a href="#by-text">By text</a> &nbsp; / &nbsp;
  <a href="#in-your-browser">In your browser</a> &nbsp; / &nbsp;
  <a href="#for-organisers">For organisers</a> &nbsp; / &nbsp;
  <a href="#how-matching-works">Matching</a> &nbsp; / &nbsp;
  <a href="#sponsors">Sponsors</a> &nbsp; / &nbsp;
  <a href="#run-locally">Setup</a>
</p>

## The ALFRD Hackathon

The organiser shared **327 photos**. You want the ones of your team on stage. Where do you start?

Open the organiser’s link or scan the QR code. You can browse every shot without a selfie. To jump to your photos, choose **Start by text** or **Use browser**.

![ALFRD Hackathon on desktop with 327 photos and two ways to find your shots](docs/images/album.jpg)

*This desktop walkthrough uses the ALFRD cover and album size. Coloured tiles replace the photos. The example search returns four matches.*

<details>
<summary><strong>Have a link you need to paste?</strong></summary>

Open [Find my photos](https://findme-shipmas.vercel.app/#join), paste the full guest link and choose **Open event**.

![Find your event on desktop with a field for the guest link](docs/images/invitation.jpg)

</details>

### By text

1. **Join the event.** Choose **Start by text** and send the prepared `JOIN` message. If the draft is blank, choose **Copy message** and paste it into the chat.
2. **Give consent.** Read the reply. If you’re 18 or older and agree, send `I AGREE` with your first and last name in one message. For example, `I AGREE Alex Smith`.
3. **Wait for the selfie prompt.** Send one clear JPEG or PNG by iMessage or MMS, without a caption. Complete these steps within ten minutes.
4. **Save your photos.** FindMe sends all your matches automatically, up to 40 photos per message. You don’t need to reply for the rest.

![Example desktop conversation. Alex joins, consents, sends a selfie and gets all four matches in one message.](docs/images/automatic-delivery.jpg)

*This [simulated chat](test/linq-consumer.test.js) uses labels in place of photos and hides the invitation code.*

<details>
<summary><strong>Did the organiser send a text message link?</strong></summary>

Choose **Open Messages** and send the prepared message. This link lets you request matches without opening the whole album. Use the number on your own invitation.

![ALFRD text invitation on desktop with Open Messages, Copy message and the three steps before matching](docs/images/text.jpg)

</details>

### In your browser

| 01 &nbsp; Add a selfie | 02 &nbsp; Save your matches |
| --- | --- |
| ![Desktop selfie picker over the ALFRD album](docs/images/request.jpg) | ![Four sample matches and Download all in the desktop gallery](docs/images/gallery.jpg) |
| Choose **Use browser**. Add one clear selfie and an optional second angle. Review the terms and choose **Find my photos**. | Leave the page open. Results appear automatically. Select a photo to save it or choose **Download all** for a ZIP. |

Your selfie stays on your device. Your browser sends encrypted face measurements to the organiser’s device for comparison.

> [!TIP]
> **No event link?** Try the [local finder](https://findme-shipmas.vercel.app/finder.html) with a photo of yourself and one of an empty room. Use a different photo as your selfie. Only the photo of you should appear. The files stay in your browser.

## For organisers

Before uploading, confirm that everyone pictured is an adult and agrees to face matching, storage and sharing.

| 01 &nbsp; Create the event | 02 &nbsp; Add the photos |
| --- | --- |
| ![Desktop event form with the ALFRD Hackathon name and cover](docs/images/create.jpg) | ![Desktop upload form with 327 files selected](docs/images/upload.jpg) |
| [Host an event](https://findme-shipmas.vercel.app/event.html), enter a name and optionally add a cover. Choose **Create event**. Save the **organiser link** privately. | Open **Add photos**, review the terms and select your files. Choose **Upload photos**. Your browser scans each photo once. |

### 03 &nbsp; Share the right link

![The ALFRD organiser dashboard on desktop with sharing controls, 327 indexed photos and automatic matching](docs/images/host.jpg)

| Choose | Who gets access |
| --- | --- |
| **Copy public link** or **Show QR** | Anyone with the link can browse and save every photo, including later uploads. |
| **Copy text message link** | Guests can request their matches in Messages without seeing the full album. |
| **Copy organiser link** | Anyone with this link can manage the event. Keep it private. Use **Previous event** to reopen it. |

**Keep the organiser page open** while guests search. To close the tab after uploading, run the [local matcher](worker/README.md) on your computer. Keep the computer awake and online. FindMe sends likely matches automatically without manual review.

---

## How matching works

1. **Index the album.** The organiser’s browser uses [Face API](https://github.com/vladmandic/face-api) to describe each detected face with 128 numbers. It [encrypts the measurements](web/photo-index.js) before saving them alongside the resized photos in private Vercel Blob storage.
2. **Measure the selfie.** A browser guest’s device handles this step locally. For a text request, [FindMe’s server](lib/linq/face.js) measures the face after consent. Both paths [encrypt the measurements](web/private-search.js) for the organiser.
3. **Compare faces.** The organiser’s device checks each face separately. With two selfies, it averages both distances to the **same person** in a group. Each photo keeps its closest match.
4. **Return the results.** FindMe sorts matches by distance. Guests get the photos in chat or a download page in their browser. If nothing qualifies, FindMe says so.

### Why we chose 0.42

**0.42 worked best in our synthetic cutoff tests.** We tightened the previous limit of 0.51 after unrelated photos got through. Lower distances mean closer matches. A distance of 0.42 does **not** mean 42% confidence.

| Cutoff tested | Which sample distances passed? |
| --- | --- |
| 0.40 | None |
| **0.42** | **0.419** |
| 0.45 | 0.419 and 0.420 |
| 0.51 | 0.419, 0.420 and 0.450 |

Only **0.42** kept the close example and rejected both borderline examples. The [matcher](web/descriptor.js) requires a distance **strictly below** the cutoff. A separate 0.51 check tests whether two selfies agree.

These [tests](test/match.test.js) check the boundary. They can’t tell us how often FindMe gets real photos right. A stricter cutoff can miss genuine appearances. [Check accuracy locally](https://findme-shipmas.vercel.app/accuracy.html) with labelled photos to count false matches and missed shots.

## Sponsors

| Merry Shipmas London | What we used it for | Explore |
| --- | --- | --- |
| **Linq** · One Text Away | Linq carries the guest’s first message, consent, selfie and photo replies. FindMe checks the recipient before each delivery. | [Chat flow](lib/linq/direct.js) · [Delivery tests](test/linq-consumer.test.js) |
| **Luxor Agent Cloud** | **Find similar shots** groups near duplicates in albums of 2–30 photos. A temporary sandbox receives comparison scores. Photos and face measurements stay out of Luxor. | [Scoring](web/similarity.js) · [Sandbox](lib/shot-groups.js) · [Tests](test/shot-groups.test.js) |
| **Shelled AI** | We used Shelled Cloud to draft a test for revoked galleries. The old link returns a 404 while the organiser retains the original. | [Revocation test](test/events.test.js#L161-L173) |

Vercel hosts the site, runs the event and messaging APIs, and stores event files in a private Blob store.

## Privacy and limits

Face measurements can identify you. Matching can return the wrong person. Read the [terms](https://findme-shipmas.vercel.app/terms.html) before using FindMe.

| Feature | Limits and controls |
| --- | --- |
| Event album | Up to 500 photos and 30 guest requests. Access ends after 24 hours. Storage cleanup can take longer. |
| Selfie search | Matching access lasts up to one hour. Completion or withdrawal ends access and starts cleanup. |
| Messages | Linq receives the selfie. FindMe discards its copy and requests deletion from Linq. Linq may retain the file until deletion. Send `STOP` to end messages or `DELETE` to withdraw. |
| Results | Anyone with a results link can view it for up to one hour. **Revoke shared links** disables guest links and galleries. People keep saved copies. |
| Local finder | Up to 500 files, 40 MB each. Use JPG, PNG, WebP or browser-playable MP4, MOV and WebM clips up to 60 seconds. Sampling every two seconds can miss brief appearances. |

## Run locally

Use Node.js 22 or newer and Python 3. Tests simulate external services.

```sh
npm ci
npm test
npm run dev
```

Open the [local finder](http://127.0.0.1:4173/finder.html). The development server builds once and serves static files. Restart it after edits.

<details>
<summary><strong>Configure hosted events and sponsor services</strong></summary>

Vercel runs `npm run build` and serves `dist`. Configure a private Blob store. Set `FINDME_HOST_CODE` and `FINDME_PRIVATE_ORIGIN` on the server. Use the exact HTTPS origin without a trailing slash.

The server limits new events per day. The browser resizes uploads to fit within 1,800 pixels per side. Each JPEG must fit the 3 MB limit.

Follow the [Linq setup](lib/linq/README.md#server-configuration) for messaging. For photo grouping, set `LUXOR_API_KEY` and `LUXOR_GROUPS_ENABLED=true` on the server. Each event allows three checks. The [experimental sandbox matcher](worker/README.md#experimental-descriptor-worker-and-luxor-adapter) stays disabled for guest searches. Shelled Cloud needs no app credentials.

</details>

[Product brief](PRD.md) · [Matching design](docs/private-search.md) · [Cover art and credits](docs/cover.md) · [Face API licence](https://findme-shipmas.vercel.app/face-api-LICENSE.txt)

## Licence

FindMe's own code is available under the [MIT Licence](LICENSE).

Built with help from Codex and Shelled Cloud.
