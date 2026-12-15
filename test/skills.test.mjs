import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { codeRoot } from '../lib/paths.mjs';
import { TOOL_SKILLS_DIR, TOOL_SKILL_PREFIX, toolSkills } from '../lib/test-folder.mjs';

const EXPECTED = ['auto-check-context', 'auto-check-propose-solution', 'auto-check-resolve-issue', 'auto-check-write-check'];

test('the tool ships its skills in skills/, and nowhere else', () => {
  assert.equal(TOOL_SKILLS_DIR, path.join(codeRoot, 'skills'));
  assert.deepEqual(toolSkills(), EXPECTED);
  for (const folder of ['.claude/skills', '.github/skills']) {
    const dir = path.join(codeRoot, ...folder.split('/'));
    if (!existsSync(dir)) continue;
    const copies = readdirSync(dir).filter((name) => name.startsWith(TOOL_SKILL_PREFIX));
    assert.deepEqual(copies, [], `${folder} holds a copy of auto-check's skills`);
  }
});

test('every skill has front matter whose name matches its folder', () => {
  for (const name of toolSkills()) {
    const file = path.join(TOOL_SKILLS_DIR, name, 'SKILL.md');
    assert.ok(existsSync(file), file);
    const text = readFileSync(file, 'utf8');
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(front, `${name}: SKILL.md needs front matter`);
    assert.match(front[1], new RegExp(`^name: ${name}$`, 'm'));
    assert.match(front[1], /^description: \S/m);
    assert.ok(text.length > 400, `${name}: SKILL.md is too short to be useful`);
  }
});

test('the write-check skill has a host app check choose its model through the kit', () => {
  const text = readFileSync(path.join(TOOL_SKILLS_DIR, 'auto-check-write-check', 'SKILL.md'), 'utf8');
  assert.match(text, /^- `lib\/model-choice\.mjs`: /m);
  assert.ok(text.includes('In a host app, choose the model with `ctx.chooseModel` over the items `scanMenuItems` reads; never match a model by an exact label.'));
});

test('the write-check skill and the ladder have a host app check attach through the kit', () => {
  const skill = readFileSync(path.join(TOOL_SKILLS_DIR, 'auto-check-write-check', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('In a host app, attach to its interface with the kit\'s `attachHostApp`, and take the page from `page()` or `step(fn)` in every step.'));
  const ladder = readFileSync(path.join(codeRoot, 'prompts', 'capability-ladder.md'), 'utf8');
  assert.match(ladder, /^3\. Attach to the app's interface through the check kit's `attachHostApp`, never through a `chromium\.connectOverCDP` of your own that keeps the first page it finds\./m);
  assert.doesNotMatch(ladder, /attach again until the controls you need exist/);
});

test('the write-check skill and the ladder have a host app check launch again a start with no debugging port', () => {
  const skill = readFileSync(path.join(TOOL_SKILLS_DIR, 'auto-check-write-check', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('In a host app, wait with the kit\'s `waitForProfileRelease` before every launch, and give `attachHostApp` your own `launch` function and a `log` that prints.'));
  const ladder = readFileSync(path.join(codeRoot, 'prompts', 'capability-ladder.md'), 'utf8');
  assert.match(ladder, /^1\. Close any running instance of the host app first, .* wait with the check kit's `waitForProfileRelease\(profileDir\)` until the browser behind the app's interface has let go of its profile folder\./m);
  assert.match(ladder, /^2\. Launch the app with .* Never wait such a start out: it is launched again, through the `launch` function of step 3\.$/m);
  assert.match(ladder, /^3\. Attach to the app's interface .* Give it `launch` too: a function of your own that closes the app as step 1 says and starts it again as step 2 says\./m);
  assert.match(ladder, /^3\. Attach to the app's interface .* give it a `log` that prints each line with the time/m);
});

test('the write-check skill and the ladder have a host app check find the embedded view by its page target through the kit', () => {
  const skill = readFileSync(path.join(TOOL_SKILLS_DIR, 'auto-check-write-check', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('In a host app, find the embedded view a prompt opens with the kit\'s `embeddedViews` and `waitForEmbeddedView`, by its page target, never by a new profile folder.'));
  const ladder = readFileSync(path.join(codeRoot, 'prompts', 'capability-ladder.md'), 'utf8');
  assert.match(ladder, /^7\. Find the embedded view by its page target, never by a new profile folder\. .* `embeddedViews\(profilesRoot\)`.* `waitForEmbeddedView\(\{ chromium, profilesRoot, before, isSubject, since, connections, name, log \}\)`.* pass `allowExisting` instead of `since`\./m);
  assert.doesNotMatch(ladder, /Find the profile folder that changed after the prompt was sent/);
});

test('the write-check skill, the contract, and the ladder have a host app check pin the embedded view before it captures', () => {
  const skill = readFileSync(path.join(TOOL_SKILLS_DIR, 'auto-check-write-check', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('In a host app, pin the embedded view with the kit\'s `pinView` before each capture, and unpin it in a `finally` block.'));
  const contract = readFileSync(path.join(codeRoot, 'prompts', 'harness-contract.md'), 'utf8');
  assert.match(contract, /^- Keep captures stable between runs: .* A view inside a host app takes the size of its panel, which changes between runs, so pin it with the kit's `pinView\(page, \{ width, height \}\)` before each capture\.$/m);
  const ladder = readFileSync(path.join(codeRoot, 'prompts', 'capability-ladder.md'), 'utf8');
  assert.match(ladder, /^8\. The side panel's size belongs to the user's layout and changes between runs: .* read the view's real size and assert that the drawing surface fills it\. Then pin the view with the check kit's `pinView\(page, \{ width, height \}\)`.* clear the pin in a `finally` block by calling the function `pinView` returned\.$/m);
  assert.match(ladder, /^10\. Every later run opens the stored conversation/m);
});
