# Changelog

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
