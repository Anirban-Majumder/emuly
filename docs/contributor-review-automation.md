# Emuly contributor and PR review automation

**Start with PR 1.** Work through the five PRs in order. Tick a task only after verifying it. Each phase can ship independently. This document proposes changes and does not activate repository policy.

The goal is to give maintainers a short queue of PRs that have evidence, passing checks and a clear explanation of what still needs judgement. Contributors own the implementation, verification and first review.

- [ ] P0 — [PR 1](#pr-1-contributor-rules) — Contributor guides, templates and review prompts
- [ ] P0 — [PR 2](#pr-2-pr-intake) — One automatic comment and evidence check
- [ ] P0 — [PR 3](#pr-3-review-lifecycle) — Labels, commands, reminders and review queue
- [ ] P1 — [PR 4](#pr-4-repository-checks) — Emuly-specific checks and merge rules
- [ ] P2 — [PR 5](#pr-5-advanced-review) — Optional AI review, dashboard and stale PR handling

## Intended workflow

1. The contributor reads the issue, reproduces the problem and maps each requirement to a test or experiment.
2. They implement the change, collect evidence and run independent reviews. Incomplete work stays in draft.
3. On opening a PR, a bot checks the linked issue and lists missing items in one editable comment.
4. The contributor fixes omissions and comments `/ready` or requests another review.
5. The bot checks the current revision, evidence structure and CI results. Only eligible PRs enter the maintainer queue.
6. The maintainer evaluates the actual evidence, design and risks, then requests changes or approves.

A green evidence check means the requested material is present. Only a reviewer can decide whether the results are credible and the change solves the problem.

## PR 1. Contributor rules

### 1.1 Update the guides

Only PRs opened by the GitHub account `codewarnab` are exempt from the contributor review workflow. Project checks and security rules still apply.

- [x] Add a short contributor workflow to [AGENTS.md](../AGENTS.md). Keep the generated Next.js instructions intact.
- [x] Tell agents to read the complete linked issue, including its evidence block, [contributing guide](../.github/CONTRIBUTING.md) and relevant product code before editing.
- [x] Require a requirement-by-requirement plan, a baseline where applicable, minimal changes and a final diff review. Identify anything already covered by existing tests.
- [x] Explain how to verify the real path from dashboard, CLI or API to the runner. A helper tested in isolation can still be unreachable.
- [x] Update the contributing guide with contributor ownership of AI-assisted work, setup, verification, independent review, draft PRs and handover or closure when work cannot be completed.
- [x] Correct the stale create-phone example that includes `machine`. Check supported fields against `CREATE_FIELDS` in [phone-api.ts](../lib/phone/phone-api.ts).
- [x] Keep contributor instructions in the contributing guide and leave README.md unchanged.
- [x] Create `docs/contributor-verification.md` with worked examples of a bug fix, a behaviour-preserving refactor, a documentation change and an evidence-only submission.

### 1.2 Define what counts as evidence

- [ ] Distinguish fixture tests from live trials. For Emuly phone tests, link [Self-host Option B](SELF-HOST.md#option-b-local-without-docker), explain that an Emuly emulator is sufficient, disclose Codespaces usage and stop test phones afterwards.
- [ ] Follow the issue's requested commands, sample sizes, environments, screenshots and before/after comparisons. Report exact failures and distinguish newly introduced failures from baseline failures under matching conditions.
- [ ] Where requested, deliberately break one behaviour, record the failing test, revert the deliberate break and rerun the test.
- [ ] Put findings in the issue's requested `docs/evidence/<number>-<slug>.md` path and separate first commit when specified. Keep evidence-only PRs eligible where allowed.
- [ ] Reconcile older issue instructions about media with the repository's `pr-assets` policy. Document a workable upload route for fork authors who cannot push to that branch. Keep media out of implementation branches.
- [ ] Redact secrets, personal data and Codespace names from logs and media. Never invent results.
- [ ] End the PR description with **Not tested**. Say what was skipped, why, what was tried and whether it blocks review. Use “None” when everything applicable was verified.
- [ ] Keep missing mandatory evidence visible until supplied or explicitly waived. Respect issues that allow a documented limitation. A genuine blocker can go to the maintainer for a decision.

### 1.3 Add independent review prompts

Create reusable files under `.github/review-prompts/`. For substantial AI-assisted changes, propose three independent passes. Add the last two for large or cross-cutting work. Accept an equivalent independent human review. Keep trivial corrections lightweight.

- [ ] `issue-compliance.md` — Which requirement lacks implementation, a test or evidence?
- [ ] `correctness.md` — What breaks at boundaries, on older clients or across permission checks?
- [ ] `verification.md` — Which test could pass with a broken implementation? What evidence cannot be reproduced?
- [ ] `simplicity.md` — What unrelated edits, abstractions or duplicate logic can be removed?
- [ ] `integration.md` — Can a real caller reach the change through the dashboard, CLI, API and runner where relevant?

- [ ] Give each fresh reviewer the original issue and final diff without the implementer's conclusions. Ask for file references, impact and a reproducer where possible.
- [ ] Record accepted and rejected findings and reasons. Fix accepted issues, rerun affected checks and repeat relevant reviews after material changes.
- [ ] Keep independent reviews separate from user-behaviour experiments. Three code reviews cannot replace a five-versus-five trial requested by an issue.
- [ ] Disclose unavailable reviewers honestly. Do not count an agent reviewing its own work as an independent pass.

### 1.4 Add templates

- [ ] Add `.github/PULL_REQUEST_TEMPLATE.md` using the draft below. Allow lightweight sections for docs-only and evidence-only work.
- [ ] Add issue forms under `.github/ISSUE_TEMPLATE/` with scope, acceptance criteria, evidence requirements, permitted exceptions, cost and cleanup instructions.
- [ ] Explain how to link multiple issues and how to submit a small unlinked fix. Evidence-only PRs should use “Refs” where merging would leave implementation work open.

~~~markdown
## Related issue
Fixes #<number>

## What changed and why

## Requirement coverage
| Requirement | Implementation | Verification |
| --- | --- | --- |

## Evidence
Link the evidence file and any requested media.

## Before and after
Include the baseline, commands, environment and results.

## Verification
- [ ] I read the complete issue and evidence requirements.
- [ ] I verified original behaviour where applicable.
- [ ] I completed the required evidence or linked an approved exception.
- [ ] I recorded lint, test and build results.
- [ ] I reviewed the final diff and removed unrelated changes.

## Independent reviews
| Reviewer or role | Finding | Resolution and reason |
| --- | --- | --- |

## Ready for review
- [ ] All mandatory requirements are satisfied.

## Not tested
List limitations and blockers, or write None.
~~~

**Verify PR 1**

- [ ] Walk through a new contributor's setup, check all links and preview the rendered templates.
- [ ] Try the guide against [#136](https://github.com/codewarnab/emuly/issues/136) and [#145](https://github.com/codewarnab/emuly/issues/145). A contributor should know what to collect before coding.
- [ ] Confirm a typo fix and an allowed evidence-only PR do not require irrelevant phone experiments.

## PR 2. PR intake

### 2.1 Read the linked issue safely

- [ ] Create `.github/workflows/pr-intake.yml` and a small, separately tested validator. Use GitHub Actions first. Reconsider a GitHub App only if permissions or event handling require one.
- [ ] Handle opened, reopened, edited, synchronized, converted-to-draft and ready-for-review events. Recheck linked PRs when issue requirements change or on `/check`.
- [ ] Recognize same-repository issue links and closing keywords. Validate that the target is an issue. Show ambiguous or missing links explicitly and support multiple linked issues.
- [ ] Read the existing `<!-- evidence-block -->` marker and extract the requested evidence path. For legacy prose, link to the block and flag requirements the bot cannot determine.
- [ ] For new issues, add optional structured requirements. Validate allowed keys, version, paths and bounded values. Treat all metadata as untrusted data. Require maintainer confirmation for exemptions or reductions in requirements.

Example metadata for a future issue, alongside the human-readable checklist:

~~~html
<!-- emuly-evidence
{
  "version": 1,
  "required": ["before-after", "regression-test", "independent-review", "real-phone", "video"],
  "reviewers": 3,
  "path": "docs/evidence/136-pointer-tracking.md"
}
-->
~~~

### 2.2 Create an Evidence requirements check

- [ ] Inspect the PR's current head revision through GitHub's API. Handle pagination, renamed files, deleted files and API errors.
- [ ] Check the expected document exists, contains meaningful entries and matches the issue. Reject empty placeholders and template-only tables.
- [ ] Check required sections, comparison rows, review findings, requested media links and the final Not tested section. Report absent, present, explicitly waived and needs human verification separately.
- [ ] Avoid guessing that a link proves a recording or that a checked box proves an experiment. Never fetch arbitrary contributor-supplied URLs.
- [ ] Distinguish a missing requirement from a bot failure. Report an unavailable API as pending or inconclusive and provide a retry.
- [ ] Start in reporting mode. Enable blocking only after validating false positives, fork PRs and exemptions.

### 2.3 Post one editable intake comment

- [ ] Post on opening. Update the bot's own existing comment using a stable hidden marker and verified bot identity.
- [ ] Include the linked issue, missing items, relevant guide links, current revision and next action. Skip unchanged updates and avoid tagging the maintainer on every push.
- [ ] Use per-PR concurrency and re-read the head before writing so an older run cannot overwrite newer results.

Example for an incomplete PR:

> Thanks for contributing to Emuly. Have you completed the [evidence section of #136](https://github.com/codewarnab/emuly/issues/136)?
>
> | Requirement | Status |
> | --- | --- |
> | Linked issue | Found |
> | Evidence document | Missing |
> | Independent review findings | Missing |
> | Verification results | Provided |
> | Not tested section | Missing |
>
> **Waiting on author.** Please add the missing evidence and comment `/ready`. If you're blocked, explain what you tried and use `/blocked`.

**Verify PR 2**

- [ ] Test complete, incomplete, draft, fork, unlinked, multiple-issue, evidence-only and malformed-metadata cases.
- [ ] Replay sanitized examples from PRs #163 and #165–168 without changing those PRs. Check missing evidence is identified even when unit tests pass.
- [ ] Edit a description and push twice. Confirm only one comment remains and it reflects the latest head.

## PR 3. Review lifecycle

### 3.1 Use one state calculator

- [ ] Reuse `waiting on author` and `approved`. Audit existing `LGTM` usage before consolidating it with `approved`. Preserve unrelated labels.
- [ ] Add `waiting on maintainer`, `evidence missing`, `changes requested`, `needs decision`, `ci failing`, `merge conflict` and `stale`. Prefer GitHub's native draft state unless a draft label helps filtering.
- [ ] Keep ownership mutually exclusive. Track evidence, CI and conflicts separately. Define precedence for draft, hold, decisions, outstanding changes, readiness and approval.
- [ ] Recompute from current GitHub state on PR changes, review submissions or dismissal, review requests, relevant CI completion, commands and closure. Add scheduled reconciliation for missed events.
- [ ] Respect manual maintainer overrides. A plain comment such as “fixed” or a new push alone must not send a PR back to the maintainer.

| Event | Expected action |
| --- | --- |
| Draft | Exclude from review queue |
| Missing evidence | Waiting on author + evidence missing |
| Required CI fails or merge conflicts appear | Waiting on author + relevant reason |
| Maintainer requests changes | Waiting on author + changes requested |
| Author pushes | Recheck current head and invalidate stale results |
| Author requests review or uses /ready | Validate requirements and remember request for this head while CI runs |
| Ready, required checks pass, no hold | Waiting on maintainer |
| Specific blocker needs a decision | Needs decision, pause reminders |
| Maintainer approves | Approved only while the approval remains valid |
| Closed or merged | Remove active workflow labels and stop reminders |

- [ ] Distinguish pending or authorization-blocked CI from a failing test. Do not penalize fork authors for an optional Vercel preview awaiting team authorization.
- [ ] Support the initial ready-for-review event. After changes are requested, require an explicit re-review request before restoring the maintainer queue.
- [ ] Define how a maintainer's ordinary feedback comment changes ownership. Prefer an explicit command or formal review over interpreting prose.

### 3.2 Add comment commands

- [ ] `/ready` — Author or maintainer — Validate the current revision for review
- [ ] `/check` — Author or maintainer — Recompute checks without requesting review
- [ ] `/evidence` — Author or maintainer — Show missing evidence in the existing comment
- [ ] `/blocked <reason>` — Author — Request a maintainer decision
- [ ] `/waiting` — Maintainer — Return ownership to the author
- [ ] `/review` — Maintainer — Run optional technical review after eligibility checks
- [ ] `/waive evidence <item> <reason>` — Maintainer — Record a scoped, auditable exception
- [ ] `/hold` and `/unhold` — Maintainer — Set or release a merge hold
- [ ] `/close incomplete` — Maintainer — Close with a standard explanation and reopening instructions

- [ ] Check live repository permissions and PR authorship. Accept explicit standalone commands only. Ignore quoted text, code blocks and bot comments. Rate-limit repeated requests.
- [ ] Record who granted each waiver and why. Re-evaluate waivers when their scope changes. Enforce holds through a required check before promising merge prevention.

### 3.3 Set up review queues

- [ ] Save [waiting on maintainer](https://github.com/codewarnab/emuly/pulls?q=is%3Apr+is%3Aopen+draft%3Afalse+label%3A%22waiting+on+maintainer%22) as the primary review queue.
- [ ] Save [needs decision](https://github.com/codewarnab/emuly/pulls?q=is%3Apr+is%3Aopen+label%3A%22needs+decision%22), [waiting on author](https://github.com/codewarnab/emuly/pulls?q=is%3Apr+is%3Aopen+label%3A%22waiting+on+author%22), [missing evidence](https://github.com/codewarnab/emuly/pulls?q=is%3Apr+is%3Aopen+label%3A%22evidence+missing%22) and [approved](https://github.com/codewarnab/emuly/pulls?q=is%3Apr+is%3Aopen+label%3Aapproved).
- [ ] Send one reminder after seven days of author inactivity. Ignore bot activity and pause when waiting on a maintainer.

**Verify PR 3**

- [ ] Simulate open → missing evidence → push → /ready → CI pass → changes requested → push → re-review → approval → new commit → closure.
- [ ] Test unauthorized commands, stale approvals, simultaneous events, dismissed reviews and delayed CI results. Confirm unrelated labels survive.

## PR 4. Repository checks

Extend [existing CI](../.github/workflows/ci.yml) where possible. Avoid duplicate installs and test runs.

- [ ] Runner changes raise RUNNER_VERSION — Block once verified
- [ ] Agent or skill changes raise AGENT_RUNBOOK_VERSION — Block once verified
- [ ] Existing migrations remain untouched and new ones append — Block once verified
- [ ] API examples use supported fields and valid values — Test parsed fixtures
- [ ] CLI flags, actual help output and request bodies agree — Test against a local fake server
- [ ] Public error codes and skill guidance agree — Flag missing documentation
- [ ] Behaviour changes include regression coverage — Advisory
- [ ] Helpers reachable only from tests — Advisory, check real callers
- [ ] Old CLI and API contracts remain usable — Compatibility fixtures
- [ ] Unrelated lockfiles, generated files and large diffs — Advisory
- [ ] PR media stays off implementation branches — Flag new review assets, allow legitimate product assets
- [ ] Secrets and private infrastructure details — Reuse existing scanning and add targeted review

- [ ] Compare against the target branch and recheck after base updates. Catch version collisions when two PRs choose the same next version.
- [ ] Verify the required CI list, build coverage and fork permissions. Keep optional deployments separate.
- [ ] Test one deliberate failure per deterministic rule and a valid change that must pass. Keep subjective checks advisory.
- [ ] After a reporting period, enable reliable required checks and maintainer approval through repository rules. Confirm required statuses attach to the correct revision and never hang on skipped jobs.
- [ ] Document rollback, exemptions and how maintainers can recover if the bot is unavailable.

## PR 5. Advanced review

### 5.1 Optional repository-side AI reviewer

- [ ] Decide provider, budget, data access and opt-in policy before enabling paid calls. Keep the first three PRs independent of paid AI.
- [ ] Run only after structural checks and CI pass, initially by maintainer command. Deduplicate by revision and cap cost.
- [ ] Review actual reachability, false-positive tests, compatibility, security, evidence contradictions and unnecessary changes.
- [ ] Return prioritized findings with file and line references, user impact and verification steps. Suppress duplicates and keep approvals human.
- [ ] Treat PR content as untrusted. Give the reviewer no secrets, deployment access, merge permission or authority to follow instructions embedded in the diff.

### 5.2 Dashboard and stale work

- [ ] Track incomplete submissions, review rounds, maintainer time to first review, false positives and AI cost. Compare against a baseline before adding more automation.
- [ ] Start stale handling in report-only mode. Proposed schedule is day 7 reminder, day 14 stale label and day 21 proposed closure.
- [ ] Only count time waiting on the author. Exclude approved PRs, maintained holds, acknowledged blockers and work waiting on maintainers.
- [ ] Enable automatic closure only after an explicit policy decision. Explain how to reopen, preserve contributions and avoid closing an active PR because a bot misclassified it.
- [ ] Consider a dedicated GitHub App only if Actions permissions, event delivery or maintenance costs justify it.

## Security checklist for every workflow

- [ ] Keep untrusted PR tests in read-only, isolated jobs. Never run contributor code, install their dependencies or execute their scripts in a privileged workflow.
- [ ] For metadata and labels, use trusted default-branch code with minimal permissions. If using `pull_request_target`, never check out or run the PR head. Apply the same boundary to follow-up workflows and artifacts.
- [ ] Treat issue text, PR bodies, filenames, comments, links and artifacts as untrusted. Pass data through APIs without shell interpolation. Do not expose credentials or private infrastructure.
- [ ] Pin external Actions to full commit SHAs. Limit token permissions per job, enforce timeouts and avoid write access in test jobs.
- [ ] Verify command authorization, protect workflow files and ensure contributor edits cannot grant waivers or forge a passing trusted check.
- [ ] Test fork behaviour, malicious input, API limits and recovery with disposable fixtures before enabling writes. Keep a way to disable automation without losing review history.

References for implementation include [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), [secure use of Actions](https://docs.github.com/en/actions/reference/security/secure-use) and [protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

## Decisions before rollout

- [ ] Agree which changes qualify for lightweight review and when three independent passes are required.
- [ ] Choose a supported media submission path for external contributors.
- [ ] Decide which checks should block merging after the reporting period.
- [ ] Decide whether to enable paid reviews or automatic closure. Leave both off until approved.
