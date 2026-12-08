# Rollout

## Onboard a new repository (6 steps)

1. Make it pnpm only: add `packageManager` to `package.json`, commit `pnpm-lock.yaml`, delete other lockfiles, and add the `pnpm-workspace.yaml` flags (`minimumReleaseAge: 4320`, `blockExoticSubdeps: true`, `strictDepBuilds: true`).
2. Use TypeScript and move tests to `test/unit`, `test/e2e` and `test/__mocks__`. Add scripts `test:coverage` (threshold 90, `json-summary` reporter) and `test:e2e`.
3. Add the three caller files from the README (`pull_request.yml`, `push_release.yml`, `security_scan.yml`) pinned to `@v1`, choosing the frontend or backend pull request workflow.
   The caller must list `types: [opened, synchronize, reopened, edited]` under `pull_request`, because the attribution guard reads the PR title and body: without `edited`, a title or body change does not rerun the check. Every edit deliberately reruns the full pipeline (no job is skipped on `edited`, since skipped required checks count as passing); the reusable workflows cancel superseded runs of the same PR and head revision with a workflow-level `concurrency` (group `juv-dev-workflows-pr-<pr number or ref>-<head sha>-frontend|backend`; a rerun of an older revision therefore never cancels the current one, and a push no longer cancels in-flight runs of previous commits, which finish on their own; distinct from any group the caller declares, so the caller is never cancelled by it). For existing consumers, add `edited` to the `pull_request.yml` types in the same rollout that moves them to the version with the guard.
4. Open a PR and wait until the 9 `PR / <job>` checks pass. They must have run once before they can be required.
5. Apply the ruleset: `node scripts/apply-rulesets.mjs --dry-run <repo>`, review the diff, then `--apply`. Keep a backup of the previous ruleset in `odd/ruleset-backups`.
6. Harden Actions settings: `node scripts/harden-actions-settings.mjs --dry-run <repo>`, then `--apply`. Confirm Dependabot security updates are off and alerts on, then merge.

## Release a new pipeline version

1. Branch from `feature/shared-pipeline` (or main once merged) and change actions or workflows.
2. Open a PR in `juv-dev/workflows` and get it reviewed.
3. Canary on one repo. A consumer caller selects only the reusable workflow file: the nested `uses: juv-dev/workflows/.github/...@v1` references inside the workflows and composite actions still resolve to the published `v1`, so a consumer run with callers at `@v1` validates the published tag, not the candidate. To canary a candidate:
   1. In the candidate branch of this repo, temporarily replace every nested `@v1` reference in `.github/workflows` and `.github/actions` with the branch name (`@feature/<name>`) and push it. Never merge that commit: revert it before merging.
   2. In a branch of one consumer (for example `lucah-app`), point the three callers at the same branch name instead of `@v1`. Do not merge that change.
   3. Open a PR in the consumer and confirm the 9 `PR / <job>` checks pass.
   4. Exercise the other two callers separately, because a consumer PR does not trigger them. For `security_scan.yml`, temporarily add `workflow_dispatch:` (or `pull_request:`) to its triggers on the consumer branch and run it. For `push_release.yml`, push a throwaway tag such as `v0.0.0-canary.1` from the consumer branch: the `check` job must run and report that the tag is not on the default branch, so no release is created. The `release` job only runs for tags on the default branch, so confirm it on the first real consumer release after moving `v1`. Delete the throwaway tag in the consumer afterwards.
4. Merge the PR (with the nested references back on `@v1`), then fast-forward `v1` to the merged commit through the API with `force=false`. The API rejects non fast-forward moves, which is the intended guard. `git push --force` of tags is blocked in this environment. Resolve the merged commit explicitly from the PR, not from `HEAD`, which can still be the feature branch:

```bash
SHA=$(gh pr view <number> --repo juv-dev/workflows --json mergeCommit --jq .mergeCommit.oid)
test -n "$SHA"
gh api --method PATCH repos/juv-dev/workflows/git/refs/tags/v1 -f sha="$SHA" -F force=false
```

5. Verify `gh api repos/juv-dev/workflows/git/ref/tags/v1 --jq .object.sha` returns the new SHA and re-run a consumer PR.
6. Never delete or force-move `v1`. Breaking changes ship as `v2` and consumers migrate by PR.
