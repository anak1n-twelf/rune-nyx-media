# Privacy

Nyx Media runs on your computer and has no server of its own. It sends data only to the places below, and only
when you, or the agent on your behalf, use a feature that needs it.

| What | Where it goes | When |
|---|---|---|
| Your API key for a provider | That provider only (`reapi.ai`, `api.cometapi.com`, `api.openai.com`, `generativelanguage.googleapis.com`), in the `Authorization` header (`x-goog-api-key` for Google) | Check, balance, generate, job status |
| Your prompt, generation options and reference URLs | The provider you chose | Only when you press **Generate**, or with approval off when the agent passes `confirmSpend: true` |
| A local reference image you add to a Google request | Google, inside the request | Same as above |
| Your prompt and image options, in the OpenAI **Codex** mode | Your own Codex CLI, which sends them to OpenAI with your ChatGPT sign-in. The plugin never reads Codex's sign-in file | Same as above |
| The file host's name (for reAPI, `file.deepytb.com`) | Cloudflare's DNS-over-HTTPS resolver (`cloudflare-dns.com`), or Google's (`dns.google`) if that one fails, to read its ECH config | When nyx-fetch downloads a file |
| A plain GET for each generated file, with no credential (Google's own API key only to `generativelanguage.googleapis.com` for its videos, never to a redirect host) | The provider's file host | When a finished job is saved |
| Download traffic for `file.deepytb.com` | The proxy you set in Settings, if any | Only when the direct connection is cut |

**Stored on your computer**

- API keys, the CometAPI usage token and the proxy URL: in the OS keyring, never in
  plain files or in the plugin's store. No chat tool accepts a key, so keys do not appear in chat transcripts.
- The job list (provider, job id, model, kind, state, the first 240 characters of the prompt, file paths and
  cost): in the plugin's `jobs` store inside Rune's data folder. The newest 50 jobs are kept.
- Generated files: in your download folder (default `Downloads\nyx-media`).
- Panel preferences (view, filter, scope), default models, saved Midjourney style references and the OpenAI mode: in
  the plugin's stores.

Nyx Media sends no analytics and no telemetry. Delete a key in Settings › Nyx Media; remove a job from the list
in the side panel; delete its files with **Delete files** (they go to the Recycle Bin).

What each provider does with your prompts and files is governed by that provider's own privacy policy.
