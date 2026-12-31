# Nyx Media

An OpenCode Rune plugin for the Nyx media providers: reAPI, CometAPI, BeatAPI and
OpenCode's own connected providers (images and video, no key). Gemini, OpenAI and the rest are connected in OpenCode.
It stores API keys, builds provider requests, checks a key with one free network call, enters the keys in
**Settings › Nyx Media**, and can create a media job and check its status. Creating a job is the only part
that spends money. By default nothing is spent until the user presses **Generate** on the job's approval card
(see [Approval card](#approval-card-090)); turn **Approve each generation** off in Settings and the old guard
returns, refusing the call unless it passes `confirmSpend: true`.

**Platform:** Windows only (downloads use `curl.exe` and `nyx-fetch.exe`, deleting uses the Windows Recycle
Bin), on the official OpenCode Rune app with JavaScript plugins (contract 1.22). Current version: **0.25.3**
(see [CHANGELOG.md](CHANGELOG.md)).

## Installation

```sh
opencode plugin add github:anak1n-twelf/rune-nyx-media#main
```

With `#main`, OpenCode Desktop checks for updates at startup and every 24 hours, installs a newer version and
reloads the plugin. Remove it with `opencode plugin remove github:anak1n-twelf/rune-nyx-media#main`.

Before installing, remove any manual copy: the zip folder `%APPDATA%\rune-opencode\plugins\nyx-media` or a manual
clone. If both are present, OpenCode loads the local copy without any error, and the package and its updates
are not used until that copy is removed.

1. Open Rune, go to **Settings › Extensions › Plugins**, enable Nyx Media and accept the one-time **Enable plugin**
   prompt (or press **Reload**).
2. Paste your provider keys in **Settings › Nyx Media** (below).
3. Optional, only if your network blocks reAPI's file host: install the ECH downloader once (see
   [ECH downloader](#ech-downloader-nyx-fetch-030)). `opencode plugin add` does not install `nyx-fetch.exe`;
   without it downloads use `curl.exe`, and a download proxy set in Settings › Nyx Media also covers filtered
   networks.

### Manual install (zip)

Download `nyx-media-*.zip` from the [latest release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest)
and extract the `nyx-media` folder to `%APPDATA%\rune-opencode\plugins\nyx-media\` (copy it, or make a junction
to a clone). Rune finds it through `plugin.toml`, whose `entry` is `init.js`. In Rune, go to
**Settings › Extensions › Plugins**, press **Reload**, accept the one-time **Enable plugin** prompt and paste your
provider keys in **Settings › Nyx Media** (below). The optional ECH downloader works the same as above.

No npm install is needed.

## Entering the keys

Settings › Nyx Media has four tabs: Providers, Models, Downloads and General. **Providers** lists reAPI, CometAPI,
BeatAPI, the voice providers, OpenCode and your own provider, with the balance of those that report one. OpenCode is always under
*Ready to use* and has no key field: it uses the providers you already connected in OpenCode. Pressing any other
provider opens:

- a **secure field**: paste the key once and press **Save** (or Enter). It is trimmed
  and validated, written to the OS keyring as `nyx.<provider>.apiKey`, and the field is
  cleared. The key is never shown again, and an error line appears if the write fails.
- **Get a key**, a link to the provider's page, while no key is stored. A provider with a key is listed under *Ready to use*.
- **Delete**, which asks for confirmation and then removes the key from the keyring and reloads the status.
- **Check**, which validates the stored key with one free, read-only GET (below) and shows the status and
  its note. This is the only button that sends a key anywhere. Check uses the host Http service
  (`ctx.GetService("Http")`), with global `fetch` only as a fallback.

**General** holds three switches:

- **Approve each generation** — on by default; shows the approval card before anything is charged, for the composer and the agent.
- **Show the Nyx Media pill above the composer** — on by default (`showComposerPill`). Turning it off hides the
  `nyx-media` composer pill at once, without a restart, while the commands, composer + menu and panel stay
  available.
- **Show the Nyx Media running indicator in the composer toolbar** — on by default (`showComposerToolbar`).
  Turning it off hides the **Nyx: N running** composer toolbar control at once, without a restart, while jobs
  keep running and the panel stays available; the control still appears only while jobs run.

Without the Secrets service the page shows one line saying the OS keyring is unavailable, and no key field.
This page is the only way to enter a key: no chat tool accepts one, so a key never passes through the chat or
the model provider. The chat tools read the same keyring entries.

## Tools
- `nyx_media_key_status(provider)` — `{ provider, configured }`.
- `nyx_media_delete_key(provider)` — asks for confirmation in an app dialog, then removes the stored key (returns `deleted: false` with a note if declined or still waiting).
- `nyx_media_build_request(provider, kind, model, prompt, options)` — pure: returns
  `{ method, url, headers, body, poll }` with `Authorization: Bearer <redacted>`.
- `nyx_media_check_key(provider)` — validates the stored key with **one free, read-only GET**
  (`reapi` `/balance`, `cometapi` `/api/usage/token/`, `beatapi` balance). Returns
  `{ provider, configured, status, ok, note }`, or `{ provider, configured: false }` with no request when no key
  is stored. 15 s timeout, never retried, and the key is never returned.
- `nyx_media_generate(provider, kind, model, prompt, options, confirmSpend?)` — with **Approve each generation**
  on (the default) it sends nothing: it validates the request and returns `{ provider, model, kind, draftId,
  status: "awaiting_approval", card, note }` at once, and the job is created only when the user presses
  **Generate** on the card (see [Approval card](#approval-card-090)). With approval off, `confirmSpend` must be
  the boolean `true` — a missing or non-true value is refused before anything is sent — and the call creates
  **one** billable job, returns `{ provider, model, jobId, status, note, watching, card }` at once, and the job
  is watched in the background (below). Either way the POST is never retried, the request headers and body are
  never returned, and only a model that has a poll (reAPI, or a CometAPI job model) is accepted.
- `nyx_media_job_status(provider, jobId, model?)` — **one** GET, no loop and no wait. Maps the provider status
  to `completed`, `failed`, `processing`, `queued`, `modal` or `other`. A completed job returns its artifact
  URLs (reAPI `output.image_urls`, `video_urls`, `audio_urls`, `tracks[].url`) and `usage.credits` when present,
  and saves its files to the download folder unless `download: false` is passed. `model` is required for CometAPI, whose poll URL is per model family, and a `jobId`
  outside `[A-Za-z0-9._-]`, longer than 200 characters or made only of dots is refused before any request.
- `nyx_media_download(urls | provider+jobId, name?)` — saves artifact URLs, or looks a job up first.
- `nyx_media_styles(name?, code?, sv?)` — lists the saved Midjourney `--sref` styles, or saves one. Local only.
- `nyx_media_catalog(provider?, kind?, model?, editing?)` — models, their options and what each costs. Local only.
- When a generation an agent asked for finishes, the agent gets a message in its chat (`agentNotice`, on by default) and the
  photos show under its reply (`chatGallery`, on by default). Both are in Settings > General.
- **Design while generating** (0.25.0): `chatStyle` chooses how a generation looks in the chat and the panel: `dots` (default), `line`, `thumbs`,
  `mist`, `outline` or `card`. It is in Settings > General too.
- **Videos and full screen** (0.19.0): videos show in the chat too and play in place, from the saved file. *Full screen*
  opens the viewer in the app's own full-screen dialog; the arrow keys go on to the next photo or video and Escape leaves.
- `nyx_media_pending(waitSeconds?, onlyWatching?)` — lists watched and finished jobs; free, no provider call.
- `nyx_media_watch(provider, jobId, model?, kind?)` — watches a job that already exists.

## Midjourney styles and follow-ups (0.16.0)
- **Styles** (`--sref`): the panel's Styles screen shows the codes you saved and the ones it finds in your own images,
  each with a picture. **Use** opens it in the composer, **Random** asks for a new one, and its code is kept when the
  image is ready. The composer's Style icon has the same styles, with the strength (`--sw`, 0 to 1000).
- **Use as style** takes a finished image as the style of the next one (`sref`, an https URL). The provider keeps
  its links for about 30 days, so only codes are saved as styles.
- **Continue this image**: vary, upscale, zoom, pan, re-roll or animate one of the four images. Each one becomes a draft
  that shows its price and waits for **Generate**.
- Reference images can be a style, a character or a depth map.

## Image models on reAPI
Midjourney and Midjourney V9 (`midjourney-v9`: imagine, upscale, variation, reroll, describe), the gpt-image family, Nano Banana 2.1 and 3, Seedream 5.5 and 5.0 Pro, FLUX 3.1, FLUX Kontext Pro and Max,
Qwen Image 3.0 and Pro, Grok Imagine 2.0, Muse Image 2, MAI Image 2.7, MiniMax H3 and Z-Image Pro. Their options come
from the provider's own model pages; an option a model does not document is refused before anything is sent.

## OpenCode provider
`opencode` generates images and video with the providers already connected in OpenCode (for example `opencode`,
`google` or `openrouter`). It stores no API key: requests go through the host `Server` service
(`ctx.GetService("Server").RequestAsync`) to the local OpenCode server, so the user's OpenCode connections pay and
no key is ever asked for or sent by the plugin. The model id is `providerID/modelID`; everything after the first
slash is the model id, so `openrouter/google/gemini-3-pro-image-preview` means provider `openrouter` and model
`google/gemini-3-pro-image-preview`.

- **Models:** two free GETs (`/api/model?types=image` and `/api/model?types=video`), refreshed at startup and with
  **Refresh** on the OpenCode page in Settings. Only enabled models are listed; each entry shows only the controls
  its server capabilities allow (`aspect_ratio`, `resolution`, `image_urls` for images; plus `duration`, `sound`,
  `first_frame_image` and `last_frame_image` for videos).
- **Images:** one POST to `/api/experimental/generate/image`; the base64 images come back in that answer and are
  written like any other generated file. Reference images may be base64, a public HTTPS URL or a local path; URLs
  and paths are read into base64 before the call.
- **Videos:** one POST to `/api/experimental/generate/video` answers with a `video_...` id; the background watcher
  polls `/api/experimental/generate/video/{id}`. When it finishes, each blob's bytes are fetched by running the
  local `opencode-cli.exe api GET /api/experimental/blob/<id>/content` through the host Process service (no bytes
  travel through `RequestAsync`, which returns text), checked against the blob size and then saved as the video.
- **Errors:** a 401 says OpenCode is not signed in, a 404 that this OpenCode has no such route or model, a 422
  that the provider refused it. A timeout, 5xx or answer without a usable id marks the job unknown and says it may
  have been charged; nothing is retried.
- **No key:** `nyx_media_key_status` reports `{ configured: true, mode: "opencode" }`, `nyx_media_check_key` reads
  the model list without a key, and OpenCode has no balance. The OpenCode page in Settings says in one line that
  Gemini, OpenAI and the rest are connected in OpenCode's Settings > Providers.

## Generation
Generation is two short calls, because the host cuts a tool call at 30 to 45 s:

1. With approval on (the default) `nyx_media_generate` stops at a draft card and sends nothing; pressing
   **Generate** on the card sends exactly one POST, reads the job id from the answer and the same card follows
   the job from there (see [Approval card](#approval-card-090)). With approval off,
   `nyx_media_generate(..., confirmSpend: true)` sends exactly one POST at once and returns immediately: the
   spend guard is the `confirmSpend` boolean, and missing, `false` or `"true"` sends nothing at all. Either
   way a model the builder does not know is refused. A model that answers in the POST (the CometAPI
   openai-image family and gemini-nano-banana-3) has no job to check: its files are saved as soon as it answers.
   A reAPI model id is accepted with or without its catalog prefix: `reapi-gpt-image-2.6-flare` and
   `gpt-image-2.6-flare` both send the vendor name `gpt-image-2.6-flare` in `body.model`.
2. `nyx_media_job_status(provider, jobId, model?)` sends exactly one GET to that job's poll URL and maps the
   status. Call it again for a new state; it never loops and never waits. A completed job returns its URLs and
   its files are saved (pass `download: false` to get only the URLs).

The agent rarely needs step 2: `nyx_media_generate` also starts the background watch, which polls the job,
saves the files and notifies when it ends.

If the create call times out, gets a 5xx or answers without a job id, the error says so plainly and the job is
stored as **Not confirmed** (`unknown`): the provider may still have created and charged it. Nothing is retried
automatically, and Retry on it asks for confirmation first.

The plugin calls the providers **directly** from the host's Http service (`ctx.GetService("Http")`), with
`fetch` only as a fallback. The host Http path sends the HTTP method and the body: a string as `body`, a JSON
object as `json`. No intermediate server is involved.
The key is sent as the `Authorization` header and is scrubbed from every returned string; no answer body or
header is ever returned.

## Music (Suno via reAPI)
`nyx_media_build_request` also accepts `kind: "music"` for `reapi` only, with model `suno-music` (a song:
`version` `V6`/`V6_MINI`/`V6_WILD`, `custom_mode`, `instrumental`, plus style, title, lyrics, persona and
weights) or `suno-sounds` (a sound: `prompt`, loop, tempo, key). The builder itself sends nothing: it returns
the `POST https://reapi.ai/api/v1/audio/generations` body and the `GET /tasks/{id}` poll. `nyx_media_generate`
creates a Suno job — after **Generate** is pressed on its approval card, or at once with approval off and
`confirmSpend: true` — and `nyx_media_job_status` reads it. CometAPI, BeatAPI and OpenCode are refused for music because none has a music model, V4 and V5
are refused because upstream fails for them, and a finished job always returns two tracks, with
`output.audio_urls[]` index-aligned with `output.tracks[]`. The poll budget is 1800 s per song and 900 s per
sound.

## Voice: ElevenLabs, Grok and Fish Audio (0.21.0)

The text is read aloud word for word. Each provider is one entry of the table in `lib/speech.js`: address, sign-in, models with
their price per 1,000 characters, options, balance and voice list.

| Provider | Models | A voice is needed |
|---|---|---|
| `elevenlabs` | `eleven_v4`, `eleven_v3`, `eleven_multilingual_v2`, `eleven_flash_v2_5` | Yes |
| `xai` (Grok) | `grok-tts` | No |
| `fishaudio` | `s3-pro`, `s3-pro-free`, `drama-3` | Yes |

- **In the composer:** choose Voice, write the text and pick a voice; the list has a search and a sample of each voice.
- **Keys:** the ones saved in the Bots plugin are used when there is none here (`lib/bots-keys.js`). One pasted here comes first.
- **For the agent:** `nyx_media_voices` lists them, and its `id` goes in `options.voice` of `nyx_media_generate` with kind `speech`.
- The answer is the audio itself, so there is no job to poll. One that is cut half way is marked as maybe charged and is never
  sent again by itself.

## Your own provider (0.22.0)

`custom` is any image server that works like OpenAI's: a service, a gateway or a program on this computer. Settings asks for:

- **Address**, up to the version: `https://example.com/v1`. http is accepted only on this computer or the local network.
- **Models**, their exact names separated by commas.
- **API key**, optional. It is tied to the address: another address deletes it.

Nyx sends `POST <address>/images/generations` with the prompt and, if chosen, `size`; **Check** is a free
`GET <address>/models`. Text to image only: no references, video or voice. Its prices are not known, so the approval shows none.

## Video models

| Provider | Models |
|---|---|
| reAPI | `doubao-seedance-2.5-face`, `seedance-2-6`, `seedance-2-6-flash`, `muse-video-2`, `veo3.1-fast`, `veo3.1-fast-official`, `veo3.1-quality-official`, `kling-4-5-preview`, `kling-3-0` |
| CometAPI | `seedance-2-5`, `seedance-2.6` (upcoming; alias `seedance-2-6`), `veo3.1`, `veo3.1-fast`, `minimax-h3`, `minimax-h3-max`, `kling-4.5`, `kling-*` |
| BeatAPI | `muse-video-2`, `seedance-2.6-flash`, `happywan`, `kling-v4.5-preview` (480p is a draft) |

BeatAPI images: `mj-v9` (Midjourney V9) and `muse-image-2`.

## Status

- **Tested live in OpenCode Rune:** the Settings page, key storage and Check, balances, the approval card,
  cancelling a draft, the side panel views, complete jobs with reAPI Midjourney, GPT Image and Suno (files
  saved through both `curl.exe` and `nyx-fetch`), and a CometAPI Seedream job.
- **Built from the provider documentation and covered by tests, not yet run against the live API:** the other
  video models, Flux on CometAPI and Nano Banana. Some request fields are marked UNVERIFIED in
  `lib/providers.js`. If one fails, please open an issue with the error the tool returned (never your key).
- A finished CometAPI Seedream job can report that no file was saved; the links stay in `nyx_media_pending`.

## Check
`node test/download.test.js` — downloads, nyx-fetch order, folder rules, size cap, the `NYX_BASE_*` guard.
`node test/watch.test.js` — the background watcher: budgets, errors, history limit, resume.
`node test/approval.test.js` — the approval card: a draft with nothing sent, an unknown model and a missing key
refused before any draft, approval off with and without `confirmSpend`, and Generate sending exactly one POST.
`node test/panel.test.js` — the side panel and chat card states, open/reveal, references, memo and virtual list.
`node test/overhaul.test.js` — HTTP/bytes failures, unknown outcomes, Kling/Flux shapes, download secrets,
  save retries and multi-window claims.
`node test/build-request.test.js` — the request builders, no network.
`node test/check-key.test.js` — the key check against a local 127.0.0.1 mock: 200, 401, timeout, redaction.
`node test/opencode.test.js` — the OpenCode provider against a fake Server service: model list, one POST per
  call, error messages, unknown outcomes, video status, blob download, catalog entries and the keyless tools.
`node test/settings.test.js` — the Settings page with `@opencode/plugin` and `@opencode/ui` stubbed and an
in-memory keyring: the page id, three secure fields, Save, the refusal, Delete, the missing-keyring line.
`node test/music.test.js` — the Suno builders: a custom song, an inspiration song, an instrumental without a
prompt, the refused V5, the caps, the sounds model, the two providers without music, the persona pair.
`node test/generate.test.js` — the generation path against the local mock: the spend guard (missing, false,
string), an unknown model, one POST with the Authorization header, a 500 not retried, a create without an id,
one status GET and the status map, the refused `../x` jobId, and no key in any result or error.
`node test/actions.test.js` — gallery wiring: reference insertion and clipboard fallback, the edit dialog
creating an approval draft with nothing sent, the 16-reference limit, the commands/pill/menu entries, the
composer + menu, `@img:` mentions, the composer toolbar slot, and `App.Route()` session selection.
`node test/catalog.test.js` — `lib/catalog.js` and `lib/presets.js` against every builder: control lists,
reference limits, and every available preset building for every representative image model.
None of them needs an npm install, a real key or a provider. `NYX_BASE_REAPI` and
`NYX_BASE_COMETAPI` exist only so the test can point the wrapper at the mock: only an `http://127.0.0.1`,
`localhost` or `[::1]` URL is accepted, so they can never send a key to another host.

## Downloads and balance (0.2.0)

- `nyx_media_job_status` saves a completed job's files to the download folder (default `Downloads\nyx-media`, set in Settings › Nyx Media). Pass `download: false` to skip. `nyx_media_download` saves any artifact URLs, or looks a job up first.
- Files are written by `nyx-fetch` or `curl.exe` through Rune's Process service. No API key or other credential is sent to a file server. The proxy travels to curl on stdin, not in its command line.
- Some networks cut the TLS connection to reAPI's artifact host `file.deepytb.com` by its server name (SNI). Only clients with ECH, such as Firefox, get through; curl, Node and Rune's Http do not. For those networks, set a **download proxy** (an http forward proxy you control) in Settings: it is used only for that host. The proxy URL is kept in the keyring.
- Settings shows the reAPI and CometAPI balance (one free GET), with Refresh. It also refreshes after Check and whenever a job completes. CometAPI's balance is read from `GET https://api.cometapi.com/api/user/self/stats` (field `data.balance`). That endpoint needs a **personal access token** with Usage → View, not the API key: create it in Console → Personal Settings, paste it in the "Usage token" field under CometAPI in Settings, and it is stored as `nyx.cometapi.usageToken` in the keyring. The token goes in the Authorization header raw, without `Bearer`.

## ECH downloader, nyx-fetch (0.3.0)

Since 0.3.0 the plugin downloads through **nyx-fetch**, a small client that ships as source in `tools/nyx-fetch` (Rust, rustls with aws-lc). It hides the server name with TLS Encrypted Client Hello, as Firefox does, so a network that filters `file.deepytb.com` by name no longer needs a proxy.

- What it does: it reads the site's ECH config from its HTTPS DNS record through DNS-over-HTTPS (`cloudflare-dns.com`), then connects with TLS 1.3 and ECH. It checks the certificate against the Windows trust store and has no switch to turn that off. It sends a bare GET with no credential, and writes the file as `<name>.part` before renaming it. Sites with no ECH record get plain TLS.
- How to install (once): run the command below. It needs Rust (rustup, MSVC toolchain with the Visual Studio Build Tools), CMake and NASM, and puts the program in `%LOCALAPPDATA%\Programs\nyx-media\nyx-fetch.exe`. The plugin looks there when your Downloads folder is inside your user profile (`C:\Users\<you>\...`); otherwise put `nyx-fetch.exe` in a folder on PATH. `opencode plugin add` does not build or install it: either copy the `nyx-fetch.exe` attached to the [latest release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest) into `%LOCALAPPDATA%\Programs\nyx-media\` or run the command below from the `nyx-media\tools` folder of the package, the zip or a clone. The program stays in `%LOCALAPPDATA%\Programs\nyx-media\`, outside the plugin folder, so updates keep it.
- Privacy: to read the ECH config, nyx-fetch asks Cloudflare's DNS-over-HTTPS resolver for the file host's name (for reAPI, `file.deepytb.com`). Nothing else is sent to Cloudflare.
- Files larger than 2 GiB are refused, by nyx-fetch and by curl (`--max-filesize`).
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools\install.ps1
  ```
- Order of attempts: nyx-fetch first. If nyx-fetch is not installed, `curl.exe` runs. If nyx-fetch was cut and a proxy is set, curl retries through the proxy. Each saved file reports `via` (`ech`, `curl` or `proxy`) and `ech: true` when ECH was accepted.
- Verified on 2026-12-04 on the filtered network: the 1.2 MB test image came down in 1.6 s with ECH accepted, and the same request without ECH was cut.

**If downloads fail again:**
- Check that `%LOCALAPPDATA%\Programs\nyx-media\nyx-fetch.exe` exists (or `nyx-fetch.exe` on PATH); reinstall it with `powershell -ExecutionPolicy Bypass -File tools\install.ps1` from the zip, a clone or the package's `nyx-media\tools` folder.
- Run it by hand against the failing URL: `nyx-fetch.exe -o C:\full\path\file.png <url>`. On success it prints one line, `<status> <bytes> <content type> <ech>`, whose last field is `accepted` when ECH was used and `off` when the site publishes no ECH record (plain TLS).
- The order is `nyx-fetch`, then `curl.exe` when nyx-fetch is not installed, then `curl.exe` through the proxy when nyx-fetch's connection was cut and a proxy is set. Any other nyx-fetch error is reported as is. Each saved file reports `via` (`ech`, `curl` or `proxy`) and `ech: true` when ECH was accepted.
- Never disable certificate verification.

## Background job watch (0.4.0)

A generation job is no longer something the agent has to poll. `nyx_media_generate` registers the job it creates, and a task of the host (`task.spawn` and `task.wait`, no CPU spent waiting) checks it in the background: every 3 s for the first 30 s, every 6 s until 2 minutes, then every 15 s. When the job is **completed** the plugin saves the files (same downloader as above), refreshes the balance, and shows a system notification (`Notifications.Notify`, with the user's sound) plus a toast. A **failed** job, a job that is still not done after 15 minutes (image), 45 minutes (video) or 30 minutes (music), or eight permanent errors in a row (HTTP 400, 401, 403, 404 or 410), stop the watch with the reason in the notification. A transient error (no answer, HTTP 5xx or 429) is retried every 15 s until the job's time budget runs out.

- `nyx_media_pending` lists the watched and finished jobs, newest first. It is free and calls no provider. `waitSeconds` (0 to 20) waits for a watching job to finish before answering, so an agent can wait in a few short calls. `onlyWatching` hides the finished ones.
- `nyx_media_watch` starts watching a job that already exists (any `provider` and `jobId`, plus `model` for cometapi), for jobs created before 0.4.0.
- The list is kept in the store value `jobs` (a JSON string with the newest 3,000 jobs, or about 4 MB of them; a job still being watched and a favorite are never dropped), so a restart of the app resumes the jobs still being watched. A job that finished while the app was closed is found completed on the next poll and saved then, even when its time budget ran out meanwhile: it is always polled once more before it is given up.
- The watch only reads status and downloads; it never creates a job and never spends credits. Without the host's `task` there is no watcher: `nyx_media_generate` works as before and `nyx_media_pending` says so.
- UNVERIFIED in Rune (tested only with the host stubbed and a simulated clock): that `task.wait` and the notification and toast services behave as the type definitions say, and that the watch keeps running when the window that created it is hidden.

## Side panel with job cards (0.5.0)

`lib/panel.js` adds a **Nyx Media** side panel (also in the + menu and the command palette) with one card per job, newest first. A new job opens it, behind the current tab when the side region is already open. A press on a picture opens it in a layer over the gallery, with the arrows, the count and Details, favorites, Full screen and Close controls.

- **While a job runs** the card is a skeleton the shape of the result (the `size` or `aspect_ratio` of the request): a field of cells that lights up as the job advances, the percentage, a shimmering line ("Creating your image…") and the elapsed time. A song shows two track rows with a moving waveform. The percentage is the provider's own when it reports one (CometAPI video). Otherwise, as with Midjourney on reAPI, it is an estimate marked `~`, learned from the same model's finished runs, and it never says 100 % before the provider does. The animation runs ten times a second only while a job runs and the panel is on screen.
- **When it finishes** the same card fills in: the saved image read from disk (`Images.LoadLocal`, so the filtered CDN does not matter; a press opens the app's image viewer), each MP3 as a track with Play and Show in folder, or the video with Play. Under it: the model, the prompt, the provider and the run time, and the cost (reAPI: credits × $0.001). Press the text of a card, or **Details**, to open the detail section.
- **A failed or stopped job** shows the reason in a tinted box.
- Actions on hover: show in folder, copy the job id, remove the card (the files stay). The trash button in the header removes every finished card.
- `node test/panel.test.js` checks every card state with a recording stub of `@opencode/ui`.
- UNVERIFIED in Rune: how the cards look, the sweep's motion, and `Images.LoadLocal` on the saved files.

## Chat cards and file deletion (0.6.0)

**The card in the chat.** `nyx_media_generate` and `nyx_media_watch` still return a `card` field with a fenced
` ```nyx-media ` block, and the plugin registers a renderer for it. Current Rune builds only hand plugin renderers
the ` ```ui ` fence, so that block would show as plain code: the tool notes tell the agent **not** to paste it. The
live card and the approval buttons are in the side panel, which comes to the front for a draft; the finished images
reach the chat when the agent reads the saved files, and Rune shows them in the conversation.

**Delete files, dismiss, clear.**

- **Delete files** on a finished card opens an inline confirmation: *Move N file(s) to the Recycle Bin?* with **Move to Recycle Bin** and **Cancel**. Nothing is erased: Windows moves the files to the Recycle Bin.
- Every path must sit inside the download folder. One path outside it (a `..` segment, a sibling with the same prefix, an empty folder) refuses the whole request and nothing is deleted.
- A file that is already gone (deleted by hand, for example) is skipped, so the rest can still be moved.
- The download folder cannot be a drive root such as `C:\`, so deletion always stays inside a dedicated folder.
- The card leaves the list only after the deletion reports success. A refused or failed deletion keeps the card, so files that are still there are never shown as gone.
- **Remove from the list** takes a finished card out and leaves its files on disk. The header **Remove finished jobs** (`outline-trash`) asks first in an inline row (*Remove N finished?* with **Remove** and **Cancel**) and then offers **Undo**; favorites and jobs still being watched stay.
- **Rebuild from folder** (in both empty states and Settings › Nyx Media › Downloads) scans the download folder and adds completed `local` jobs for media files no job references yet; it also runs once at startup when the list is empty and a download folder is set.
- Other hover actions: **Show in folder**, **Copy job id**, and Play / Show in folder for each track.

## Panel views, filters and session scope (0.7.x)

**Five views.** The header has five icon toggles:

| View | Icon | Layout |
|---|---|---|
| Cards | `view-cards` | one full card per job, newest first (the default); side by side at full screen |
| Grid | `view-grid` | square thumbnails: two columns, three from 520 pt of panel width, more at full screen |
| Mosaic | `view-mosaic` | large pieces among small ones in symmetric blocks, without gaps, never stretched |
| Showcase | `view-showcase` | one large picture and a strip of the others; the arrow keys go on |
| List | `bullet-list` | compact rows with a state dot, kind icon, prompt and time; two across at full screen |

**Kind filters.** Chips under the header count what is in scope: *Everything N*, *Images N*, *Video N*, *Music N*. Only kinds with at least one job are offered, so an empty filter is never shown. The selection is remembered.

**Session scope.** When the panel knows the routed session it offers **This session** and **All sessions**:

- A job belongs to the session whose tool call created it (`sessionId` saved with the job). **This session** shows only those.
- Jobs saved before 0.7.0 have no session. They are visible under **All sessions**; the first time a session asks about one, `adoptSession` gives it that session once, and a job that already has one is never changed.
- With no session known, the panel shows everything and hides the toggle.
- The empty state for a session says *Nothing from this session yet* with *N jobs from other sessions* and a **Show all sessions** button.

**Preferences.** View, kind filter and scope are kept as one JSON string in the `panelPrefs` store, so they survive a restart. Counts in the header say how many jobs are in progress and how many finished.

- `node test/panel.test.js` covers the card states; the views, filters and scope are pure helpers (`prefsOf`, `scopeOf`, `inScope`, `kindCounts`) checked through the build.
- UNVERIFIED in Rune: how the three views look side by side, the chip wrapping at narrow widths, and that the routed session id reaches the panel in every layout.

## Approval card (0.9.0)

Before anything is charged, the user approves it. With **Approve each generation** on — the default, in
**Settings › Nyx Media › Generation** — `nyx_media_generate` does not reach the provider at all:

1. The agent calls `nyx_media_generate`. The plugin validates the provider, kind, model, prompt and options
   with the same builder as always, refuses a model with no poll, and checks that a key is stored. An unknown
   model, an empty prompt or a missing key is an error before anything is kept, and nothing is sent.
2. Otherwise the plugin stores a **draft** — the provider, kind, model, the full prompt and the options, under
   a `draft-…` id — and returns `{ provider, model, kind, draftId, status: "awaiting_approval", card, note }`.
   No POST has gone out and no credit has been spent. The `note` tells the agent that the card is in the side panel
   (which opens in front, with a toast and a Windows notification) and not to call `nyx_media_generate` again for
   this request.
3. The card shows the model, the prompt and the provider, with **Generate** and **Cancel**. Pressing
   **Generate** sends the one POST in the background, with the stored key; the same card passes to the
   animated skeleton (`sending`, then the running job) and fills in with the result, exactly as a job created
   directly does. The balance refreshes, the files are saved and the notification arrives as usual. Pressing
   **Cancel** marks the draft cancelled: nothing was sent and nothing is charged.
4. Approving is once-only: a second press (or a press on a cancelled card) sends nothing. If the POST itself
   fails, the card ends in the failed state with the provider's error and nothing is retried — check the
   provider's dashboard or balance before asking again, as with a direct create.

The agent cannot skip the card while the setting is on: passing `confirmSpend: true` changes nothing (it only
creates the draft), and no tool approves on the user's behalf — only the button on the card does. Turn
**Approve each generation** off in Settings and generation goes back to the pre-0.9.0 behaviour: no draft, and
`confirmSpend: true` is required again before the one POST is sent.

`nyx_media_pending` lists drafts too, under the states `approval`, `sending` and `cancelled`, and every entry
that began as a draft keeps its `draftId` after the provider's real job id replaces the draft id, so a result
can always be traced back to the card in the chat.

**Panel previews.** Cards show up to four images per job. Grid and list show the first image.
When Rune cannot load a file directly, the Windows reader can shrink PNG and JPEG previews to
640 pixels on the long edge. The enlarged preview uses that same image. Open the saved file
from its folder for full resolution. Rune handles the chat gallery separately.

- `node test/approval.test.js` covers the draft with nothing sent, the refusals before a draft exists,
  approval off, and Generate sending exactly one POST into a watching entry.
- UNVERIFIED in Rune: how the approval card and its buttons render in the chat, and that a press reaches the
  plugin's approve and cancel callbacks.
## Gallery actions, presets and honest retry (0.10.0)

- **Select images to reuse them.** A completed image whose job carries a public HTTPS artifact URL can be
  selected (the check toggle on the card, the check box on a grid tile). The selection bar offers
  **Use as reference** and **Edit**, plus **Clear selection**. An image saved only to disk, with no public
  URL, shows why it cannot be selected instead of offering it.
- **Use as reference** inserts the public URLs into the active composer through the host's Composer service
  when it offers one; otherwise it copies the URLs to the clipboard with a toast. Either way nothing is
  generated and nothing is charged. A selection above 16 images is refused with the limit, because no
  builder accepts more than 16 references in one generation.
- **Edit** opens a dialog (prompt, provider, model and shape preset) over the selected images and creates
  an **approval draft** with `image_urls` — never a direct POST. The same **Generate** button on the card
  is what sends it, exactly as for an agent-made draft. With no Dialog service the dialog explains itself
  instead of pretending.
- **Detail view.** **Details** opens an in-panel detail (large preview, full prompt, provider/model, dates,
  size and path) with Open, Show in folder, Copy prompt, Copy path, Repeat, Vary and Use as reference.
  Repeat is only enabled while the job still carries its original request; a completed job's snapshot is
  dropped when it finishes, so its Repeat stays disabled rather than promising a repeat it cannot build.
- **Search, favorites and state filter.** The header search matches prompt, model, provider, job id and
  file names; the favorites toggle (pressed `circle-check`) persists in the jobs store and survives the
  history limit; the state select filters by approval/sending/watching/finished states.
- **Retry, check again, stop watching — three different honest actions.** **Retry generation** on a failed,
  timed-out, errored or locally stopped job creates a *new* approval draft from its sanitised snapshot
  (credential-shaped keys and Bearer strings dropped, the builders' full limits kept; a request too big for a
  snapshot keeps none, so Retry is not offered with a shortened copy); it sends nothing by itself. **Check again** spends one free status GET to settle a doubtful
  job. **Stop watching** only stops this plugin from polling: no provider cancel endpoint is verified for
  any provider, so none is called and nothing claims the provider cancelled the job — it may still finish
  and still be charged. **Cancel** remains only for a draft still awaiting approval, before anything is sent.
- **Catalog and shape presets.** `lib/catalog.js` mirrors every builder's models, controls and reference
  limits (cost estimates stay honestly unknown: no deterministic per-generation price is known). `lib/presets.js`
  defines the shapes wallpaper (16:9), mobile (9:16), post (1:1) and custom, translates each into the options
  a model actually accepts, and refuses shapes a model cannot express. Commands (`Nyx Media: images/video/music`
  and the three preset shapes), a composer pill (hidden when **Show the Nyx Media pill above the composer** is
  off in Settings), the composer's + menu (**Image** and **Video**) open the panel already filtered; its single
  New tab launcher (with the sparkle icon and the description) opens it too. None of them routes text or generates
  anything. A composer
  toolbar status control shows how many are running only while at least one job runs (a spinner and the number) and opens the panel; it can be hidden with **Show the Nyx Media running indicator in the composer
  toolbar** in Settings. The approval card names the preset, shows the honest unknown cost and warns
  only when a read balance is actually not positive.
- **`@img:` mentions (contract 1.22).** Typing `@img:` in the composer offers completed images and videos that
  carry a public HTTPS URL, read synchronously from the watcher's in-memory list (at most 32). The inserted
  text is the URL and the attached note is the job's model. **Use as reference** in the panel remains as before.
- **Reference hardening.** Only public HTTPS URLs are accepted as references — by the builders and by the
  gallery selection alike. `https://` alone is not enough: localhost, private/link-local/reserved IP
  literals, intranet names and URLs with embedded credentials are refused. If **Approve each generation** is
  on but a host has no background task service (so no approval card can be shown), generation is refused
  with nothing sent, instead of letting `confirmSpend` stand in for your approval; turn the setting off in
  Settings only if you want direct generation back.
- `node test/actions.test.js` covers the reference insertion, the clipboard fallback, the edit dialog draft
  and the entry points. `node test/catalog.test.js` covers the catalog and presets against every builder.
- UNVERIFIED in Rune: the Composer insert shapes, the native Dialog and any host detail/lightbox (each has a
  clipboard, toast or in-panel fallback), and how the new controls render side by side in the live panel.

