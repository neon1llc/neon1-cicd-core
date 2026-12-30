// lib/together.test.mjs - Which version a part may go back to, judged from records of what ran beside what. GitHub is a stand-in.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { goingBack, oneSided } from './together.mjs';

const links = { a: ['b'], b: ['a', 'c'], c: ['b'] };
const minute = 60_000;
/**
 * "a1 b1 a2! a1" as records: part a's first version, and so on, one minute apart, each taking half a minute. ! is a failed check,
 * and a2@5-9 took from minute 5 to minute 9
 */
const records = (text, { with: names = links, oneWay = {} } = {}) => text.split(' ').map((word, index) => {
  const [, part, version, failed, , from, at] = /^(\w)(\d)(!?)(@([\d.]+)-([\d.]+))?$/.exec(word);
  const code = part + version;
  return { part, code, commit: `${code}-${index}`, passed: !failed, at: Number(at ?? index) * minute, from: Number(from ?? index - 0.5) * minute, with: names[code] ?? names[part] ?? [], oneWay: oneWay[code] ?? [] };
});
const back = (text, options) => goingBack({ records: records(text, options), part: 'a', ...options });
const to = (text, options) => back(text, options).to?.code;
const moves = found => found.together && Object.values(found.together.parts).map(({ code }) => code).sort().join(' ');
// Two parts that know only each other
const pair = { with: { a: ['b'], b: ['a'] } };

test('it picks the newest older version that passed beside what the neighbor runs now', () => {
  assert.equal(to('b1 a1 a2 a3', pair), 'a2');
  assert.equal(to('a1 b1 a2', pair), 'a1', 'a neighbor that arrived later was checked beside it too');
  assert.equal(to('b1 a1 a2 b2 a3', pair), 'a2');
});

test('when a neighbor has moved on, both go back together, and a third part only when it was proven', () => {
  const moved = back('b1 a1 a2 b2', pair);
  assert.equal(moved.to, undefined);
  assert.match(moved.refused[0].why, /beside b/);
  assert.equal(moves(moved), 'a1 b1');
  assert.equal(moves(back('c1 b1 a1 a2 c2 b2')), 'a1 b1 c1');
  assert.equal(moves(back('c1 b1 a1 a2 b2')), 'a1 b1');
  assert.equal(moves(back('b1 a1 a2 b2')), undefined, 'c has no record, so nothing shows that b1 works beside it');
});

test('a pass counts only for the two parts that were checked, and only while both stood still', () => {
  assert.equal(to('b1! a1 c1 a2'), undefined, "c's pass says nothing about a beside b");
  assert.equal(to('b1 a1 a2@2-10 b2@4-6', pair), undefined, 'b2 passed while a was leaving a1, so a1 beside b2 was never seen');
  assert.equal(to('b1 a1 b2@2-10 a2@4-6 a3@11-12', pair), undefined, 'a2 passed while b was changing');
  assert.equal(to('b1 a1 a2@2-5 a3@4-6 a4@7-8', pair), 'a1', 'two deploys of one part at once leave neither proven');
});

test("a neighbor that failed last isn't something to go back beside", () => {
  assert.equal(to('b1 a1 a2 b1!', pair), undefined);
  assert.equal(to('b1 a1 a2 b2 b1!', pair), undefined);
  assert.equal(to('b1 a1 b1! a2 b1', pair), undefined, 'the last time they ran together, it failed');
  assert.equal(moves(back('b1 a1 a2 b2!', pair)), 'a1 b1');
});

test('a failed version is never offered, nor one that was gone back from', () => {
  assert.equal(to('b1 a1 a2! a3', pair), 'a1');
  assert.equal(to('b1 a1 a2 a1 a3', pair), 'a1', 'a2 was gone back from');
  assert.equal(to('b1 a1 a2 a1 a2 a3', pair), 'a2', 'until it passed again');
  assert.equal(to('b1 a1 a2! a1', pair), undefined);
});

test('files restored by a new commit count as the version they were', () => {
  assert.equal(to('b1 a1 a2 a1 b2 a3', pair), 'a1');
});

test('a version from before a one-way change is ruled out, even after the change itself was gone back from', () => {
  assert.equal(to('b1 a1 a2', { ...pair, oneWay: { a2: ['moved'] } }), undefined);
  assert.equal(to('b1 a1 a2 a3', { ...pair, oneWay: { a2: ['moved'], a3: ['moved'] } }), 'a2');
  assert.equal(to('b1 a1 a2 a3! a2', { ...pair, oneWay: { a3: ['moved'] } }), undefined);
  const restored = records('b1 a1 a2 a1 a3', { ...pair, oneWay: { a2: ['moved'], a1: ['moved'], a3: ['moved'] } });
  restored[1].oneWay = [];
  assert.equal(goingBack({ records: restored, part: 'a' }).to, undefined, "a1's files came back with a2's line");
  assert.equal(back('b1 a1 a2 b2', { ...pair, oneWay: { b2: ['moved'] } }).together, undefined, 'the neighbor has them too');
});

test('an older version answers for the neighbors it had', () => {
  const dropped = { with: { a1: ['b', 'c'], a: ['b'], b: ['a'], c: [] } };
  assert.equal(to('b1 c1 a1 a2 c2', dropped), undefined, 'a1 still calls c, which has changed');
  assert.equal(to('b1 c1 a1 a2', dropped), 'a1');
  const restored = records('b1 c1 a1 a2 a1 a3 c2', dropped);
  restored[4].with = ['b'];
  assert.equal(goingBack({ records: restored, part: 'a' }).to, undefined, "a1's files came back with a2's list");
  assert.deepEqual(oneSided({ a: records('a1')[0], c: records('c1')[0] }), []);
  assert.equal(oneSided({ a: records('a1')[0], b: { ...records('b1')[0], with: [] } }).length, 1);
});

test('nothing is safe without records', () => {
  assert.equal(to('a1 a2', pair), undefined, 'the neighbor has no record');
  assert.equal(back('a1 a2', pair).together, undefined);
  assert.deepEqual(goingBack({ records: [], part: 'a' }).now, {});
  assert.equal(to('a1 a2', { with: {} }), 'a1', 'a part that works alone needs only its own pass');
  assert.equal(to('b1 a1 a2 a3', { ...pair, only: 'a1' }), 'a1', 'a version can be asked for');
});


// --- Whole runs, with a stand-in for gh that answers from files ---

function repository(answers, config = { with: ['b'], oneWay: [] }) {
  const root = mkdtempSync(join(tmpdir(), 'together-'));
  writeFileSync(join(root, 'answers.json'), JSON.stringify(answers));
  writeFileSync(join(root, 'gh'), `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const path = process.argv[3];
if (process.argv.includes('POST')) { appendFileSync('${root}/sent', path + ' ' + readFileSync(0, 'utf8') + '\\n'); console.log('{"id":5}'); process.exit(); }
const answer = JSON.parse(readFileSync('${root}/answers.json'))[path];
if (answer === undefined) { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
console.log(JSON.stringify(answer));
`);
  chmodSync(join(root, 'gh'), 0o755);
  mkdirSync(join(root, '.github'));
  if (config) writeFileSync(join(root, '.github/cicd.json'), JSON.stringify(config));
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## v1.2.3 - 2026-01-01\n');
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' }).stdout.trim();
  git('init', '-q'); git('add', 'CHANGELOG.md', '.github'); git('commit', '-qm', 'one');
  const { GITHUB_RUN_ID: _run, ...env } = process.env;
  // Through a link, as a runner's folder can be
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), join(root, 'lib'));
  const run = (...args) => spawnSync(process.execPath, [join(root, 'lib/together.mjs'), ...args], { cwd: root, encoding: 'utf8', env: { ...env, GITHUB_REPOSITORY: 'o/A', PATH: `${root}:${process.env.PATH}` } });
  const sent = () => (existsSync(join(root, 'sent')) ? readFileSync(join(root, 'sent'), 'utf8').trim().split('\n').map(line => [line.split(' ')[0], JSON.parse(line.slice(line.indexOf(' ')))]) : []);
  return { git, run, sent, done: () => rmSync(root, { recursive: true, force: true }) };
}

const deployment = (code, at, names, oneWay = []) => ({ sha: `${code}00000000`, created_at: new Date(Date.UTC(2026, 0, 1, 0, at)).toISOString(), payload: { code, passed: true, took: 20, with: names, oneWay } });
const from = (part, list) => ({ [`repos/o/${part}/deployments?environment=dev&task=neon1-live&per_page=100&page=1`]: list });
const known = {
  ...from('a', [deployment('a2', 3, ['B']), deployment('a1', 1, ['b'])]),
  ...from('b', [deployment('b1', 0, ['a'])]),
  'repos/o/a/compare/a100000000...a200000000': { files: [{ filename: 'infra/main.tf' }, { filename: 'x.mjs' }] },
};

test('back names the version, and the files whose effect may not go back', () => {
  const repo = repository(known);
  try {
    const run = repo.run('back', 'dev');
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Go back to a100000/);
    assert.match(run.stdout, /may not simply go back: infra\/main\.tf\n/);
  } finally { repo.done(); }
});

test("a neighbor that can't be read, one that doesn't name this part, and a record that makes no sense each stop everything", () => {
  const unread = Object.fromEntries(Object.entries(known).filter(([path]) => !path.startsWith('repos/o/b/')));
  for (const answers of [unread, { ...known, ...from('b', [deployment('b1', 0, [])]) }, { ...known, ...from('b', [{ ...deployment('b1', 0, ['a']), payload: { passed: true } }]) }]) {
    const repo = repository(answers);
    try {
      const run = repo.run('back', 'dev');
      assert.notEqual(run.status, 0);
      assert.equal(run.stdout, '');
    } finally { repo.done(); }
  }
});

test('a record holds the files code, the version in production, the result, and both lists', () => {
  const repo = repository({});
  const without = repository({}, null);
  try {
    const began = String(Math.floor(Date.now() / 1000) - 90);
    assert.equal(repo.run('record', 'prod', 'passed', began).status, 0);
    const [made, status] = repo.sent();
    const { code, took, ...rest } = made[1].payload;
    assert.equal(made[0], 'repos/o/A/deployments');
    assert.match(code, /^[0-9a-f]{40}$/);
    assert.ok(took >= 90 && took < 120);
    assert.deepEqual(rest, { version: 'v1.2.3', passed: true, with: ['b'], oneWay: [] });
    assert.deepEqual([made[1].ref, made[1].environment], [repo.git('rev-parse', 'HEAD'), 'production']);
    assert.deepEqual(status, ['repos/o/A/deployments/5/statuses', { state: 'success' }]);
    assert.equal(without.run('record', 'dev', 'passed', began).status, 1);
    const { passed, with: names } = without.sent()[0][1].payload;
    assert.deepEqual([passed, names], [false, []], 'a part without its list of neighbors is never recorded as one that works alone');
    for (const args of [['record', 'dev'], ['record', 'dev', 'maybe', began], ['record', 'dev', 'passed', 'true'], ['record', 'live', 'passed', began], ['back', 'dev', '--to'], ['toString', 'dev'], []]) assert.equal(repo.run(...args).status, 1, args.join(' '));
  } finally { repo.done(); without.done(); }
});
