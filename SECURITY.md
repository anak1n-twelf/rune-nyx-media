# Security

Nyx Media is local code. It runs inside OpenCode Rune with the privileges of the user who launched the app.

- **API keys** are pasted once in Settings › Nyx Media and written to the OS keyring as `nyx.<provider>.apiKey`
  (the CometAPI usage token as `nyx.cometapi.usageToken`). No chat tool accepts or returns a key, so a key never
  passes through the conversation or the model provider. A key is only sent to its own provider, in the
  `Authorization` header.
- **Spending** needs a human: with approval on (the default) the job is created only from the Generate button; with
  it off, only when the tool call passes `confirmSpend: true`. A create request is never retried.
- **Provider URLs** are fixed. The `NYX_BASE_*` test overrides accept only loopback addresses, so an environment
  variable cannot redirect a key to another host.
- **Downloads** go to the folder you choose, never to a drive root, with a 2 GiB size cap. API keys are never sent
  with a download. `nyx-fetch` always verifies certificates.
- **Deleting** moves files to the Windows Recycle Bin, and only paths inside the generations folder.

Review the source before you install it. Do not enable it both from the plugins folder and from `--plugin-dir`.

## Reporting a vulnerability

Report vulnerabilities privately with a GitHub Security Advisory on this repository. Please do not file a public
issue for a problem that is still unfixed. We will acknowledge a report within 7 days.

Include the plugin version, the Rune version and a minimal way to reproduce the issue. Never include API keys,
usage tokens or account details.
