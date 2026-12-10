import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assistantFor } from './assistants/index.mjs';
import { attribute, attributionMarkdown } from './attribution.mjs';
import { GhError, ghRunner } from './github.mjs';
import { describeProblems, githubReferenceProblems, localNames, outboundProblems } from './outbound.mjs';
import { codeRoot } from './paths.mjs';
import { renderPrompt } from './prompt.mjs';
import { ResolveError } from './resolve.mjs';
import { hasCheck, lastFinishedRun, loadCheck, readCheckState } from './runner.mjs';
import { accountValues, readTestConfigIn } from './test-config.mjs';
import { KIT_DIR } from './test-folder.mjs';
import { display, execCommand } from './util/command.mjs';
import { dayFolder } from './util/date.mjs';

/** Folder in a test folder that holds the tool issue triages, one subfolder per day. */
export const TOOL_ISSUE_DIR = 'tool-issue';

/** The label a tool issue carries when toolIssues.label is not set. */
export const DEFAULT_LABEL = 'auto-check-report';

/** Description and color of the label, when auto-check makes it. */
export const LABEL_DESCRIPTION = 'Reported by auto-check from a scheduled check';
export const LABEL_COLOR = '5319e7';

/** Records a test folder keeps in state.json toolIssues, newest first. */
export const MAX_RECORDS = 20;

/** Where the fix for a failure belongs, as the triage answers it. */
export const OWNERS = Object.freeze(['auto-check', 'check', 'subject', 'machine', 'unknown']);

/** Version of the hidden marker line at the end of a tool issue's body. */
export const MARKER_VERSION = 'v1';

const MARKER = /^<!-- auto-check tool-issue [^\n]*-->\s*$/gm;
const ENVIRONMENT_SECTION = /\n*^## Environment\b[\s\S]*$/m;
const ENVIRONMENT_LINE = /\n*^Environment: auto-check [^\n]*$/gm;
const SLUG = /^(?:github:)?([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)$/;
const GITHUB_SLUG = /github\.com[/:]([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?]|$)/i;
const firstLine = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
const slash = (value) => value.split(path.sep).join('/');

/** owner/repo of a GitHub URL, such as acme/demo-tool, or null. */
export function githubSlugOf(url) {
  const text = String(url ?? '').trim();
  const short = SLUG.exec(text);
  if (short) return short[1];
  const match = GITHUB_SLUG.exec(text);
  return match ? `${match[1]}/${match[2]}` : null;
}

function readPackage(toolRoot) {
  try {
    return JSON.parse(readFileSync(path.join(toolRoot, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

/**
 * The owner/repo that tool issues go to: toolIssues.repository when set,
 * else the repository named by bugs.url, else by repository.url, in the
 * package.json at `toolRoot`.
 */
export function toolRepository(config, { toolRoot = codeRoot } = {}) {
  const named = config?.toolIssues?.repository;
  if (named) return named;
  const pkg = readPackage(toolRoot);
  const bugs = typeof pkg.bugs === 'string' ? pkg.bugs : pkg.bugs?.url;
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const slug = githubSlugOf(bugs) ?? githubSlugOf(repository);
  if (!slug) throw new ResolveError('No repository for tool issues is known. Name one with auto-check config set toolIssues.repository <owner/repo>.');
  return slug;
}

/** The label tool issues carry. */
export function toolLabel(config) {
  return config?.toolIssues?.label || DEFAULT_LABEL;
}

/** The version of auto-check at `toolRoot`, or null. */
export function toolVersion(toolRoot = codeRoot) {
  return readPackage(toolRoot).version ?? null;
}

/** The version stamped on the check kit a test folder holds, or null. */
export function kitVersionIn(testFolder) {
  const file = path.join(testFolder, KIT_DIR, 'check-kit.mjs');
  if (!existsSync(file)) return null;
  return /^\/\/ auto-check (\S+) check kit\./.exec(readFileSync(file, 'utf8'))?.[1] ?? null;
}

/** The login gh is signed in as. Throws GhError when gh is missing or signed out. */
export function signedInLogin({ gh = ghRunner() } = {}) {
  const login = String(gh(['api', 'user', '--jq', '.login']) ?? '').trim();
  if (!login) throw new GhError('gh api user named no login. Run gh auth login.');
  return login;
}

/**
 * The open tool issues on `repo`: only those with `label` written by `login`,
 * so nobody else's text reaches the triage. Oldest first.
 */
export function openToolIssues({ gh = ghRunner(), repo, label, login }) {
  const out = gh(['issue', 'list', '--repo', repo, '--label', label, '--author', login, '--state', 'open', '--limit', '50', '--json', 'number,title,body,url']);
  const list = JSON.parse(String(out ?? '').trim() || '[]');
  return list
    .filter((issue) => Number.isInteger(issue?.number))
    .map((issue) => ({ number: issue.number, title: issue.title ?? '', body: issue.body ?? '', url: issue.url ?? '' }))
    .sort((a, b) => a.number - b.number);
}

/** The command that makes the label. */
export function labelCommand({ repo, label }) {
  return { file: 'gh', args: ['label', 'create', label, '--repo', repo, '--color', LABEL_COLOR, '--description', LABEL_DESCRIPTION] };
}

/** Makes `label` on `repo` when the repository lacks it. Returns whether it was made. */
export function ensureLabel({ gh = ghRunner(), repo, label }) {
  const found = JSON.parse(String(gh(['label', 'list', '--repo', repo, '--search', label, '--json', 'name']) ?? '').trim() || '[]');
  if (found.some((entry) => String(entry?.name ?? '').toLowerCase() === label.toLowerCase())) return { created: false };
  gh(labelCommand({ repo, label }).args);
  return { created: true };
}

/** A short, stable name for a cause: the failing list alone, without the upstream commit or the machine. */
export function toolIssueSignature(failing = []) {
  return createHash('sha256').update(JSON.stringify([...failing].sort())).digest('hex').slice(0, 16);
}

/** The facts the Environment section of a tool issue is written from. */
export function environmentFacts({ check = {}, record = {}, config = {}, testFolder = null, toolRoot = codeRoot }) {
  const fingerprint = record?.fingerprint ?? {};
  const command = check.assistant?.command ?? config.assistant ?? null;
  const hostApp = check.subject?.hostApp?.name || fingerprint.hostApp?.name
    ? { name: fingerprint.hostApp?.name ?? check.subject.hostApp.name, version: fingerprint.hostApp?.version ?? null }
    : null;
  return {
    version: toolVersion(toolRoot),
    kit: testFolder ? kitVersionIn(testFolder) : null,
    platform: fingerprint.os?.platform ?? process.platform,
    arch: fingerprint.os?.arch ?? process.arch,
    node: fingerprint.node ?? process.versions.node,
    assistant: command,
    model: check.assistant?.model ?? (command ? config.models?.[command]?.analyze : null) ?? null,
    hostApp,
    kind: check.classification?.kind ?? null,
    subtype: check.classification?.subtype ?? check.subject?.type ?? null,
  };
}

const unknown = (value) => value || 'unknown';

/** The Environment section of a tool issue, as Markdown, from facts only. */
export function toolIssueEnvironment(options) {
  const facts = environmentFacts(options);
  const lines = [
    '## Environment',
    '',
    `- auto-check: ${unknown(facts.version)}`,
    `- Check kit: ${unknown(facts.kit)}`,
    `- Platform: ${facts.platform} ${facts.arch}`,
    `- Node.js: ${facts.node}`,
    `- Assistant: ${unknown(facts.assistant)}${facts.model ? `, model ${facts.model}` : ''}`,
  ];
  if (facts.hostApp) lines.push(`- Host app: ${facts.hostApp.name}${facts.hostApp.version ? ` ${facts.hostApp.version}` : ''}`);
  lines.push(`- Check: ${unknown(facts.kind)}${facts.subtype ? `, ${facts.subtype}` : ''}`);
  return lines.join('\n');
}

/** The one Environment line a comment on a tool issue ends with. */
export function toolIssueEnvironmentLine(options) {
  const facts = environmentFacts(options);
  const parts = [
    `auto-check ${unknown(facts.version)}`,
    `check kit ${unknown(facts.kit)}`,
    `${facts.platform} ${facts.arch}`,
    `Node.js ${facts.node}`,
    `${unknown(facts.assistant)}${facts.model ? ` (${facts.model})` : ''}`,
    ...(facts.hostApp ? [`${facts.hostApp.name}${facts.hostApp.version ? ` ${facts.hostApp.version}` : ''}`] : []),
    `${unknown(facts.kind)} check${facts.subtype ? ` (${facts.subtype})` : ''}`,
  ];
  return `Environment: ${parts.join(', ')}.`;
}

/** The hidden line a tool issue's body ends with. */
export function toolIssueMarker({ signature, version }) {
  return `<!-- auto-check tool-issue ${MARKER_VERSION} signature=${signature} version=${unknown(version)} -->`;
}

function gitIdentity(exec, dir) {
  return ['user.name', 'user.email']
    .map((key) => exec({ file: 'git', args: ['-C', dir, 'config', key] }))
    .filter((result) => result.status === 0)
    .map((result) => result.stdout.trim())
    .filter(Boolean);
}

/** owner/repo of the pull request under test, or null. */
export function upstreamSlugOf(check) {
  if (check?.pr?.owner && check?.pr?.repo) return `${check.pr.owner}/${check.pr.repo}`;
  return githubSlugOf(check?.pr?.url);
}

/**
 * The problems that keep tool issue text from leaving the machine: local data
 * (outboundProblems, with the local git identity and the test's account
 * values), and any GitHub reference outside `repo` (githubReferenceProblems).
 */
export function toolIssueTextProblems(outgoing, { testFolder, check, repo, exec = execCommand }) {
  const account = accountValues(readTestConfigIn(testFolder));
  const names = localNames({ extra: [...gitIdentity(exec, testFolder), ...account.names] });
  const upstreamSlug = upstreamSlugOf(check);
  return outgoing.flatMap(({ file, text }) => [
    ...describeProblems(path.basename(file), outboundProblems(text, { names, secrets: account.secrets })),
    ...describeProblems(path.basename(file), githubReferenceProblems(text, { allowRepo: repo, upstreamSlug })),
  ]);
}

const readText = (file) => (file && existsSync(file) ? readFileSync(file, 'utf8') : '');

/** The heading of tool-issue.md: the cause in one line. */
export function causeOf(file) {
  return /^# (.+)$/m.exec(readText(file))?.[1]?.trim() ?? '';
}

/**
 * Sends what a triage that placed the cause in auto-check calls for. The text
 * is checked first (toolIssueTextProblems); any problem stops the step before
 * anything is sent, with the problems listed. A new issue gets the
 * Environment section and the hidden marker added to issue-body.md, and the
 * label is made when the repository lacks it; a duplicate gets one comment,
 * with an Environment line added to issue-comment.md. With `dryRun` it checks
 * and writes the files, and returns the gh commands instead of running them.
 * Returns { action, number, url, title, repo, label, commands }.
 */
export function sendToolIssue({ triage, testFolder, config, check, record, dryRun = false, deps = {} }) {
  const { gh = ghRunner(), exec = execCommand, toolRoot = codeRoot } = deps;
  const workRoot = path.resolve(testFolder);
  if (triage?.owner !== 'auto-check') {
    throw new ResolveError(`The triage placed the cause in the ${triage?.owner ?? 'unknown'}, so nothing goes to auto-check's repository.`);
  }
  const repo = toolRepository(config, { toolRoot });
  const label = toolLabel(config);
  const files = triage.files ?? {};
  const rel = (file) => slash(path.relative(workRoot, file));
  const duplicate = Number.isInteger(triage.duplicateOf) ? triage.duplicateOf : null;
  const facts = { check, record, config, testFolder: workRoot, toolRoot };

  let title;
  let outgoing;
  let command;
  if (duplicate) {
    const comment = readText(files.comment).replace(ENVIRONMENT_LINE, '').trim();
    if (!comment) throw new ResolveError(`The triage names #${duplicate} but wrote no comment in ${files.comment ? rel(files.comment) : 'issue-comment.md'}.`);
    title = triage.duplicateTitle || causeOf(files.toolIssue);
    outgoing = [{ file: files.comment, text: `${comment}\n\n${toolIssueEnvironmentLine(facts)}\n` }];
    command = { file: 'gh', args: ['issue', 'comment', String(duplicate), '--repo', repo, '--body-file', files.comment] };
  } else {
    title = firstLine(readText(files.title));
    const body = readText(files.body).replace(MARKER, '').replace(ENVIRONMENT_SECTION, '').trim();
    if (!title || !body) throw new ResolveError(`The triage did not write both ${files.title ? rel(files.title) : 'issue-title.txt'} and ${files.body ? rel(files.body) : 'issue-body.md'}.`);
    const marker = toolIssueMarker({ signature: toolIssueSignature(record?.failing ?? []), version: toolVersion(toolRoot) });
    outgoing = [
      { file: files.title, text: title },
      { file: files.body, text: `${body}\n\n${toolIssueEnvironment(facts)}\n\n${marker}\n` },
    ];
    command = { file: 'gh', args: ['issue', 'create', '--repo', repo, '--label', label, '--title', title, '--body-file', files.body] };
  }

  const problems = toolIssueTextProblems(outgoing, { testFolder: workRoot, check, repo, exec });
  if (problems.length > 0) {
    throw new ResolveError('The tool issue text carries local data or points outside auto-check, so nothing was sent.', { problems });
  }
  for (const { file, text } of outgoing) {
    if (file !== files.title) writeFileSync(file, text);
  }

  const result = { action: duplicate ? 'commented' : 'opened', number: duplicate, url: null, title, repo, label };
  if (dryRun) {
    const commands = duplicate ? [display(command)] : [`${display(labelCommand({ repo, label }))}  (only when ${repo} lacks the label)`, display(command)];
    return { ...result, dryRun: true, action: duplicate ? 'comment' : 'open', commands };
  }
  if (!duplicate) ensureLabel({ gh, repo, label });
  const out = String(gh(command.args) ?? '');
  if (duplicate) {
    const url = /https?:\/\/\S+\/issues\/\d+\S*/.exec(out)?.[0] ?? `https://github.com/${repo}/issues/${duplicate}`;
    return { ...result, dryRun: false, url, commands: [display(command)] };
  }
  const url = /https?:\/\/\S+\/issues\/(\d+)/.exec(out);
  if (!url) throw new ResolveError(`gh issue create printed no issue URL: ${firstLine(out) || 'no output'}`);
  return { ...result, dryRun: false, number: Number(url[1]), url: url[0], commands: [display(command)] };
}

/** Puts `entry` first in state.json toolIssues of the test folder in `dir`, keeping the newest MAX_RECORDS. */
export function recordToolIssue(dir, entry) {
  const state = readCheckState(dir);
  const toolIssues = [entry, ...(Array.isArray(state.toolIssues) ? state.toolIssues : [])].slice(0, MAX_RECORDS);
  writeFileSync(path.join(dir, 'state.json'), `${JSON.stringify({ ...state, toolIssues }, null, 2)}\n`);
  return toolIssues;
}

/** The test folders directly under `root`: each folder that holds a check. */
export function testFoldersUnder(root) {
  if (!root || !existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(root, entry.name))
    .filter((dir) => hasCheck(dir))
    .sort();
}

/**
 * Every tool issue this machine reported: the toolIssues records of each test
 * folder under `root`, newest issue first, each with its test folder. With
 * `number`, only that issue. With `lookup`, one GitHub call gives each its
 * state, open or closed; a failing call leaves the state unknown, unless
 * `open` asks for the open ones only, which needs the call and keeps only the
 * issues it returns. With no records, no call is made.
 */
export function listToolIssues({ root, config, open = false, lookup = open, number = null, deps = {} }) {
  const entries = [];
  for (const dir of testFoldersUnder(root)) {
    const state = readCheckState(dir);
    for (const item of Array.isArray(state.toolIssues) ? state.toolIssues : []) {
      if (!Number.isInteger(item?.number)) continue;
      if (number !== null && item.number !== number) continue;
      entries.push({ ...item, testFolder: dir, name: path.basename(dir), state: 'unknown' });
    }
  }
  entries.sort((a, b) => b.number - a.number || String(b.at ?? '').localeCompare(String(a.at ?? '')));
  if (entries.length === 0 || !(lookup || open)) return { entries, looked: false, problem: null };
  const { gh = ghRunner(), toolRoot = codeRoot } = deps;
  let openNumbers;
  try {
    const repo = toolRepository(config, { toolRoot });
    const login = signedInLogin({ gh });
    openNumbers = new Set(openToolIssues({ gh, repo, label: toolLabel(config), login }).map((issue) => issue.number));
  } catch (error) {
    if (open) throw error;
    return { entries, looked: false, problem: firstLine(error.message) };
  }
  const stated = entries.map((entry) => ({ ...entry, state: openNumbers.has(entry.number) ? 'open' : 'closed' }));
  return { entries: open ? stated.filter((entry) => entry.state === 'open') : stated, looked: true, problem: null };
}

/**
 * One line per issue and test folder, oldest issue first, for scripts:
 * `<number> <test folder path>`, with the path last so it can hold spaces.
 */
export function toolIssueLines(entries) {
  const seen = new Set();
  const lines = [];
  for (const entry of [...entries].sort((a, b) => a.number - b.number || a.testFolder.localeCompare(b.testFolder))) {
    const key = `${entry.number} ${entry.testFolder}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(key);
  }
  return lines;
}

const TRIAGE_MINUTES = 30;
const REPAIR_MINUTES = 2;
const LOG_LINES = 40;
const ERROR_LINES = 8;
const TITLE_MAX = 80;
const IMAGE = /\.png$/i;
const DASHES = /[\u2013\u2014]/;
const BODY_SECTIONS = ['What happened', 'Where it fails in auto-check', 'How to see it'];
const TRIAGE_SECTIONS = ['Evidence', 'Where the fix belongs', 'The fix'];
const lastLine = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? '';

/** The files of one triage, in its day folder. */
export function toolIssueFiles(dayDir) {
  const at = (name) => path.join(dayDir, name);
  return {
    prompt: at('tool-issue.prompt.md'),
    toolIssue: at('tool-issue.md'),
    title: at('issue-title.txt'),
    body: at('issue-body.md'),
    comment: at('issue-comment.md'),
    repair: at('repair-tool-issue.prompt.md'),
  };
}

/**
 * Makes the day folder for one triage: tool-issue/MM-DD-YYYY/ in local time,
 * or that name with -2, -3, and so on for a later triage the same day.
 */
export function reserveToolIssueDir(testFolder, date = new Date()) {
  const first = path.join(testFolder, TOOL_ISSUE_DIR, dayFolder(date));
  let dir = first;
  for (let count = 2; existsSync(dir); count += 1) dir = `${first}-${count}`;
  mkdirSync(dir, { recursive: true });
  return dir;
}

const unquote = (value) => (value === null ? null : value.replace(/^(['"])(.*)\1$/, '$2').trim());

/** The answer in tool-issue.md: its owner, the open issue it duplicates, and the cause in one line. */
export function parseToolIssue(text) {
  const source = String(text ?? '');
  const front = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  const field = (name) => (front ? unquote(new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*$`, 'm').exec(front[1])?.[1] ?? null) : null);
  const duplicate = field('duplicateOf');
  return {
    frontmatter: Boolean(front),
    owner: field('owner'),
    duplicate,
    duplicateOf: duplicate !== null && /^#?\d+$/.test(duplicate) ? Number(duplicate.replace('#', '')) : null,
    cause: /^# (.+)$/m.exec(source)?.[1]?.trim() ?? '',
  };
}

const sectionsMissing = (text, sections, file) => sections
  .filter((section) => !new RegExp(`^## ${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*$`, 'm').test(text))
  .map((section) => `${file} needs a "## ${section}" section.`);

/**
 * Problems that keep a triage from the required shape; empty when it has it.
 * With `files`, the files its answer calls for are checked too. With `open`,
 * the numbers of the open tool issues, duplicateOf must name one of them.
 */
export function toolIssueProblems(text, { files = null, open = null } = {}) {
  const problems = [];
  const answer = parseToolIssue(text);
  let shaped = false;
  if (!answer.frontmatter) {
    problems.push('tool-issue.md must open with frontmatter that holds an owner line and a duplicateOf line.');
  } else {
    if (!OWNERS.includes(answer.owner)) problems.push(`owner must be one of ${OWNERS.join(', ')}, not "${answer.owner ?? ''}".`);
    if (answer.duplicate === null || (answer.duplicate !== 'none' && answer.duplicateOf === null)) {
      problems.push(`duplicateOf must be none or the number of an open tool issue, not "${answer.duplicate ?? ''}".`);
    } else if (answer.duplicateOf !== null && answer.owner !== 'auto-check') {
      problems.push('Only owner auto-check names an open tool issue; write duplicateOf: none.');
    } else if (answer.duplicateOf !== null && open && !open.includes(answer.duplicateOf)) {
      problems.push(`duplicateOf names #${answer.duplicateOf}, which is not an open tool issue. ${open.length > 0 ? `Name one of ${open.map((number) => `#${number}`).join(', ')}, or write none.` : 'There is none open, so write none.'}`);
    } else {
      shaped = OWNERS.includes(answer.owner);
    }
  }
  if (!answer.cause) problems.push('tool-issue.md needs a title line that starts with "# ".');
  problems.push(...sectionsMissing(text, TRIAGE_SECTIONS, 'tool-issue.md'));
  if (DASHES.test(text)) problems.push('tool-issue.md uses em dashes or en dashes; use commas, colons, or new sentences instead.');
  if (!files || !shaped || answer.owner !== 'auto-check') return problems;

  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  const need = (file) => {
    const content = read(file);
    if (!content.trim()) problems.push(`${path.basename(file)} is missing or empty.`);
    else if (DASHES.test(content)) problems.push(`${path.basename(file)} uses em dashes or en dashes; use commas, colons, or new sentences instead.`);
    return content;
  };
  if (answer.duplicateOf !== null) {
    need(files.comment);
    return problems;
  }
  const title = firstLine(need(files.title));
  if (title.length > TITLE_MAX) problems.push(`issue-title.txt is ${title.length} characters long; keep it to ${TITLE_MAX}.`);
  const body = need(files.body);
  if (body.trim()) {
    problems.push(...sectionsMissing(body, BODY_SECTIONS, 'issue-body.md'));
    if (/^## Environment\b/m.test(body)) problems.push('issue-body.md has an Environment section; leave it out, since auto-check adds it.');
  }
  return problems;
}

const tail = (text, count) => String(text ?? '').replace(/\s+$/, '').split(/\r?\n/).slice(-count).join('\n');
const quoted = (text) => String(text ?? '').split(/\r?\n/).map((line) => `> ${line}`.trimEnd());

/** The other test folders' newest outcomes, as Markdown list lines. */
function otherTestLines(root, workRoot) {
  return testFoldersUnder(root)
    .filter((dir) => path.resolve(dir) !== workRoot)
    .map((dir) => {
      const last = readCheckState(dir).lastRun;
      const newest = lastFinishedRun(path.join(dir, 'results'));
      const error = firstLine(newest?.result?.error);
      const outcome = last ? `newest run \`${last.outcome}\` at ${last.at}` : 'no run on record';
      return `- \`${path.basename(dir)}\` (\`${dir}\`): ${outcome}${error ? `. Its error: "${error}"` : ''}`;
    });
}

/** The open tool issues as one quoted block, every line starting with "> ". */
function openIssueBlock(issues) {
  return issues.map((issue) => [`> #${issue.number}: ${issue.title}`, '>', ...quoted(issue.body)].join('\n')).join('\n>\n');
}

function readRecord(resultFile) {
  try {
    return JSON.parse(readFileSync(resultFile, 'utf8'));
  } catch (error) {
    throw new ResolveError(`${resultFile} could not be read: ${firstLine(error.message)}`);
  }
}

/**
 * Asks the test's own assistant where the fix for a failed run belongs.
 * Reserves tool-issue/MM-DD-YYYY/ in the test folder, renders
 * prompts/tool-issue.md into it with the evidence (the run, what changed
 * since the last pass, the versions, the other test folders under the same
 * root, and the open tool issues), runs the assistant with role analyze, and
 * checks tool-issue.md with toolIssueProblems, allowing one repair round.
 * The triage and the repair share 30 minutes. With `dryRun` it writes the
 * prompt and starts no assistant. The open tool
 * issues come from `deps.openIssues`, or from GitHub through `deps.gh`.
 * Returns { owner, duplicateOf, duplicateTitle, cause, dayDir, files }.
 */
export async function triageToolIssue({ testFolder, config, record = null, resultFile: given, state = null, assistantName = null, model = null, dryRun = false, log = () => {}, deps = {} }) {
  const workRoot = path.resolve(testFolder);
  const {
    gh = ghRunner(),
    toolRoot = codeRoot,
    now = () => new Date(),
    clock = () => Date.now(),
    root = path.dirname(workRoot),
    listCommitsFn = undefined,
    assistant = (name) => assistantFor(config, { name: name ?? config.assistant, testFolder: workRoot }),
  } = deps;
  const { dir, check } = loadCheck(workRoot, config);
  if (!given) throw new ResolveError(`${path.basename(workRoot)} has no run to triage.`);
  const resultFile = path.resolve(given);
  const run = record ?? readRecord(resultFile);
  const memory = state ?? readCheckState(dir);
  const resultDir = path.dirname(resultFile);

  let openIssues = deps.openIssues ?? null;
  if (!openIssues) {
    try {
      openIssues = openToolIssues({ gh, repo: toolRepository(config, { toolRoot }), label: toolLabel(config), login: signedInLogin({ gh }) });
    } catch (error) {
      throw new ResolveError(`The open tool issues could not be read, so a duplicate could not be told apart: ${firstLine(error.message)}`);
    }
  }

  const dayDir = reserveToolIssueDir(workRoot, now());
  const files = toolIssueFiles(dayDir);
  const images = existsSync(resultDir) ? readdirSync(resultDir).filter((name) => IMAGE.test(name)).sort().map((name) => path.join(resultDir, name)) : [];
  const runLogFile = path.join(resultDir, 'run.log');
  const sourceDir = path.join(dir, check.source?.clonePath ?? 'repo');
  const attribution = attribute({ check, checkDir: dir, record: run, state: memory, ...(listCommitsFn ? { listCommitsFn } : {}) });
  const values = {
    slug: path.basename(workRoot),
    outcome: run.outcome ?? 'unknown',
    kind: check.classification?.kind ?? 'unknown',
    subtype: check.classification?.subtype ?? check.subject?.type ?? 'unknown',
    testFolder: workRoot,
    resultFile,
    resultDir,
    toolVersion: toolVersion(toolRoot) ?? 'unknown',
    kitVersion: kitVersionIn(workRoot) ?? 'unknown',
    failing: (run.failing?.length ? run.failing : ['nothing is listed']).map((name) => `- ${name}`),
    errorLines: String(run.error ?? '').split(/\r?\n/).slice(0, ERROR_LINES).join('\n').trim(),
    notes: (run.notes ?? []).map((note) => `- ${note.layer ? `${note.layer}: ` : ''}${note.text ?? note}`),
    images: images.map((file) => `- \`${file}\``),
    runLogFile,
    runLogTail: existsSync(runLogFile) ? tail(readFileSync(runLogFile, 'utf8'), LOG_LINES) : '',
    attribution: attributionMarkdown(attribution).replace(/^### /gm, '#### '),
    otherTests: otherTestLines(root, workRoot),
    openIssues: openIssueBlock(openIssues),
    toolRoot: path.resolve(toolRoot),
    sourceDir: existsSync(sourceDir) ? sourceDir : '',
    upstreamSlug: upstreamSlugOf(check) ?? 'the repository under test',
    dayDir,
    toolIssueFile: files.toolIssue,
    issueTitleFile: files.title,
    issueBodyFile: files.body,
    issueCommentFile: files.comment,
  };
  writeFileSync(files.prompt, renderPrompt('tool-issue', values));
  const result = { dayDir, files, promptFile: files.prompt, openIssues };
  if (dryRun) return { ...result, dryRun: true };

  const runner = assistant(assistantName ?? check.assistant?.command ?? null);
  if (!runner.available()) throw new ResolveError(`${runner.label} is not available on this machine. Run auto-check doctor.`);
  // The triage and its repair round share one budget, so a scheduled run
  // never holds the test's lock for more than TRIAGE_MINUTES on the triage.
  const deadline = clock() + TRIAGE_MINUTES * 60 * 1000;
  const ask = async (promptFile, output) => {
    const answer = await runner.run({
      promptFile,
      cwd: workRoot,
      role: 'analyze',
      model: model ?? check.assistant?.model ?? undefined,
      effort: check.assistant?.effort || undefined,
      addDirs: [dayDir, workRoot, path.resolve(toolRoot)],
      attachments: images,
      outputFile: path.join(dayDir, output),
      timeoutMs: Math.max(0, deadline - clock()),
    });
    if (answer.timedOut) throw new ResolveError(`${runner.label} did not finish the triage within ${TRIAGE_MINUTES} minutes.`);
    if (answer.exitCode !== 0) {
      throw new ResolveError(`${runner.label} stopped with exit code ${answer.exitCode}: ${lastLine(answer.stdout) || lastLine(answer.stderr) || 'no output'}`);
    }
  };
  const open = openIssues.map((issue) => issue.number);
  const problemsNow = () => (existsSync(files.toolIssue) ? toolIssueProblems(readFileSync(files.toolIssue, 'utf8'), { files, open }) : ['tool-issue.md was not written.']);

  log(`Asking ${runner.label} where the fix belongs`);
  await ask(files.prompt, 'tool-issue.output.md');
  let problems = problemsNow();
  let repaired = false;
  if (problems.length > 0 && deadline - clock() < REPAIR_MINUTES * 60 * 1000) {
    const error = new ResolveError(`The triage does not have the required shape, and less than ${REPAIR_MINUTES} minutes of the ${TRIAGE_MINUTES} are left for a repair.`, { problems });
    error.dayDir = dayDir;
    throw error;
  }
  if (problems.length > 0) {
    log(`The triage misses ${problems.length} part(s) of the required shape; asking for one repair`);
    writeFileSync(files.repair, renderPrompt('repair-tool-issue', { ...values, problems: problems.map((problem) => `- ${problem}`) }));
    await ask(files.repair, 'repair-tool-issue.output.md');
    repaired = true;
    problems = problemsNow();
  }
  if (problems.length > 0) {
    const error = new ResolveError('The triage still does not have the required shape.', { problems });
    error.dayDir = dayDir;
    throw error;
  }
  const answer = parseToolIssue(readFileSync(files.toolIssue, 'utf8'));
  const duplicate = answer.duplicateOf === null ? null : openIssues.find((issue) => issue.number === answer.duplicateOf) ?? null;
  return {
    ...result,
    dryRun: false,
    owner: answer.owner,
    duplicateOf: answer.duplicateOf,
    duplicateTitle: duplicate?.title ?? null,
    duplicateUrl: duplicate?.url ?? null,
    cause: answer.cause,
    repaired,
    assistant: runner.label,
  };
}

const sameFailing = (a = [], b = []) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * Whether the tool issue step triages a run: a scheduled run, not simulated,
 * that ended fail or error, is not a repeat, with toolIssues.report on.
 */
export function wantsToolIssue({ scheduled, simulated, record, decision, config }) {
  return Boolean(scheduled && !simulated && config?.toolIssues?.report && ['fail', 'error'].includes(record?.outcome) && !decision?.repeat);
}

/** The state.json toolIssues entry for what was sent. */
export function toolIssueEntry({ sent, triage, record, testFolder, at = new Date() }) {
  return {
    number: sent.number,
    url: sent.url,
    title: sent.title,
    action: sent.action,
    signature: toolIssueSignature(record?.failing ?? []),
    failing: [...(record?.failing ?? [])],
    owner: triage.owner,
    reportDir: slash(path.relative(path.resolve(testFolder), triage.dayDir)),
    at: at.toISOString(),
  };
}

/** How a triage that placed the cause outside auto-check reads in one line. */
export function ownerPhrase(owner) {
  return owner === 'unknown' ? 'the cause is unknown' : `the cause is in the ${owner}`;
}

/**
 * The tool issue step of the failure pipeline. Reads the open tool issues;
 * when the test's newest record names one still open, with the same failing
 * list, it stops at "still #<n>". Otherwise it triages the run, and for a
 * cause in auto-check it sends the issue or the comment and records it in
 * state.json. Every outcome is one line for the run summary; nothing here
 * throws, so the run's outcome and exit code never change.
 * Returns { owner, number, line, triage, sent }.
 */
export async function reportToolIssue({ testFolder, config, check, record, resultFile, state, assistantName = null, model = null, log = () => {}, now = new Date(), deps = {} }) {
  const workRoot = path.resolve(testFolder);
  const rel = (file) => slash(path.relative(workRoot, file));
  const { gh = ghRunner(), toolRoot = codeRoot } = deps;
  let openIssues;
  try {
    openIssues = deps.openIssues ?? openToolIssues({ gh, repo: toolRepository(config, { toolRoot }), label: toolLabel(config), login: signedInLogin({ gh }) });
  } catch (error) {
    return { owner: null, line: `Tool issue: not decided: the open tool issues could not be read: ${firstLine(error.message)}` };
  }
  const records = readCheckState(workRoot).toolIssues;
  const [newest] = Array.isArray(records) ? records : [];
  if (newest && openIssues.some((issue) => issue.number === newest.number) && sameFailing(newest.failing, record.failing)) {
    return { owner: 'auto-check', number: newest.number, still: true, line: `Tool issue: still #${newest.number}` };
  }

  let triage;
  try {
    triage = await triageToolIssue({ testFolder: workRoot, config, record, resultFile, state, assistantName, model, log, deps: { ...deps, gh, openIssues, now: () => now } });
  } catch (error) {
    const detail = error.problems?.length ? ` ${error.problems[0]}` : '';
    return { owner: null, line: `Tool issue: not decided: ${firstLine(error.message)}${detail}${error.dayDir ? ` (${rel(error.dayDir)})` : ''}` };
  }
  if (triage.owner !== 'auto-check') {
    return { owner: triage.owner, triage, line: `Tool issue: none, ${ownerPhrase(triage.owner)} (${rel(triage.files.toolIssue)})` };
  }
  try {
    const sent = sendToolIssue({ triage, testFolder: workRoot, config, check, record, deps: { ...deps, gh, toolRoot } });
    recordToolIssue(workRoot, toolIssueEntry({ sent, triage, record, testFolder: workRoot, at: now }));
    const line = sent.action === 'opened' ? `Tool issue: opened #${sent.number} ${sent.url}` : `Tool issue: commented on #${sent.number} ${sent.url}`;
    return { owner: 'auto-check', number: sent.number, triage, sent, line };
  } catch (error) {
    return { owner: 'auto-check', number: triage.duplicateOf, triage, line: `Tool issue: not sent: ${error.problems?.[0] ?? firstLine(error.message)}` };
  }
}
