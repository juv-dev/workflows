#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { gh, parseArgs, resolveRepos } from './lib.mjs';

export { parseArgs };

export const DESIRED_WORKFLOW = {
  default_workflow_permissions: 'read',
  can_approve_pull_request_reviews: false,
};
export const DESIRED_FORK_APPROVAL = { approval_policy: 'all_external_contributors' };

export function diffSettings(current, desired) {
  return Object.keys(desired)
    .filter((key) => current?.[key] !== desired[key])
    .map((key) => ({ key, from: current?.[key], to: desired[key] }));
}

export function formatChanges(label, changes) {
  if (!changes.length) return `  ${label}: no changes`;
  return [`  ${label}:`, ...changes.map((c) => `    ${c.key}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`)].join('\n');
}

function readState(repo) {
  const isPublic = gh([`repos/${repo}`, '--jq', '.private']) === false;
  const workflow = gh([`repos/${repo}/actions/permissions/workflow`]);
  const fork = isPublic ? gh([`repos/${repo}/actions/permissions/fork-pr-contributor-approval`]) : null;
  return { isPublic, workflow, fork };
}

function put(repo, path, body) {
  gh(['--method', 'PUT', `repos/${repo}/actions/permissions/${path}`, '--input', '-'], JSON.stringify(body));
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repos = resolveRepos(options);
  console.log(`mode: ${options.apply ? 'apply' : 'dry-run'}`);
  let failures = 0;
  for (const repo of repos) {
    try {
      const before = readState(repo);
      const workflowChanges = diffSettings(before.workflow, DESIRED_WORKFLOW);
      const forkChanges = before.isPublic ? diffSettings(before.fork, DESIRED_FORK_APPROVAL) : [];
      console.log(`${repo} (${before.isPublic ? 'public' : 'private'})`);
      console.log(`  before: ${JSON.stringify({ workflow: before.workflow, fork: before.fork })}`);
      console.log(formatChanges('workflow permissions', workflowChanges));
      console.log(before.isPublic ? formatChanges('fork pr approval', forkChanges) : '  fork pr approval: skipped (private)');
      if (options.apply) {
        if (workflowChanges.length) put(repo, 'workflow', DESIRED_WORKFLOW);
        if (forkChanges.length) put(repo, 'fork-pr-contributor-approval', DESIRED_FORK_APPROVAL);
        const after = readState(repo);
        console.log(`  after: ${JSON.stringify({ workflow: after.workflow, fork: after.fork })}`);
      }
    } catch (error) {
      failures += 1;
      console.error(`${repo}: failed: ${error.message.split('\n')[0]}`);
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
