#!/usr/bin/env node

// lib/needed.mjs - Which checks a commit still needs: those whose files have changed since they last passed.
//
// Usage: node needed.mjs <workflow file name>, in a first job that the checks wait for. It writes the output `run`, such as
// {"test":true,"terraform":false}, and each check reads its own in its `if`. README.md shows how, so that no answer means it runs.
// .github/checks.json names, for each workflow, every file each check reads:
//   { "ci.yml": { "test": ["src/**", "test/**", "package*.json"], "terraform": ["infra/**"], "secrets": "commit" } }
// "commit" is for a check that reads the history, so only a pass of the very same commit will do. A check that depends on something outside
// the repository, such as today's advisories, isn't listed and has no such `if`.
// A check has passed only where the job of that name did: a run in which it was skipped is a success for GitHub too. So a check's name here
// is its job's name, and one that runs as a matrix or in a called workflow isn't found and always runs.
// A change under .github counts for every check, so a workflow can't be weakened and then lean on its own easier pass. Whatever goes wrong
// here, everything runs.

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// How many earlier files lists to compare with. Each is a call or two to GitHub
const LOOK_BACK = 12;

/** Whether a path matches: ** is any folders, * is anything within one */
export function matches(path, pattern) {
  const source = pattern.split(/(\*\*\/|\*\*|\*)/).map(part => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[part] ?? part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('');
  return new RegExp(`^${source}$`).test(path);
}

/** The paths that differ between two lists of { path: hash } */
export const differing = (one, two) => [...new Set([...Object.keys(one), ...Object.keys(two)])].filter(path => one[path] !== two[path]);

/** Which checks to run. `passes` are earlier passing runs as { commit, files(), passed() }, the likeliest first; passed() lists the checks that did run there */
export function needed({ checks, commit, files, passes }) {
  const run = Object.fromEntries(Object.keys(checks).map(name => [name, true]));
  for (const pass of passes) {
    const open = Object.keys(run).filter(name => run[name]);
    if (!open.length) break;
    const same = pass.commit === commit;
    if (!same && open.every(name => checks[name] === 'commit')) continue;
    const changed = same ? [] : differing(files, pass.files());
    if (changed.some(path => matches(path, '.github/**'))) continue;
    const unchanged = open.filter(name => same || (Array.isArray(checks[name]) && !changed.some(path => checks[name].some(pattern => matches(path, pattern)))));
    if (!unchanged.length) continue;
    const passed = pass.passed();
    for (const name of unchanged) if (passed.includes(name)) run[name] = false;
  }
  return run;
}

const text = (command, args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const get = path => JSON.parse(text('gh', ['api', path]));

function main(workflow) {
  const checks = JSON.parse(readFileSync('.github/checks.json', 'utf8'))[workflow];
  let run = Object.fromEntries(Object.keys(checks).map(name => [name, true]));
  try {
    const repo = `repos/${process.env.GITHUB_REPOSITORY}`;
    const files = Object.fromEntries(text('git', ['-c', 'core.quotePath=false', 'ls-tree', '-r', 'HEAD']).split('\n').map(line => [line.slice(line.indexOf('\t') + 1), line.split(/\s/)[2]]));
    const tree = text('git', ['rev-parse', 'HEAD^{tree}']);
    // A pull request's run tests a merge that no list of files here describes, so only runs of a push are leaned on
    const { workflow_runs: runs } = get(`${repo}/actions/workflows/${workflow}/runs?event=push&status=success&per_page=100`);
    const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME;
    const rank = one => (one.head_commit.tree_id === tree ? 0 : one.head_branch === branch ? 1 : one.head_branch === 'dev' ? 2 : 3);
    const passes = runs.sort((one, two) => rank(one) - rank(two)).slice(0, LOOK_BACK).map(one => ({
      commit: one.head_sha,
      passed: () => get(`${repo}/actions/runs/${one.id}/jobs?per_page=100`).jobs.filter(({ conclusion }) => conclusion === 'success').map(({ name }) => name),
      files() {
        if (one.head_commit.tree_id === tree) return files;
        const { tree: list, truncated } = get(`${repo}/git/trees/${one.head_commit.tree_id}?recursive=1`);
        if (truncated) throw new Error('the list of files is cut short');
        return Object.fromEntries(list.filter(({ type }) => type !== 'tree').map(({ path, sha }) => [path, sha]));
      },
    }));
    run = needed({ checks, commit: text('git', ['rev-parse', 'HEAD']), files, passes });
  } catch (error) {
    console.log(`::warning::Every check runs, because the earlier ones couldn't be read: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
  }
  for (const [name, on] of Object.entries(run)) console.log(`${name}: ${on ? 'runs' : 'skipped, because it passed and nothing it reads has changed since'}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `run=${JSON.stringify(run)}\n`);
}

if (realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)) main(process.argv[2]);
