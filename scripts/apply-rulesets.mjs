#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gh, parseArgs, resolveRepos } from './lib.mjs';

export { parseArgs };

const RULESET_PATH = fileURLToPath(new URL('../rulesets/branch-protection.json', import.meta.url));

export function getContexts(ruleset) {
  const rule = (ruleset?.rules ?? []).find((r) => r.type === 'required_status_checks');
  return (rule?.parameters?.required_status_checks ?? []).map((c) => c.context);
}

export function findOwnRuleset(pages, name) {
  return pages.flat().find((r) => r.name === name);
}

export function diffContexts(current, desired) {
  const have = new Set(current);
  const want = new Set(desired);
  return {
    added: desired.filter((c) => !have.has(c)),
    removed: current.filter((c) => !want.has(c)),
    unchanged: desired.filter((c) => have.has(c)),
  };
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortDeep(value[k])]));
  }
  return value;
}

export function normalizeRuleset(ruleset, template) {
  const templateRules = new Map(template.rules.map((r) => [r.type, r]));
  const rules = (ruleset.rules ?? []).filter((rule) => templateRules.has(rule.type)).map((rule) => {
    const wanted = templateRules.get(rule.type);
    if (!wanted?.parameters) return { type: rule.type };
    const parameters = {};
    for (const key of Object.keys(wanted.parameters)) parameters[key] = rule.parameters?.[key];
    if (rule.type === 'required_status_checks') {
      parameters.required_status_checks = (parameters.required_status_checks ?? [])
        .map((c) => ({ context: c.context }))
        .sort((a, b) => a.context.localeCompare(b.context));
    }
    return { type: rule.type, parameters };
  });
  rules.sort((a, b) => a.type.localeCompare(b.type));
  const ref = ruleset.conditions?.ref_name ?? {};
  return sortDeep({
    name: ruleset.name,
    target: ruleset.target,
    enforcement: ruleset.enforcement,
    conditions: { ref_name: { include: ref.include ?? [], exclude: ref.exclude ?? [] } },
    bypass_actors: (ruleset.bypass_actors ?? []).map((a) => ({
      actor_id: a.actor_id,
      actor_type: a.actor_type,
      bypass_mode: a.bypass_mode,
    })),
    rules,
  });
}

export const DEFAULT_BRANCH_TOKEN = '~DEFAULT_BRANCH';

export function collectNotes(existing, template, defaultBranch) {
  const notes = [];
  const include = existing.conditions?.ref_name?.include ?? [];
  const wanted = template.conditions?.ref_name?.include ?? [];
  if (
    defaultBranch &&
    wanted.length === 1 &&
    wanted[0] === DEFAULT_BRANCH_TOKEN &&
    include.length === 1 &&
    include[0] === 'refs/heads/' + defaultBranch
  ) {
    notes.push('ref condition refs/heads/' + defaultBranch + ' is treated as equivalent to ' + DEFAULT_BRANCH_TOKEN + ' (documented equivalence)');
  }
  const checks = (getContexts(existing).length ? existing.rules.find((r) => r.type === 'required_status_checks').parameters.required_status_checks : []);
  if (checks.some((c) => c.integration_id !== undefined && c.integration_id !== null)) {
    notes.push('required check integration_id is not compared (documented)');
  }
  return notes;
}

export function findKeptRules(existing, template) {
  const managed = new Set(template.rules.map((r) => r.type));
  return (existing?.rules ?? []).filter((r) => !managed.has(r.type));
}

export function buildPayload(existing, template) {
  return { ...template, rules: [...template.rules, ...findKeptRules(existing, template)] };
}

export function computeDiff(existing, template, defaultBranch) {
  const desiredContexts = getContexts(template);
  if (!existing) {
    return { action: 'create', contexts: diffContexts([], desiredContexts), changedRules: [], changedFields: [], kept: [], changed: true };
  }
  const notes = collectNotes(existing, template, defaultBranch);
  const equivalentRef = notes.some((n) => n.startsWith('ref condition'));
  const normalizedExisting = equivalentRef
    ? { ...existing, conditions: { ...existing.conditions, ref_name: { ...existing.conditions.ref_name, include: [DEFAULT_BRANCH_TOKEN] } } }
    : existing;
  const current = normalizeRuleset(normalizedExisting, template);
  const desired = normalizeRuleset(template, template);
  const byType = (n) => new Map(n.rules.map((r) => [r.type, JSON.stringify(r)]));
  const a = byType(current);
  const b = byType(desired);
  const changedRules = [...new Set([...a.keys(), ...b.keys()])].filter((t) => a.get(t) !== b.get(t)).sort();
  const changedFields = ['name', 'target', 'enforcement', 'conditions', 'bypass_actors'].filter(
    (k) => JSON.stringify(current[k]) !== JSON.stringify(desired[k]),
  );
  return {
    action: 'update',
    contexts: diffContexts(getContexts(existing), desiredContexts),
    changedRules,
    changedFields,
    kept: findKeptRules(existing, template).map((r) => r.type).sort(),
    changed: changedRules.length > 0 || changedFields.length > 0,
    notes,
  };
}

export function formatDiff(repo, diff) {
  const notes = (diff.notes ?? []).map((n) => '  note: ' + n);
  const kept = diff.kept?.length ? ['  kept (not managed by the template): ' + diff.kept.join(', ')] : [];
  if (!diff.changed) return [repo + ': no changes', ...kept, ...notes].join('\n');
  const lines = [repo + ': ' + diff.action];
  for (const c of diff.contexts.added) lines.push('  + ' + c);
  for (const c of diff.contexts.removed) lines.push('  - ' + c);
  if (diff.contexts.unchanged.length) lines.push('  = ' + diff.contexts.unchanged.length + ' contexts unchanged');
  if (diff.changedRules.length) lines.push('  rules differing: ' + diff.changedRules.join(', '));
  if (diff.changedFields.length) lines.push('  fields differing: ' + diff.changedFields.join(', '));
  return [...lines, ...kept, ...notes].join('\n');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repos = resolveRepos(options);
  const template = JSON.parse(readFileSync(RULESET_PATH, 'utf8'));
  console.log('mode: ' + (options.apply ? 'apply' : 'dry-run'));
  let failures = 0;
  for (const repo of repos) {
    try {
      const pages = gh(['--paginate', '--slurp', 'repos/' + repo + '/rulesets?includes_parents=false&per_page=100']);
      const found = findOwnRuleset(pages ?? [], template.name);
      const existing = found ? gh(['repos/' + repo + '/rulesets/' + found.id]) : null;
      const defaultBranch = existing ? gh(['repos/' + repo]).default_branch : undefined;
      const diff = computeDiff(existing, template, defaultBranch);
      console.log(formatDiff(repo, diff));
      if (options.apply && diff.changed) {
        const body = JSON.stringify(buildPayload(existing, template));
        if (existing) gh(['--method', 'PUT', 'repos/' + repo + '/rulesets/' + existing.id, '--input', '-'], body);
        else gh(['--method', 'POST', 'repos/' + repo + '/rulesets', '--input', '-'], body);
        console.log(repo + ': applied');
      }
    } catch (error) {
      failures += 1;
      console.error(repo + ': failed: ' + error.message.split('\n')[0]);
    }
  }
  process.exitCode = failures ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
