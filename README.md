# workflows

Central repository of shared GitHub Actions and reusable workflows for every `juv-dev` repository, except `gentle-shell` and `gentle-ai`. Every consumer calls the same pipeline pinned to the moving major tag `v1`, so the checks are identical across repos. It uses only free GitHub features and works for public and private repositories.

## Pipeline

One reusable workflow per project type (`frontend-pull-request.yml`, `backend-pull-request.yml`) runs 9 jobs. Checks are named `PR / <job>` because the caller job is named `PR`.

| Stage | Job | What it does |
| --- | --- | --- |
| 1 (parallel) | `vulnerability-scan` | OSV scanner over the lockfile |
| 1 (parallel) | `sca-scan` | `pnpm audit`, license allow list and workspace hardening flags |
| 1 (parallel) | `sast-scan` | Bearer on the source and zizmor on `.github/workflows` |
| 1 (parallel) | `secrets-scan` | TruffleHog |
| 2 | `load-values` | Repository contract checks: no AI artifacts, pnpm only, project values |
| 3 | `unit-test` | `pnpm run test:coverage`, coverage threshold 90 |
| 4 | `e2e` | `pnpm run test:e2e` (Playwright browsers on frontend only) |
| 5 | `sonarqube-check` | Duplication, type coverage and optional SonarQube |
| 6 | `validate-tag` | Fails when the `package.json` version is already tagged |

Other workflows: `release.yml` (creates a GitHub Release when a `v*` tag is on the default branch) and `security-scan.yml` (the four scans, for push and weekly schedule). Actions live in `.github/actions/*`.

Security rules: no `pull_request_target`, no `workflow_run`, least-privilege `permissions` per job, read-only default token, third-party actions pinned by SHA.

## Caller files

Copy these three files into `.github/workflows/` of the consumer repo. Use `backend-pull-request.yml` instead of `frontend-pull-request.yml` for backend repos.

`pull_request.yml`

```yaml
name: Workflow PR

on:
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened, edited]

permissions:
  contents: read

jobs:
  pr:
    name: PR
    permissions:
      contents: read
      pull-requests: write
    uses: juv-dev/workflows/.github/workflows/frontend-pull-request.yml@v1
```

`push_release.yml`

```yaml
name: Workflow Release

on:
  push:
    tags:
      - 'v*'

permissions:
  contents: read

jobs:
  release:
    name: Release
    permissions:
      contents: write
    uses: juv-dev/workflows/.github/workflows/release.yml@v1
```

`security_scan.yml`

```yaml
name: Workflow Security Scan

on:
  push:
    branches: [main]
  schedule:
    - cron: '0 0 * * 0'

permissions:
  contents: read

jobs:
  security:
    name: Security
    permissions:
      contents: read
    uses: juv-dev/workflows/.github/workflows/security-scan.yml@v1
```

## Repository contract

- pnpm only, with the `packageManager` field in `package.json`. `package-lock.json` and `yarn.lock` fail `load-values`.
- TypeScript for every Node project.
- Tests live next to `package.json`: `test/unit`, `test/e2e` and `test/__mocks__`.
- `pnpm run test:coverage` enforces coverage >= 90 and writes `coverage/coverage-summary.json` (reporter `json-summary`).
- `pnpm run test:e2e` runs the end to end tests (Playwright for frontend, API tests for backend).
- `pnpm-workspace.yaml` hardening flags:

```yaml
minimumReleaseAge: 4320
blockExoticSubdeps: true
strictDepBuilds: true
```

## Optional inputs

Inputs of the `sonarqube-check` action (defaults in `.github/actions/sonarqube-check/action.yml`):

| Input | Default | Meaning |
| --- | --- | --- |
| `node-version` | `24` | Node.js version |
| `jscpd-threshold` | `5` | Max percentage of duplicated code |
| `type-coverage-min` | `95` | Minimum percentage of typed code |
| `sonar-token` | empty | Empty skips the Sonar scan, so no server or payment is needed |
| `sonar-host-url` | empty | SonarQube server URL |

Other action inputs: `unit-test` (`coverage-threshold` default 90, `coverage-path`), `sast-scan` (`zizmor-version`, `zizmor-min-severity`). The reusable workflows do not forward inputs today, so consumers run with the defaults; forwarding is a change to release as a new pipeline version (see `docs/rollout.md`).

## Attribution guard

The `Check commit attribution` step of `load-values` runs `scripts/check-ai-attribution.sh` over the PR commits (`<base sha>..HEAD`, merge commits skipped, `fetch-depth: 0`) and fails the PR when:

- a `Co-authored-by:` or `Signed-off-by:` trailer, in any commit message, the PR title or the PR body, names anyone outside the allow-list. The only allowed identities are `juv-dev`, `Jesus Ugaz`, `jesusugazv@gmail.com` and `juv-dev@users.noreply.github.com` (also as `<digits>+juv-dev@users.noreply.github.com`). Matching is case-insensitive and exact on the name or the email, so bots (`coderabbitai[bot]`, `dependabot[bot]`, `github-actions[bot]`), AIs and any other human are rejected, and a trailer that also names an AI is rejected even next to an allowed identity.
- the author or committer name or email is an AI identity (deny-list: copilot, claude, anthropic, openai, chatgpt, gpt, gemini, codex, cursor, windsurf, codeium, aider, devin, coderabbit, coderabbitai, sweep, tabnine, amazon q, ai-assistant). The allow-list is not applied here, so `dependabot[bot]`, `github-actions[bot]` and GitHub web-flow merges (`GitHub <noreply@github.com>`) pass.
- a `Generated with` or `Generated by` line names an AI identity.

Deny-list entries match as whole words (`Gptfan` passes, `Gpt Fan` and `gpt-4` are flagged; a human whose name has an entry as a separate word is flagged too). On a push event there is no base sha and the step is skipped with a notice. The output lists the short sha, the offending line and the fix. For a trailer or message finding: `git commit --amend` for the last commit, or `git rebase -i <base>` with `reword` on the offending commits only to delete the line, then force-push; the PR title and body are edited on GitHub. For an author or committer identity finding, `git commit --amend` keeps the author, so the check would fail again: after confirming your `user.name` and `user.email` are correct, for an author finding run `git commit --amend --reset-author --no-edit` on the last commit; for several commits run `git rebase -i <base>`, mark only the offending commits `edit`, and on each stop run `git commit --amend --reset-author --no-edit` then `git rebase --continue`, then force-push. For a committer-only finding do not use `--reset-author` (it would also rewrite the author): a plain `git commit --amend --no-edit` refreshes the committer from your git config. The PR title and body reach the script through `env:`, never interpolated into the shell.

The guard reads the PR title and body, so the caller must also run on `edited` (see `types` in the caller example). Every `edited` event deliberately reruns the full pipeline (scans, `load-values`, tests): no job is skipped on `edited`, because a skipped required check counts as passing and the latest run wins, so an author could otherwise edit the title after a failed scan and unblock the merge. To bound the cost, both reusable PR workflows set a workflow-level `concurrency` (group `juv-dev-workflows-pr-${{ github.event.pull_request.number || github.ref }}-${{ github.event.pull_request.head.sha || github.sha }}-frontend` or `-backend`, `cancel-in-progress: true`; the namespace is deliberately distinct from any caller concurrency group, because `github.workflow` resolves to the caller workflow name and a shared group could cancel the caller), so a newer run for the same PR and the same head revision (a title or body edit on an unchanged commit) cancels the older one. The group is revision-aware on purpose: a rerun of an older revision keeps its old SHA, so it can never cancel the run validating the current revision. The tradeoff: a push no longer cancels in-flight runs of previous commits, which finish on their own (their results are not required for the new head). `cancel-in-progress: true` stays right because, within one revision, only the latest title/body text matters and the newest run supersedes the rest. Consumers must add `edited` to the `types` of their `pull_request.yml` (see `docs/rollout.md`); without it, text changes do not rerun the check.

An explicitly empty or blank `AI_IDENTITIES` / `ai-identities` (for example `''` or `,`) disables only the AI deny-list matching; the trailer allow-list is still enforced. When the variable is unset the default deny-list applies. In the `load-values` action the input defaults to the deny-list above, so omitting it keeps the default, while passing an empty string explicitly disables the deny-list.

Inputs of `load-values`: `allowed-trailer-identities` (default `juv-dev,Jesus Ugaz,jesusugazv@gmail.com,juv-dev@users.noreply.github.com`; entries with `@` are emails, the rest exact names) and `ai-identities` (the deny-list above, comma separated). Like the other inputs, the reusable workflows do not forward them today. Run the tests with `node --test`.

## Versioning

`v1` is a moving major tag. It only advances by fast-forward to a commit that passed a canary on a consumer repo. Never force-push or delete it. Because `git push --force` of tags is blocked, the tag moves through the API with `force=false` (see `docs/rollout.md`). Breaking changes need a new major tag.

## Bearer false positives

When Bearer reports a false positive, record it instead of weakening the scan: run `bearer ignore add <fingerprint> --false-positive --comment "<why it is safe>"` locally, which writes `bearer.ignore` at the repository root, and commit that file in the same PR. Each entry keeps the fingerprint, author, comment and `false_positive: true`, and is reviewed like code.

## Rulesets and settings as code

- `rulesets/branch-protection.json` is the `branch protection` ruleset: default branch only, no deletion, no non-fast-forward, pull request with 0 approvals, resolved threads and stale reviews dismissed on push, no Copilot code review rule, strict required checks (the 9 `PR / <job>`), admin bypass for pull requests only.
- `node scripts/apply-rulesets.mjs [--dry-run|--apply] <repo...>` or `--all-from <file>` creates or updates it by name and prints the diff of required contexts, differing rules and differing fields. It ignores nothing silently: two documented equivalences are printed as `note:` lines, namely a live ref condition `refs/heads/<default branch>` (the template uses the equivalent, safer `~DEFAULT_BRANCH`) and the `integration_id` of required checks, which is not compared. The template has no `copilot_code_review` rule: rules of types the template does not manage (such as a live `copilot_code_review`) are never removed: they are kept unchanged in the `PUT` payload and listed as `kept (not managed by the template)`. Rules of managed types (`deletion`, `non_fast_forward`, `pull_request`, `required_status_checks`) are still reconciled to the template.
- `node scripts/harden-actions-settings.mjs [--dry-run|--apply] <repo...>` sets the default workflow token to read, disables Actions approving pull requests and, on public repos, requires approval from all external contributors.
- Both default to dry-run, need an authenticated `gh` CLI, and refuse `gentle-shell` and `gentle-ai`.
- Backups of the previous rulesets: `C:/Developers/JuvDev/odd/ruleset-backups`. Before and after of the Actions settings: `C:/Developers/JuvDev/odd/actions-settings-before-after.json`.
- Tests of the script helpers: `node --test`.

See `docs/rollout.md` to onboard a repository or release a new pipeline version.
