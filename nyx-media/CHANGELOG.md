# Changelog

## 0.25.3 - 2026-12-30

### Added

- **What you make in the composer is drawn in the chat too**, under the last reply: the approval, its progress and the
  pictures. Only what an agent asked for was there. No agent is told about yours.

### Changed

- **The composer empties when it sends**, as every chat does; it kept the prompt and looked as if nothing had happened.
  The model and its options stay.

## 0.25.2 - 2026-12-30

### Fixed

- **The composer asks before it generates too.** With "Approve each generation" on, Enter and the Generate button in Nyx
  Studio's composer went straight to the provider; only the agent's requests waited. Now both leave an approval card.
- Pressing Enter twice in a row no longer makes the same generation twice.

## 0.25.1 - 2026-12-30

### Changed

- **An approval in the chat reads as one question.** With the quiet designs it is a closed box: what is asked, the prompt,
  the model and its options, and the price beside Cancel and Generate.

### Fixed

- Going from the chat to Nyx Studio in the composer takes the caret to the prompt. It stayed in OpenCode's own field, over
  the row of choices.
- Options that are lists or groups are listed in an approval too. They were sent without being shown.

## 0.25.0 - 2026-12-30

### Added

- **Five quiet designs for a generation in the chat**, chosen in Settings > General > Design while generating (`chatStyle`):
  *Dots* (the default), *Line*, *Thumbnails*, *Mist* and *Outline*. Each keeps the room of the files, shows the
  percentage and the time, and turns into the pictures where they are. *Card* is the one there was.
- Buttons of a generation in the chat come with the pointer, so its line stays whole in a narrow chat.

### Changed

- **The panel follows the same design.** What is chosen in Settings > General > Design while generating is used in the
  chat and in the side panel. *Card* keeps the coloured cells in both.
- **Generate in the composer is OpenCode's own send button**, in its colour and exactly over it. It was blue and slid
  down as the prompt grew, because it assumed a height for the lines instead of taking the app's.
- With the quiet designs, sound always shows a line while it is made. Approvals still show the whole prompt, every
  option and the cost, and a generation the provider did not confirm still warns that it may have been charged.

## 0.24.0 - 2026-12-30

### Added

- **Midjourney V9 on reAPI** (`midjourney-v9`). Imagine with native HD and Thinking tiers, then upscale (U1–U4 select or 4K),
  variation, reroll and describe on a finished V9 task. Its own controls: `hd`, `thinking`, `iw`, `sref` (URL, numeric
  code or `random`), `sw`, `profile` and raw/tile flags. V8-only options such as `version`, `niji`, `quality` and `cref`
  are refused before anything is sent. Credits from the live V9 table: 58 standard, 115 HD, 144 Thinking, 202 HD+Thinking,
  12 for a select upscale, 144 for 4K and 64 for a variation.

## 0.23.1 - 2026-12-30

### Changed

- **Details use the whole height at full screen.** The picture or the video stopped at a fixed height: small on a large
  window, and under the composer on a low one. It now takes what the panel leaves free. Beside the chat nothing changes.

## 0.23.0 - 2026-12-30

### Added

- **The voice keys saved in Bots work here too:** ElevenLabs, Grok and Fish Audio are ready without pasting them again.
  Settings says when a key comes from Bots; one pasted in Nyx Studio comes first.

### Fixed

- **The list of voices never loaded** in 0.21.0 and 0.22.0, so ElevenLabs and Fish Audio could not be used.
- A voice key that may not read the balance is no longer marked for review: it works.
- A free model shows $0.

## 0.22.0 - 2026-12-30

### Added

- **Your own provider:** any image server that works like OpenAI's. Settings > Nyx Studio > Providers asks for its address,
  its model names and, if it needs one, a key. It can be a service, a gateway or a program on this computer.

### Changed

- **A failure says what happened in plain words:** no balance, not allowed by the provider's rules, wrong key, too many
  requests, no connection. What the provider answered is below, smaller, with a button to the provider's settings when the
  remedy is there.
- The details of a job offer only what can be done with it. A failed one no longer shows six buttons that do nothing.
- In the mosaic, a failure or a song leaves the large place to a picture.

### Faster

- **GIF and WebP have real thumbnails.** They were read whole: a 7.6 MB GIF now takes 41 KB in the gallery, and a large WebP
  43 KB in place of 361. Opened, they are the original file. An animated one stands still in the gallery.

### Security

- The key of your own provider goes only to the address it was saved for. Another address deletes it.
- That address must be https, except on this computer or the local network, and cannot carry a user or a password.

## 0.21.0 - 2026-12-30

### Added

- **Voice:** ElevenLabs, Grok and Fish Audio read a text aloud. The composer has a list of voices with a search and a sample
  of each one, the price follows the length of the text, and agents have `nyx_media_voices`.
- **Animate:** any picture opens the composer in video with that picture as its first frame.
- **Choose a file** as a reference with the system's own dialog, for the models of OpenCode.
- **Add a provider** at the end of the model list.

### Changed

- **The composer offers only what can run:** the models of providers with a key, and OpenCode's. It opens with the last model
  used of each kind, and options and references come back after going through a model that does not take them.
- **Edit and Use as reference open the composer** with the pictures in place, also those with no public link. The separate
  Edit dialog is gone, and nothing is written in the chat.
- **The + menu and the commands of each kind** open the composer in that kind.
- A song no longer asks for "custom mode" or "instrumental": what the provider insists on has its usual answer.
- The list keeps 3,000 jobs in place of 200.

### Faster

- Moving through a gallery of 5,000 jobs costs about 1 ms a step in place of 20 to 31, and one at rest costs nothing. Rows
  are built again only when they change.
- With more than 96 pictures the gallery could read the same files for ever and leave tiles empty. It no longer does.
- What is on screen is read before what was scrolled past, and thumbnails already made do not wait for the new ones. The
  thumbnails on disk that are dropped are the ones not seen for longest.

### Security

- An approval shows every option and the whole prompt before anything is sent.
- An answer that may have been charged but brings no result is marked as such, never repeated by itself.
- `nyx_media_download` takes public https links only and never writes over a file; `nyx_media_pending` shows an agent the jobs
  of its own chat.
- What a provider answers in an error reaches the agent as quoted data. Imported styles cannot point to network folders.
- Deleting a job's files deletes its record. PRIVACY.md says all that is kept.

## 0.20.0 - 2026-12-30

### Added

- **OpenCode provider:** images and video from the providers already connected in OpenCode, through the host
  `Server` service and the local OpenCode CLI, with no stored API key. The OpenCode page in **Settings › Nyx Media**
  lists its live image and video models grouped by provider and has Refresh. Requests to `opencode` never ask for a
  key, and its page says Gemini, OpenAI and the rest are connected in OpenCode's Settings > Providers.
- **One composer for the chat and for creating.** A sparkle in OpenCode's composer turns it into Nyx Media's, with the
  same glass, and the same icon or Escape turns it back with the chat's draft as it was. A row of icons under the
  prompt: image, video or song, the model, the format, the duration, the style (`--sref`), sound, references and the
  other options. What you choose shows beside its icon, the format as a rectangle of its real shape with `16:9 2K High`,
  and what is left alone stays an icon. Enter generates, Shift+Enter starts a new line, the price is at the end of the
  row, and the prompt stays for another try. **+ New** turns the composer over too.
- **Options with their answers.** Quality, complexity and thinking are chosen next to the shape and no longer typed,
  there is one Auto, and a model with a long list shows six options, the ones you have set, and the rest on request.
- **Mosaic view:** large pieces among small ones, and every block the same seen from the left as from the right, with no
  hole at the end. A picture is cut to its place, never stretched.
- **Showcase view:** one picture as large as the panel allows and the others in a strip under it. The arrow keys go on.

### Removed

- **The Studio dialog.** The composer takes its place; Save draft is under its options.
- **The plugin's own Google Gemini and OpenAI/Codex integrations are gone.** Provider `openai` (API key and Codex
  mode) and provider `google` are no longer supported; Gemini, OpenAI and the rest now come from OpenCode
  (`provider: "opencode"`, connected in OpenCode's Settings > Providers). Old finished jobs of those providers still
  load, show, open, can be favorited and deleted, and show a readable provider name; Repeat, Retry and Edit on them
  say the provider now lives in OpenCode and send nothing. An old unfinished job of those providers ends as failed
  with a short reason instead of being polled forever. The agent tools answer provider `openai` or `google` with an
  error that names `opencode`. Stored keys in the OS keyring are never read or deleted.

### Changed

- **A press on a picture opens it over the gallery.** In every view it grows in a layer pinned over the panel, with the
  arrows through the gallery's own media, the count, and a small bar for favorite, Details, Full screen and Close. The
  gallery stays drawn below with its scroll position, and Escape or a press around the picture closes the layer.
- **Full screen stays inside OpenCode.** Maximize opens the app's full-screen viewer dialog instead of a separate OS
  window over the monitor; leaving it goes back to the layer or the gallery. The `full` place and its button in the
  dialog are gone. The plugin keeps the `windows` capability only for `ParentBounds` (the panel width).
- **A video plays where it is.** A press in the gallery plays it in its own place, in every view, instead of opening
  the details or another program.
- **Videos start at once.** The app had the whole file in a moment but took it in only when the window painted again,
  so on a still window a video stayed loading for ever. Now the window paints while it loads.
- **A video at rest is a picture.** Each one was a paused player that read its whole file. Its poster is the one Windows
  makes, so a video that begins in black shows something too, and it stays until the video starts. One that cannot be
  played says so, with Play and Open.
- **Favorites have a heart.** On the corner of every result, in the details and in the viewer, and a Favorites filter
  with its count. It was a circled check inside a menu.
- **A video stops when you leave.** Another view, another tab, another chat, a closed panel or scrolling past it stops
  it. Before, it went on playing out of sight.
- **Nothing is stretched at full screen.** Cards stand side by side and as high as a 16:9 picture, rows go two across,
  a video has no empty bars beside it, and the details show the picture on the left and its data on the right.
- **Pictures stay whole over Minimal Pond.** Its wallpaper came through their dark parts. Needs Minimal Pond 0.4.3. The
  plugin asks for the `shaders` capability for this.
- **OpenCode's sparkle is the plugin's icon** in the panel, the composer and the settings. Each view has one of its own;
  the old ones were those of the app's panel selector and of Minimal Pond.
- **The running indicator is a spinner and a number.** Its words are under the pointer.
- **The wheel scrolls everywhere at full screen**, over a picture too. OpenCode gives it to the column of its composer
  and to nothing under it, so the lists moved only near the window's sides. In the showcase it goes from one to the next.
- **Ready for the panel at full screen.** The grid gets more columns instead of larger pictures, and every view, the
  details and the styles scroll clear of the chat's composer, which OpenCode floats over the foot of the panel.

## 0.19.0 - 2026-12-29

### Added

- **Videos show in the chat** under the reply that asked for them: the first frame, and a press plays them there with sound.
- **Full screen** for photos and videos: a button under each result and in the corner of each picture. It covers the whole
  monitor, the arrow keys go on to the next one and Escape leaves. A video goes on where it was. Alt+Enter does the same
  from the viewer.
- The viewer goes through videos too.

### Changed

- A saved video plays from your own file, through OpenCode's server. It used the provider's link, which stops working.
- Only one video plays at a time.
- A video stops at its end, ready to play again. The host repeats it even when told not to.
- The plugin asks for the `windows` capability, for the full screen.

## 0.18.0 - 2026-12-29

### Added

- **The photos show in the chat.** Under the reply that asked for them: the card with Generate and Cancel, its progress,
  and then every photo as a gallery. The agent has nothing to paste.
- **The agent knows when a generation finishes.** It gets a message in the chat with the files, or the reason of a failure,
  and goes on by itself instead of asking again and again. Several images asked for together make one message.
- **A photo viewer with arrow keys.** Press a photo of the chat, or the large one of a detail: left and right go through all
  of them, a press on the photo shows it at its real size, and Escape closes it. The arrow keys work in the detail too.
- Two switches in Settings > General turn the gallery and the message off.

### Changed

- The plugin asks for the `server-write` capability, only to add that message to the chat.
- What a subagent generates belongs to the chat that called it.

## 0.17.1 - 2026-12-29

### Fixed

- **The key fields in Settings did not show what was typed or pasted.** The download folder and proxy, the search of the
  panel, the style names and codes, and the text options of the Studio had the same fault.
- A switch of the Studio starts as the model has it: BeatAPI's videos come with sound, and it was shown off.

## 0.17.0 - 2026-12-29

### Added

- **BeatAPI** as a provider, with six models: Midjourney V9, Muse Image 2, Muse Video 2, Seedance 2.6 Flash, Happywan and
  Kling 4.5 Preview. Each shows its price before generating, and a failed job shows the provider's own reason.
- **Midjourney V9** takes your `--sref` styles, with their strength, and any of its four images can be varied.
- Kling 4.5 Preview at 480p is a draft, and is named so. The agent can turn a draft into its 1080p final.

### Changed

- **Settings in four tabs:** Providers, Models, Downloads and General. Providers is a short list with the balance of each
  one in dollars; the one you press opens below. Those without a key are apart, with a link to get one.
- The default models offered are the ones your stored keys can run.

## 0.16.0 - 2026-12-29

### Added

- **Midjourney styles (`--sref`):** a screen with your saved codes and the ones found in your own images, each with its
  picture; use, rename, copy or save with one press. Random styles keep the code Midjourney chose. The Studio shows
  them as thumbnails, with a strength slider.
- **Continue an image:** vary, upscale, zoom, pan, re-roll or animate any of the four Midjourney images. Each one is a
  draft with its price first.
- **Style, character and depth references** for Midjourney, from any image of the gallery or an https link.
- **13 more image models on reAPI:** Seedream 5.5 and 5.0 Pro, FLUX 3.1, FLUX Kontext Pro and Max, Qwen Image 3.0 and
  Pro, Grok Imagine 2.0 (two channels), Muse Image 2, MAI Image 2.7, MiniMax H3 and Z-Image Pro.
- **The price before generating**, with the options chosen, for every model whose price list is public.
- **Edit in Studio:** any finished job opens with its prompt, model, options and references.
- `nyx_media_styles` for the agent.
- **History on disk:** each finished job keeps a small record in `.nyx-media` inside the download folder, so a rebuild
  brings back the prompt, the model and the options, not only the file.

### Changed

- A new detail view: the image at full size, its four variants below, arrows to the next job, and the facts in one table.
- A simpler panel: one **New** button, filters in a menu, less over the images, and what is seldom needed in "…".
- The list has one line of text more, and the history keeps 200 jobs instead of 50.

### Fixed

- **Previews that turned into "The image could not be read":** all plugins share the memory the app gives to images,
  and one 4K wallpaper was enough to drop every thumbnail for good. They are now small, cached on disk, and come back by
  themselves.
- **The Studio did not open** on current versions of OpenCode Rune.
- Dates use your own time zone.

## 0.15.0 - 2026-12-28

### Added

- **Play and pause for songs:** the button of a track pauses and goes on from the same point, and the track shows its
  time and the played part of its waveform. One song sounds at a time.

### Fixed

- **A song could not be silenced:** closing or hiding the panel, moving to another chat or removing the job now stops
  it. It goes on behind another tab of the side region.
- **Downloads:** files without a name no longer overwrite each other, and an inline file gets the extension of its type.
- **Windows and network paths** are compared correctly.
- A failed interface switch shows its error in the Interface section.
- A Codex session that answers "Not logged in" is no longer treated as signed in.

## 0.14.0 - 2026-12-22

### Security

- **No PowerShell injection through paths:** the folder, job name, local reference image and output file now travel
  in environment variables to constant scripts, never inside the script text. That covers folder rebuild, Codex
  generation, reading local Google reference images, writing inline results and audio playback. Network (UNC) image
  paths are refused. Multipart boundaries are fresh per request and checked against every value, so a prompt cannot
  add fields to a video request.
- **Secrets off the command line:** the download proxy and Google's API key reach `curl` through stdin as a config
  file, and `curl` runs with `-q` so the user's `.curlrc` is ignored. Google's key is sent only to
  `generativelanguage.googleapis.com`, never to a redirect target.
- **Keys and spending need a decision:** deleting a provider key (Settings or `nyx_media_delete_key`) asks in a
  dialog first. Unknown-outcome jobs and Retry on them ask before preparing another request.

### Fixed

- **No more double charges:** a POST that times out, gets a 5xx or returns no job id is no longer marked failed with
  an immediate Retry. It ends in the new **Not confirmed** state (*unknown*), is never retried automatically, and
  Retry asks for confirmation. Sends are prepared with a 120 s create timeout; a second window no longer mistakes a
  send in progress for a dead one. Resume after a real crash also marks a stranded send as unknown.
- **Paid results are kept:** large sync images are read as bytes (up to 64 MiB), so a 4K/8K base64 answer is not
  cut. Google video returned inline in a poll answer is written to disk instead of being lost or echoed to the
  model. A finished job whose files did not all land now retries saving in the background (30 s, 2 min, 10 min)
  with fresh links and a long budget, and offers **Save again**; a tool call that saves a finished job updates its
  card. Files that came from a sync URL answer are stored as paths (old stored entries are normalized on read).
- **CometAPI Kling and Flux statuses:** Kling's `succeed` + `task_result.videos[].url` and Flux's `Ready` +
  `result.sample` (and its moderation refusals) are understood. Google Veo polls keep the model in the operation
  URL, and Omni `steps[].content[]` / `output_video` video answers are read.
- **Studio works:** Generate no longer crashes, provider labels resolve, the session is kept, presets are listed
  only when available and really applied, Save draft stays open on error with the prompt intact, and Studio uses a
  Memo. A draft with a preset no longer overwrites the user's own size choice.
- **Watch and downloads:** a transient file download failure no longer ends as “completed” with no recovery; two
  unnamed `nyx_media_download` calls keep separate results; sync results and downloaded files reach the gallery as
  real paths. Retry snapshots keep the builders' full limits and refuse oversized requests whole instead of silently
  shortening them.
- **Panel and Settings performance and correctness:** a 10 Hz running clock only rebuilds the running card; long
  lists use the host's virtual list and load images only for visible rows; search filters at once and saves after a
  pause; Settings and Studio are memoized and no longer read balances or start requests during render; a stale
  balance answer cannot overwrite a newer key; Open/Play use `System.OpenPath` / `Audio.PlayBytesAsync` and fall
  back to Reveal; approval cards list every reference and warn about local files being uploaded; failed video
  playback, language and theme changes redraw correctly.
- **List reading:** the watcher shares one parsed snapshot of the job list while the JSON text is unchanged.
- **nyx-fetch:** DNS-over-HTTPS gets its own 5 s budget; socket read/write timeouts are renewed before every read
  so a slow trickle cannot outlive `--max-time`; old `.part` files are cleaned up. The plugin stays compatible
  with the previous exe.

## 0.13.0 - 2026-12-21

### Added

- **Nyx Media Studio:** a dialog to prepare a generation by hand (**New generation** in the panel, or the command):
  type, provider, model, that model's own controls, presets and references. It saves a draft or generates.
- **Google Gemini:** images (`gemini-*-image*`) and video (`gemini-omni-*`, `veo-*`) with your own key. Local images
  can be used as references.
- **OpenAI images can be generated**, with an API key or, in the new **Codex** mode, through your local Codex CLI and
  ChatGPT subscription. CometAPI models that answer at once generate too; before, all of these were refused.
- **Midjourney style library:** save `--sref` codes with a name and reuse them from the Studio.
- **Default models** per type and per provider, in Settings.

### Changed

- **Progress is back, as a reveal:** a running job shows its percentage again. The indeterminate bar of 0.11.0 is
  gone; the card is now a field of cells that lights up in a pattern of its own (`lib/reveal.js`), with exactly as
  many cells lit as the percentage says. Grid tiles and list thumbnails use the same field, and a song fills its
  waveform.
- **The provider's own percentage** is read from the status poll when it sends one (CometAPI video). reAPI, and so
  Midjourney, reports none: there the panel shows an estimate, marked `~`, with the time left. It learns from the
  median of the same model's last finished runs and never reaches 100 % by itself.
- **nyx-fetch** tries a second DNS-over-HTTPS resolver (`dns.google`), every address of the host, and a cut
  connection up to three times.

## 0.12.0 - 2026-12-19

### Added

- **Rebuild from folder:** `watcher.importFiles(entries)` adds completed `local` jobs for media files already in
  the download folder that no existing job references (normalised absolute path, case-insensitive on Windows).
  Jobs carry `provider: "local"`, `jobId: "file:" + lowercased file name`, kind from extension, `imported: true`,
  the file's modified time as `createdAt`/`finishedAt` when available, and no `sessionId`; favorites, history
  trimming (`HISTORY_MAX`, newest files first) and dedupe are respected. The folder listing lives in the new
  `lib/scan.js` (powershell through the host Process service, folder validated against quotes and newlines).
  A **Rebuild from folder** / **Reconstruir desde la carpeta** button is in the panel's empty states and in
  Settings › Nyx Media › Downloads, and the history is rebuilt automatically once at startup when the list is
  empty and a download folder is set (`autoImport` store flag). A toast reports how many files were added.
  Local jobs are never polled, retried or rechecked; open, reveal, copy prompt and delete keep working.

### Changed

- **Protected clear:** the header clear button no longer wipes history in one click and no longer reads as a
  close button (it uses `outline-trash`). Pressing it opens an inline confirm row (**Remove N finished?** /
  **Remove** / **Cancel**); after clearing, an **Undo** row restores the removed jobs from memory. Favorites are
  never removed by clear.

## 0.11.4 - 2026-12-19

### Changed

- The pill and running indicator switches moved to a new Interface section at the top of the Nyx Media settings
  page. It is drawn even without the OS keyring, where the page used to show only an error line.

## 0.11.3

- **One New tab entry for Nyx Media:** the New tab view listed **Nyx Media** twice, once as the panel launcher
  with its description (*Your generated images, videos and songs*) and once as a `session.panel` menu item
  without one. The duplicate `session.panel` item is removed; the panel launcher is the single entry and keeps
  the description. Opening the panel stays available through the launcher, the `open-panel` command, the
  composer pill, the composer's + menu and the toolbar status control.
- **Launcher icon:** the panel launcher (and its narrow-window view) now uses `outline-photo` instead of
  `window-analytics`, so it no longer shares the generic icon with other entries.

## 0.11.2

- **Composer toolbar setting:** **Settings › Nyx Media › Generation** now carries **Show the Nyx Media running
  indicator in the composer toolbar** (`showComposerToolbar`, on by default). Turning it off makes the
  `nyx-composer-toolbar` slot's `render` return `null` and refreshes the contribution at once, with no restart;
  older stored settings without the key keep the indicator on. The **Show the Nyx Media pill above the
  composer** switch (`showComposerPill`) stays where it was and keeps working.

## 0.11.1

- **Composer pill setting:** **Settings › Nyx Media › Generation** now carries **Show the Nyx Media pill above the
  composer** (`showComposerPill`, on by default). Turning it off makes the `nyx-media` composer pill's `show`
  return `null` and refreshes the contribution at once, with no restart; older stored settings without the key
  keep the pill on. The **Nyx: N running** composer toolbar control is unchanged and still appears only while
  jobs are running.
- **New reAPI video models (2026-12-18):** `seedance-2-6` (duration 4–30, resolution 720p/1080p/4k,
  `size` aspect ratio, `generate_audio`, up to 30 image / 10 video / 10 audio reference URLs,
  `omni_reference_task_type`), `seedance-2-6-flash` (720p/1080p, up to 10 / 5 / 5 reference URLs) and
  `muse-video-2` (duration 4–30, resolution 720p/auto, nine aspect ratios, `image_urls` up to 10,
  `generation_type`, `audio`; `muse-video` is a different model and is not mapped). All three use the
  same `POST /v1/videos/generations` endpoint and `/v1/tasks/{id}` poll. CometAPI's upcoming
  `seedance-2.6` entry is unchanged.
- **Panel search fix:** the header search field no longer passes the nonexistent `onChange` prop to
  `ui.field`; changes come from the editor's `Changed` signal, connected once when the editor is created.
- **Rune 1.22 composer integrations (contract 1.22, version 0.11.0):**
  - **`@img:` reference mentions:** the composer's mention menu now offers completed images and videos that
    carry a public HTTPS artifact URL, read synchronously (up to 32) from the watcher's in-memory job list.
    Choosing one inserts its URL as the text and attaches its model as the note. **Use as reference** in the
    panel stays as it was.
  - **Composer + menu:** **Image** and **Video** entries open the Nyx Media panel pre-filtered to that kind.
  - **Composer toolbar:** a compact status control shows **Nyx: N running** only while at least one job is
    running; it opens the panel and shows only its icon on compact toolbars.
  - **Active session from `App.Route()`:** gallery drafts, repeats and edits use the routed session id, with the
    last drawn panel session kept as the fallback for hosts without `Route()`.
  - **Progress bar:** the card, grid and list skeletons use `ui.progressBar` instead of the circular ring when
    the host provides it; the sweep is indeterminate unless reduced motion is on, when it shows a static
    estimate. `plugin.toml` now requires contract 1.22; `capabilities` is unchanged because none of these
    additions needs a new privileged service.
- **Seedance 2.6 on CometAPI (upcoming).** CometAPI's public model catalog lists `seedance-2.6` (code
  `seedance-2-6`) as upcoming with no endpoint or API doc yet, so the plugin wires it on the Seedance
  multipart `/v1/videos` branch: catalog family `seedance-2.6`, wire id `seedance-2.6`, dash alias
  `seedance-2-6` normalized like Kling 4.5, `seconds` 4–30 and pixel `size` (720p/1080p/4K launch tiers,
  no 480p). Both controls are marked UNVERIFIED until CometAPI publishes its table. The CometAPI entry
  stays as it is; the reAPI Seedance 2.6 family is wired separately (see the new models bullet above).
  Not yet run against the live API.
- **Kling 4.5 on both providers:** reAPI `kling-4-5-preview` (full live contract: duration 3–45 s,
  480p/1080p, six aspect ratios text-to-video only, `image_urls` 1–2, `first_frame_image`,
  `last_frame_image`, always-on stereo audio) and CometAPI `kling-4.5` (alias `kling-4-5`) through the
  new model-routes — the model id travels in the URL path (`/text-to-video/{model}`,
  `/image-to-video/{model}` with a `contents` array), never in the body, and the poll is
  `GET /tasks?task_ids={id}` with the video in `data[0].outputs[].url`, which the job parser now reads.
  Both builders send `resolution: "480p"` (draft) unless another resolution is asked, because each
  provider's own default is higher (1080p / 720p). CometAPI values are marked UNVERIFIED in
  `lib/providers.js`: its docs stop at `kling-4.0`, so the 4.5 value sets mirror the 4.0 schema
  widened with the reAPI 4.5 contract; if CometAPI refuses 480p the job fails cleanly and 720p is the
  documented fallback. Other `kling-4.x` ids are refused before any request instead of falling through
  to the legacy route. Not yet run against the live API.

## 0.10.1

- **Rune 1.1 capabilities:** `plugin.toml` now declares `capabilities = ["network", "process", "secrets"]`.
  Rune 1.1.1 denies privileged host services to third-party plugins unless they are declared, so
  provider requests (`Http`), the OS keyring (`Secrets`), and the `Process` helpers for downloads,
  previews and the Recycle Bin are refused at runtime even while the plugin shows as enabled.

## 0.10.0

- **Gallery selection:** a completed image with a public HTTPS artifact URL can be selected for reuse.
  **Use as reference** inserts the URLs into the composer when the host offers one (clipboard fallback,
  at most 16 references); **Edit** opens a dialog that creates an approval draft with `image_urls` —
  never a direct POST. Images saved only to disk explain why they cannot be selected.
- **Detail view, search, favorites, state filter:** an in-panel detail (prompt, meta, actions) with a
  host-detail fallback, header search over prompt/model/provider/job/files, a persisted favorite toggle
  that survives the history limit, and a state filter. Repeat in the detail is only enabled while the
  job still carries its original request.
- **Honest retry, recheck and stop:** retry creates a *new* approval draft from a sanitised snapshot and
  sends nothing by itself (long reference URLs are kept whole up to 4096 chars instead of being truncated
  mid-token, and caller-supplied retry options are sanitised too); check-again spends one free status GET;
  stop-watching only stops local polling — no verified provider cancel endpoint exists, so none is called
  or claimed. Cancel stays reserved for drafts that have not been sent.
- **Catalog and shape presets:** `lib/catalog.js` mirrors every builder (models, controls, reference
  limits; cost estimates stay honestly unknown) and `lib/presets.js` translates wallpaper/mobile/post
  shapes per model with builder validation. Commands, a composer pill and a menu item open the panel
  pre-filtered without routing text or generating. The approval card shows the preset, the honest unknown
  cost and a low-balance notice only when a balance was actually read.
- **Reference and approval hardening:** builders and gallery selection now accept only public HTTPS hosts
  (localhost, private/link-local/reserved IPs, intranet names and credentialed URLs are refused, not just
  non-HTTPS schemes). With approval on but no background task service in the host, generation is refused
  with nothing sent instead of falling back to `confirmSpend`.

## 0.9.4

- **Preview reader quoting:** the Windows batched reader now passes its PowerShell script with
  `-EncodedCommand` (UTF-16LE base64) instead of `-Command`: the host re-parses the command
  line, and the script's embedded double quotes truncated it there, so previews came back unreadable.
- **Panel previews retry:** a preview that fails to load, or that the host cannot decode, is retried
  up to three times after a 15 s pause instead of staying failed until the app is restarted.

## 0.9.3

- The panel filters jobs before loading images. Grid and list request one preview per matching job
  and cards request up to four. Completed chat summaries skip image loading.
- On Windows, the fallback reader batches up to six files per process with two processes at most.
  It shrinks large PNG and JPEG previews to a 640 px long edge when this saves bytes, preserving PNG
  transparency. Open the original from its folder for full resolution. The reader skips PNG and JPEG
  files above 64 megapixels and retains the 12 MiB file limit.
- The panel reuses image state within each render and releases cached images removed from history
  when the host supports it.

## 0.9.2

- **Nano Banana 3 on both providers:** `gemini-nano-banana-3` now builds on reAPI (wire ids
  `nano-banana-3` and the token-billed `nano-banana-3-official`, with task, aspect ratio, 1k-8k resolution,
  background, output format, mask/video/search options) and on CometAPI (aspect ratio and resolution
  passthrough). Built from the providers' docs; fields marked UNVERIFIED in `lib/providers.js` where the
  docs list no values. Not yet run against the live API.

## 0.9.1

- **English approval line:** the note `nyx_media_generate` returns for a draft now asks the agent for one fixed
  English line, "Press Generate in the Nyx Media panel.", instead of wording it in the conversation's language.
- **Docs:** the repository README is now in English and Spanish, with a language switch.

## 0.9.0

A human approves before anything is spent.

- **The approval card comes to the front:** a new draft opens the Nyx Media panel in front, with a toast and a
  Windows notification. The tool notes no longer ask the agent to paste the card block, which current Rune builds
  show as plain code; after approval the agent waits for the job and reads the saved files, so Rune shows them in
  the chat.
- **Finished jobs in a chat block** draw as one compact line (model, provider, time, cost, file count, folder)
  instead of repeating the images.
- **Settings:** *Where generations are saved* is the first section and shows the current folder.
- **List view:** time and cost sit under the prompt, so the model name is no longer cut short in a narrow panel.

- **Two saves of the same job no longer lose files:** when the background watcher and a `nyx_media_job_status`
  call saved the same finished job at once, both wrote the same `.part` file and nyx-fetch deleted the target before
  renaming, so some variants vanished while the result said "4 of 4 saved". Now one save per job runs at a time
  (the second caller shares its result), nyx-fetch's part file carries its process id, and the target is replaced
  in one step instead of being deleted first.

- **Approval card:** with the new **Approve each generation** setting on (the default), `nyx_media_generate`
  sends nothing. It validates the request, stores a draft (`approval` state, full prompt and options kept) and
  returns `awaiting_approval` with a card for the chat that carries **Generate** and **Cancel**. Pressing
  Generate sends the one POST in the background; the same card passes through the sending skeleton to the
  running job and its result. Cancel charges nothing, a second press sends nothing, and a failed POST ends
  the card in `failed` with the error, never retried. The agent cannot bypass the card in this mode: even
  `confirmSpend: true` only creates the draft.
- **Setting:** **Settings › Nyx Media › Generation › Approve each generation** (new `approval` store, `on` by
  default). Turned off, generation is as before 0.9.0: `confirmSpend: true` is required and the agent
  generates directly.
- **`nyx_media_pending`** lists the draft states `approval`, `sending` and `cancelled`, and entries keep their
  `draftId` after approval swaps in the provider's real job id.
- **Chat gallery:** a finished image job shows up to four images in a grid in the chat card, each loading on
  its own instead of the card waiting for every file.
- **Preview reads are robust:** a saved image is only accepted as a preview when its base64 length is a
  multiple of 4, as the inline image already required, so a truncated read no longer loads a broken picture.

## 0.8.0

Preparation for the public release.

- **Keys only in Settings:** the `nyx_media_set_key` tool is gone. A key is pasted in Settings › Nyx Media and
  never travels through the chat or the model provider. Errors that ask for a key now point there.
- **Test overrides cannot leak a key:** `NYX_BASE_REAPI`, `NYX_BASE_COMETAPI` and `NYX_BASE_OPENAI` only accept
  a loopback URL (`http://127.0.0.1`, `localhost`, `[::1]`); any other value is ignored.
- **Possible double charge made visible:** when the create call times out or answers without a job id, the error
  says the job may exist and be charged, and to check the balance before sending the same request again.
- **Watcher:**
  - a job still being watched is never dropped by the 50-job history limit;
  - a job whose time budget ran out while the app was closed is polled once more, so a finished result is saved;
  - only permanent errors (HTTP 400, 401, 403, 404, 410) stop the watch after eight tries; transient ones
    (no answer, 5xx, 429) are retried until the budget runs out, and the timeout names the last error;
  - a failure outside the poll (store, wait) ends the watch with an error instead of leaving it "watching";
  - watching a job again fills in a missing `kind` or `model`;
  - a job id of up to 200 characters is accepted (as in `nyx_media_generate`), and one made only of dots is refused.
- **Deleting a job with two or more files works:** Windows PowerShell 5.1 read the JSON list of paths as one
  item, so nothing was moved and the card stayed. Verified with real files moved to the Recycle Bin.
- **Deleting:** a file that is already gone is skipped, so the other files of the job still go to the Recycle Bin
  and the card can be removed. The download folder can no longer be a drive root.
- **Downloads:** files larger than 2 GiB are refused by both nyx-fetch and curl; nyx-fetch also caps the length
  of chunk-size lines.
- **Side panel:** a running job's skeleton shows rotating progress phrases per kind (image, video, music),
  in English and Spanish.
- `nyx_media_build_request` now says it handles music too.
- README: installation steps, platform, the background watch and downloads described as they work, nyx-fetch
  requirements (MSVC included) and its real output; internal references removed. Added LICENSE (MIT),
  PRIVACY.md and this changelog.

## 0.7.1

First version in the plugins repository: provider keys in the OS keyring, request builders for reAPI, CometAPI
and OpenAI, generation with a spend guard, the background watcher, downloads through nyx-fetch (ECH), the side
panel with cards, grid and list views, chat cards and the balance in Settings.
