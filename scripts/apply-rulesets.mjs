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
  const rules = (ruleset.rules ?? []).map((rule) => {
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

export function computeDiff(existing, template) {
  const desiredContexts = getContexts(template);
  if (!existing) {
    return { action: 'create', contexts: diffContexts([], desiredContexts), changedRules: [], changedFields: [], changed: true };
  }
  const current = normalizeRuleset(existing, template);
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
    changed: changedRules.length > 0 || changedFields.length > 0,
  };
}

export function formatDiff(repo, diff) {
  if (!diff.changed) return repo + ': no changes';
  const lines = [repo + ': ' + diff.action];
  for (const c of diff.contexts.added) lines.push('  + ' + c);
  for (const c of diff.contexts.removed) lines.push('  - ' + c);
  if (diff.contexts.unchanged.length) lines.push('  = ' + diff.contexts.unchanged.length + ' contexts unchanged');
  if (diff.changedRules.length) lines.push('  rules differing: ' + diff.changedRules.join(', '));
  if (diff.changedFields.length) lines.push('  fields differing: ' + diff.changedFields.join(', '));
  return lines.join('\n');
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
      const diff = computeDiff(existing, template);
      console.log(formatDiff(repo, diff));
      if (options.apply && diff.changed) {
        const body = JSON.stringify(template);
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
