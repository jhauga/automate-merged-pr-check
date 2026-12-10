import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeProblems, githubReferenceProblems, outboundProblems } from '../lib/outbound.mjs';

const ALLOW = { allowRepo: 'acme/demo-tool', upstreamSlug: 'acme/demo-app' };
const kinds = (text, options = ALLOW) => githubReferenceProblems(text, options).map((problem) => `${problem.kind}: ${problem.text}`);

test('a reference to another repository is refused, by owner/repo#<n> or by URL', () => {
  assert.deepEqual(kinds('The same happens in owner/repo#5.'), ['reference to another repository: owner/repo#5']);
  assert.deepEqual(kinds('Seen after https://github.com/acme/demo-app/pull/123 merged.'), [
    'GitHub link outside auto-check: github.com/acme/demo-app/pull/123',
    'the repository under test: acme/demo-app',
  ]);
  assert.deepEqual(kinds('A gist: https://gist.github.com/demo-user/abc123'), ['GitHub link outside auto-check: gist.github.com/demo-user/abc123']);
});

test('an @ mention outside code is refused, and one inside code passes', () => {
  assert.deepEqual(kinds('Thanks to @jane-doe for the steps.'), ['mention: @jane-doe']);
  assert.deepEqual(kinds('Install `@types/node` first, and write to jane.doe@example.com.'), []);
  assert.deepEqual(kinds('```js\nimport x from "@acme/kit";\n```\nAfter the block, @bob.'), ['mention: @bob']);
});

test('the repository under test is refused anywhere, in any case', () => {
  assert.deepEqual(kinds('The check watches ACME/demo-app.'), ['the repository under test: acme/demo-app']);
  assert.deepEqual(kinds('acme/demo-application is another repository.'), []);
});

test('a bare #12 and the tool\'s own URLs pass', () => {
  const text = [
    'Same cause as #12.',
    'See https://github.com/acme/demo-tool/issues/12 and acme/demo-tool#3.',
    'Code: https://github.com/ACME/demo-tool/blob/main/lib/runner.mjs',
    'Clone: https://github.com/acme/demo-tool.git',
  ].join('\n');
  assert.deepEqual(githubReferenceProblems(text, ALLOW), []);
});

test('without a repository to allow, every GitHub link is refused', () => {
  assert.deepEqual(kinds('https://github.com/acme/demo-tool/issues/12', {}), ['GitHub link outside auto-check: github.com/acme/demo-tool/issues/12']);
});

test('reference problems report through describeProblems, each with its line', () => {
  const text = 'Title line\n\nAs in owner/repo#5, said @jane-doe.';
  const problems = [...outboundProblems(text, { names: [] }), ...githubReferenceProblems(text, ALLOW)];
  assert.deepEqual(describeProblems('issue-body.md', problems), [
    'issue-body.md:3: reference to another repository "owner/repo#5"',
    'issue-body.md:3: mention "@jane-doe"',
  ]);
});
