// lib/release-all.test.mjs - A release of several parts: the order they may ship in, and whole runs against a stand-in for GitHub.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { left, live, problems, ready, waves } from './release-all.mjs';

// infra first; orders and pages wait for it; shop waits for both, and orders has something only a person can prove
const parts = { infra: {}, orders: { after: ['infra'], gate: 'Sign in to orders' }, pages: { after: ['infra'] }, shop: { after: ['orders', 'pages'] }, notes: {} };


test('parts that wait for nothing ship first, side by side, and each later part only after all it names', () => {
  assert.deepEqual(waves(parts), [['infra', 'notes'], ['orders', 'pages'], ['shop']]);
  assert.deepEqual(problems(parts), []);
});

test('a list that names a missing part, or goes in a circle, is refused', () => {
  assert.match(problems({ a: { after: ['b'] } })[0], /isn't in the list/);
  assert.match(problems({ a: { after: ['b'] }, b: { after: ['a'] } })[0], /circle/);
});

test('a part starts once everything it waits for is live, and a gate counts only when a person confirmed it', () => {
  assert.deepEqual(ready(parts, {}), ['infra', 'notes']);
  assert.deepEqual(ready(parts, { infra: { shipped: 'passed' }, notes: { shipped: 'passed' } }), ['orders', 'pages']);
  const shipped = { infra: { shipped: 'passed' }, notes: { shipped: 'passed' }, orders: { shipped: 'passed' }, pages: { shipped: 'passed' } };
  assert.equal(live(parts.orders, shipped.orders), false);
  assert.deepEqual(ready(parts, shipped), [], 'shop waits for the sign-in to be proven');
  assert.deepEqual(left(parts, shipped), { failed: [], gates: ['orders'], waiting: ['shop'] });
  assert.deepEqual(ready(parts, { ...shipped, orders: { shipped: 'passed', confirmed: true } }), ['shop']);
});

test('a failed part holds back only what waits for it', () => {
  const state = { infra: { shipped: 'passed' }, pages: { shipped: 'failed' }, orders: { shipped: 'passed', confirmed: true } };
  assert.deepEqual(ready(parts, state), ['notes']);
  assert.deepEqual(left(parts, state).failed, ['pages']);
});


// --- Whole runs. The stand-in for gh keeps runs in a file: one made by each start, finished the second time it is looked at ---

function release(list, { fail = [], silent = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-all-'));
  writeFileSync(join(root, 'list.json'), JSON.stringify({ owner: 'o', parts: list }));
  writeFileSync(join(root, 'hub.json'), JSON.stringify({ runs: [], log: [], heads: {} }));
  writeFileSync(join(root, 'gh'), `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const hub = JSON.parse(readFileSync('${root}/hub.json'));
const path = process.argv[3];
const [, , repo, ...rest] = path.split('?')[0].split('/');
const fail = ${JSON.stringify(fail)}, silent = ${JSON.stringify(silent)};
const answer = value => { writeFileSync('${root}/hub.json', JSON.stringify(hub)); console.log(JSON.stringify(value)); process.exit(); };
if (process.argv.includes('POST')) {
  const { ref, inputs } = JSON.parse(readFileSync(0, 'utf8'));
  const id = hub.runs.length + 1;
  hub.runs.push({ id, repo, ref, inputs, looks: 0 });
  hub.log.push('start ' + repo + ' ' + ref + (inputs.approve ? ' approved' : ''));
  answer({});
}
if (rest[0] === 'commits') answer({ sha: hub.heads[repo] || repo + '-commit' });
if (rest[0] === 'check-runs') {
  const run = hub.runs.find(({ id }) => id === Number(rest[1]));
  answer(silent.includes(run.repo) ? [] : [{ title: 'Approval', message: run.id + '-' + 'a'.repeat(32) }]);
}
if (rest[1] === 'workflows') answer({ workflow_runs: hub.runs.filter(run => run.repo === repo && path.includes('branch=' + run.ref)).map(({ id }) => ({ id })) });
const run = hub.runs.find(({ id }) => id === Number(rest[2]));
if (rest[3] === 'jobs') answer({ jobs: [{ id: run.id, name: 'ship', conclusion: 'success' }, { id: run.id, name: 'sync', conclusion: 'failure' }] });
run.looks += 1;
const done = run.looks > 1;
const passed = !(fail.includes(run.repo) && (run.inputs.approve || run.ref === 'dev'));
if (done && !run.ended) { run.ended = true; hub.log.push('end ' + run.repo); }
answer({ status: done ? 'completed' : 'in_progress', conclusion: done ? (passed ? 'success' : 'failure') : null, head_sha: run.repo + '-commit' });
`);
  chmodSync(join(root, 'gh'), 0o755);
  const tool = fileURLToPath(new URL('release-all.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [tool, args[0], join(root, 'list.json'), ...args.slice(1)], { encoding: 'utf8', env: { ...process.env, RELEASE_ALL_EVERY: '0.02', PATH: `${root}:${process.env.PATH}` } });
  const hub = () => JSON.parse(readFileSync(join(root, 'hub.json'), 'utf8'));
  const move = repo => { const now = hub(); now.heads[repo] = 'newer'; writeFileSync(join(root, 'hub.json'), JSON.stringify(now)); };
  return { run, log: () => hub().log, move, state: () => JSON.parse(readFileSync(join(root, 'list.state.json'), 'utf8')), done: () => rmSync(root, { recursive: true, force: true }) };
}

const before = (log, one, two) => log.indexOf(one) > -1 && log.indexOf(one) < log.indexOf(two);

test('every plan starts before any ends, and nothing ships without one', () => {
  const all = release(parts);
  try {
    assert.equal(all.run('ship').status, 1, 'no plan yet');
    assert.equal(all.log().length, 0);
    const planned = all.run('plan');
    assert.equal(planned.status, 0, planned.stderr);
    const log = all.log();
    assert.equal(log.findIndex(line => line.startsWith('end')), 5, 'five starts, then the first end');
    assert.match(all.state().shop.approval, /^\d+-a{32}$/);
    assert.equal(all.run('plan').status, 0);
    assert.equal(all.log().length, log.length, 'a second plan of the same commits starts nothing');
  } finally { all.done(); }
});

test('a release ships in order, stops at a gate, and goes on once it is confirmed', () => {
  const all = release(parts);
  try {
    all.run('plan');
    const first = all.run('ship');
    assert.equal(first.status, 2, first.stderr);
    assert.match(first.stdout, /Waiting for a person, orders: Sign in to orders/);
    const log = all.log().slice(10);
    assert.ok(before(log, 'end infra', 'start orders main approved') && before(log, 'end infra', 'start pages main approved'));
    assert.ok(before(log, 'start notes main approved', 'end infra'), 'what waits for nothing ships beside infra');
    assert.ok(!log.includes('start shop main approved'));
    assert.equal(all.run('confirm', 'shop').status, 1, 'only a part with a gate');
    assert.equal(all.run('confirm', 'orders').status, 0);
    const second = all.run('ship');
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(all.log().slice(10 + log.length), ['start shop main approved', 'end shop'], 'nothing ships twice');
  } finally { all.done(); }
});

test('a failed part stops what waits for it, and the rest still ships', () => {
  const all = release(parts, { fail: ['pages'] });
  try {
    all.run('plan');
    const run = all.run('ship');
    assert.equal(run.status, 1);
    assert.match(run.stderr, /failed: pages/);
    assert.ok(all.log().includes('end notes') && all.log().includes('end orders'));
    assert.equal(all.state().shop.shipped, undefined);
  } finally { all.done(); }
});

test('a part whose main moved after its plan is not shipped, and a plan that printed no approval is not a plan', () => {
  const moved = release({ infra: {} });
  const quiet = release({ infra: {} }, { silent: ['infra'] });
  try {
    moved.run('plan');
    moved.move('infra');
    const run = moved.run('ship');
    assert.equal(run.status, 1);
    assert.match(run.stdout, /main moved after its plan/);
    assert.deepEqual(moved.log().filter(line => line.includes('approved')), []);
    assert.equal(quiet.run('plan').status, 1);
  } finally { moved.done(); quiet.done(); }
});

test('the jobs a list names decide, where a last job may fail without harm', () => {
  const all = release({ infra: { jobs: ['ship'] } }, { fail: ['infra'] });
  try {
    all.run('plan');
    assert.equal(all.run('ship').status, 0);
  } finally { all.done(); }
});

test('dev deploys in the same order, with no approval and no gate', () => {
  const all = release(parts);
  try {
    const run = all.run('dev');
    assert.equal(run.status, 0, run.stderr);
    const log = all.log();
    assert.ok(before(log, 'end orders', 'start shop dev') && before(log, 'end pages', 'start shop dev'));
    assert.ok(!log.some(line => line.includes('approved')));
  } finally { all.done(); }
});
