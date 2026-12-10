// Stands in for the GitHub CLI in tests. Answers `gh pr view <url> --json ...`
// and `gh pr diff <url>` from the fixture file that FAKE_GH_FIXTURES names,
// and the calls tool issues make: `api user` (FAKE_GH_LOGIN, or a sign-in
// error with FAKE_GH_SIGNED_OUT), `issue list` (FAKE_GH_ISSUES, JSON),
// `label list`, `label create`, `issue create`, and `issue comment`. Every
// call is logged to FAKE_GH_LOG when it is set. Any other call fails, as gh
// does for a request it cannot serve.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const [command, action, url] = args;
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${args.join(' ')}\n`);
const fixtures = process.env.FAKE_GH_FIXTURES ? JSON.parse(readFileSync(process.env.FAKE_GH_FIXTURES, 'utf8')) : {};
const match = /\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url ?? '');
const entry = match ? fixtures[`${match[1]}/${match[2]}#${match[3]}`] : null;
const repo = args[args.indexOf('--repo') + 1];
const fail = (text, code = 1) => {
  process.stderr.write(`${text}\n`);
  process.exit(code);
};

if (command === 'pr' && action === 'view' && entry) {
  process.stdout.write(JSON.stringify(entry.view));
} else if (command === 'pr' && action === 'diff' && entry) {
  process.stdout.write(entry.diff ?? '');
} else if (command === 'api' && action === 'user') {
  if (process.env.FAKE_GH_SIGNED_OUT) fail('To get started with GitHub CLI, please run:  gh auth login', 4);
  process.stdout.write(`${process.env.FAKE_GH_LOGIN ?? 'demo-user'}\n`);
} else if (command === 'issue' && action === 'list') {
  process.stdout.write(process.env.FAKE_GH_ISSUES ?? '[]');
} else if (command === 'label' && action === 'list') {
  process.stdout.write('[]');
} else if (command === 'label' && action === 'create') {
  process.stdout.write('');
} else if (command === 'issue' && action === 'create') {
  process.stdout.write(`https://github.com/${repo}/issues/${process.env.FAKE_GH_NEW_ISSUE ?? '1'}\n`);
} else if (command === 'issue' && action === 'comment') {
  process.stdout.write(`https://github.com/${repo}/issues/${url}#issuecomment-1\n`);
} else {
  fail(`HTTP 404: fake gh has no answer for: gh ${args.join(' ')}`);
}
