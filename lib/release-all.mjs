#!/usr/bin/env node

// lib/release-all.mjs - Releases several repositories as one: every plan at once, then each part ships as soon as what it waits for is live.
//
// One repository's release is two runs of its deploy.yml on main: a plan that prints an approval, and a run that takes it. Done one after
// another, a release of ten parts waits ten times. Here every plan starts together, and a part ships the moment the parts it names in
// "after" are live, so parts that don't depend on each other ship side by side.
//
// Usage: node release-all.mjs order <list>            prints which parts ship side by side, and changes nothing
//        node release-all.mjs plan <list>             starts every part's plan on main, waits, and keeps each approval beside the list
//        node release-all.mjs ship <list>             ships the planned parts in order. Run it again to go on after a stop
//        node release-all.mjs confirm <list> <part>   says a person has done what the part's "gate" asks, so what waits for it may ship
//        node release-all.mjs dev <list>              deploys every part's dev branch in the same order, with no approval
// The list is a JSON file, kept outside this repository:
//   { "owner": "acme", "parts": { "infra": {}, "orders": { "after": ["infra"], "gate": "Sign in to orders with a real passkey",
//     "inputs": { "runner": "mac" }, "jobs": ["ship", "publish"] } } }
// "gate" is something only a person can prove once the part is live. "inputs" go to both runs. "jobs" names the jobs that decide whether
// it shipped, for a workflow whose last job may fail without harm; without it the whole run decides.
// What was planned and shipped is kept in <list>.state.json, so a stopped release goes on where it was. A part whose main moved after its
// plan is planned again, never shipped. Needs gh signed in, with the right to start workflows in every part.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const WORKFLOW = 'deploy.yml';
// How often a run is looked at, and how long one may take before this gives up on it. The run itself goes on
const EVERY = Number(process.env.RELEASE_ALL_EVERY ?? 15) * 1000;
const LONGEST = Number(process.env.RELEASE_ALL_LONGEST ?? 90) * 60 * 1000;


// --- The order ---

/** The list as read, or the reason it can't be used: every "after" names a part, and no part waits for itself */
export function problems(parts) {
  const found = [];
  for (const [name, part] of Object.entries(parts)) {
    for (const other of part.after ?? []) if (!parts[other]) found.push(`${name} waits for ${other}, which isn't in the list`);
  }
  if (!found.length && waves(parts).flat().length !== Object.keys(parts).length) found.push('some parts wait for each other in a circle');
  return found;
}

/** Which parts can ship side by side: the first wave waits for nothing, and each later one only for parts in earlier waves */
export function waves(parts) {
  const done = new Set();
  const found = [];
  for (;;) {
    const wave = Object.keys(parts).filter(name => !done.has(name) && (parts[name].after ?? []).every(other => done.has(other)));
    if (!wave.length) return found;
    wave.forEach(name => done.add(name));
    found.push(wave);
  }
}

/** A part is live once it shipped and, where it has a gate, a person confirmed it */
export const live = (part, state) => state?.shipped === 'passed' && (!part.gate || state.confirmed === true);

/** The parts that may start now: not yet started, and everything they wait for is live. A failed part holds back only what waits for it */
export function ready(parts, state) {
  return Object.keys(parts).filter(name => !state[name]?.shipped && (parts[name].after ?? []).every(other => live(parts[other], state[other])));
}

/** What still stands between a release and its end, for the last lines of a run */
export function left(parts, state) {
  const names = Object.keys(parts);
  return {
    failed: names.filter(name => state[name]?.shipped === 'failed'),
    gates: names.filter(name => state[name]?.shipped === 'passed' && parts[name].gate && !state[name].confirmed),
    waiting: names.filter(name => !state[name]?.shipped),
  };
}


// --- GitHub ---

const stop = message => { console.error(`release-all: ${message}`); process.exit(1); };
const run = (command, args, options) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim();
const get = path => JSON.parse(run('gh', ['api', path]));
const minutes = (from, to = Date.now()) => `${((to - from) / 60000).toFixed(1)} min`;
const say = text => console.log(`${new Date().toLocaleTimeString('en-US', { hour12: false })} ${text}`);

/** Starts deploy.yml and finds the run it made: GitHub answers a start with nothing, so the run is the newest one made since */
async function start(repo, ref, inputs) {
  const known = new Set(get(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&branch=${ref}&per_page=20`).workflow_runs.map(({ id }) => id));
  run('gh', ['api', `repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, '-X', 'POST', '--input', '-'], { input: JSON.stringify({ ref, inputs }) });
  for (let tries = 0; tries < 40; tries += 1) {
    await sleep(Math.min(EVERY, 3000));
    const made = get(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&branch=${ref}&per_page=20`).workflow_runs.filter(({ id }) => !known.has(id));
    // Two people starting the same part at once would each see two new runs. Neither can tell which is theirs, so both stop
    if (made.length > 1) throw new Error(`${repo} has ${made.length} new runs, so someone else started one too. Look before going on`);
    if (made.length) return made[0].id;
  }
  throw new Error(`${repo} was started, but its run didn't appear`);
}

/** Waits for a run to end, and says whether it passed: the whole run, or only the jobs the list names */
async function finished(repo, id, jobs) {
  const began = Date.now();
  for (;;) {
    const { status, conclusion, head_sha: commit } = get(`repos/${repo}/actions/runs/${id}`);
    if (status === 'completed') {
      if (!jobs) return { passed: conclusion === 'success', commit };
      const ended = get(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`).jobs;
      return { passed: jobs.every(name => ended.some(job => job.name === name && job.conclusion === 'success')), commit };
    }
    if (Date.now() - began > LONGEST) throw new Error(`run ${id} of ${repo} is still going after ${minutes(began)}`);
    await sleep(EVERY);
  }
}

/** The approval a plan printed, read from the run's notices */
function approval(repo, id) {
  for (const job of get(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`).jobs) {
    const found = get(`repos/${repo}/check-runs/${job.id}/annotations?per_page=100`).find(({ title }) => title === 'Approval');
    if (found && /^\d+-[0-9a-f]{32}$/.test(found.message)) return found.message;
  }
  return undefined;
}

const link = (repo, id) => `https://github.com/${repo}/actions/runs/${id}`;


// --- The commands ---

function read(file) {
  let list;
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { stop(`${file} can't be read: ${error.message}`); }
  if (typeof list.owner !== 'string' || typeof list.parts !== 'object' || !Object.keys(list.parts ?? {}).length) stop('the list needs "owner" and "parts"');
  const found = problems(list.parts);
  if (found.length) stop(found.join('; '));
  const kept = `${file.replace(/\.json$/, '')}.state.json`;
  const state = existsSync(kept) ? JSON.parse(readFileSync(kept, 'utf8')) : {};
  return { ...list, state, save: () => writeFileSync(kept, `${JSON.stringify(state, null, 2)}\n`) };
}

function order({ parts }) {
  waves(parts).forEach((wave, index) => console.log(`${index + 1}. ${wave.map(name => (parts[name].gate ? `${name} (then: ${parts[name].gate})` : name)).join(', ')}`));
}

/** Every plan at once. A part that is already planned for the commit main holds keeps its approval */
async function plan({ owner, parts, state, save }) {
  const began = Date.now();
  const results = await Promise.all(Object.keys(parts).map(async name => {
    const repo = `${owner}/${name}`;
    try {
      const main = get(`repos/${repo}/commits/main`).sha;
      if (state[name]?.commit === main && state[name].approval) return say(`${name}: already planned for ${main.slice(0, 7)}`);
      const from = Date.now();
      const id = await start(repo, 'main', parts[name].inputs ?? {});
      say(`${name}: planning, ${link(repo, id)}`);
      const { passed, commit } = await finished(repo, id);
      const code = passed ? approval(repo, id) : undefined;
      if (!code) throw new Error(passed ? `its plan passed but printed no approval, ${link(repo, id)}` : `its plan failed, ${link(repo, id)}`);
      state[name] = { commit, approval: code, planned: link(repo, id) };
      save();
      return say(`${name}: planned in ${minutes(from)}`);
    } catch (error) {
      say(`${name}: NOT planned: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
      return name;
    }
  }));
  const missed = results.filter(Boolean);
  console.log(`Planned ${results.length - missed.length} of ${results.length} in ${minutes(began)}. Nothing has changed`);
  if (missed.length) stop(`plan again once these are corrected: ${missed.join(', ')}`);
  console.log('Read each plan, then: release-all.mjs ship <list>');
}

/** Ships whatever is ready, and again each time a part ends, until nothing more can start */
async function ship({ owner, parts, state, save }, ref) {
  const began = Date.now();
  const going = new Map();
  const one = async name => {
    const repo = `${owner}/${name}`;
    const from = Date.now();
    try {
      const inputs = { ...(parts[name].inputs ?? {}) };
      if (ref === 'main') {
        // Its own workflow refuses an approval for another commit too. Checked here first, so nothing starts that can't finish
        if (!state[name]?.approval) throw new Error('it has no plan. Run plan first');
        if (get(`repos/${repo}/commits/main`).sha !== state[name].commit) throw new Error('main moved after its plan. Run plan again');
        inputs.approve = state[name].approval;
      }
      const id = await start(repo, ref, inputs);
      state[name] = { ...state[name], shipping: link(repo, id) };
      save();
      say(`${name}: shipping, ${link(repo, id)}`);
      const { passed } = await finished(repo, id, parts[name].jobs);
      state[name].shipped = passed ? 'passed' : 'failed';
      say(`${name}: ${passed ? 'live' : 'FAILED'} after ${minutes(from)}${passed && parts[name].gate && ref === 'main' ? `. Now: ${parts[name].gate}` : ''}`);
    } catch (error) {
      state[name] = { ...state[name], shipped: 'failed' };
      say(`${name}: FAILED: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
    }
    // Dev has no gates: nobody is asked to prove anything there
    if (ref !== 'main' && state[name].shipped === 'passed') state[name].confirmed = true;
    save();
  };
  for (;;) {
    // Taken off the list only after it is on it, even when a part fails before its first wait
    for (const name of ready(parts, state)) if (!going.has(name)) going.set(name, Promise.resolve().then(() => one(name)).finally(() => going.delete(name)));
    if (!going.size) break;
    await Promise.race(going.values());
  }
  const { failed, gates, waiting } = left(parts, state);
  console.log(`${Object.keys(parts).length - failed.length - waiting.length} of ${Object.keys(parts).length} live, ${minutes(began)}`);
  for (const name of gates) console.log(`Waiting for a person, ${name}: ${parts[name].gate}. Then: release-all.mjs confirm <list> ${name}, and ship again`);
  if (failed.length) stop(`failed: ${failed.join(', ')}. Not started because of that or a gate: ${waiting.join(', ') || 'none'}. To try a part again, take "shipped" out of its entry in the state file`);
  if (waiting.length) process.exitCode = 2;
}

function confirm({ parts, state, save }, name) {
  if (!parts[name]?.gate) stop(`${name ?? 'that'} has no gate in the list`);
  if (state[name]?.shipped !== 'passed') stop(`${name} isn't live yet, so there is nothing to confirm`);
  state[name].confirmed = true;
  save();
  console.log(`${name}: confirmed`);
}

async function main() {
  const [command, file, ...rest] = process.argv.slice(2);
  const usage = 'usage: node release-all.mjs order|plan|ship|dev <list> | confirm <list> <part>';
  if (!file || !['order', 'plan', 'ship', 'dev', 'confirm'].includes(command) || rest.length !== (command === 'confirm' ? 1 : 0)) stop(usage);
  const list = read(file);
  if (command === 'order') return order(list);
  if (command === 'plan') return plan(list);
  if (command === 'confirm') return confirm(list, rest[0]);
  if (command === 'dev') {
    // A try of the order on dev keeps its own record, and starts from nothing each time
    const state = {};
    return ship({ ...list, state, save: () => writeFileSync(`${file.replace(/\.json$/, '')}.dev.json`, `${JSON.stringify(state, null, 2)}\n`) }, 'dev');
  }
  return ship(list, 'main');
}

if (realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)) await main();
