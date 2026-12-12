# Contributing

Nyx Media is licensed under the MIT License in `LICENSE`. By submitting a contribution you agree that it may be
distributed under that license, and that you have the rights needed to submit it.

## Changes

- Keep the diff small.
- Run every test file before you open a pull request: `node nyx-media/test/<name>.test.js`. CI runs them on Windows.
- A new model or option goes in `nyx-media/lib/providers.js` with a link to the provider's documentation in the
  comment, and a test in `nyx-media/test/build-request.test.js`. Do not guess a field the documentation does not
  settle: mark it UNVERIFIED.
- Add every user-facing string to both `nyx-media/locales/en.json` and `nyx-media/locales/es.json`.
- Nothing that spends money may run without the approval card or `confirmSpend: true`, and a create request is
  never retried.
- Do not commit API keys, usage tokens, balances, session ids, generated media or personal absolute paths.

## Reports

Use the issue templates for bugs and model requests. Report vulnerabilities through GitHub Security Advisories, as
described in `SECURITY.md`.
