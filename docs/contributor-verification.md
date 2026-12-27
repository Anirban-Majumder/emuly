# Evidence and review

Use this guide with the [contributor review workflow](../.github/CONTRIBUTING.md#contributor-review-workflow).
Only PRs opened by `codewarnab` are exempt from that workflow. A commit by that
account or a maintainer reviewing someone else's PR does not qualify.

## Before editing

Read the whole issue, including any evidence section. For each requirement,
identify the existing test, the gap and the check you will run. Capture the
baseline on the target branch before editing when a comparison is required.
Record the commit, setup and inputs so someone else can repeat the check.

## Follow the caller

Start where the user starts. For a CLI flag, inspect the request it sends. For
a dashboard action, check which handler receives it. Follow the request through
the API and feature checks to the runner when relevant. Check the response the
caller sees, including errors. A passing helper test cannot show that the actual
route calls the helper.

Use fixtures for isolated checks. When the issue requests a phone trial, use an
Emuly emulator with [Self-host Option B](SELF-HOST.md#option-b-local-without-docker).
It uses your Codespaces hours. Stop the phone when finished.

## Worked examples

These examples show what to check. Record your own observations and follow the
full requirements of the issue you picked.

### Bug fix — an unsupported APK upload

For [#132](https://github.com/codewarnab/emuly/issues/132), try uploading when
the runner lacks `apkUpload` but supports `urlInstall`. Save the original API
status, error code and advice. Repeat on the branch. If the reply suggests a URL,
try it as the same caller and confirm the app installs. Repeat with URL access
denied to check the suggestion disappears. Include the actual replies and any
additional trials requested by the issue.

### Refactor — pointer tracking

For [#136](https://github.com/codewarnab/emuly/issues/136), keep the existing
captured-drag clamping test. On both branches, start a drag and move focus away.
Compare the outgoing messages in order. Each active pointer should receive a
cancel at `x: 0, y: 0`. Start another drag and check the released ID is available.
Record any pre-existing odd behavior separately so the refactor stays focused.

### Documentation — waiting for a phone

For [#145](https://github.com/codewarnab/emuly/issues/145), follow the example
in CLI help with a test phone ID. Check the requested URL. A request to
`/v1?route=...` fetches documentation. Waiting for readiness requires a request
to `/v1/phones/<id>?wait_for=ready`. Record the source line, command, exit code
and response. Run the corrected example exactly as a reader would.

### Evidence only — historical CLI requests

If submitting only findings for [#150](https://github.com/codewarnab/emuly/issues/150),
compare `bin/emuly.mjs` at `9268477` and `ed0b1c1`. Record the body for
`emuly create` with no flags, then show which version accepts `--play-store`
and what it sends. Compare the keys with [CREATE_FIELDS](../lib/phone/phone-api.ts).
Put the results in the requested evidence file. Use `Refs #150` and identify
the remaining implementation work so merging the findings leaves the issue open.

## Before requesting review

- Compare the final diff with each issue requirement. Remove unrelated edits.
- Give another person or a fresh agent the issue and diff without your conclusions.
  Ask which requirement is missing, which test could pass with broken behavior
  and whether the real caller can reach the change.
- Record findings you accepted or rejected and why. Rerun affected tests after
  fixes. Ask for another look if a fix substantially changes the reviewed code.
- Link the evidence and report actual check results. Redact secrets, personal
  data and Codespace names. Never invent a result.
- End with **Not tested** and explain any gaps. Keep the PR in draft while
  mandatory work is missing. If blocked, include the exact failure and the
  decision you need.
