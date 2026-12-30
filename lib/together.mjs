#!/usr/bin/env node

// lib/together.mjs - Which versions of neon1's parts have worked together, and which one a part can go back to.
//
// Every deploy leaves a record on GitHub, in its own repository: what went live, where, and whether its live check passed. Laid out by time
// across the repositories, those records say what ran beside what. An older version is safe to go back to when it was live beside each
// neighbor's current version while one of the two was checked, and both had passed. What was never seen together is reported as unknown,
// never as safe.
//
// Usage, from the repository of the part in question:
//   node together.mjs record <dev|prod> <passed|failed> <start>   leaves a record of the commit checked out here. The
//                                                              start is when it began to change something, in seconds since 1970
//   node together.mjs show <dev|prod>                             lists what is live
//   node together.mjs back <dev|prod> [--to <tag or commit>]      names the newest version that is safe to go back to
// .github/cicd.json names every part this one calls or is called by, and each change that older versions can't live with:
//   { "with": ["orders"], "oneWay": ["2026-01-31: receipts moved to a new table, and older code can't read it"] }
// Each neighbor has to name this part too. A one-way line goes in with the change itself and is never taken out, so a version without it is
// older than the change. Every record carries both lists as they were in that version.
// Needs gh signed in. Reading the neighbors needs access to their repositories, so show and back run by hand, never in a workflow.

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENVIRONMENTS = { dev: 'dev', prod: 'production' };
const TASK = 'neon1-live';


// --- Reading the records ---

/**
 * A record is { part, code, commit, version, passed, at, from, with, oneWay }. `from` is when the deploy began to change something and `at`
 * is when it was recorded, after its check, so the part was in between versions during that time. `code` is the hash of the files, so a
 * version whose files were restored by a new commit counts as the version it was. Two deploys of one part that overlap leave it unknown
 * what is live, so neither counts as passed. A version keeps every neighbor that any of its records names, and only the one-way lines that
 * all of them hold, because restored files can carry another version's lists.
 */
export function settled(records) {
  const inOrder = [...records].sort((a, b) => a.at - b.at);
  const overlap = (one, two) => one !== two && one.part === two.part && one.from < two.at && two.from < one.at;
  return inOrder.map(record => {
    const same = inOrder.filter(({ part, code }) => part === record.part && code === record.code);
    return {
      ...record,
      passed: record.passed && !inOrder.some(other => overlap(record, other)),
      with: [...new Set(same.flatMap(other => other.with))],
      oneWay: record.oneWay.filter(line => same.every(other => other.oneWay.includes(line))),
    };
  });
}

/** What is live now: each part's newest record */
export const current = past => Object.fromEntries(past.map(record => [record.part, record]));

/** What another part ran for the whole of this deploy and its check, or nothing when it was changing at some moment of it */
function during(past, record, other) {
  const its = past.filter(({ part }) => part === other);
  if (its.some(({ from, at }) => from < record.at && at > record.from)) return undefined;
  return its.findLast(({ at }) => at <= record.from);
}

/** The newest check that saw two versions side by side, one part's deploy and check while the other stood still, if both had passed */
function proof(past, one, other) {
  const beside = record => during(past, record, record.part === one.part ? other.part : one.part);
  const last = past.findLast(record => {
    const [own, next] = record.part === one.part ? [one, other] : [other, one];
    return record.part === own.part && record.code === own.code && beside(record)?.code === next.code;
  });
  return last?.passed && beside(last).passed ? last : undefined;
}

/** Versions of a part whose last check failed, or that were live when someone went back to an older one */
export function broken(past, part) {
  const bad = new Set();
  const order = [];
  let last;
  for (const { code, passed } of past.filter(record => record.part === part)) {
    if (!order.includes(code)) order.push(code);
    if (passed) bad.delete(code); else bad.add(code);
    if (last && order.indexOf(code) < order.indexOf(last)) bad.add(last);
    last = code;
  }
  return bad;
}

/** The parts a version works with: those it names, and those that name it as they run now */
const neighbors = (now, record) => [...new Set([...record.with, ...Object.values(now).filter(other => other.with.includes(record.part)).map(({ part }) => part)])];

/** Links that only one of two live parts names. One of the two lists is wrong, so nothing can be trusted to be complete */
export const oneSided = now => Object.values(now).flatMap(one => one.with.filter(name => now[name] && !now[name].with.includes(one.part)).map(name => `${one.part} names ${name}, and ${name} doesn't name ${one.part}`));

/**
 * Where a part can go back to. Gives `to` when a version is known to work with everything as it runs now. Otherwise `together`: the newest
 * combination in which every pair was seen passing side by side, with each other part that has to go back too. Neither when no record
 * helps. `refused` says why each version was passed over.
 */
export function goingBack({ records, part, only }) {
  const past = settled(records);
  const now = current(past);
  // Every line ever recorded, a version's own restored lists included
  const lines = name => [...new Set(records.filter(record => record.part === name).flatMap(({ oneWay }) => oneWay))];
  const refused = [];
  const candidates = [];

  /** Why a version can't be used at all, or nothing. A one-way line that any recorded version held, and this one doesn't, came after it */
  const unusable = record => {
    if (broken(past, record.part).has(record.code)) return 'its check failed, or it was already gone back from';
    const since = lines(record.part).filter(line => !record.oneWay.includes(line));
    return since.length ? `it is from before a one-way change (${since.join('; ')})` : undefined;
  };

  const seen = new Set([now[part]?.code]);
  for (const record of past.filter(record => record.part === part).reverse()) {
    if (seen.has(record.code)) continue;
    seen.add(record.code);
    if (only && record.code !== only) continue;
    const why = unusable(record);
    if (why) refused.push({ ...record, why }); else candidates.push(record);
  }

  for (const record of candidates) {
    // What runs now has to be sound itself, so a neighbor whose last deploy failed proves nothing
    const found = neighbors(now, record).map(other => [other, now[other]?.passed ? proof(past, record, now[other]) : undefined]);
    const missing = found.filter(([, seenIn]) => !seenIn).map(([other]) => other);
    if (!missing.length) return { now, to: record, seen: Object.fromEntries(found.map(([other, { at }]) => [other, at])), refused };
    refused.push({ ...record, why: `never seen passing beside ${missing.join(' and ')} as it runs now` });
  }

  const usable = new Set(candidates.map(({ code }) => code));
  for (const record of past.toReversed()) {
    const then = name => (name === record.part ? record : during(past, record, name));
    if (!usable.has(then(part)?.code)) continue;
    // Whatever goes back takes along each neighbor that has changed since, and then that one's neighbors
    const back = new Set([part]);
    const pairs = [];
    for (const moved of back) {
      if (!then(moved)) continue;
      for (const other of neighbors(now, then(moved))) {
        pairs.push([moved, other]);
        if (now[other]?.code !== then(other)?.code || !now[other]?.passed) back.add(other);
      }
    }
    if ([...back].some(name => !then(name) || unusable(then(name)))) continue;
    if (!pairs.every(([one, other]) => then(other) && proof(past, then(one), then(other)))) continue;
    return { now, together: { at: record.at, parts: Object.fromEntries([...back].map(name => [name, then(name)])) }, refused };
  }
  return { now, refused };
}


// --- GitHub ---

const stop = message => { console.error(`together: ${message}`); process.exit(1); };
const run = (command, args, options) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim();
const get = path => {
  try {
    return JSON.parse(run('gh', ['api', path]));
  } catch (error) {
    return stop(`GitHub didn't answer ${path.split('?')[0]}: ${String(error.stderr ?? error.message).trim().split('\n').at(-1)}`);
  }
};
const post = (path, body) => JSON.parse(run('gh', ['api', path, '-X', 'POST', '--input', '-'], { input: JSON.stringify(body) }));
const repository = () => process.env.GITHUB_REPOSITORY ?? run('git', ['remote', 'get-url', 'origin']).replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '');
// GitHub reads a name in any case, so here one spelling stands for all of them
const plain = name => name.toLowerCase();
const words = value => (Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined);

function readPart(owner, name, env) {
  const found = [];
  for (let page = 1; ; page += 1) {
    const some = get(`repos/${owner}/${name}/deployments?environment=${ENVIRONMENTS[env]}&task=${TASK}&per_page=100&page=${page}`);
    found.push(...some);
    if (some.length < 100) break;
  }
  return found.map(({ sha, created_at: created, payload }) => {
    const { code, version, passed, took, with: names, oneWay } = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (!code || !(took >= 0) || !words(names) || !words(oneWay)) stop(`a record of ${name} from ${created} can't be read`);
    const at = Date.parse(created);
    return { part: name, commit: sha, code, version, passed: passed === true, at, from: at - took * 1000, with: names.map(plain), oneWay };
  });
}

/** The records of this part and of every one connected to it, in any version */
function readRecords(owner, repo, env) {
  const names = new Set([repo]);
  const records = [];
  for (const name of names) {
    const its = readPart(owner, name, env);
    records.push(...its);
    for (const record of its) for (const other of record.with) names.add(other);
  }
  return { names: [...names], records };
}

/** The hash of a commit's files, less .github: a changed workflow doesn't make another version of what it ships */
const filesCode = commit => run('git', ['hash-object', '--stdin'], { input: run('git', ['ls-tree', commit]).split('\n').filter(line => !line.endsWith('\t.github')).join('\n') });

function record(env, result, began) {
  const repo = repository();
  // Without the list of neighbors a passing record would say that this part works alone. What is live still needs one, so it is recorded as failed
  let lists = {};
  try { lists = JSON.parse(readFileSync('.github/cicd.json', 'utf8')); } catch { /* the check below says so */ }
  const listed = words(lists?.with) && words(lists?.oneWay);
  const { with: names, oneWay } = listed ? lists : { with: [], oneWay: [] };
  if (!listed) result = 'failed';
  const took = Math.floor(Date.now() / 1000) - Number(began);
  if (!(took >= 0)) stop('that start is in the future');
  const commit = run('git', ['rev-parse', 'HEAD']);
  const version = env === 'prod' ? /^## (v\d+\.\d+\.\d+)/m.exec(readFileSync('CHANGELOG.md', 'utf8'))?.[1] : undefined;
  const passed = result === 'passed';
  const name = version ?? commit.slice(0, 7);
  const { id } = post(`repos/${repo}/deployments`, {
    ref: commit, environment: ENVIRONMENTS[env], task: TASK, auto_merge: false, required_contexts: [], production_environment: env === 'prod',
    description: `${name}, live check ${result}`, payload: { code: filesCode(commit), version, passed, took, with: names, oneWay },
  });
  const link = process.env.GITHUB_RUN_ID && `https://github.com/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  post(`repos/${repo}/deployments/${id}/statuses`, { state: passed ? 'success' : 'failure', ...(link ? { log_url: link } : {}) });
  console.log(`Recorded ${name} on ${env}: live check ${result}`);
  if (!listed) stop('.github/cicd.json is missing, or lacks "with" or "oneWay", each a list of texts. This deploy is recorded as failed. Correct the file and deploy again');
}

const label = ({ commit, version }) => (version ? `${version} (${commit.slice(0, 7)})` : commit.slice(0, 7));
const when = at => `${new Date(at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' })} ET`;

function show({ names, records }) {
  const now = current(settled(records));
  for (const name of names) console.log(now[name] ? `${name}: ${label(now[name])} since ${when(now[name].at)}, live check ${now[name].passed ? 'passed' : 'FAILED'}` : `${name}: no record`);
  for (const link of oneSided(now)) console.log(link);
}

function back(env, { owner, repo, records }, to) {
  const only = to && filesCode(run('git', ['rev-parse', '--verify', `${to}^{commit}`]));
  const { now, to: target, seen, together, refused } = goingBack({ records, part: repo, only });
  if (!now[repo]) stop(`no deploy of ${repo} to ${env} is recorded, so there is nothing to go back from`);
  if (oneSided(now).length) stop(`${oneSided(now).join('; ')}. Correct .github/cicd.json and deploy, because a missing neighbor would go unchecked`);
  console.log(`${repo} on ${env} now: ${label(now[repo])}`);
  for (const record of refused) console.log(`Not ${label(record)}: ${record.why}`);
  if (target) {
    console.log(`Go back to ${label(target)}. It passed beside everything it works with, as that runs now:`);
    for (const [other, at] of Object.entries(seen)) console.log(`  ${other} ${label(now[other])}, ${when(at)}`);
  } else if (together) {
    console.log(`No version of ${repo} alone is known to work with what runs now. These passed side by side on ${when(together.at)}, so they go back together:`);
    for (const [name, record] of Object.entries(together.parts)) console.log(`  ${name} to ${label(record)}`);
  } else console.log(only && !refused.length ? `${to} isn't an earlier version recorded on ${env}` : 'No recorded version is known to work. Fix forward');
  // A version's files go back. What it changed in AWS or in stored data may not
  for (const [name, record] of Object.entries(target ? { [repo]: target } : together?.parts ?? {})) {
    const files = (get(`repos/${owner}/${name}/compare/${record.commit}...${now[name].commit}`).files ?? []).map(({ filename }) => filename);
    const infra = files.filter(file => /(^|\/)(infra|migrations?)\/|\.tf$/.test(file));
    if (infra.length) console.log(`Read ${name}'s plan before applying. These differ and may not simply go back: ${infra.join(', ')}`);
    if (files.length >= 300) console.log(`GitHub lists only the first 300 files that differ in ${name}, so there may be more`);
  }
  if (!target) process.exitCode = 1;
}

function main() {
  const [command, env, ...rest] = process.argv.slice(2);
  const fits = {
    record: rest.length === 2 && ['passed', 'failed'].includes(rest[0]) && /^\d{10}$/.test(rest[1]),
    show: !rest.length,
    back: !rest.length || (rest.length === 2 && rest[0] === '--to' && /^\w/.test(rest[1])),
  }[command];
  if (!ENVIRONMENTS[env] || !fits) stop('usage: node together.mjs record <dev|prod> <passed|failed> <start, in seconds> | show <dev|prod> | back <dev|prod> [--to <tag or commit>]');
  process.chdir(run('git', ['rev-parse', '--show-toplevel']));
  if (command === 'record') return record(env, ...rest);
  const [owner, repo] = plain(repository()).split('/');
  const known = { owner, repo, ...readRecords(owner, repo, env) };
  return command === 'show' ? show(known) : back(env, known, rest[1]);
}

if (realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)) main();
