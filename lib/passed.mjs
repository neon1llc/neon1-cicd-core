#!/usr/bin/env node

// lib/passed.mjs - Which checks already passed on exactly these files, so a release doesn't repeat the checks its own commit and build passed.
//
// needed.mjs skips a check when the files it reads haven't changed. This is for the checks that read what was built, where the build
// also holds things from outside the repository. A run marks itself with a key of its commit's files and its built files, and a later run
// with the same key skips the checks that passed there. The plan of a release is the usual case: its commit was checked on its release
// branch, and main then holds the same commit and builds the same files.
//
// Usage: node passed.mjs key [--with <text>]... [<built path>...]   prints the key: this commit's files, every file under those
//                                                                     paths, and each text
//        node passed.mjs find <key> [<workflow>...]                  writes the output `passed`, a JSON list such as ["behavior","pages"]
// --with is for whatever else decides a check's result and is in neither the commit nor the build, such as the commit it compares with.
// In the job that builds, after the build: upload any small file as an artifact named tested-<key>, then run find. Each check reads the
// list in its `if`, as README.md shows, so that no answer means it runs. <workflow> names the workflow files whose jobs are the same
// checks under the same names; without one, only this workflow's own earlier runs count.
// A matrix counts as passed only when every one of its jobs did. A run of a pull request never counts: it could come from a fork, with
// its own workflow. The run's commit must hold these very files, which GitHub says and no run can make up. Leave out a check that
// depends on something neither the commit nor the build holds, such as a live site. Whatever goes wrong here, everything runs.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// How many earlier runs with the same key to read. Each is a call or two to GitHub
const LOOK_BACK = 5;

/** The checks that passed in a run: a job by its name, and a matrix by its name without the part in brackets, when all its jobs passed */
export function passedIn(jobs) {
  const groups = {};
  for (const { name, conclusion } of jobs) (groups[name.replace(/ \(.*\)$/, '')] ??= []).push(conclusion);
  return Object.keys(groups).filter(name => groups[name].every(conclusion => conclusion === 'success'));
}

/** Whether an earlier run's passes may be leaned on: this repository's own, of the same files, not this run, not a pull request */
export function usable(run, { repo, tree, current, workflows }) {
  return run.id !== current && run.status === 'completed' && run.event !== 'pull_request'
    && run.repository?.full_name === repo && run.head_repository?.full_name === repo
    && run.head_commit?.tree_id === tree && workflows.includes(run.path.split('@')[0]);
}

const text = (command, args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const get = path => JSON.parse(text('gh', ['api', path]));

/** Every file under a path, in one order, each with the hash of what it holds */
function hashes(path) {
  return readdirSync(path, { withFileTypes: true, recursive: true }).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).sort()
    .map(file => `${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${file}`);
}

function key(args) {
  const others = [];
  const paths = [];
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] !== '--with') paths.push(args[at]);
    else if (args[at + 1]) others.push(`with ${args[at += 1]}`);
    else throw new Error('--with needs its text');
  }
  // The commit alone would count a pass for files that were never built, or compared with something else
  if (!paths.length && !others.length) throw new Error('name what was built, or what else the checks depend on');
  const lines = [text('git', ['rev-parse', 'HEAD^{tree}']), ...others, ...paths.flatMap(hashes)];
  console.log(createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 32));
}

function find(wanted, workflows) {
  let passed = [];
  try {
    if (!/^[0-9a-f]{32}$/.test(wanted ?? '')) throw new Error('that is not a key');
    const repo = process.env.GITHUB_REPOSITORY;
    const own = (process.env.GITHUB_WORKFLOW_REF ?? '').replace(`${repo}/`, '').split('@')[0];
    const context = { repo, tree: text('git', ['rev-parse', 'HEAD^{tree}']), current: Number(process.env.GITHUB_RUN_ID), workflows: workflows.length ? workflows.map(name => `.github/workflows/${name}`) : [own] };
    const { artifacts } = get(`repos/${repo}/actions/artifacts?name=tested-${wanted}&per_page=100`);
    const runs = [...new Set(artifacts.map(({ workflow_run: run }) => run.id))].filter(id => id !== context.current).slice(0, LOOK_BACK);
    const found = new Set();
    for (const id of runs) {
      if (!usable(get(`repos/${repo}/actions/runs/${id}`), context)) continue;
      for (const name of passedIn(get(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`).jobs)) found.add(name);
    }
    passed = [...found].sort();
  } catch (error) {
    console.log(`::warning::Every check runs, because the earlier ones couldn't be read: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
  }
  console.log(passed.length ? `Passed before on these files: ${passed.join(', ')}` : 'Nothing has passed on these files yet');
  appendFileSync(process.env.GITHUB_OUTPUT, `passed=${JSON.stringify(passed)}\n`);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'key') return key(rest);
  if (command === 'find') return find(rest[0], rest.slice(1));
  console.error('usage: node passed.mjs key [--with <text>]... [<built path>...] | find <key> [<workflow>...]');
  return process.exit(2);
}

if (realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)) main();
