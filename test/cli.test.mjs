import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));

function repository(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'deff-test-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'orders');
  const nested = join(root, 'src');
  mkdirSync(nested, { recursive: true });
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q', '--initial-branch=main');
  git('config', 'commit.gpgsign', 'false');
  const deff = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
    cwd: nested,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { parent, root, nested, git, deff };
}

test('init writes a workspace at the root and preserves existing settings', t => {
  const { root, deff } = repository(t);
  const config = join(root, '.deff', 'workspace.json');
  assert.equal(deff(['init']).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(config)), { version: 1, name: 'orders' });
  writeFileSync(config, '{"name":"Custom workspace"}');
  const second = deff(['init']);
  assert.equal(second.status, 0);
  assert.match(second.stdout, /already exists/);
  assert.equal(readFileSync(config, 'utf8'), '{"name":"Custom workspace"}');
});

test('context supports unborn branches, staged renames and untracked paths', t => {
  const { root, git, deff } = repository(t);
  const fresh = deff(['context']);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /Branch: main\b/);
  assert.match(fresh.stdout, /No commits yet/);
  assert.match(fresh.stdout, /- Clean/);

  writeFileSync(join(root, 'old.csv'), 'original');
  git('add', 'old.csv');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Add export');
  git('mv', 'old.csv', 'new.csv');
  writeFileSync(join(root, 'notes.txt'), 'private local contents');
  const context = deff(['context']);
  assert.equal(context.status, 0, context.stderr);
  assert.match(context.stdout, /^# Workspace orders/);
  assert.match(context.stdout, /[a-f0-9]+ Add export/);
  assert.match(context.stdout, /R old.csv → new.csv/);
  assert.match(context.stdout, /\?\? notes.txt/);
  assert.doesNotMatch(context.stdout, /private local contents/);
  git('checkout', '--detach', 'HEAD');
  assert.match(deff(['context']).stdout, /Branch: detached at [a-f0-9]+/);
});

function agentStub(directory, agent, events) {
  const file = join(directory, agent);
  writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(process.env.DEFF_TEST_CAPTURE, JSON.stringify({
  prompt: fs.readFileSync(0, 'utf8'),
  cwd: process.cwd(),
  args: process.argv.slice(2),
}));
for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
`, { mode: 0o755 });
}

test('run routes defaults, overrides and workspace context to each provider', t => {
  const { parent, root, deff } = repository(t);
  const capture = join(parent, 'capture.json');
  const env = {
    PATH: parent + delimiter + process.env.PATH,
    DEFF_TEST_CAPTURE: capture,
  };
  const providers = [
    ['claude', 'claude-opus-5-5', [
      { type: 'result', subtype: 'success', result: 'response' },
    ]],
    ['codex', 'gpt-6.2-astra', [
      { type: 'item.completed', item: { type: 'agent_message', text: 'response' } },
      { type: 'turn.completed' },
    ]],
    ['gemini', 'gemini-4-hydrogen', [
      { event: 'result', result: { status: 'SUCCESS', response: 'response\n' } },
    ]],
  ];

  for (const [agent, model, events] of providers) {
    agentStub(parent, agent === 'gemini' ? 'agy' : agent, events);
    const result = deff(['run', '--agent', agent, 'Review the changes'], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'response\n');
    const run = JSON.parse(readFileSync(capture));
    assert.equal(run.cwd, root);
    const prompt = agent === 'gemini' ? JSON.parse(run.prompt).message.content : run.prompt;
    assert.match(prompt, /Review the changes\n\n# Workspace orders/);
    assert.ok(run.args.includes(model));
    assert.ok(run.args.some(arg => arg.includes('medium')));
  }

  const override = deff(['run', '--agent', 'codex', '--model', 'gpt-6.2-sol', '--effort', 'high', 'Review'], env);
  assert.equal(override.status, 0, override.stderr);
  const { args } = JSON.parse(readFileSync(capture));
  assert.ok(args.includes('gpt-6.2-sol'));
  assert.ok(args.includes('model_reasoning_effort="high"'));
});

test('run reports provider failure or missing completion and rejects invalid effort', t => {
  const { parent, deff } = repository(t);
  const env = { PATH: parent + delimiter + process.env.PATH, DEFF_TEST_CAPTURE: join(parent, 'capture.json') };
  agentStub(parent, 'codex', [{ type: 'turn.failed', error: { message: 'provider error' } }]);
  assert.match(deff(['run', '--agent', 'codex', 'Review'], env).stderr, /provider error/);
  agentStub(parent, 'codex', []);
  const incomplete = deff(['run', '--agent', 'codex', 'Review'], env);
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /without a successful completion event/);
  const invalid = deff(['run', '--agent', 'codex', '--effort', 'max', 'Review'], env);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Supported effort levels for codex/);
  agentStub(parent, 'agy', [{ event: 'result', result: { status: 'ERROR', error: 'sign in first' } }]);
  assert.match(deff(['run', '--agent', 'gemini', 'Review'], env).stderr, /sign in first/);
});

test('help is available outside Git and invalid arguments fail before starting an agent', t => {
  const { parent } = repository(t);
  const call = args => spawnSync(process.execPath, [cli, ...args], { cwd: parent, encoding: 'utf8' });
  for (const command of ['init', 'context', 'run']) {
    assert.equal(call([command, '--help']).status, 0);
  }
  assert.equal(call(['context', '--unexpected']).status, 1);
  assert.match(call(['context']).stderr, /inside a Git working tree/);
  assert.match(call(['run', '--agent', 'unknown', 'Review']).stderr, /Usage:/);
});

test('workspace configuration stays in the worktree and reports invalid JSON', t => {
  const { root, parent, deff } = repository(t);
  const directory = join(root, '.deff');
  symlinkSync(parent, directory, 'dir');
  assert.equal(deff(['init']).status, 1);
  assert.equal(deff(['context']).status, 1);
  assert.equal(existsSync(join(parent, 'workspace.json')), false);
  unlinkSync(directory);
  writeFileSync(directory, '');
  const occupied = deff(['init']);
  assert.equal(occupied.status, 1);
  assert.match(occupied.stderr, /\.deff must be a directory/);
  unlinkSync(directory);
  mkdirSync(directory);
  const file = join(directory, 'workspace.json');
  symlinkSync(join(parent, 'missing.json'), file);
  assert.equal(deff(['context']).status, 1);
  assert.equal(deff(['init']).status, 1);
  unlinkSync(file);
  writeFileSync(file, '{broken');
  const invalid = deff(['context']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid JSON/);
});

test('large Git status streams count all paths and display only forty', t => {
  const { root, deff } = repository(t);
  // Populate the index without creating thousands of working tree files.
  const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: '', encoding: 'utf8' });
  assert.equal(blob.status, 0, blob.stderr);
  const count = 6000;
  const entries = Array.from({ length: count }, (_, i) =>
    '100644 ' + blob.stdout.trim() + '\t' + 'a'.repeat(180) + i + '\n');
  const update = spawnSync('git', ['update-index', '--index-info'], { cwd: root, input: entries.join('') });
  assert.equal(update.status, 0, update.stderr.toString());
  const output = deff(['context']);
  assert.equal(output.status, 0, output.stderr);
  assert.equal(output.stdout.match(/^- AD /gm)?.length, 40);
  assert.match(output.stdout, /5960 more/);
});

test('providers report structured errors and ignore unrelated protocol events', t => {
  const { parent, deff } = repository(t);
  const env = { PATH: parent + delimiter + process.env.PATH, DEFF_TEST_CAPTURE: join(parent, 'capture.json') };
  agentStub(parent, 'agy', [null, { event: 'result', result: { status: 'ERROR', error: { message: 'Session expired' } } }]);
  const failure = deff(['run', '--agent', 'gemini', 'Review'], env);
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Session expired/);
  agentStub(parent, 'agy', [{ event: 'result', result: { status: 'SUCCESS', response: {} } }]);
  assert.match(deff(['run', '--agent', 'gemini', 'Review'], env).stderr, /invalid response/);
  agentStub(parent, 'claude', [{ type: 'result', subtype: 'success', is_error: true, result: 'Model unavailable' }]);
  const rejected = deff(['run', '--agent', 'claude', 'Review'], env);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, '');
  assert.match(rejected.stderr, /^Model unavailable$/m);
  agentStub(parent, 'claude', [{ type: 'result', subtype: 'error_max_turns', is_error: true }]);
  assert.match(deff(['run', '--agent', 'claude', 'Review'], env).stderr, /unsuccessful result \(error_max_turns\)/);
});

test('concurrent init calls publish one complete workspace', async t => {
  const { root } = repository(t);
  const run = promisify(execFile);
  const results = await Promise.all(Array.from({ length: 5 }, () => run(process.execPath, [cli, 'init'], { cwd: root })));
  assert.equal(results.filter(result => result.stdout.startsWith('Created')).length, 1);
  assert.deepEqual(readdirSync(join(root, '.deff')), ['workspace.json']);
  assert.equal(JSON.parse(readFileSync(join(root, '.deff', 'workspace.json'))).name, 'orders');
});

test('a termination request for Deff reaches its active provider', { timeout: 10000 }, async t => {
  const { root, parent } = repository(t);
  writeFileSync(join(parent, 'codex'), '#!' + process.execPath + '\n' + [
    "process.once('SIGTERM', () => process.exit(0));",
    "console.error('Provider ready');",
    'setInterval(() => {}, 500);',
  ].join('\n'), { mode: 0o755 });
  const child = spawn(process.execPath, [cli, 'run', '--agent', 'codex', 'Review'], {
    cwd: root, env: { ...process.env, PATH: parent + delimiter + process.env.PATH },
  });
  t.after(() => child.kill());
  const closed = once(child, 'close');
  const [ready] = await once(child.stderr, 'data');
  assert.match(ready.toString(), /Provider ready/);
  child.kill('SIGTERM');
  assert.deepEqual(await closed, [1, null]);
});

test('a provider completion cannot hide a nonzero process exit', t => {
  const { parent, deff } = repository(t);
  const env = { PATH: parent + delimiter + process.env.PATH, DEFF_TEST_CAPTURE: join(parent, 'capture.json') };
  agentStub(parent, 'claude', [{ type: 'result', subtype: 'success', result: 'response' }]);
  appendFileSync(join(parent, 'claude'), '\nprocess.exitCode = 7;\n');
  const failure = deff(['run', '--agent', 'claude', 'Review'], env);
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /exited with code 7/);
});

test('missing providers produce an actionable diagnostic', t => {
  const { parent, deff } = repository(t);
  const git = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  symlinkSync(git, join(parent, 'git'));
  const failure = deff(['run', '--agent', 'codex', 'Review'], { PATH: parent });
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Could not find "codex" on PATH/);
});
