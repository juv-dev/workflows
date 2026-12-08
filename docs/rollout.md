# Rollout

## Onboard a new repository (6 steps)

1. Make it pnpm only: add `packageManager` to `package.json`, commit `pnpm-lock.yaml`, delete other lockfiles, and add the `pnpm-workspace.yaml` flags (`minimumReleaseAge: 4320`, `blockExoticSubdeps: true`, `strictDepBuilds: true`).
2. Use TypeScript and move tests to `test/unit`, `test/e2e` and `test/__mocks__`. Add scripts `test:coverage` (threshold 90, `json-summary` reporter) and `test:e2e`.
3. Add the three caller files from the README (`pull_request.yml`, `push_release.yml`, `security_scan.yml`) pinned to `@v1`, choosing the frontend or backend pull request workflow.
4. Open a PR and wait until the 9 `PR / <job>` checks pass. They must have run once before they can be required.
5. Apply the ruleset: `node scripts/apply-rulesets.mjs --dry-run <repo>`, review the diff, then `--apply`. Keep a backup of the previous ruleset in `odd/ruleset-backups`.
6. Harden Actions settings: `node scripts/harden-actions-settings.mjs --dry-run <repo>`, then `--apply`. Confirm Dependabot security updates are off and alerts on, then merge.

## Release a new pipeline version

1. Branch from `feature/shared-pipeline` (or main once merged) and change actions or workflows.
2. Open a PR in `juv-dev/workflows` and get it reviewed.
3. Canary on one repo: in a branch of one consumer (for example `lucah-app`) point the three callers at the commit SHA or the branch instead of `@v1` and confirm the 9 checks pass. Do not merge that change.
4. Merge the PR, then fast-forward `v1` to the merged commit through the API with `force=false`. The API rejects non fast-forward moves, which is the intended guard. `git push --force` of tags is blocked in this environment.

```bash
SHA=$(git rev-parse HEAD)
gh api --method PATCH repos/juv-dev/workflows/git/refs/tags/v1 -f sha="$SHA" -F force=false
```

5. Verify `gh api repos/juv-dev/workflows/git/ref/tags/v1 --jq .object.sha` returns the new SHA and re-run a consumer PR.
6. Never delete or force-move `v1`. Breaking changes ship as `v2` and consumers migrate by PR.
