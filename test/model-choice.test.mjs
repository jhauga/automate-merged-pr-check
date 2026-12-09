import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MODEL_KEYS,
  ModelChoiceError,
  PRICE_LEVELS,
  chooseModel,
  describeChoice,
  describeOffered,
  findModel,
  modelSettingProblems,
  parseModelOption,
  scanMenuItems,
} from '../lib/model-choice.mjs';

/** The menu of the plan's examples: prices beside each model, and Auto. */
const PRICED = ['Auto', 'GPT-5 mini 0x', 'Claude Haiku 4.6 0.33x', 'Claude Sonnet 4.5 1x', 'Claude Opus 4.1 10x', 'Claude Opus 4.5 3x'];

/** A picker in the shape a desktop app shows: radios in two groups, no prices, a switch, and a submenu. */
function nested() {
  const radio = (label, text, path, extra = {}) => ({ role: 'menuitemradio', label, text: text ?? label, path, ...extra });
  return [
    { role: 'menuitemcheckbox', label: 'Copilot Fusion', text: 'Copilot Fusion', path: [] },
    { role: 'menuitem', label: 'Model, Claude Haiku 4.5', text: 'Model\nClaude Haiku 4.5', submenu: true, path: [] },
    radio('Claude Opus 5.5', null, ['Model']),
    radio('Claude Sonnet 5.5', null, ['Model']),
    radio('GPT-6.2 Sol', null, ['Model']),
    radio('MAI Code 2, 50% off', 'MAI Code 2 \n50% off', ['Model']),
    { role: 'menuitem', label: null, text: 'More models', submenu: true, path: ['Model'] },
    radio('Claude Haiku 5.5', null, ['Model', 'More models']),
    radio('GPT-5.3-Codex', null, ['Model', 'More models']),
    radio('Claude Haiku 4.5, Retiring', 'Claude Haiku 4.5', ['Model', 'More models'], { checked: true }),
    radio('Gemini 3.8 Flash, Retiring', 'Gemini 3.8 Flash', ['Model', 'More models']),
  ];
}

const pick = (offered, models) => chooseModel(offered, models);
const picked = (offered, models) => pick(offered, models).option.name;

test('the module exports the keys in the order the chooser reads them, and the price levels', () => {
  assert.deepEqual(MODEL_KEYS, ['testDriver', 'useFallbackModel', 'fallbackModel', 'fallbackMethod', 'byPrice']);
  assert.deepEqual(PRICE_LEVELS, ['low', 'mid', 'high']);
});

test('a label gives the name, the price, the badges, the family, the version, and the level', () => {
  const haiku = parseModelOption('Claude Haiku 4.5');
  assert.equal(haiku.name, 'Claude Haiku 4.5');
  assert.equal(haiku.price, null);
  assert.deepEqual(haiku.badges, []);
  assert.equal(haiku.family, 'claude haiku');
  assert.deepEqual(haiku.version, [4, 5]);
  assert.equal(haiku.level, 'low');
  assert.equal(haiku.auto, false);

  const mini = parseModelOption('GPT-5 mini 0x');
  assert.equal(mini.name, 'GPT-5 mini');
  assert.equal(mini.price, 0);
  assert.equal(mini.family, 'gpt mini');
  assert.deepEqual(mini.version, [5]);

  const sonnet = parseModelOption('Claude Sonnet 4.5, 1x');
  assert.equal(sonnet.name, 'Claude Sonnet 4.5');
  assert.equal(sonnet.price, 1);
  assert.equal(sonnet.level, 'mid');

  const opus = parseModelOption('Claude Opus 4.5 (3x) Preview');
  assert.equal(opus.name, 'Claude Opus 4.5');
  assert.equal(opus.price, 3);
  assert.deepEqual(opus.badges, ['Preview']);
  assert.equal(opus.level, 'high');

  const auto = parseModelOption('Auto');
  assert.equal(auto.name, 'Auto');
  assert.equal(auto.auto, true);

  assert.equal(parseModelOption('GPT-4.1 Free').price, 0);
  assert.equal(parseModelOption('GPT-4.1 Free').name, 'GPT-4.1');
  assert.equal(parseModelOption('GPT-4.1 (Included)').price, 0);
  assert.equal(parseModelOption('GPT-4.1 (Included)').name, 'GPT-4.1');
  assert.equal(parseModelOption('Claude Haiku 4.6 0.33x').price, 0.33);
  assert.equal(parseModelOption('Claude Haiku 4.6 0.33×').price, 0.33);
});

test('a badge after a comma and a discount are taken out of the name, as a desktop picker writes them', () => {
  const retiring = parseModelOption({ role: 'menuitemradio', label: 'Claude Haiku 4.5, Retiring', text: 'Claude Haiku 4.5', checked: true, path: ['Model', 'More models'] });
  assert.equal(retiring.name, 'Claude Haiku 4.5');
  assert.equal(retiring.label, 'Claude Haiku 4.5, Retiring');
  assert.deepEqual(retiring.badges, ['Retiring']);
  assert.equal(retiring.checked, true);
  assert.deepEqual(retiring.path, ['Model', 'More models']);
  assert.equal(retiring.role, 'menuitemradio');

  const discounted = parseModelOption({ label: 'MAI Code 2, 50% off', text: 'MAI Code 2 \n50% off' });
  assert.equal(discounted.name, 'MAI Code 2');
  assert.equal(discounted.price, null);
  assert.deepEqual(discounted.badges, ['50% off']);

  const fromText = parseModelOption({ label: null, text: 'MAI Code 2 Flash \n50% off' });
  assert.equal(fromText.label, 'MAI Code 2 Flash');
  assert.equal(fromText.name, 'MAI Code 2 Flash');
  assert.deepEqual(fromText.badges, ['50% off']);
  assert.equal(fromText.level, 'low');

  const unknown = parseModelOption('Claude Fable 5, Deprecated');
  assert.equal(unknown.name, 'Claude Fable 5');
  assert.deepEqual(unknown.badges, ['Deprecated']);

  const priceInText = parseModelOption({ label: 'Claude Sonnet 4.5', text: 'Claude Sonnet 4.5\n1x' });
  assert.equal(priceInText.price, 1);

  assert.deepEqual(parseModelOption('GPT-5.3-Codex').version, [5, 3]);
  assert.equal(parseModelOption('GPT-5.3-Codex').family, 'gpt codex');
  assert.equal(parseModelOption('Kimi K3').version, null);
  assert.equal(parseModelOption('Claude Opus 4.5 Fast').level, 'high');
  assert.equal(parseModelOption('Gemini 4 Carbon ()').name, 'Gemini 4 Carbon');
});

test('a parsed option, or the record a run kept of it, parses to the same option again', () => {
  const first = parseModelOption({ label: 'Claude Sonnet 4.5', text: 'Claude Sonnet 4.5\n1x', path: ['Model'] });
  const again = parseModelOption(first);
  assert.deepEqual(again, first);
  const kept = { name: 'Claude Sonnet 4.5', label: 'Claude Sonnet 4.5', price: 1, checked: false, disabled: false, path: ['Model'] };
  assert.equal(parseModelOption(kept).price, 1);
  assert.equal(parseModelOption(kept).name, 'Claude Sonnet 4.5');
});

test('findModel tries the label, the name, the folded name, then the only option holding every word', () => {
  const options = [{ label: 'Claude Haiku 4.6 0.33x' }, { label: 'claude-sonnet-4.5' }, { label: 'GPT-5 mini' }];
  assert.equal(findModel(options, 'Claude Haiku 4.6 0.33x').label, 'Claude Haiku 4.6 0.33x');
  assert.equal(findModel(options, 'Claude Haiku 4.6').label, 'Claude Haiku 4.6 0.33x');
  assert.equal(findModel(options, 'Claude Sonnet 4.5').label, 'claude-sonnet-4.5');
  assert.equal(findModel(options, 'gpt 5-mini').label, 'GPT-5 mini');
  assert.equal(findModel(options, 'Haiku 4.6').label, 'Claude Haiku 4.6 0.33x');
  assert.equal(findModel(options, 'Claude Opus 4.5'), null);
  assert.equal(findModel(options, ''), null);
  assert.equal(findModel(options, null), null);
});

test('findModel finds a model inside a group, skips switches, groups, and disabled options, and refuses an ambiguous word set', () => {
  const found = findModel(nested(), 'Claude Haiku 4.5');
  assert.equal(found.label, 'Claude Haiku 4.5, Retiring');
  assert.deepEqual(found.path, ['Model', 'More models']);
  assert.equal(findModel(nested(), 'Copilot Fusion'), null);
  assert.equal(findModel(nested(), 'More models'), null);
  assert.equal(findModel(nested(), 'Haiku'), null);
  assert.equal(findModel([{ label: 'Claude Haiku 4.5', disabled: true }], 'Claude Haiku 4.5'), null);
  const twice = [{ role: 'option', label: 'Claude Haiku 4.5', path: ['Recent'] }, { role: 'option', label: 'Claude Haiku 4.5', path: ['All'] }];
  assert.deepEqual(findModel(twice, 'Claude Haiku 4.5').path, ['Recent']);
});

test('chooseModel picks every row of the plan\'s table', () => {
  assert.equal(picked(PRICED, { testDriver: 'Claude Haiku 4.6' }), 'Claude Haiku 4.6');
  assert.equal(picked(PRICED, { testDriver: 'Haiku 4.6' }), 'Claude Haiku 4.6');
  const version = pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod: 'version' });
  assert.equal(version.option.name, 'Claude Haiku 4.6');
  assert.equal(version.rule, 'fallbackMethod');
  assert.equal(version.by, 'models.fallbackMethod "version"');
  const family = pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod: 'model: opus-low' });
  assert.equal(family.option.name, 'Claude Opus 4.1');
  assert.equal(family.rule, 'fallbackMethod');
  const off = pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: false, fallbackMethod: 'version', byPrice: 'low' });
  assert.equal(off.option.name, 'GPT-5 mini');
  assert.equal(off.rule, 'byPrice');
  assert.equal(picked(PRICED, { byPrice: 'mid' }), 'Claude Sonnet 4.5');
  assert.throws(() => pick(PRICED, { testDriver: 'Claude Haiku 4.5' }), ModelChoiceError);
});

test('testDriver wins over every other key when the app offers it', () => {
  const choice = pick(PRICED, { testDriver: 'Claude Sonnet 4.5', useFallbackModel: true, fallbackModel: 'Claude Opus 4.5', fallbackMethod: 'version', byPrice: 'low' });
  assert.equal(choice.option.name, 'Claude Sonnet 4.5');
  assert.equal(choice.rule, 'testDriver');
  assert.equal(choice.match, 'found');
  assert.equal(describeChoice(choice), null);
  assert.equal(picked(PRICED, { testDriver: 'Auto', byPrice: 'low' }), 'Auto');
});

test('the fallbacks run only with useFallbackModel true, fallbackModel first', () => {
  const both = pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackModel: 'Claude Opus 4.5', fallbackMethod: 'version' });
  assert.equal(both.option.name, 'Claude Opus 4.5');
  assert.equal(both.rule, 'fallbackModel');
  assert.equal(both.by, 'models.fallbackModel');
  const missing = pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackModel: 'Claude Opus 9', fallbackMethod: 'version' });
  assert.equal(missing.option.name, 'Claude Haiku 4.6');
  assert.throws(() => pick(PRICED, { testDriver: 'Claude Haiku 4.5', fallbackModel: 'Claude Opus 4.5', fallbackMethod: 'version' }), /models\.useFallbackModel is off/);
});

test('version takes the nearest newer version first, then the nearest older one', () => {
  const haikus = ['Claude Haiku 4.4', 'Claude Haiku 5.5', 'Claude Haiku 4.7', 'Claude Haiku 4.6', 'Claude Sonnet 4.6'];
  const settings = (testDriver) => ({ testDriver, useFallbackModel: true, fallbackMethod: 'version' });
  assert.equal(picked(haikus, settings('Claude Haiku 4.5')), 'Claude Haiku 4.6');
  assert.equal(picked(haikus, settings('Claude Haiku 6')), 'Claude Haiku 5.5');
  assert.equal(picked(['Claude Haiku 4.4', 'Claude Haiku 4.1'], settings('Claude Haiku 4.5')), 'Claude Haiku 4.4');
  assert.throws(() => pick(['Claude Sonnet 4.6'], settings('Claude Haiku 4.5')), /models\.fallbackMethod "version" found no other Claude Haiku version/);
});

test('model: <family>-low and -high take the family\'s lowest or highest version, read without regard to case or spaces', () => {
  const offered = ['Claude Opus 4.5', 'Claude Opus 4.1', 'Claude Opus 5', 'Claude Sonnet 4.5'];
  const method = (fallbackMethod) => ({ testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod });
  assert.equal(picked(offered, method('model: opus-low')), 'Claude Opus 4.1');
  assert.equal(picked(offered, method('model: Opus - High')), 'Claude Opus 5');
  assert.equal(picked(offered, method('MODEL:sonnet-low')), 'Claude Sonnet 4.5');
  assert.throws(() => pick(offered, method('model: gemini-low')), /found no model of that family/);
});

test('byPrice ranks by the price shown, else by the family words, and never ranks Auto or a disabled option', () => {
  assert.equal(picked(PRICED, { byPrice: 'low' }), 'GPT-5 mini');
  assert.equal(picked(PRICED, { byPrice: 'high' }), 'Claude Opus 4.1');
  assert.equal(picked(['Auto 0x', 'GPT-5 mini 1x'], { byPrice: 'low' }), 'GPT-5 mini');
  const disabled = [{ label: 'GPT-5 mini 0x', disabled: true }, { label: 'Claude Sonnet 4.5 1x' }];
  assert.equal(picked(disabled, { byPrice: 'low' }), 'Claude Sonnet 4.5');
  assert.equal(picked(nested(), { byPrice: 'low' }), 'Claude Haiku 5.5');
  assert.equal(picked(nested(), { byPrice: 'mid' }), 'Claude Sonnet 5.5');
  assert.equal(picked(nested(), { byPrice: 'high' }), 'Claude Opus 5.5');
  assert.equal(picked(['A 1x', 'B 2x', 'C 3x', 'D 4x'], { byPrice: 'mid' }), 'B');
  assert.throws(() => pick(['Auto'], { byPrice: 'low' }), /models\.byPrice "low" found no model to rank/);
});

test('ties keep the app\'s order', () => {
  assert.equal(picked(['Model Two 1x', 'Model One 1x', 'Model Three 2x'], { byPrice: 'low' }), 'Model Two');
  assert.equal(picked(['Claude Haiku 4.6 Fast', 'Claude Haiku 4.6'], { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod: 'version' }), 'Claude Haiku 4.6 Fast');
});

test('when nothing fits, the error lists every offered model with its price and says what each step tried', () => {
  let error;
  try {
    pick(PRICED, { testDriver: 'Claude Haiku 4.5' });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof ModelChoiceError);
  assert.equal(
    error.message,
    'The app does not offer the model this check drives it with: Claude Haiku 4.5 (models.testDriver). models.useFallbackModel is off and '
      + 'models.byPrice is not set. The app offers: Auto; GPT-5 mini (0x); Claude Haiku 4.6 (0.33x); Claude Sonnet 4.5 (1x); Claude Opus 4.1 (10x); '
      + 'Claude Opus 4.5 (3x). Set models.testDriver to one of these, or set models.byPrice to low, mid, or high.',
  );
  assert.equal(error.offered.length, 6);
  assert.throws(
    () => pick(['Claude Sonnet 4.6'], { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackModel: 'Claude Opus 4.5', fallbackMethod: 'version' }),
    /models\.fallbackModel Claude Opus 4\.5 is not offered either, models\.fallbackMethod "version" found no other Claude Haiku version, and models\.byPrice is not set\./,
  );
  assert.throws(() => pick(nested(), { testDriver: 'Haiku' }), /matches more than one option the app offers: Claude Haiku 5\.5; Claude Haiku 4\.5\./);
  assert.throws(() => pick(PRICED, {}), /^ModelChoiceError: models\.testDriver is not set\. /m);
  assert.throws(() => pick([], { testDriver: 'Claude Haiku 4.5' }), /The app offers no model the check could read\./);
  assert.match(describeOffered(nested()), /^Claude Opus 5\.5; Claude Sonnet 5\.5; GPT-6\.2 Sol; MAI Code 2 \(50% off\); Claude Haiku 5\.5; GPT-5\.3-Codex; Claude Haiku 4\.5 \(Retiring\)/);
  assert.match(describeOffered([{ label: 'GPT-5 mini 0x', disabled: true }]), /GPT-5 mini \(0x, disabled\)/);
});

test('a wrong value in a key the run needs is an error, and in a key it never reached, a note', () => {
  assert.throws(() => pick(PRICED, { testDriver: 'Claude Haiku 4.5', byPrice: 'cheap' }), /models\.byPrice takes "low", "mid", or "high"; got "cheap"\./);
  assert.throws(() => pick(PRICED, { testDriver: 5 }), /models\.testDriver takes a model's name/);
  assert.throws(() => pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: 'yes', byPrice: 'low' }), /models\.useFallbackModel takes true or false/);
  assert.throws(() => pick(PRICED, 'Claude Haiku 4.5'), /models must be an object/);
  const noted = pick(PRICED, { testDriver: 'Claude Sonnet 4.5', byPrice: 'cheap', fallbackMethod: 'newest', 'by-price': 'low' });
  assert.equal(noted.rule, 'testDriver');
  assert.deepEqual(noted.notes, [
    'models.by-price is not a setting; write it as models.byPrice.',
    'models.fallbackMethod takes "version", "model: <family>-low", or "model: <family>-high"; got "newest".',
    'models.byPrice takes "low", "mid", or "high"; got "cheap".',
  ]);
  assert.throws(() => pick(PRICED, { testDriver: 'Claude Haiku 4.5', 'by-price': 'low' }), /models\.by-price is not a setting; write it as models\.byPrice\./);
});

test('modelSettingProblems names every problem, a kebab-case key by its camelCase spelling', () => {
  assert.deepEqual(modelSettingProblems({ testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod: 'version', byPrice: 'low' }), []);
  assert.deepEqual(modelSettingProblems({ testDriver: null, byPrice: 'low' }), []);
  assert.deepEqual(modelSettingProblems(undefined), []);
  assert.deepEqual(modelSettingProblems({ byPrice: 'cheapest' }), ['models.byPrice takes "low", "mid", or "high"; got "cheapest".']);
  assert.deepEqual(modelSettingProblems({ testDriver: '' }), ['models.testDriver takes a model\'s name as the app shows it, such as "Claude Haiku 4.5"; got "".']);
  assert.deepEqual(modelSettingProblems({ testDriver: 'Claude Haiku 4.5', fallbackModel: 7 }), ['models.fallbackModel takes a model\'s name as the app shows it, such as "Claude Haiku 4.5"; got 7.']);
  assert.deepEqual(modelSettingProblems({ testDriver: 'Claude Haiku 4.5', useFallbackModel: 'true' }), ['models.useFallbackModel takes true or false; got "true".']);
  assert.deepEqual(modelSettingProblems({ testDriver: 'Claude Haiku 4.5', useFallbackModel: true }), ['models.useFallbackModel is true, but neither models.fallbackModel nor models.fallbackMethod is set.']);
  assert.deepEqual(modelSettingProblems({ testDriver: 'Auto', useFallbackModel: true, fallbackMethod: 'version' }), [
    'models.fallbackMethod "version" needs a models.testDriver with a version number, such as "Claude Haiku 4.5"; got "Auto".',
  ]);
  assert.deepEqual(modelSettingProblems({ useFallbackModel: true, fallbackMethod: 'Version' }), [
    'models.fallbackMethod "version" needs a models.testDriver with a version number, such as "Claude Haiku 4.5"; models.testDriver is not set.',
  ]);
  assert.deepEqual(modelSettingProblems({ testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod: 'model opus' }), [
    'models.fallbackMethod takes "version", "model: <family>-low", or "model: <family>-high"; got "model opus".',
  ]);
  assert.deepEqual(modelSettingProblems({ 'test-driver': 'x', 'use-fallback-model': true, 'fallback-model': 'y', fallback_method: 'version', 'by-price': 'low' }), [
    'models.test-driver is not a setting; write it as models.testDriver.',
    'models.use-fallback-model is not a setting; write it as models.useFallbackModel.',
    'models.fallback-model is not a setting; write it as models.fallbackModel.',
    'models.fallback_method is not a setting; write it as models.fallbackMethod.',
    'models.by-price is not a setting; write it as models.byPrice.',
  ]);
  assert.deepEqual(modelSettingProblems({ testDriver: 'Claude Haiku 4.5', reasoning: 'high' }), [
    'models.reasoning is not a setting; models takes testDriver, useFallbackModel, fallbackModel, fallbackMethod, and byPrice.',
  ]);
  assert.deepEqual(modelSettingProblems([]), ['models must be an object of settings, such as { "testDriver": "Claude Haiku 4.5" }.']);
});

test('describeChoice says which model a fallback chose, and why', () => {
  const choice = pick(PRICED, { testDriver: 'Claude Haiku 4.5', useFallbackModel: true, fallbackMethod: 'version' });
  assert.equal(describeChoice(choice), 'models.testDriver Claude Haiku 4.5 is not offered by the app, so the run drove it with Claude Haiku 4.6, found by models.fallbackMethod "version".');
  assert.equal(choice.match, 'missing');
  const alone = pick(PRICED, { byPrice: 'low' });
  assert.equal(alone.match, 'unset');
  assert.equal(describeChoice(alone), 'models.testDriver is not set, so the run drove the app with GPT-5 mini, found by models.byPrice "low".');
  const ambiguous = pick(nested(), { testDriver: 'Haiku', byPrice: 'high' });
  assert.equal(ambiguous.match, 'ambiguous');
  assert.match(describeChoice(ambiguous), /^models\.testDriver Haiku matches more than one model the app offers \(Claude Haiku 5\.5; Claude Haiku 4\.5\), so the run drove it with Claude Opus 5\.5/);
});

/** A small stand-in for the page's document: attribute selectors, closest, visibility, and text. */
function stubDocument(tree) {
  const nodes = [];
  const build = (spec, parent) => {
    const node = {
      attrs: spec.attrs ?? {},
      text: spec.text ?? '',
      rects: spec.hidden ? 0 : 1,
      visibility: spec.visibility ?? 'visible',
      parent,
      getAttribute(name) {
        return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null;
      },
      hasAttribute(name) {
        return Object.hasOwn(this.attrs, name);
      },
      getClientRects() {
        return { length: this.rects };
      },
      get innerText() {
        return this.text;
      },
      closest(selector) {
        for (let current = this; current; current = current.parent) if (matches(current, selector)) return current;
        return null;
      },
    };
    nodes.push(node);
    for (const child of spec.children ?? []) build(child, node);
    return node;
  };
  const matches = (node, selector) => selector.split(',').some((part) => {
    const tests = [...part.trim().matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
    return tests.length > 0 && tests.every(([, name, value]) => (value === undefined ? node.hasAttribute(name) : node.getAttribute(name) === value));
  });
  build(tree, null);
  return {
    document: { querySelectorAll: (selector) => nodes.filter((node) => matches(node, selector)) },
    getComputedStyle: (node) => ({ visibility: node.visibility }),
  };
}

function scan(tree, options) {
  const stub = stubDocument(tree);
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  globalThis.document = stub.document;
  globalThis.getComputedStyle = stub.getComputedStyle;
  try {
    return scanMenuItems(options);
  } finally {
    globalThis.document = saved.document;
    globalThis.getComputedStyle = saved.getComputedStyle;
  }
}

const page = () => ({
  attrs: {},
  children: [
    { attrs: { role: 'tree' }, children: [{ attrs: { role: 'treeitem', 'aria-label': 'Chats' }, text: 'Chats' }] },
    {
      attrs: { role: 'menu', 'data-open': '' },
      children: [
        { attrs: { role: 'menuitemcheckbox', 'aria-label': 'Copilot Fusion', 'aria-checked': 'false' }, text: 'Copilot Fusion' },
        { attrs: { role: 'menuitem', 'aria-label': 'Model, Claude Haiku 4.5', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, text: 'Model\nClaude Haiku 4.5' },
      ],
    },
    {
      attrs: { role: 'menu', 'data-open': '' },
      children: [{
        attrs: { role: 'group' },
        children: [
          { attrs: { role: 'menuitemradio', 'aria-label': 'Claude Haiku 4.5, Retiring', 'aria-checked': 'true', 'data-checked': '', 'data-testid': 'model-details-claude-haiku-4.5', id: 'item-1' }, text: '  Claude Haiku 4.5 ' },
          { attrs: { role: 'menuitemradio', 'aria-label': 'Claude Haiku 5.5', 'aria-checked': 'false', 'data-unchecked': '' }, text: 'Claude Haiku 5.5' },
          { attrs: { role: 'option', 'aria-selected': 'true' }, text: 'Selected option' },
          { attrs: { role: 'option', 'aria-current': 'true' }, text: 'Current option' },
          { attrs: { role: 'option', 'aria-current': 'false' }, text: 'Not current' },
          { attrs: { role: 'radio', 'data-state': 'checked' }, text: 'State checked' },
          { attrs: { role: 'radio', 'data-state': 'on' }, text: 'State on' },
          { attrs: { role: 'radio', 'data-selected': '' }, text: 'Data selected' },
          { attrs: { role: 'option', 'data-checked': 'false' }, text: 'Data checked false' },
          { attrs: { role: 'option', 'aria-disabled': 'true' }, text: 'Aria disabled' },
          { attrs: { role: 'option', disabled: '' }, text: 'Disabled' },
          { attrs: { role: 'option', 'data-disabled': '' }, text: 'Data disabled' },
          { attrs: { role: 'menuitem', 'aria-haspopup': 'false' }, text: 'No popup' },
          { attrs: { role: 'menuitem', 'aria-expanded': 'true' }, text: 'Expanded' },
          { attrs: { role: 'menuitem' }, text: 'Hidden', hidden: true },
          { attrs: { role: 'menuitem' }, text: 'Invisible', visibility: 'hidden' },
          { attrs: { role: 'button' }, text: 'Not an item' },
        ],
      }],
    },
    { attrs: { role: 'listbox' }, hidden: true, children: [{ attrs: { role: 'option' }, text: 'In a closed list' }] },
  ],
});

test('scanMenuItems reads the items of the open layers only, in document order, with each convention', () => {
  const items = scan(page());
  const byText = (text) => items.find((item) => item.text === text);
  assert.deepEqual(items.map((item) => item.text), [
    'Copilot Fusion', 'Model\nClaude Haiku 4.5', 'Claude Haiku 4.5', 'Claude Haiku 5.5', 'Selected option', 'Current option', 'Not current',
    'State checked', 'State on', 'Data selected', 'Data checked false', 'Aria disabled', 'Disabled', 'Data disabled', 'No popup', 'Expanded',
  ]);
  assert.deepEqual(items.map((item) => item.index), items.map((_, index) => index));
  assert.deepEqual(byText('Claude Haiku 4.5'), {
    role: 'menuitemradio',
    label: 'Claude Haiku 4.5, Retiring',
    text: 'Claude Haiku 4.5',
    id: 'item-1',
    testId: 'model-details-claude-haiku-4.5',
    index: 2,
    layer: 1,
    disabled: false,
    submenu: false,
    checked: true,
  });
  assert.equal(byText('Copilot Fusion').layer, 0);
  assert.equal(byText('Copilot Fusion').checked, false);
  assert.equal(byText('Model\nClaude Haiku 4.5').submenu, true);
  assert.equal(byText('Claude Haiku 5.5').checked, false);
  for (const text of ['Selected option', 'Current option', 'State checked', 'State on', 'Data selected']) assert.equal(byText(text).checked, true, text);
  for (const text of ['Not current', 'Data checked false']) assert.equal(byText(text).checked, false, text);
  for (const text of ['Aria disabled', 'Disabled', 'Data disabled']) assert.equal(byText(text).disabled, true, text);
  assert.equal(byText('No popup').submenu, false);
  assert.equal(byText('Expanded').submenu, true);
});

test('scanMenuItems with a scope reads only that layer, and its items feed the chooser', () => {
  const tree = scan(page(), { scope: '[role="tree"]' });
  assert.deepEqual(tree.map((item) => item.label), ['Chats']);
  const items = scan(page()).map((item) => ({ ...item, path: item.layer === 1 ? ['Model', 'More models'] : [] }));
  const choice = chooseModel(items, { testDriver: 'Claude Haiku 4.5' });
  assert.equal(choice.option.name, 'Claude Haiku 4.5');
  assert.equal(choice.option.testId, 'model-details-claude-haiku-4.5');
  assert.deepEqual(choice.option.path, ['Model', 'More models']);
});
