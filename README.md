<div align="center">

# Nyx Media for OpenCode Rune

**Generate images, video, music and voice from your OpenCode chat, with reAPI, CometAPI, BeatAPI or the providers you already
connected in OpenCode, and approve every generation with one click before anything is charged.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/anak1n-twelf/rune-nyx-media?label=release)](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-JS%20contract%201.22-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Platform](https://img.shields.io/badge/platform-Windows-2ea44f)](#requirements)

**English** · **[Español](README.es.md)**

[Feature tour](#feature-tour) · [Providers and models](#providers-and-models) · [Install](#install) ·
[Install with an agent](#install-with-an-agent) · [Updating](#updating) · [Repository](#repository-layout) ·
[Docs](#project-docs)

</div>

> **Coming from 0.15 or earlier?** The plugin's own OpenAI (API key and Codex) and Google Gemini providers are gone. Connect
> them in OpenCode's **Settings › Providers** and choose them here under **OpenCode**. Old jobs still open, and your stored
> keys are not touched. The app shows the plugin as **Nyx Studio**; its id is still `nyx-media`. Some screenshots below are
> from an earlier version.

![Nyx Media: four Midjourney variants in the chat and the job panel beside it](nyx-media/docs/images/hero.jpg)

Nyx Media gives the agent in OpenCode Rune a set of `nyx_media_*` tools for paid media APIs. Ask for a poster, a
clip or a song in plain words; the agent picks the model and the options, and the plugin does the rest: it holds
the request until you approve it, sends it, follows the job in the background, saves the files to a folder you
choose and shows the result in the chat and in its own side panel.

- **Nothing is spent without you.** Every generation waits on an approval card with **Generate** and **Cancel**.
- **Keys never touch the chat.** They are pasted once in Settings and kept in the OS keyring.
- **Jobs survive the chat.** The plugin watches each job on its own, saves the files and notifies you, even if
  the agent's turn has ended.
- **One panel for everything you made**, across sessions, in five views.
- **Or make it yourself.** A sparkle in OpenCode's composer turns it into a creation bar, with the price before you send.

## Feature tour

### Approve before anything is charged

![The approval card in the Nyx Media panel](nyx-media/docs/images/approval.png)

When the agent asks for a generation, nothing is sent yet. The plugin validates the request (model, prompt,
options, a stored key), keeps it as a draft and brings the **Nyx Media** panel to the front with an approval
card: the model, the prompt, the chosen options and **Nothing is charged until you press Generate.** A toast and
a Windows notification tell you it is waiting.

**Generate** sends the one request; the card turns into a live skeleton and then into the result. **Cancel**
drops it and nothing is charged:

![A cancelled draft](nyx-media/docs/images/cancelled.png)

Approval is on by default. You can turn it off in **Settings › Nyx Media › Generation**; the agent then has to
pass an explicit `confirmSpend: true`, and a call without it is refused before any request leaves your machine.

### The result in the chat

![Midjourney variants shown in the chat](nyx-media/docs/images/chat-gallery.jpg)

The approval, the progress and the finished files show under the reply that asked for them, and what you make in the
composer shows there too. Videos play in place, and photos and videos open at full screen. The agent gets a message when its
generation finishes, so it can go on by itself. **Settings › General** has six designs for a generation and turns all this off.

### A panel for every generation

![The job panel in cards view](nyx-media/docs/images/panel-cards.jpg)

The **Nyx Media** side panel keeps every job: the images (up to a 2×2 gallery per job), the model, the prompt,
the provider, the run time and what it cost, in dollars and in credits. Running jobs show their percentage over a field of cells that lights up
with it; a `~` marks an estimate, for providers that report no progress (Midjourney on reAPI).
Hover a card to show the file in its folder, copy the job id, move the files to the Recycle Bin or remove the
card.

Switch between **This session** and **All sessions**, and filter by **Images**, **Video** or **Music**. Five
views (cards, grid, list, mosaic and showcase), remembered between restarts:

| Grid | List |
| --- | --- |
| ![Grid view](nyx-media/docs/images/panel-grid.jpg) | ![List view](nyx-media/docs/images/panel-list.jpg) |

Grid and list load one preview per matching job. Cards load up to four. If Rune cannot load an image
directly, the panel may use a smaller preview even when enlarged. Open the saved file for full resolution.

### Midjourney styles and follow-ups

Save your `--sref` codes with a picture of each, use any image as a style, and vary, upscale, zoom, pan, re-roll or animate one
of the four images. Each follow-up is a draft with its price first.

### Music with Suno

![A Suno song in the panel](nyx-media/docs/images/music.png)

Songs and sound effects come from Suno through reAPI. A song brings its tracks with a waveform, play and
show-in-folder buttons; custom lyrics, styles, instrumental mode, vocal gender and sound loops with key and tempo are supported.

### Settings › Nyx Media

![Settings › Nyx Media](nyx-media/docs/images/settings.png)

- **Where generations are saved**: the folder every finished job is downloaded to, with **Open folder**.
- **Generation**: the **Approve each generation** switch.
- **Providers**: paste a key once (it goes to the OS keyring and the field is cleared), **Check** it with one free
  read-only request, **Delete** it, and see the account balance where the provider reports one.

### Downloads that get through

Some networks block reAPI's file server by name. Nyx Media ships **nyx-fetch**, a small Rust downloader that uses
Encrypted Client Hello, so the name is not visible on the wire; certificates are always verified. It is optional
and only needed on networks that block that server. See [nyx-fetch](nyx-media/README.md#ech-downloader-nyx-fetch-030).

## Providers and models

| Provider | What Nyx Media uses it for |
| --- | --- |
| [reAPI](https://reapi.ai) | Images, video and music (Suno). Balance shown in Settings. |
| [CometAPI](https://www.cometapi.com) | Images and video. Balance shown in Settings with a usage token. |
| [BeatAPI](https://beatapi.io) | Images and video. Balance shown in Settings. |
| OpenCode | Images and video from the providers you connected in OpenCode (Gemini, OpenAI, OpenRouter…). No key here. |
| ElevenLabs, Grok and Fish Audio | Voice: a text read aloud word for word. Keys saved in the Bots plugin work here too. |
| Your own | Images from any server that works like OpenAI's: a service, a gateway or a program on this computer. |

The main models by provider and kind; the [plugin guide](nyx-media/README.md#image-models-on-reapi) has the rest:

| Provider | Kind | Models | Highlights |
| --- | --- | --- | --- |
| reAPI | Image | `midjourney` | Versions 8.2, 8.1, 7, 6.1, 6, 5.2, 5.1 · Niji · relax / fast / turbo · aspect ratio, stylize, chaos, weird, seed, negative prompt, raw, HD, draft, tile, image prompts · 4 variants per job |
| reAPI | Image | `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst` and the rest of the GPT Image family | Size, quality, complexity, background, output format, reference images and masks |
| reAPI | Image | `nano-banana-2.1` | Aspect ratio, resolution 1K / 2K / 4K, thinking level, search grounding, reference images |
| reAPI | Image | `nano-banana-3` (or `gemini-nano-banana-3`), `nano-banana-3-official` | Generate, upscale or SVG layering · 15 aspect ratios · 1K to 8K · transparent background · up to 14 reference images and 10 reference videos · mask · search grounding · thinking level |
| reAPI | Video | `doubao-seedance-2.5-face` | Size, 480p–1080p, 4–30 s, audio, output format, reference images |
| reAPI | Video | `veo3.1-fast`, `veo3.1-fast-official`, `veo3.1-quality-official` | Aspect ratio, resolution up to 4K, audio on the official variants |
| reAPI | Video | `kling-3-0` | Aspect ratio, 3–15 s, standard / pro / 4K, sound |
| reAPI | Music | `suno-music` | Songs: V6, V6 Mini, V6 Wild · custom lyrics, style, title, instrumental, vocal gender |
| reAPI | Music | `suno-sounds` | Sound effects and loops: key, tempo, loop |
| CometAPI | Image | `seedream-*` (for example `seedream-5-0-pro-260628`) | Size, output format, watermark |
| CometAPI | Image | `flux-*` | Prompt only |
| CometAPI | Image | `gemini-nano-banana-3` | Request building: aspect ratio, resolution, reference images, background, output format |
| CometAPI | Video | `seedance-2-5` | Duration and size |
| CometAPI | Video | `veo3.1`, `veo3.1-fast` | Duration and size |
| CometAPI | Video | `minimax-h3`, `minimax-h3-max` | Duration and size |
| CometAPI | Video | `kling-*` | Aspect ratio, duration, standard / pro, sound |
| reAPI | Image | `midjourney-v9` | HD, thinking, `--sref`, then upscale, variation, reroll and describe |
| reAPI | Image | Seedream 5.5 and 5.0 Pro, FLUX 3.1, FLUX Kontext, Qwen Image 3.0, Grok Imagine 2.0, Muse Image 2 and more | Each with its own documented options |
| BeatAPI | Image | `mj-v9`, `muse-image-2` | Midjourney V9 with your styles |
| BeatAPI | Video | `muse-video-2`, `seedance-2.6-flash`, `happywan`, `kling-v4.5-preview` | Price shown first; Kling at 480p is a draft |
| OpenCode | Image and video | The enabled models of your connected providers | Only the options each model reports |
| Voice | Speech | `eleven_v4`, `grok-tts`, `s3-pro` and others | Voice list with samples, price by length |

**This list keeps growing.** New models and providers are added as they launch; watch the
[releases](https://github.com/anak1n-twelf/rune-nyx-media/releases) or open an issue to ask for one.

Options are checked against each model before anything is sent: an option the model does not take, or a value
outside its range, is refused with the list of valid values, so a typo never costs credits. Models that answer
in the same request (OpenCode's image models, voices, CometAPI's GPT Image family and Nano Banana 3) are saved as soon as they answer.

## Install

```sh
opencode plugin add github:anak1n-twelf/rune-nyx-media#main
```

With `#main`, OpenCode Desktop checks for updates at startup and every 24 hours, installs a newer version and
reloads the plugin. Remove it with `opencode plugin remove github:anak1n-twelf/rune-nyx-media#main`.

Before installing, remove any manual copy of the plugin: the zip folder `%APPDATA%\rune-opencode\plugins\nyx-media`
or a manual clone. If both are present, OpenCode loads the local copy without any error, and the package and its updates
are not used until that copy is removed.

### Requirements

- **Windows 10 or 11.** Downloads use `curl.exe` (built into Windows) and deleting uses the Recycle Bin.
- **OpenCode Rune** with JavaScript plugins (contract 1.22 or later).
- An API key for at least one provider, or an image or video provider connected in OpenCode.

### After installing

1. In Rune, open **Settings › Extensions › Plugins**, accept the one-time **Enable plugin** prompt (or turn on
   Nyx Media).
2. Open **Settings › Nyx Media**, choose where generations are saved and paste your keys.
3. Optional, only if your network blocks reAPI's file server: install nyx-fetch (below).

`opencode plugin add` does not install **nyx-fetch**, the optional Encrypted Client Hello downloader. Everything
else works without it: files are saved with `curl.exe`, and a download proxy set in Settings › Nyx Media covers
filtered networks too. Only if your network blocks reAPI's file server by name and you do not want a proxy, put
`nyx-fetch.exe` from the [latest release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest) in
`%LOCALAPPDATA%\Programs\nyx-media\`, or build it once with `tools\install.ps1` from the package, the zip or a
clone of the repository. The plugin looks in `%LOCALAPPDATA%\Programs\nyx-media\` when your Downloads folder is
under `C:\Users\<you>\`, and for `nyx-fetch.exe` on `PATH` otherwise. It lives outside the plugin folder, so
updates keep it.

### Manual install (zip)

The zip from the latest release is the manual alternative. Download `nyx-media-*.zip` from the
[latest release](https://github.com/anak1n-twelf/rune-nyx-media/releases/latest) and extract the `nyx-media`
folder to `%APPDATA%\rune-opencode\plugins\nyx-media`. In Rune, open **Settings › Extensions › Plugins**, press
**Reload** and accept the one-time **Enable plugin** prompt. Open **Settings › Nyx Media**, choose where
generations are saved and paste your keys. The optional nyx-fetch step is the same as above.

Then ask the agent for something, for example: *"Generate a watercolor poster of a fox astronaut with Midjourney
on reAPI, 16:9."*

The full guide, every tool and every option are in [`nyx-media/README.md`](nyx-media/README.md).

## Install with an agent

Copy this prompt into OpenCode (or any agent with shell access) on the Windows machine. GitHub adds a copy button
to the block.

```text
Install the Nyx Media plugin for OpenCode Rune on this Windows machine.

1. If %APPDATA%\rune-opencode\plugins\nyx-media exists, stop and tell me before installing anything: it is a manual
   copy that must be removed first, or a development checkout if it is a junction. Do not delete it yourself.
2. Run: opencode plugin add github:anak1n-twelf/rune-nyx-media#main
   If opencode is not on PATH, use the opencode CLI shipped with OpenCode Rune.
3. Do not edit %USERPROFILE%\.config\opencode\opencode.jsonc by hand, and do not touch other plugins or anything
   else in %USERPROFILE%\.config\opencode.
4. Do not install nyx-fetch and never ask me for an API key.
5. Report the installed version and tell me to reload: Settings > Extensions > Plugins > Nyx Media > Enable
   (accept the one-time prompt) or Reload, then paste my keys in Settings > Nyx Media.

If anything fails, stop and show me the error. Do not delete anything.
```

The agent needs PowerShell and network access; no admin rights. Your keys stay in the keyring and your job history
stays in Rune's own store, so neither is touched.

## Updating

With `#main` in the install command, OpenCode Desktop checks for updates at startup and every 24 hours, installs
a newer version and reloads the plugin; the previous version keeps running if the new one fails to load. Without
`#main`, run `opencode plugin update`. Keys live in the OS keyring and the job list in Rune's plugin store, outside
the plugin folder, so both survive an update. If you installed the zip or a manual copy, remove it before switching
to the package, or keep updating it by replacing the `nyx-media` folder and pressing **Settings › Extensions ›
Plugins › Nyx Media › Reload**.

## Repository layout

| Path | What it is |
| --- | --- |
| `nyx-media/` | The plugin: `plugin.toml`, `init.js`, modules, locales, tests, screenshots, README (EN/ES), PRIVACY, CHANGELOG |
| `nyx-media/init.js` | Tools, approval drafts, Settings and panel wiring, downloads and balance |
| `nyx-media/lib/providers.js` | Pure request builders and option checks for every provider and model |
| `nyx-media/lib/generate.js` | Creating a job and reading its status, with the spend guard |
| `nyx-media/lib/watch.js` | Background watcher: drafts, approval, polling, retries and saving |
| `nyx-media/lib/download.js` | Downloads to the generations folder with `curl.exe` or `nyx-fetch` |
| `nyx-media/lib/panel.js` | The side panel: cards, grid, list, filters and the approval card |
| `nyx-media/lib/reveal.js` | The cell field that shows a running job's progress |
| `nyx-media/lib/studio.js` | The creation bar in the composer |
| `nyx-media/lib/opencode.js` | Images and video through OpenCode's own providers |
| `nyx-media/lib/speech.js` | Voice: ElevenLabs, Grok and Fish Audio |
| `nyx-media/lib/previews.js` | Batched Windows image previews |
| `nyx-media/lib/settings.js` | Settings › Nyx Media |
| `nyx-media/tools/nyx-fetch/` | The optional Rust ECH downloader and its installer |
| `nyx-media/test/` | Node tests for every module (`node test/<name>.test.js`) |

## Project docs

- [Plugin guide and reference](nyx-media/README.md) · [README en español](README.es.md)
- [Privacy](nyx-media/PRIVACY.md): what is stored, where, and what is sent to each provider
- [Changelog](nyx-media/CHANGELOG.md)
- [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## Development

No build step and no npm install. Run the tests with Node 18 or later:

```powershell
Get-ChildItem nyx-media\test\*.test.js | ForEach-Object { node $_.FullName }
```

To try a change in Rune, junction the `nyx-media` folder into `%APPDATA%\rune-opencode\plugins\` and press
**Reload** in Settings › Extensions › Plugins.

## License

[MIT](LICENSE). Nyx Media is an independent plugin and is not affiliated with reAPI, CometAPI, BeatAPI, Google, OpenAI,
ElevenLabs, xAI, Fish Audio, Midjourney, Suno or the OpenCode project. Each provider's own terms and prices apply to what you generate.
