import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs, parseRepoList, resolveRepos } from '../scripts/lib.mjs';
import { buildPayload, computeDiff, diffContexts, findOwnRuleset, formatDiff, getContexts } from '../scripts/apply-rulesets.mjs';
import { diffSettings } from '../scripts/harden-actions-settings.mjs';

const template = JSON.parse(readFileSync(new URL('../rulesets/branch-protection.json', import.meta.url), 'utf8'));

test('parseArgs defaults to dry-run semantics and collects repos', () => {
  const o = parseArgs(['a', 'b']);
  assert.deepEqual(o.repos, ['a', 'b']);
  assert.equal(o.apply, false);
});

test('parseArgs accepts --apply and --all-from', () => {
  const o = parseArgs(['--apply', '--all-from', 'repos.txt']);
  assert.equal(o.apply, true);
  assert.equal(o.allFrom, 'repos.txt');
});

test('parseArgs rejects bad input', () => {
  assert.throws(() => parseArgs([]), /at least one repo/);
  assert.throws(() => parseArgs(['a', '--apply', '--dry-run']), /mutually exclusive/);
  assert.throws(() => parseArgs(['a', '--nope']), /unknown option/);
  assert.throws(() => parseArgs(['--all-from']), /requires a value/);
});

test('parseRepoList ignores blanks and comments', () => {
  assert.deepEqual(parseRepoList('a\r\n\n# x\nb # c\n'), ['a', 'b']);
});

test('resolveRepos prefixes owner, dedupes and refuses excluded repos', () => {
  const read = () => 'b\na\n';
  assert.deepEqual(resolveRepos({ repos: ['a'], allFrom: 'f', owner: 'juv-dev' }, read), ['juv-dev/a', 'juv-dev/b']);
  assert.throws(() => resolveRepos({ repos: ['gentle-shell'], allFrom: null, owner: 'juv-dev' }), /refusing/);
  assert.throws(() => resolveRepos({ repos: ['x/Gentle-AI'], allFrom: null, owner: 'juv-dev' }), /refusing/);
});

test('template has the 9 required contexts', () => {
  assert.equal(getContexts(template).length, 9);
});

test('diffContexts reports added, removed and unchanged', () => {
  assert.deepEqual(diffContexts(['a', 'b'], ['b', 'c']), { added: ['c'], removed: ['a'], unchanged: ['b'] });
});

test('computeDiff creates when missing and detects no changes when equal', () => {
  const create = computeDiff(null, template);
  assert.equal(create.action, 'create');
  assert.equal(create.contexts.added.length, 9);
  const same = computeDiff(structuredClone(template), template);
  assert.equal(same.changed, false);
  assert.equal(formatDiff('r/x', same), 'r/x: no changes');
});

test('findOwnRuleset searches every page and returns undefined when absent', () => {
  const pages = [[{ id: 1, name: 'other' }], [{ id: 2, name: 'branch protection' }]];
  assert.equal(findOwnRuleset(pages, 'branch protection').id, 2);
  assert.equal(findOwnRuleset([[], []], 'branch protection'), undefined);
});

test('computeDiff detects removed contexts and ignores integration_id', () => {
  const existing = structuredClone(template);
  const rule = existing.rules.find((r) => r.type === 'required_status_checks');
  rule.parameters.required_status_checks = [{ context: 'quality', integration_id: 15368 }];
  const diff = computeDiff(existing, template);
  assert.equal(diff.changed, true);
  assert.equal(diff.contexts.removed[0], 'quality');
  assert.equal(diff.contexts.added.length, 9);
  assert.deepEqual(diff.changedRules, ['required_status_checks']);
});

test('template carries the live pull_request parameters and no copilot_code_review rule', () => {
  const pr = template.rules.find((r) => r.type === 'pull_request').parameters;
  assert.equal(pr.dismiss_stale_reviews_on_push, true);
  assert.equal(pr.required_review_thread_resolution, true);
  assert.equal(pr.required_approving_review_count, 0);
  assert.equal(template.rules.some((r) => r.type === 'copilot_code_review'), false);
});

test('computeDiff keeps an extra live copilot_code_review rule instead of reporting it', () => {
  const existing = structuredClone(template);
  existing.rules.push({ type: 'copilot_code_review', parameters: { review_on_push: true, review_draft_pull_requests: true } });
  const diff = computeDiff(existing, template, 'main');
  assert.equal(diff.changed, false);
  assert.deepEqual(diff.changedRules, []);
  assert.deepEqual(diff.kept, ['copilot_code_review']);
  assert.match(formatDiff('r/x', diff), /kept \(not managed by the template\): copilot_code_review/);
});

test('buildPayload preserves extra live rules unchanged and keeps the template as is', () => {
  const copilot = { type: 'copilot_code_review', parameters: { review_on_push: true, review_draft_pull_requests: true } };
  const existing = structuredClone(template);
  existing.rules.push(structuredClone(copilot));
  const payload = buildPayload(existing, template);
  assert.deepEqual(payload.rules.find((r) => r.type === 'copilot_code_review'), copilot);
  assert.equal(payload.rules.length, template.rules.length + 1);
  assert.equal(template.rules.some((r) => r.type === 'copilot_code_review'), false);
});

test('buildPayload still overwrites managed rules with the template', () => {
  const existing = structuredClone(template);
  existing.rules.find((r) => r.type === 'pull_request').parameters.dismiss_stale_reviews_on_push = false;
  existing.rules.push({ type: 'copilot_code_review' });
  const payload = buildPayload(existing, template);
  assert.deepEqual(payload.rules.filter((r) => r.type !== 'copilot_code_review'), template.rules);
});

test('computeDiff reports differing pull_request parameters', () => {
  const existing = structuredClone(template);
  existing.rules.find((r) => r.type === 'pull_request').parameters.dismiss_stale_reviews_on_push = false;
  assert.deepEqual(computeDiff(existing, template, 'main').changedRules, ['pull_request']);
});

test('computeDiff treats refs/heads/<default> as equivalent to ~DEFAULT_BRANCH and says so', () => {
  const existing = structuredClone(template);
  existing.conditions.ref_name.include = ['refs/heads/main'];
  const diff = computeDiff(existing, template, 'main');
  assert.equal(diff.changed, false);
  assert.match(formatDiff('r/x', diff), /^r\/x: no changes\n  note: ref condition refs\/heads\/main is treated as equivalent to ~DEFAULT_BRANCH/);
  const other = computeDiff(existing, template, 'develop');
  assert.deepEqual(other.changedFields, ['conditions']);
});

test('computeDiff notes that integration_id is not compared', () => {
  const existing = structuredClone(template);
  for (const rule of existing.rules) {
    if (rule.type === 'required_status_checks') rule.parameters.required_status_checks.forEach((c) => { c.integration_id = 15368; });
  }
  const diff = computeDiff(existing, template, 'main');
  assert.equal(diff.changed, false);
  assert.match(formatDiff('r/x', diff), /integration_id is not compared/);
});

test('diffSettings lists only differing keys', () => {
  const d = diffSettings({ a: 'write', b: false }, { a: 'read', b: false });
  assert.deepEqual(d, [{ key: 'a', from: 'write', to: 'read' }]);
  assert.deepEqual(diffSettings({ a: 1 }, { a: 1 }), []);
});
