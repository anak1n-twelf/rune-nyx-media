# Privacy

Nyx Media runs on your computer and has no server of its own. It sends data only to the places below, and only
when you, or the agent on your behalf, use a feature that needs it.

| What | Where it goes | When |
|---|---|---|
| Your API key for a provider | That provider only (`reapi.ai`, `api.cometapi.com`, `api.beatapi.io`, `api.elevenlabs.io`, `api.grok.com`, `api.fish.audio`), in its authorization header | Check, balance, voice list, generate, job status |
| Your prompt, generation options and reference URLs | The provider you chose | Only when you press **Generate** on the approval card, or with approval off when you generate from the composer or the agent passes `confirmSpend: true` |
| Your prompt, options and, if you saved one, its key, with **your own provider** | Only the address you typed in Settings. Another address deletes the key first. http is accepted only on this computer or the local network | Check, and generate as above |
| Your prompt, options and reference images, with the **OpenCode** provider | Your local OpenCode server (through the host `Server` service) and the provider you connected there, with your OpenCode sign-in. The plugin stores no OpenCode key and never reads OpenCode's credential files | Same as above |
| A video finished by the OpenCode provider | Your local `opencode-cli.exe` reads the blob from your OpenCode server | When the finished job is saved |
| The file host's name (for reAPI, `file.deepytb.com`) | Cloudflare's DNS-over-HTTPS resolver (`cloudflare-dns.com`), or Google's (`dns.google`) if that one fails, to read its ECH config | When nyx-fetch downloads a file |
| What you type in the voice search | The voice provider you chose | When you search among its voices |
| A plain GET for each reference image given by link, with the **OpenCode** provider | The site of that link | When you generate: your computer reads it and hands the picture to OpenCode |
| A plain GET for each generated file, with no credential | The provider's file host | When a finished job is saved |
| Download traffic for `file.deepytb.com` | The proxy you set in Settings, if any | Only when the direct connection is cut |

**Stored on your computer**

- What you had written in a chat's composer while it is turned over to Nyx Media, until you turn it back.
- API keys, the CometAPI usage token and the proxy URL: in the OS keyring, never in
  plain files or in the plugin's store. No chat tool accepts a key, so keys do not appear in chat transcripts.
- The voice keys you saved in the Bots plugin are read, when there is none here, from Bots' own file on this computer. Only
  those three lines are read, each goes only to its own provider, and they are neither copied nor changed. To stop it, delete
  the key in Bots or paste another one here.
- The job list (provider, job id, model, kind, state, file paths, cost, and the whole request: prompt, options and
  reference links, which is what Repeat and Retry use): in the plugin's `jobs` store inside Rune's data folder. The newest
  3,000 jobs are kept, fewer if they fill about 4 MB. Files are never deleted to make room.
- One small record for each finished job (prompt, options, result links and chat id), in `.nyx-media` inside your download
  folder, from which the gallery can be rebuilt. Deleting a job's files from the gallery deletes its record too. If you share
  or sync that folder, the records go with it.
- Thumbnails of your gallery (up to about 48 MB) in the plugin's data folder.
- The address and model names of your own provider.
- The last model of each kind and the last voice of each provider.
- Generated files: in your download folder (default `Downloads\nyx-media`).
- Panel preferences (view, filter, scope), default models and saved Midjourney style references: in
  the plugin's stores.
- When a generation an agent asked for ends, its model, prompt and file paths (or its error) are added as a message to that
  chat, so the chat's own model provider reads them. Settings > General > Tell the agent when it finishes turns it off.

Nyx Media sends no analytics and no telemetry. Delete a key in Settings › Nyx Media; remove a job from the list
in the side panel; delete its files with **Delete files** (they go to the Recycle Bin).

What each provider does with your prompts and files is governed by that provider's own privacy policy.
