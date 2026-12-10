import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { defaults } from '../lib/config.mjs';
import { DRY_RUN_FILE } from '../lib/notify/index.mjs';
import { createPipeline } from '../lib/pipeline.mjs';
import { formatRun, runTest } from '../lib/runner.mjs';
import { newTestConfig } from '../lib/test-config.mjs';
import { runProcess } from '../lib/util/process.mjs';
import { dayFolder } from '../lib/util/date.mjs';
import { SLUG, fakes, makeTestFolder, readState, setMode } from './helpers/run-check.mjs';
import { writeForm } from './helpers/form.mjs';

let base;

before(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'auto-check-pipeline-'));
});

after(() => {
  rmSync(base, { recursive: true, force: true });
});

function settings() {
  const config = defaults();
  config.notify.dryRun = true;
  config.notify.email.enabled = true;
  config.notify.sms.enabled = true;
  return config;
}

test('a failure writes its report, notifies, and asks for a proposal once; a pass closes the report', async () => {
  const { root, dir } = await makeTestFolder(base, 'pipeline');
  writeForm(root, { findIssue: true, resolveIssue: true });
  const config = settings();
  const proposals = [];
  const propose = async ({ open }) => {
    proposals.push(open);
    writeFileSync(path.join(root, open.proposedSolution), 'proposed');
    return { proposedSolutionFile: path.join(root, open.proposedSolution) };
  };
  const afterRun = createPipeline({ deps: { propose } });
  const run = (options = {}) => runTest({ testFolder: root, config, deps: { ...fakes().deps, afterRun }, ...options });
  const day = `found-issue/${dayFolder(new Date())}`;
  const notifyFile = (result) => path.join(result.resultDir, DRY_RUN_FILE);

  const passed = await run();
  assert.equal(passed.outcome, 'pass');
  assert.equal(existsSync(notifyFile(passed)), false);

  setMode(dir, 'fail');
  const failed = await run();
  assert.equal(failed.outcome, 'fail');
  assert.deepEqual(failed.handled.lines, [
    `Failure report: ${day}/found-issue.md`,
    `Notification: dry run, email and sms written to ${path.relative(root, notifyFile(failed))}.`,
    `Proposed solution: proposed-solution/${dayFolder(new Date())}/proposed-solution.prompt.md`,
  ]);
  const report = readFileSync(path.join(root, day, 'found-issue.md'), 'utf8');
  assert.match(report, /^## Observed and expected\n\nAssertions that failed:\n\n- page: the greeting is printed\. Detail: goodbye$/m);
  assert.match(report, /No commit touched the watched paths since the last pass/);
  assert.match(report, /are the same as at the last pass\./);
  const sent = readFileSync(notifyFile(failed), 'utf8');
  assert.match(sent, /^email\nFrom: auto-check@example\.com\nTo: jane\.doe@example\.com\nSubject: auto-check: pipeline failed\n/);
  assert.match(sent, new RegExp(`Failure report: ${day}/found-issue\\.md`));
  assert.match(sent, /\nsms\n.*\n.*\nSubject: auto-check\n\nauto-check: pipeline failed: the greeting is printed\n/);
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].foundIssue, `${day}/found-issue.md`);
  assert.equal(proposals[0].proposedSolution, `proposed-solution/${dayFolder(new Date())}/proposed-solution.prompt.md`);
  let state = readState(dir);
  assert.equal(state.openResolution.foundIssue, `${day}/found-issue.md`);
  assert.ok(state.lastNotifiedAt);
  assert.deepEqual(JSON.parse(readFileSync(failed.resultFile, 'utf8')).followUp, failed.handled.lines);

  const repeated = await run();
  assert.deepEqual(repeated.handled.lines, [`Failure report: unchanged, ${day}/found-issue.md`, 'Notification: already notified for this failure.']);
  assert.equal(existsSync(notifyFile(repeated)), false);
  assert.equal(proposals.length, 1);

  const simulated = await run({ simulateFail: 'black' });
  assert.deepEqual(simulated.handled.lines, [
    `Failure report: ${day}/found-issue-2.md`,
    `Notification: dry run, email and sms written to ${path.relative(root, notifyFile(simulated))}.`,
    'Proposed solution: not asked for a simulated failure. Run auto-check resolve with --propose to try it.',
  ]);
  assert.match(readFileSync(path.join(root, day, 'found-issue-2.md'), 'utf8'), /This failure was simulated with `--simulate-fail`/);
  assert.match(readFileSync(notifyFile(simulated), 'utf8'), /Subject: \[simulated\] auto-check: pipeline failed/);
  state = readState(dir);
  assert.equal(state.openResolution.foundIssue, `${day}/found-issue.md`);
  assert.equal(state.simulated.openResolution.foundIssue, `${day}/found-issue-2.md`);
  assert.equal(state.consecutiveFailures, 2);

  const simulatedAgain = await run({ simulateFail: 'black' });
  assert.deepEqual(simulatedAgain.handled.lines, [`Failure report: unchanged, ${day}/found-issue-2.md`, 'Notification: already notified for this failure.']);
  assert.equal(existsSync(notifyFile(simulatedAgain)), false);

  setMode(dir, 'pass');
  const recovered = await run();
  assert.equal(recovered.decision.reason, 'recover');
  assert.deepEqual(recovered.handled.lines, [
    `Notification: dry run, email and sms written to ${path.relative(root, notifyFile(recovered))}.`,
    `Failure report closed: ${day}/found-issue.md`,
  ]);
  assert.match(readFileSync(notifyFile(recovered), 'utf8'), /Subject: auto-check: pipeline passes again/);
  assert.equal(readState(dir).openResolution, null);
});

test('without notification channels, a failure with Find Issue on still writes its report', async () => {
  const { root, dir } = await makeTestFolder(base, 'quiet');
  writeForm(root, { findIssue: true });
  const afterRun = createPipeline({ deps: { propose: async () => { throw new Error('Resolve Issue is off'); } } });
  setMode(dir, 'fail');
  const result = await runTest({ testFolder: root, config: defaults(), deps: { ...fakes().deps, afterRun } });
  assert.deepEqual(result.handled.lines, [
    `Failure report: found-issue/${dayFolder(new Date())}/found-issue.md`,
    'Notification: none sent, no notification channel is enabled.',
  ]);
  assert.match(readFileSync(path.join(root, 'found-issue', dayFolder(new Date()), 'found-issue.md'), 'utf8'), /The check has not passed since it was written/);
});

test('a test\'s own account carries the notification, with its password read from the run\'s environment and written nowhere', async () => {
  const { root, dir } = await makeTestFolder(base, 'account');
  writeForm(root, { findIssue: true });
  writeFileSync(path.join(root, 'test-configuration.md'), newTestConfig()
    .replace('**Send Notifications**: false', '**Send Notifications**: true')
    .replace('**Notify when Test**: null', '**Notify when Test**: fail')
    .replace('**Email**: null', '**Email**: jane.doe@example.com')
    .replace('**Password**: null', '**Password**: %AUTO_CHECK_EMAIL_PASSWORD%'));
  const secret = 'correct-horse-battery-staple';
  const sends = [];
  const emailSender = ({ transport }) => ({ send: async (mail) => sends.push([mail.from, mail.to, transport.host, transport.auth]) });
  const afterRun = createPipeline({ deps: { notify: { emailSender }, propose: async () => { throw new Error('Resolve Issue is off'); } } });
  const config = defaults();
  config.notify.email.smtp.host = 'mail.example.com';
  setMode(dir, 'fail');
  const result = await runTest({ testFolder: root, config, env: { AUTO_CHECK_EMAIL_PASSWORD: secret }, deps: { ...fakes().deps, afterRun } });
  assert.ok(result.handled.lines.includes('Notification: sent by email.'), result.handled.lines.join('\n'));
  assert.deepEqual(sends, [['jane.doe@example.com', ['jane.doe@example.com'], 'mail.example.com', { user: 'jane.doe@example.com', pass: secret }]]);
  const written = [
    readFileSync(result.resultFile, 'utf8'),
    readFileSync(path.join(root, 'state.json'), 'utf8'),
    readFileSync(path.join(root, 'found-issue', dayFolder(new Date()), 'found-issue.md'), 'utf8'),
  ];
  for (const text of written) assert.ok(!text.includes(secret));
});

test('a password, written in the file or named by a variable, reaches no file, no output, and not run.mjs', async () => {
  const secret = 'correct-horse-battery-staple';
  for (const [label, password] of [['literal', secret], ['variable', '%AUTO_CHECK_EMAIL_PASSWORD%']]) {
    const { root, dir } = await makeTestFolder(base, `secret-${label}`);
    writeForm(root, { findIssue: true });
    writeFileSync(path.join(root, 'test-configuration.md'), newTestConfig()
      .replace('**Send Notifications**: false', '**Send Notifications**: true')
      .replace('**Notify when Test**: null', '**Notify when Test**: fail')
      .replace('**Email**: null', '**Email**: jane.doe@example.com')
      .replace(`**Password**: null`, `**Password**: ${password}`));
    const config = settings();
    let childEnv = null;
    const runCheckProcess = (options) => {
      childEnv = options.env;
      return runProcess(options);
    };
    const logs = [];
    const log = (line) => logs.push(line);
    const afterRun = createPipeline({ log, deps: { propose: async () => { throw new Error('Resolve Issue is off'); } } });
    const env = { ...process.env, AUTO_CHECK_SMTP_PASSWORD: 'placeholder-secret', ...(label === 'variable' ? { AUTO_CHECK_EMAIL_PASSWORD: secret } : {}) };
    setMode(dir, 'fail');
    const result = await runTest({ testFolder: root, config, env, log, deps: { ...fakes({ runCheckProcess }).deps, afterRun } });
    assert.equal(result.outcome, 'fail');
    assert.ok(existsSync(path.join(result.resultDir, DRY_RUN_FILE)), label);
    assert.equal(childEnv.AUTO_CHECK_EMAIL_PASSWORD, undefined, label);
    assert.equal(childEnv.AUTO_CHECK_SMTP_PASSWORD, undefined, label);
    assert.ok(Object.keys(childEnv).some((key) => key.toUpperCase() === 'PATH'), label);
    const warned = logs.some((line) => /^test-configuration\.md:15: warning: Password holds the password itself\./.test(line));
    assert.equal(warned, label === 'literal');

    const files = ['results', 'found-issue']
      .flatMap((folder) => readdirSync(path.join(root, folder), { recursive: true }).map((name) => path.join(root, folder, name)))
      .filter((file) => statSync(file).isFile() && /\.(json|md|txt|log)$/.test(file));
    files.push(path.join(root, 'state.json'));
    assert.ok(files.some((file) => file.endsWith(DRY_RUN_FILE)));
    for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes(secret), `${label}: ${file}`);
    assert.ok(!`${formatRun(result, { cwd: root })}${logs.join('\n')}`.includes(secret), label);
  }
});

test('with the chain on, a proposal is followed by the fix branch and the pull request text', async () => {
  const { root, dir } = await makeTestFolder(base, 'resolve-chain');
  writeForm(root, { findIssue: true, resolveIssue: true, commitSolution: true, localCommit: true, remotePush: true, makePr: true });
  const config = settings();
  config.notify.email.enabled = false;
  config.notify.sms.enabled = false;
  const calls = [];
  const afterRun = createPipeline({
    deps: {
      propose: async ({ open }) => ({ proposedSolutionFile: path.join(root, open.proposedSolution) }),
      resolveIssue: async ({ open, push }) => {
        calls.push(['issue', push]);
        return { branch: 'resolve-issue-demo-app', commit: 'c0ffee0123456789', pushed: push, open: { ...open, branch: 'resolve-issue-demo-app', commit: 'c0ffee0123456789' } };
      },
      resolvePr: async ({ open }) => {
        calls.push(['pr', open.branch]);
        return { prUrl: null, pullRequestFile: path.join(root, 'proposed-solution', open.day, 'resolve', 'pull-request.md'), open: { ...open, issue: null } };
      },
    },
  });
  setMode(dir, 'fail');
  const result = await runTest({ testFolder: root, config, deps: { ...fakes().deps, afterRun } });
  const day = dayFolder(new Date());
  assert.deepEqual(result.handled.lines.slice(-3), [
    `Proposed solution: proposed-solution/${day}/proposed-solution.prompt.md`,
    'Fix branch: resolve-issue-demo-app at c0ffee0, pushed to origin',
    `Pull request: written to proposed-solution/${day}/resolve/pull-request.md`,
  ]);
  assert.deepEqual(calls, [['issue', true], ['pr', 'resolve-issue-demo-app']]);
  assert.equal(readState(dir).openResolution.branch, 'resolve-issue-demo-app');
});

/** A stand-in gh for the tool issue step: answers by its first two arguments, records every call, and throws an Error answer. */
function toolGh(answers = {}) {
  const calls = [];
  const all = { 'api user': 'demo-user\n', 'issue list': '[]', 'label list': '[]', 'label create': '', 'issue create': 'https://github.com/acme/demo-tool/issues/1\n', ...answers };
  const gh = (args) => {
    calls.push(args.slice(0, 2).join(' '));
    const answer = all[args.slice(0, 2).join(' ')];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(args) : answer;
  };
  return { gh, calls };
}

/** A stand-in assistant that answers every triage with `owner`, writing the issue files auto-check needs. */
function triageAssistant(owner = 'auto-check', { duplicateOf = 'none' } = {}) {
  const calls = [];
  const factory = () => ({
    label: 'Fake Assistant',
    available: () => true,
    async run(request) {
      calls.push(request);
      const day = path.dirname(request.promptFile);
      writeFileSync(path.join(day, 'tool-issue.md'), `---\nowner: ${owner}\nduplicateOf: ${duplicateOf}\n---\n\n# The check kit loses the error of a failed layer\n\n## Evidence\n\nThe run log.\n\n## Where the fix belongs\n\nThe kit.\n\n## The fix\n\nKeep the error.\n`);
      if (owner === 'auto-check' && duplicateOf === 'none') {
        writeFileSync(path.join(day, 'issue-title.txt'), 'Check kit: a failed layer loses its error\n');
        writeFileSync(path.join(day, 'issue-body.md'), '## What happened\n\nA scheduled check stopped with an error.\n\n## Where it fails in auto-check\n\nThe check kit.\n\n## How to see it\n\nRun a check whose layer throws.\n');
      }
      if (duplicateOf !== 'none') writeFileSync(path.join(day, 'issue-comment.md'), 'Seen again.\n');
      return { exitCode: 0, stdout: 'done', stderr: '', timedOut: false };
    },
  });
  return { calls, factory };
}

const gitIdentity = ({ args }) => ({ status: 0, stdout: args.includes('user.name') ? 'Jane Doe\n' : 'jane.doe@example.com\n', stderr: '' });

let toolRoot;
function stubToolRoot() {
  if (toolRoot) return toolRoot;
  toolRoot = path.join(base, 'tool');
  mkdirSync(toolRoot, { recursive: true });
  writeFileSync(path.join(toolRoot, 'package.json'), JSON.stringify({ version: '9.8.7', bugs: { url: 'https://github.com/acme/demo-tool/issues' } }));
  return toolRoot;
}

function toolIssueSettings(report = true) {
  const config = defaults();
  config.toolIssues.report = report;
  return config;
}

test('a scheduled error with toolIssues.report on opens a tool issue, records it, and prints the line', async () => {
  const { root, dir } = await makeTestFolder(base, 'tool-issue-opened');
  const { gh, calls } = toolGh();
  const assistant = triageAssistant();
  const afterRun = createPipeline({ deps: { toolIssues: { gh, assistant: assistant.factory, exec: gitIdentity, toolRoot: stubToolRoot() } } });
  setMode(dir, 'throw');
  const result = await runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fakes().deps, afterRun } });
  assert.equal(result.outcome, 'error');
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.handled.lines, ['Notification: none sent, no notification channel is enabled.', 'Tool issue: opened #1 https://github.com/acme/demo-tool/issues/1']);
  assert.deepEqual(calls, ['api user', 'issue list', 'label list', 'label create', 'issue create']);
  assert.equal(assistant.calls.length, 1);
  const [entry] = readState(dir).toolIssues;
  assert.deepEqual({ ...entry, at: null }, {
    number: 1,
    url: 'https://github.com/acme/demo-tool/issues/1',
    title: 'Check kit: a failed layer loses its error',
    action: 'opened',
    signature: entry.signature,
    failing: result.record.failing,
    owner: 'auto-check',
    reportDir: `tool-issue/${dayFolder(new Date())}`,
    at: null,
  });
  assert.deepEqual(JSON.parse(readFileSync(result.resultFile, 'utf8')).followUp, result.handled.lines);
  const summary = formatRun(result, { cwd: root });
  assert.match(summary, /^ {2}Notification: none sent, no notification channel is enabled\.\n {2}Tool issue: opened #1 https:\/\/github\.com\/acme\/demo-tool\/issues\/1\n$/m);
});

test('a run by hand, a simulated run, or toolIssues.report off has no tool issue step at all', async () => {
  const { root, dir } = await makeTestFolder(base, 'tool-issue-none');
  const steps = [];
  const afterRun = createPipeline({ deps: { toolIssue: async (options) => { steps.push(options); return { owner: null, line: 'Tool issue: called' }; } } });
  setMode(dir, 'throw');
  const byHand = await runTest({ testFolder: root, config: toolIssueSettings(), deps: { ...fakes().deps, afterRun } });
  assert.equal(byHand.outcome, 'error');
  const off = await runTest({ testFolder: root, config: toolIssueSettings(false), scheduled: true, deps: { ...fakes({ fingerprint: () => ({ node: 'other' }) }).deps, afterRun } });
  assert.equal(off.decision.repeat, false);
  setMode(dir, 'pass');
  const simulated = await runTest({ testFolder: root, config: toolIssueSettings(), simulateFail: 'black', deps: { ...fakes().deps, afterRun } });
  assert.equal(simulated.outcome, 'fail');
  assert.equal(steps.length, 0);
  for (const run of [byHand, off, simulated]) assert.ok(!run.handled.lines.some((line) => line.startsWith('Tool issue:')));
});

test('a repeat is skipped, and an open record with the same failing list is "still #<n>"', async () => {
  const { root, dir } = await makeTestFolder(base, 'tool-issue-still');
  const { gh, calls } = toolGh({
    'issue list': JSON.stringify([{ number: 1, title: 'Check kit: a failed layer loses its error', body: '', url: '' }]),
    'issue comment': 'https://github.com/acme/demo-tool/issues/1#issuecomment-1001\n',
  });
  const assistant = triageAssistant('auto-check', { duplicateOf: '1' });
  const afterRun = createPipeline({ deps: { toolIssues: { gh, assistant: assistant.factory, exec: gitIdentity, toolRoot: stubToolRoot() } } });
  const run = (sha) => {
    const fake = fakes();
    fake.setSha(sha);
    return runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fake.deps, afterRun } });
  };
  setMode(dir, 'throw');
  const first = await run('1'.repeat(40));
  assert.equal(first.handled.lines.at(-1), 'Tool issue: commented on #1 https://github.com/acme/demo-tool/issues/1#issuecomment-1001');
  const repeat = await run('1'.repeat(40));
  assert.equal(repeat.decision.repeat, true);
  assert.ok(!repeat.handled.lines.some((line) => line.startsWith('Tool issue:')));
  const newUpstream = await run('2'.repeat(40));
  assert.equal(newUpstream.decision.repeat, false);
  assert.equal(newUpstream.handled.lines.at(-1), 'Tool issue: still #1');
  assert.equal(assistant.calls.length, 1, 'still asks no assistant');
  assert.equal(calls.filter((call) => call === 'issue comment').length, 1);
  assert.equal(readState(dir).toolIssues.length, 1);
});

test('a scheduled fail placed in auto-check skips Resolve Issue, and one placed in the subject keeps it', async () => {
  const day = dayFolder(new Date());
  for (const [owner, expected] of [
    ['auto-check', 'Proposed solution: not asked, the cause is in auto-check (#7)'],
    ['subject', `Proposed solution: proposed-solution/${day}/proposed-solution.prompt.md`],
  ]) {
    const { root, dir } = await makeTestFolder(base, `tool-issue-fail-${owner}`);
    writeForm(root, { findIssue: true, resolveIssue: true });
    const proposals = [];
    const afterRun = createPipeline({
      deps: {
        toolIssue: async () => (owner === 'auto-check'
          ? { owner, number: 7, line: 'Tool issue: opened #7 https://github.com/acme/demo-tool/issues/7' }
          : { owner, line: `Tool issue: none, the cause is in the subject (tool-issue/${day}/tool-issue.md)` }),
        propose: async ({ open }) => {
          proposals.push(open);
          return { proposedSolutionFile: path.join(root, open.proposedSolution) };
        },
      },
    });
    setMode(dir, 'fail');
    const result = await runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fakes().deps, afterRun } });
    assert.equal(result.handled.lines.at(-1), expected);
    assert.equal(proposals.length, owner === 'auto-check' ? 0 : 1);
  }
});

test('a failing gh gives "not sent", keeps the triage files, and leaves the run\'s exit code alone', async () => {
  const { root, dir } = await makeTestFolder(base, 'tool-issue-not-sent');
  const { gh } = toolGh({ 'issue create': new Error('gh issue create failed: HTTP 401: Bad credentials') });
  const afterRun = createPipeline({ deps: { toolIssues: { gh, assistant: triageAssistant().factory, exec: gitIdentity, toolRoot: stubToolRoot() } } });
  setMode(dir, 'throw');
  const result = await runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fakes().deps, afterRun } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.handled.lines.at(-1), 'Tool issue: not sent: gh issue create failed: HTTP 401: Bad credentials');
  const triageDir = path.join(root, 'tool-issue', dayFolder(new Date()));
  for (const name of ['tool-issue.prompt.md', 'tool-issue.md', 'issue-title.txt', 'issue-body.md']) assert.ok(existsSync(path.join(triageDir, name)), name);
  assert.equal(readState(dir).toolIssues, undefined);

  const signedOut = createPipeline({ deps: { toolIssues: { gh: toolGh({ 'api user': new Error('gh api user failed: not logged in') }).gh, toolRoot: stubToolRoot() } } });
  const unread = await runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fakes({ fingerprint: () => ({ node: 'other' }) }).deps, afterRun: signedOut } });
  assert.equal(unread.exitCode, 2);
  assert.equal(unread.handled.lines.at(-1), 'Tool issue: not decided: the open tool issues could not be read: gh api user failed: not logged in');

  const thrown = createPipeline({ deps: { toolIssue: async () => { throw new Error('unexpected'); } } });
  const broken = await runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fakes({ fingerprint: () => ({ node: 'third' }) }).deps, afterRun: thrown } });
  assert.equal(broken.exitCode, 2);
  assert.equal(broken.handled.lines.at(-1), 'Tool issue: not decided: unexpected');
});

test('a triage that places the cause elsewhere sends nothing and names its file', async () => {
  const { root, dir } = await makeTestFolder(base, 'tool-issue-machine');
  const { gh, calls } = toolGh();
  const afterRun = createPipeline({ deps: { toolIssues: { gh, assistant: triageAssistant('machine').factory, exec: gitIdentity, toolRoot: stubToolRoot() } } });
  setMode(dir, 'throw');
  const result = await runTest({ testFolder: root, config: toolIssueSettings(), scheduled: true, deps: { ...fakes().deps, afterRun } });
  assert.equal(result.handled.lines.at(-1), `Tool issue: none, the cause is in the machine (tool-issue/${dayFolder(new Date())}/tool-issue.md)`);
  assert.deepEqual(calls, ['api user', 'issue list']);
  assert.equal(readState(dir).toolIssues, undefined);
});
