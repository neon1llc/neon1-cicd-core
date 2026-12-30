// lib/needed.test.mjs - Which checks run again after a change, and that any doubt runs them all. GitHub is a stand-in.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { matches, needed } from './needed.mjs';

const checks = { test: ['src/**', 'package*.json'], terraform: ['infra/**'], secrets: 'commit' };
const files = { 'src/a.mjs': '1', 'infra/main.tf': '1', 'package.json': '1', 'README.md': '1', '.github/workflows/ci.yml': '1' };
const names = run => Object.keys(run).filter(name => run[name]).join(' ');
const all = Object.keys(checks);
const after = (changes, commit = 'old', ran = all) => names(needed({ checks, commit: 'new', files, passes: [{ commit, files: () => ({ ...files, ...changes }), passed: () => ran }] }));

test('patterns match whole paths', () => {
  for (const [path, pattern] of [['src/a/b.ts', 'src/**'], ['a.test.ts', '**/*.test.ts'], ['x/y/a.test.ts', '**/*.test.ts'], ['package-lock.json', 'package*.json'], ['a.b', 'a.b']]) assert.ok(matches(path, pattern), `${path} ${pattern}`);
  for (const [path, pattern] of [['lib/src/a.ts', 'src/**'], ['src/a/b.ts', 'src/*'], ['axb', 'a.b'], ['x/package.json', 'package*.json']]) assert.ok(!matches(path, pattern), `${path} ${pattern}`);
});

test('a check runs again only when something it reads was changed, added, or removed', () => {
  assert.equal(after({ 'src/a.mjs': '0' }), 'test secrets');
  assert.equal(after({ 'infra/old.tf': '1' }), 'terraform secrets');
  assert.equal(after({ 'infra/main.tf': undefined }), 'terraform secrets');
  assert.equal(after({ 'README.md': '0' }), 'secrets');
});

test('a change to a workflow runs everything, and the same commit nothing', () => {
  assert.equal(after({ '.github/workflows/ci.yml': '0' }), 'test terraform secrets');
  assert.equal(after({}, 'new'), '');
  assert.equal(after({}), 'secrets', 'other commits with the same files may hold another history');
  assert.equal(names(needed({ checks, commit: 'new', files, passes: [] })), 'test terraform secrets');
});

test('each check may lean on a different earlier pass', () => {
  const passes = [{ 'src/a.mjs': '0' }, { 'infra/main.tf': '0' }].map(changes => ({ commit: 'old', files: () => ({ ...files, ...changes }), passed: () => all }));
  assert.equal(names(needed({ checks, commit: 'new', files, passes })), 'secrets');
});

test('a check that was skipped in an earlier run has not passed there', () => {
  assert.equal(after({}, 'new', []), 'test terraform secrets');
  assert.equal(after({}, 'new', ['test']), 'terraform secrets');
  assert.equal(after({}, 'old', ['terraform']), 'test secrets');
  const passes = [[], ['test', 'secrets']].map(ran => ({ commit: 'new', files: () => files, passed: () => ran }));
  assert.equal(names(needed({ checks, commit: 'new', files, passes })), 'terraform', 'and an earlier one still may');
});

test('a whole run asks GitHub, and runs everything when it gets no answer', () => {
  const root = mkdtempSync(join(tmpdir(), 'needed-'));
  try {
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' }).stdout.trim();
    mkdirSync(join(root, '.github')); mkdirSync(join(root, 'src'));
    writeFileSync(join(root, '.github/checks.json'), JSON.stringify({ 'ci.yml': checks }));
    writeFileSync(join(root, 'src/a.mjs'), 'one'); writeFileSync(join(root, 'README.md'), 'one');
    git('init', '-q'); git('add', '.'); git('commit', '-qm', 'one');
    const tree = git('ls-tree', '-r', 'HEAD').split('\n').map(line => ({ path: line.split('\t')[1], sha: line.split(/\s/)[2], type: 'blob' }));
    const passed = [{ id: 5, head_sha: 'old', head_branch: 'dev', head_commit: { tree_id: 'earlier' } }];
    writeFileSync(join(root, 'README.md'), 'two'); git('commit', '-qam', 'two');
    const gh = answers => {
      writeFileSync(join(root, 'answers.json'), JSON.stringify(answers));
      writeFileSync(join(root, 'gh'), `#!${process.execPath}\nconst answer = require('${root}/answers.json')[process.argv[3].split('?')[0]]; if (!answer) { console.error('HTTP 500'); process.exit(1); } console.log(JSON.stringify(answer));\n`);
      chmodSync(join(root, 'gh'), 0o755);
      writeFileSync(join(root, 'output'), '');
      const run = spawnSync(process.execPath, [fileURLToPath(new URL('./needed.mjs', import.meta.url)), 'ci.yml'], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/a', GITHUB_REF_NAME: 'dev', GITHUB_OUTPUT: join(root, 'output') } });
      assert.equal(run.status, 0, run.stderr);
      return names(JSON.parse(readFileSync(join(root, 'output'), 'utf8').replace('run=', '')));
    };
    const runs = { 'repos/o/a/actions/workflows/ci.yml/runs': { workflow_runs: passed }, 'repos/o/a/actions/runs/5/jobs': { jobs: [{ name: 'test', conclusion: 'success' }, { name: 'terraform', conclusion: 'success' }] } };
    assert.equal(gh({ ...runs, 'repos/o/a/git/trees/earlier': { tree } }), 'secrets');
    assert.equal(gh({ ...runs, 'repos/o/a/git/trees/earlier': { tree, truncated: true } }), 'test terraform secrets');
    assert.equal(gh({ ...runs, 'repos/o/a/git/trees/earlier': { tree }, 'repos/o/a/actions/runs/5/jobs': { jobs: [{ name: 'test', conclusion: 'skipped' }, { name: 'terraform', conclusion: 'success' }] } }), 'test secrets');
    assert.equal(gh(runs), 'test terraform secrets');
    assert.equal(gh({}), 'test terraform secrets');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
