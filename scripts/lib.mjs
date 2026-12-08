import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const DEFAULT_OWNER = 'juv-dev';
export const EXCLUDED_REPOS = ['gentle-shell', 'gentle-ai'];

export function parseArgs(argv) {
  const options = { repos: [], allFrom: null, apply: false, dryRun: false, owner: DEFAULT_OWNER };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--all-from' || arg === '--owner') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      if (arg === '--all-from') options.allFrom = value;
      else options.owner = value;
      i += 1;
    } else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else options.repos.push(arg);
  }
  if (options.apply && options.dryRun) throw new Error('--apply and --dry-run are mutually exclusive');
  if (options.repos.length === 0 && !options.allFrom) throw new Error('provide at least one repo or --all-from <file>');
  return options;
}

export function parseRepoList(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean);
}

export function normalizeRepo(name, owner = DEFAULT_OWNER) {
  const full = name.includes('/') ? name : `${owner}/${name}`;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(full)) throw new Error(`invalid repository name: ${name}`);
  return full;
}

export function assertAllowed(fullName) {
  const short = fullName.split('/')[1].toLowerCase();
  if (EXCLUDED_REPOS.includes(short)) throw new Error(`refusing to run on ${fullName}`);
}

export function resolveRepos(options, readFile = (p) => readFileSync(p, 'utf8')) {
  const names = [...options.repos];
  if (options.allFrom) names.push(...parseRepoList(readFile(options.allFrom)));
  const repos = [...new Set(names.map((n) => normalizeRepo(n, options.owner)))];
  repos.forEach(assertAllowed);
  return repos;
}

export function gh(args, input) {
  const out = execFileSync('gh', ['api', ...args], {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return out.trim() ? JSON.parse(out) : null;
}
