import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { codeRoot } from '../lib/paths.mjs';
import { CONFIG_DIR_VAR } from '../lib/user-config.mjs';

const SCAN = path.join(codeRoot, 'scripts', 'leak-scan.mjs');

/**
 * A scratch repository to scan, a root with one test folder, settings that
 * name that root, and a git identity of its own, all in one temporary folder.
 */
function scratch() {
  const base = mkdtempSync(path.join(os.tmpdir(), 'auto-check-leak-'));
  const repo = path.join(base, 'repo');
  const root = path.join(base, 'root');
  const folder = path.join(root, 'automate-pr-sample-canvas');
  const settings = path.join(base, 'settings');
  for (const dir of [repo, path.join(repo, '.tmp'), folder, settings]) mkdirSync(dir, { recursive: true });
  const gitConfig = path.join(base, 'gitconfig');
  writeFileSync(gitConfig, '[user]\n\tname = Northwind Builder\n\temail = builder@example.net\n[init]\n\tdefaultBranch = main\n');
  writeFileSync(path.join(settings, 'config.json'), `${JSON.stringify({ root })}\n`);
  writeFileSync(path.join(folder, 'check.config.json'), `${JSON.stringify({ alias: 'sample-canvas', pr: { url: 'https://github.com/acme/demo-app/pull/123', number: 123 } })}\n`);
  writeFileSync(path.join(folder, 'run.mjs'), '');
  writeFileSync(path.join(repo, 'package.json'), `${JSON.stringify({
    name: 'demo-tool',
    author: 'contoso',
    repository: { type: 'git', url: 'git+https://github.com/contoso/demo-tool.git' },
    dependencies: { '@contoso/send-email': '1.0.0' },
  }, null, 2)}\n`);
  writeFileSync(path.join(repo, '.gitignore'), '.tmp/\n');
  writeFileSync(path.join(repo, '.tmp', 'leak-scan-words.txt'), '# words of this machine\nspringfield\n');
  writeFileSync(path.join(repo, 'clean.md'), [
    'Issues go to https://github.com/contoso/demo-tool/issues, such as #12.',
    "import mail from '@contoso/send-email';",
    'Pages: https://contoso.github.io/demo-tool/',
    '',
  ].join('\n'));
  const env = {
    ...process.env,
    [CONFIG_DIR_VAR]: settings,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: base,
  };
  const git = spawnSync('git', ['init', '-q'], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const scan = (dir = repo) => spawnSync(process.execPath, [SCAN, '--root', dir], { env, encoding: 'utf8' });
  return { base, repo, scan, done: () => rmSync(base, { recursive: true, force: true }) };
}

test('the leak scan passes a clean tree, and the repository\'s own references and dependencies', () => {
  const { scan, done } = scratch();
  try {
    const result = scan();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^leak scan: clean \(\d+ files\)$/m);
  } finally {
    done();
  }
});

test('the leak scan finds the git identity, the test folders, the owner, its word list, dashes, and carriage returns', () => {
  const { repo, scan, done } = scratch();
  try {
    writeFileSync(path.join(repo, 'leaky.md'), [
      'Built by Northwind Builder.',
      'Watches acme/demo-app, pull/123.',
      'Lives in automate-pr-sample-canvas.',
      'Ask contoso first.',
      'Seen in Springfield.',
      `A dash ${String.fromCharCode(0x2014)} here.`,
      '',
    ].join('\n'));
    writeFileSync(path.join(repo, 'crlf.txt'), 'first\r\nsecond\r\n');
    const result = scan();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    for (const expected of [
      'leaky.md:1: git user.name',
      'leaky.md:1: part of git user.name',
      'leaky.md:2: the repository under test',
      'leaky.md:2: the pull request under test',
      'leaky.md:3: test folder name',
      'leaky.md:3: test folder alias',
      'leaky.md:4: contoso outside a reference to this repository',
      'leaky.md:5: a word from leak-scan-words.txt',
      'leaky.md:6: en or em dash',
      'crlf.txt:1: carriage return',
    ]) {
      assert.ok(result.stdout.includes(`${expected}:`), `missing "${expected}" in:\n${result.stdout}`);
    }
    assert.doesNotMatch(result.stdout, /^clean\.md:/m);
    assert.doesNotMatch(result.stdout, /^package\.json:/m);
    assert.match(result.stdout, /^leak scan: \d+ finding\(s\) in \d+ files$/m);
  } finally {
    done();
  }
});

test('the leak scan exits 2 when the folder is not a git repository', () => {
  const { base, scan, done } = scratch();
  try {
    const plain = path.join(base, 'plain');
    mkdirSync(plain);
    const result = scan(plain);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /^leak scan: could not run: /m);
  } finally {
    done();
  }
});
