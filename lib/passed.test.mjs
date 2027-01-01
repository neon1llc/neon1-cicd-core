// lib/passed.test.mjs - Which earlier passes a run may lean on, and whole runs against a stand-in for GitHub.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { passedIn, usable } from './passed.mjs';

const job = (name, conclusion = 'success') => ({ name, conclusion });


test('a job passes by its own name, and a matrix only when every one of its jobs did', () => {
  assert.deepEqual(passedIn([job('build'), job('pages (looks)'), job('pages (load)'), job('behavior (0)'), job('behavior (1)', 'failure')]), ['build', 'pages']);
  assert.deepEqual(passedIn([job('behavior', 'skipped'), job('history (webkit, matrix, 1)', 'cancelled')]), []);
});

test('only a finished run of this repository, of the same files, in a named workflow, and never a pull request', () => {
  const context = { repo: 'o/a', tree: 't1', current: 9, workflows: ['.github/workflows/deploy.yml'] };
  const run = { id: 1, status: 'completed', event: 'workflow_dispatch', repository: { full_name: 'o/a' }, head_repository: { full_name: 'o/a' }, head_commit: { tree_id: 't1' }, path: '.github/workflows/deploy.yml' };
  assert.equal(usable(run, context), true);
  for (const other of [{ id: 9 }, { status: 'in_progress' }, { event: 'pull_request' }, { head_repository: { full_name: 'fork/a' } }, { head_repository: null }, { head_commit: { tree_id: 't2' } }, { path: '.github/workflows/other.yml' }]) {
    assert.equal(usable({ ...run, ...other }, context), false, JSON.stringify(other));
  }
});


// --- Whole runs, with a stand-in for gh that answers from a file ---

function repository(answers) {
  const root = mkdtempSync(join(tmpdir(), 'passed-'));
  writeFileSync(join(root, 'answers.json'), JSON.stringify(answers));
  writeFileSync(join(root, 'gh'), `#!${process.execPath}
const answer = JSON.parse(require('node:fs').readFileSync('${root}/answers.json'))[process.argv[3]];
if (answer === undefined) { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
console.log(JSON.stringify(answer));
`);
  chmodSync(join(root, 'gh'), 0o755);
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist/page.html'), 'one');
  writeFileSync(join(root, 'source.txt'), 'one');
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' }).stdout.trim();
  git('init', '-q'); git('add', 'source.txt'); git('commit', '-qm', 'one');
  const tool = fileURLToPath(new URL('passed.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/a', GITHUB_RUN_ID: '9', GITHUB_WORKFLOW_REF: 'o/a/.github/workflows/deploy.yml@refs/heads/main', GITHUB_OUTPUT: join(root, 'out') } });
  const out = () => JSON.parse(readFileSync(join(root, 'out'), 'utf8').trim().split('\n').at(-1).replace('passed=', ''));
  return { root, git, run, out, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a run that was cancelled or failed passes nothing it did not finish, and a called workflow keeps its full name', () => {
  assert.deepEqual(passedIn([job('plan'), job('build'), job('check', 'cancelled'), job('behavior (0)', 'cancelled'), job('pages (load)', null), job('ready', 'skipped')]), ['plan', 'build']);
  assert.deepEqual(passedIn([job('states / states'), job('ship', 'failure')]), ['states / states']);
});

test('the key changes with a built file and with a committed file, and with nothing else', () => {
  const repo = repository({});
  try {
    const first = repo.run('key', 'dist').stdout.trim();
    assert.match(first, /^[0-9a-f]{32}$/);
    writeFileSync(join(repo.root, 'unrelated.txt'), 'not committed, not built');
    assert.equal(repo.run('key', 'dist').stdout.trim(), first);
    writeFileSync(join(repo.root, 'dist/page.html'), 'two');
    const built = repo.run('key', 'dist').stdout.trim();
    assert.notEqual(built, first);
    writeFileSync(join(repo.root, 'source.txt'), 'two'); repo.git('commit', '-qam', 'two');
    assert.notEqual(repo.run('key', 'dist').stdout.trim(), built);
    assert.notEqual(repo.run('key').status, 0, 'a key of nothing built would be the commit alone');
    const since = repo.run('key', '--with', 'since abc').stdout.trim();
    assert.match(since, /^[0-9a-f]{32}$/);
    assert.notEqual(repo.run('key', '--with', 'since abd').stdout.trim(), since, 'compared with another commit, it is another check');
    assert.notEqual(repo.run('key', '--with', 'since abc', 'dist').stdout.trim(), since);
    assert.notEqual(repo.run('key', '--with').status, 0);
  } finally { repo.done(); }
});

test('find lists what passed in an earlier run with the same key, and nothing when GitHub or the key is wrong', () => {
  const key = 'a'.repeat(32);
  const blank = repository({});
  const tree = blank.git('rev-parse', 'HEAD^{tree}');
  const earlier = { id: 1, status: 'completed', event: 'push', repository: { full_name: 'o/a' }, head_repository: { full_name: 'o/a' }, head_commit: { tree_id: tree }, path: '.github/workflows/deploy.yml' };
  const answers = {
    [`repos/o/a/actions/artifacts?name=tested-${key}&per_page=100`]: { artifacts: [{ workflow_run: { id: 9 } }, { workflow_run: { id: 1 } }, { workflow_run: { id: 2 } }] },
    'repos/o/a/actions/runs/1': earlier,
    'repos/o/a/actions/runs/1/jobs?per_page=100': { jobs: [job('check'), job('behavior (0)'), job('behavior (1)'), job('pages (load)', 'failure')] },
    'repos/o/a/actions/runs/2': { ...earlier, id: 2, event: 'pull_request' },
    'repos/o/a/actions/runs/2/jobs?per_page=100': { jobs: [job('pages (load)')] },
  };
  const repo = repository(answers);
  try {
    assert.equal(repo.run('find', key).status, 0);
    assert.deepEqual(repo.out(), ['behavior', 'check'], "the pull request's pass of pages doesn't count");
    assert.equal(blank.run('find', key).status, 0);
    assert.deepEqual(blank.out(), [], 'no answer from GitHub means every check runs');
    assert.equal(repo.run('find', 'not-a-key').status, 0);
    assert.deepEqual(repo.out(), []);
    assert.equal(repo.run('find', key, 'ci.yml', 'deploy.yml').status, 0);
    assert.deepEqual(repo.out(), ['behavior', 'check'], 'a named list has to hold the workflow itself');
    assert.equal(repo.run('find', key, 'ci.yml').status, 0);
    assert.deepEqual(repo.out(), [], 'another workflow counts only when it is named');
  } finally { repo.done(); blank.done(); }
});
