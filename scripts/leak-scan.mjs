// Scans the files git would ship (tracked, and untracked but not ignored) for
// local data, en and em dashes, and stray carriage returns. The names it looks
// for are read from this machine each time it runs, so the script holds none:
//
// - the user name, the host name, the home folder, and the git identity;
// - the root folder in auto-check's settings, and each test folder under it:
//   its name, its alias, and the repository and pull request it watches;
// - the owner of this repository, from package.json, allowed only where it
//   names this repository, its pages, its author, or its license;
// - extra words, one per line, from .tmp/leak-scan-words.txt when that file
//   exists (git ignores .tmp/), or from the file --words names.
//
// The names of the package's own dependencies are never flagged.
//
// Usage, from the repository: npm run leak-scan [-- --list] [-- --words <file>]
//   node scripts/leak-scan.mjs [--root <repository>] [--words <file>] [--list]
// Exit code 0 means clean, 1 means findings, 2 means the scan could not run.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readSettings } from '../lib/user-config.mjs';

const SKIP_FILES = new Set(['package-lock.json']);
const BINARY = /\.(png|jpg|jpeg|gif|ico|webp|pdf|woff2?|ttf|eot|zip|gz|mp4|webm)$/i;
const DASHES = /[\u2013\u2014]/;
const DEFAULT_WORDS = path.join('.tmp', 'leak-scan-words.txt');
// The prefix auto-check gives a test folder's name (suggestedName in lib/test-folder.mjs).
const FOLDER_PREFIX = 'automate-pr-';
// Placeholder names the documentation uses, never taken from a git identity.
const PLACEHOLDER_NAMES = new Set(['jane', 'john', 'smith', 'alice', 'bob', 'doe']);

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GITHUB_SLUG = /github\.com[/:]([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?]|$)/i;

function safe(read, fallback = null) {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function readJson(file) {
  return safe(() => JSON.parse(readFileSync(file, 'utf8')), null);
}

function slugOf(url) {
  const match = GITHUB_SLUG.exec(String(url ?? ''));
  return match ? { owner: match[1], repo: match[2] } : null;
}

/** A token matches as a whole word: no letter or digit right before or after it. */
function token(what, value) {
  return { what, pattern: new RegExp(`(^|[^A-Za-z0-9])${escape(value)}($|[^A-Za-z0-9])`, 'i') };
}

/** The path in both spellings, so C:\Users\<user> and C:/Users/<user> are both found. */
function pathTokens(what, value) {
  if (!value) return [];
  const back = value.replace(/\//g, '\\');
  const forward = value.replace(/\\/g, '/');
  return [...new Set([back, forward])].map((spelling) => token(what, spelling));
}

function machineTokens(root) {
  const found = [];
  const add = (what, value, min = 3) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length >= min) found.push(token(what, text));
  };
  add('machine host name', os.hostname());
  add('machine user name', safe(() => os.userInfo().username));
  found.push(...pathTokens('machine home folder', os.homedir()));
  const name = safe(() => git(root, ['config', '--get', 'user.name']).trim(), '');
  const email = safe(() => git(root, ['config', '--get', 'user.email']).trim(), '');
  add('git user.name', name);
  for (const word of name.split(/\s+/)) {
    if (word.length >= 5 && !PLACEHOLDER_NAMES.has(word.toLowerCase())) add('part of git user.name', word);
  }
  add('git user.email', email);
  add('part of git user.email', email.split('@')[0], 6);
  return found;
}

/** The test folders under the settings root, and what each one watches. */
function testFolderTokens({ toolRepo, notes }) {
  let settings;
  try {
    settings = readSettings(process.env).raw;
  } catch (error) {
    notes.push(`the settings could not be read, so the test folders were not: ${error.message}`);
    return [];
  }
  const rootFolder = typeof settings.root === 'string' ? settings.root.trim() : '';
  if (!rootFolder) return [];
  const found = [...pathTokens('the root folder in the settings', rootFolder)];
  if (!existsSync(rootFolder)) return found;
  for (const entry of safe(() => readdirSync(rootFolder, { withFileTypes: true }), [])) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(rootFolder, entry.name);
    if (!existsSync(path.join(dir, 'check.config.json')) || !existsSync(path.join(dir, 'run.mjs'))) continue;
    found.push(token('test folder name', entry.name));
    const short = entry.name.startsWith(FOLDER_PREFIX) ? entry.name.slice(FOLDER_PREFIX.length) : '';
    if (short.length >= 4) found.push(token('test folder name', short));
    const check = readJson(path.join(dir, 'check.config.json')) ?? {};
    if (typeof check.alias === 'string' && check.alias.length >= 4) found.push(token('test folder alias', check.alias));
    if (typeof check.slug === 'string' && check.slug.length >= 4) found.push(token('test folder slug', check.slug));
    const upstream = check.pr?.owner && check.pr?.repo ? { owner: check.pr.owner, repo: check.pr.repo } : slugOf(check.pr?.url);
    if (upstream && `${upstream.owner}/${upstream.repo}`.toLowerCase() !== toolRepo?.toLowerCase()) {
      found.push(token('the repository under test', `${upstream.owner}/${upstream.repo}`));
      if (upstream.repo.length >= 6) found.push(token('the repository under test', upstream.repo));
    }
    const number = Number(check.pr?.number ?? /\/pull\/(\d+)/.exec(String(check.pr?.url ?? ''))?.[1]);
    if (Number.isInteger(number) && number >= 100) {
      found.push(token('the pull request under test', `pull/${number}`));
      found.push(token('the pull request under test', `#${number}`));
    }
  }
  return found;
}

function wordTokens(file, notes) {
  if (!existsSync(file)) return [];
  const text = safe(() => readFileSync(file, 'utf8'), null);
  if (text === null) {
    notes.push(`${file} could not be read`);
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((word) => token(`a word from ${path.basename(file)}`, word));
}

/** Where the owner of this repository may be named: its own URLs, its pages, the author field, the license, and the site settings. */
function ownerRule(owner, repo) {
  if (!owner) return null;
  const o = escape(owner);
  const allowed = [
    new RegExp(`github\\.com/${o}/${escape(repo)}`, 'i'),
    new RegExp(`${o}\\.github\\.io/${escape(repo)}`, 'i'),
    new RegExp(`^\\s*"author":\\s*"${o}"`, 'i'),
    new RegExp(`^Copyright \\(c\\) \\d{4} ${o}$`, 'i'),
    /^\s*(?:#\s*)?(?:url|baseurl|owner):\s*/,
  ];
  return { what: `${owner} outside a reference to this repository`, pattern: token('', owner).pattern, allowed };
}

function filesToScan(root) {
  const names = new Set();
  for (const name of git(root, ['ls-files', '--cached', '--others', '--exclude-standard']).split('\n')) {
    const trimmed = name.trim();
    if (trimmed) names.add(trimmed);
  }
  return [...names].sort();
}

function main() {
  const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { values } = parseArgs({
    options: { root: { type: 'string' }, words: { type: 'string' }, list: { type: 'boolean', default: false } },
    allowPositionals: false,
  });
  const root = path.resolve(values.root ?? scriptRoot);
  const pkg = readJson(path.join(root, 'package.json')) ?? {};
  const own = slugOf(pkg.repository?.url ?? pkg.repository) ?? slugOf(pkg.bugs?.url ?? pkg.bugs);
  const toolRepo = own ? `${own.owner}/${own.repo}` : null;
  const dependencies = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
  const notes = [];

  const files = filesToScan(root);
  const tokens = [
    ...machineTokens(root),
    ...testFolderTokens({ toolRepo, notes }),
    ...wordTokens(path.resolve(root, values.words ?? DEFAULT_WORDS), notes),
  ].filter((entry) => !own || !entry.pattern.test(own.owner));
  const owner = own ? ownerRule(own.owner, own.repo) : null;

  const findings = [];
  let scanned = 0;
  for (const file of files) {
    if (SKIP_FILES.has(path.basename(file)) || BINARY.test(file)) continue;
    const full = path.join(root, file);
    const stats = safe(() => statSync(full));
    if (!stats?.isFile()) continue;
    const text = readFileSync(full, 'utf8');
    if (text.includes('\u0000')) continue;
    scanned += 1;
    if (values.list) {
      console.log(file);
      continue;
    }
    if (!/\.(cmd|bat)$/i.test(file) && text.includes('\r')) {
      const number = text.slice(0, text.indexOf('\r')).split('\n').length;
      findings.push({ file, number, what: 'carriage return', line: '(first one shown)' });
    }
    text.split(/\r?\n/).forEach((raw, index) => {
      let line = raw;
      for (const name of dependencies) line = line.split(name).join(' ');
      for (const { what, pattern } of tokens) {
        if (pattern.test(line)) findings.push({ file, number: index + 1, what, line: raw });
      }
      if (owner && owner.pattern.test(line) && !owner.allowed.some((allowed) => allowed.test(line))) {
        findings.push({ file, number: index + 1, what: owner.what, line: raw });
      }
      if (DASHES.test(raw)) findings.push({ file, number: index + 1, what: 'en or em dash', line: raw });
    });
  }

  for (const note of notes) console.error(`leak scan: note: ${note}`);
  if (values.list) return 0;
  if (findings.length === 0) {
    console.log(`leak scan: clean (${scanned} files)`);
    return 0;
  }
  for (const finding of findings) {
    console.log(`${finding.file}:${finding.number}: ${finding.what}: ${finding.line.trim().slice(0, 160)}`);
  }
  console.log(`leak scan: ${findings.length} finding(s) in ${scanned} files`);
  return 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`leak scan: could not run: ${String(error?.message ?? error).split(/\r?\n/)[0]}`);
  process.exitCode = 2;
}
