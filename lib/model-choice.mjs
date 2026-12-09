/**
 * Choosing the model a host app check drives the app with.
 *
 * A check opens the app's model picker, reads every layer with
 * `scanMenuItems`, gives each item its `path` (the labels of the groups above
 * it), and hands the list to `chooseModel` with the check's `models` settings.
 * The chooser finds `models.testDriver` by name, then tries the fallbacks in a
 * fixed order: `fallbackModel` and `fallbackMethod` when `useFallbackModel` is
 * true, then `byPrice`. When nothing fits it throws a `ModelChoiceError` that
 * lists every model the app offers.
 *
 * Opening a picker and clicking an option differ from app to app, so they stay
 * in each check's own code. This file is copied into every test folder's
 * `.auto-check/` folder beside the check kit, so it imports nothing.
 */

/** The keys `models` takes in check.config.json, in the order the chooser reads them. */
export const MODEL_KEYS = Object.freeze(['testDriver', 'useFallbackModel', 'fallbackModel', 'fallbackMethod', 'byPrice']);

/** The values `models.byPrice` takes. */
export const PRICE_LEVELS = Object.freeze(['low', 'mid', 'high']);

/** Words a picker shows beside a model's name that are not part of it. */
const BADGE_WORDS = ['Preview', 'New', 'Beta', 'Experimental', 'Recommended', 'Default', 'Current', 'Selected', 'Retiring'];

/** Family words that place a model when the picker shows no price. A high word wins over a low one. */
const LOW_WORDS = new Set(['haiku', 'mini', 'nano', 'flash', 'lite', 'light', 'fast', 'small', 'micro', 'tiny']);
const HIGH_WORDS = new Set(['opus', 'pro', 'ultra', 'max', 'large']);
const LEVEL_RANK = { low: 0, mid: 1, high: 2 };

/** Roles of a picker item that chooses one value out of several, as a model option does. */
const RADIO_ROLES = new Set(['menuitemradio', 'option', 'radio']);

const PRICE = /(?<![\w.])(\d+(?:\.\d+)?)\s*[x×](?!\w)/i;
const NO_CHARGE = /\b(?:free|included)\b/i;
const DISCOUNT = /\b\d+(?:\.\d+)?\s*%\s*off\b/i;
const BRACKETED = /\(([^()]*)\)|\[([^[\]]*)\]/g;
const SEPARATORS = /^[\s,;:|/\-·•]+|[\s,;:|/\-·•]+$/g;
const VERSION_TOKEN = /^\d+(?:\.\d+)*$/;
const FAMILY_METHOD = /^model:\s*(.+?)\s*-\s*(low|high)$/i;

/** Thrown when the app offers nothing the settings accept, or a setting the run needs is wrong. */
export class ModelChoiceError extends Error {
  constructor(message, { offered = [], tried = [] } = {}) {
    super(message);
    this.name = 'ModelChoiceError';
    this.offered = offered;
    this.tried = tried;
  }
}

const isSet = (value) => value !== undefined && value !== null;
const tokenize = (name) => String(name).toLowerCase().split(/[\s\-_/()[\]{}]+/).filter(Boolean);
const fold = (name) => String(name).toLowerCase().replace(/[\s\-_]+/g, '');
const quote = (value) => JSON.stringify(value);
const series = (parts) => (parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`);

function priceOf(text) {
  const multiplier = PRICE.exec(text);
  if (multiplier) return Number(multiplier[1]);
  return NO_CHARGE.test(text) ? 0 : null;
}

function badgeOf(text) {
  const trimmed = text.trim();
  if (DISCOUNT.test(trimmed) && trimmed.replace(DISCOUNT, '').trim() === '') return trimmed;
  return BADGE_WORDS.find((word) => word.toLowerCase() === trimmed.toLowerCase()) ?? null;
}

/** Compares two versions as lists of numbers, a missing part counting as 0. */
function compareVersions(first, second) {
  for (let index = 0; index < Math.max(first.length, second.length); index += 1) {
    const difference = (first[index] ?? 0) - (second[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Turns an item `scanMenuItems` read, or a plain label, into
 * `{ name, label, price, badges, family, version, level, auto, disabled, checked, path }`,
 * plus the `role`, `testId`, and `submenu` a check clicks it by.
 *
 * - The label is `aria-label` when there is one, else the first line of the text.
 * - A part after a comma in the label is a price or a badge, never the name.
 * - A price is a multiplier such as `0x` or `0.33x`; `Free` or `Included` is 0.
 * - A badge is a word such as `Preview` or `Retiring`, or a discount such as `50% off`.
 */
export function parseModelOption(raw) {
  const item = typeof raw === 'string' ? { label: raw } : (raw ?? {});
  const lines = String(item.text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const label = (typeof item.label === 'string' && item.label.trim()) || lines[0] || (typeof item.name === 'string' ? item.name : '');
  const badges = [];
  let price = null;
  const addBadge = (badge) => {
    if (badge && !badges.includes(badge)) badges.push(badge);
  };
  const takePrice = (text) => {
    const found = priceOf(text);
    if (found !== null && price === null) price = found;
    return found !== null;
  };

  const [head, ...tail] = label.split(',');
  for (const part of tail.map((segment) => segment.trim()).filter(Boolean)) {
    if (!takePrice(part)) addBadge(badgeOf(part) ?? part);
  }
  for (const line of lines.slice(1)) {
    if (!takePrice(line)) addBadge(badgeOf(line));
  }

  let name = head.replace(BRACKETED, (whole, round, square) => {
    const inside = (round ?? square ?? '').trim();
    if (inside === '') return ' ';
    const words = inside.split(/[\s,]+/).filter(Boolean);
    const known = words.every((word) => priceOf(word) !== null || badgeOf(word)) || badgeOf(inside);
    if (!known) return whole;
    if (badgeOf(inside)) addBadge(badgeOf(inside));
    else for (const word of words) if (!takePrice(word)) addBadge(badgeOf(word));
    return ' ';
  });
  const multiplier = PRICE.exec(name);
  if (multiplier) {
    takePrice(multiplier[0]);
    name = name.replace(PRICE, ' ');
  }
  const discount = DISCOUNT.exec(name);
  if (discount) {
    addBadge(discount[0].trim());
    name = name.replace(DISCOUNT, ' ');
  }
  name = name.replace(/\b(?:free|included)\b/gi, (word) => {
    takePrice(word);
    return ' ';
  });
  for (const word of BADGE_WORDS) {
    const pattern = new RegExp(`\\b${word}\\b`, 'gi');
    if (pattern.test(name)) {
      addBadge(word);
      name = name.replace(pattern, ' ');
    }
  }
  name = name.replace(/\s+/g, ' ').replace(SEPARATORS, '').trim();
  if (name === '') name = head.trim() || label;

  if (price === null && typeof item.price === 'number') price = item.price;
  for (const badge of Array.isArray(item.badges) ? item.badges : []) addBadge(badge);

  const tokens = tokenize(name);
  const versions = tokens.filter((token) => VERSION_TOKEN.test(token));
  const words = tokens.filter((token) => !VERSION_TOKEN.test(token));
  let level = 'mid';
  if (words.some((word) => HIGH_WORDS.has(word))) level = 'high';
  else if (words.some((word) => LOW_WORDS.has(word))) level = 'low';

  return {
    name,
    label,
    price,
    badges,
    family: words.join(' '),
    version: versions.length > 0 ? versions[0].split('.').map(Number) : null,
    level,
    auto: name.trim().toLowerCase() === 'auto',
    disabled: Boolean(item.disabled),
    checked: Boolean(item.checked),
    path: Array.isArray(item.path) ? item.path.map(String) : [],
    role: item.role ?? null,
    testId: item.testId ?? null,
    submenu: Boolean(item.submenu),
  };
}

/**
 * The items that are models: never a group that opens a submenu or a switch.
 * When any item is a radio, as in a menu of models, only the radios count, so
 * an action such as "Manage models" is never chosen.
 */
function modelOptions(options) {
  const items = options.filter((option) => !option.submenu && option.role !== 'menuitemcheckbox');
  return items.some((option) => RADIO_ROLES.has(option.role)) ? items.filter((option) => RADIO_ROLES.has(option.role)) : items;
}

const parseAll = (options) => modelOptions((options ?? []).map(parseModelOption));

/** Finds `wanted` among enabled options: the option, the step that found it, or the options it could not tell apart. */
function match(options, wanted) {
  const enabled = options.filter((option) => !option.disabled);
  const asked = parseModelOption(String(wanted));
  const askedTokens = tokenize(asked.name);
  const steps = [
    (option) => option.label === wanted,
    (option) => option.name === wanted || option.name === asked.name,
    (option) => fold(option.name) === fold(asked.name),
    (option) => askedTokens.length > 0 && askedTokens.every((token) => tokenize(option.name).includes(token)),
  ];
  let found = [];
  for (const [index, step] of steps.entries()) {
    found = enabled.filter(step);
    // A model a picker lists twice, as in a group of recent choices, is still one model.
    if (found.length === 1 || (found.length > 1 && found.every((option) => fold(option.name) === fold(found[0].name)))) {
      return { option: found[0], step: index + 1, ambiguous: [] };
    }
  }
  return { option: null, step: null, ambiguous: found.length > 1 ? found : [] };
}

/**
 * The option that is `wanted`, or null. It tries, in order, the same label, the
 * same name, the same name ignoring case, spaces, hyphens, and underscores, and
 * the only option whose words hold every word of `wanted`. Disabled options and
 * items that are not models never match.
 */
export function findModel(options, wanted) {
  if (!isSet(wanted) || String(wanted).trim() === '') return null;
  return match(parseAll(options), wanted).option;
}

/** One line per offered model, for an error message: `Claude Haiku 4.5 (Retiring); GPT-5 mini (0x)`. */
export function describeOffered(options) {
  return parseAll(options)
    .map((option) => {
      const marks = [option.price === null ? null : `${option.price}x`, ...option.badges, option.disabled ? 'disabled' : null].filter(Boolean);
      return marks.length > 0 ? `${option.name} (${marks.join(', ')})` : option.name;
    })
    .join('; ');
}

function knownKey(key) {
  const folded = key.replace(/[-_\s]/g, '').toLowerCase();
  return MODEL_KEYS.find((name) => name.toLowerCase() === folded) ?? null;
}

/** Problems with `models`, each with the key the chooser reads it under. */
function keyedProblems(models) {
  if (!isSet(models)) return [];
  if (typeof models !== 'object' || Array.isArray(models)) return [{ key: 'models', message: 'models must be an object of settings, such as { "testDriver": "Claude Haiku 4.5" }.' }];
  const problems = [];
  const name = (key, value) => {
    if (isSet(value) && (typeof value !== 'string' || value.trim() === '')) {
      problems.push({ key, message: `models.${key} takes a model's name as the app shows it, such as "Claude Haiku 4.5"; got ${quote(value)}.` });
    }
  };
  for (const key of Object.keys(models)) {
    if (MODEL_KEYS.includes(key)) continue;
    const known = knownKey(key);
    problems.push({
      key,
      message: known
        ? `models.${key} is not a setting; write it as models.${known}.`
        : `models.${key} is not a setting; models takes ${series(MODEL_KEYS)}.`,
    });
  }
  name('testDriver', models.testDriver);
  if (isSet(models.useFallbackModel) && typeof models.useFallbackModel !== 'boolean') {
    problems.push({ key: 'useFallbackModel', message: `models.useFallbackModel takes true or false; got ${quote(models.useFallbackModel)}.` });
  }
  if (models.useFallbackModel === true && !isSet(models.fallbackModel) && !isSet(models.fallbackMethod)) {
    problems.push({ key: 'useFallbackModel', message: 'models.useFallbackModel is true, but neither models.fallbackModel nor models.fallbackMethod is set.' });
  }
  name('fallbackModel', models.fallbackModel);
  const method = models.fallbackMethod;
  if (isSet(method)) {
    const text = typeof method === 'string' ? method.trim() : '';
    if (/^version$/i.test(text)) {
      const driver = typeof models.testDriver === 'string' ? parseModelOption(models.testDriver) : null;
      if (!driver?.version) {
        problems.push({
          key: 'fallbackMethod',
          message: `models.fallbackMethod "version" needs a models.testDriver with a version number, such as "Claude Haiku 4.5"; ${
            isSet(models.testDriver) ? `got ${quote(models.testDriver)}` : 'models.testDriver is not set'}.`,
        });
      }
    } else if (!FAMILY_METHOD.test(text)) {
      problems.push({ key: 'fallbackMethod', message: `models.fallbackMethod takes "version", "model: <family>-low", or "model: <family>-high"; got ${quote(method)}.` });
    }
  }
  if (isSet(models.byPrice) && !PRICE_LEVELS.includes(models.byPrice)) {
    problems.push({ key: 'byPrice', message: `models.byPrice takes "low", "mid", or "high"; got ${quote(models.byPrice)}.` });
  }
  return problems;
}

/**
 * Problems with a check's `models` settings: a value outside a key's set,
 * `useFallbackModel` with nothing to fall back to, `fallbackMethod: "version"`
 * with a `testDriver` that has no version, and a key `models` does not take
 * (a kebab-case key is named by its camelCase spelling). Empty when sound.
 */
export function modelSettingProblems(models) {
  return keyedProblems(models).map((problem) => problem.message);
}

/** The words of a model's name that are not its version, as the name writes them. */
function familyWords(name) {
  return String(name).split(/[\s\-_]+/).filter((word) => word && !VERSION_TOKEN.test(word)).join(' ');
}

/** The first option at the lowest (`pick` < 0) or highest (`pick` > 0) version. */
function byVersion(options, pick) {
  let best = null;
  for (const option of options) {
    if (!best || Math.sign(compareVersions(option.version, best.version)) === pick) best = option;
  }
  return best;
}

function fallbackByMethod(options, method, wanted) {
  const candidates = options.filter((option) => !option.disabled && !option.auto);
  const text = method.trim();
  if (/^version$/i.test(text)) {
    const driver = parseModelOption(String(wanted));
    const words = tokenize(driver.name).filter((token) => !VERSION_TOKEN.test(token));
    const family = candidates.filter((option) => option.version
      && words.every((word) => tokenize(option.name).includes(word))
      && compareVersions(option.version, driver.version) !== 0);
    const newer = family.filter((option) => compareVersions(option.version, driver.version) > 0);
    if (newer.length > 0) return byVersion(newer, -1);
    const older = family.filter((option) => compareVersions(option.version, driver.version) < 0);
    return older.length > 0 ? byVersion(older, 1) : null;
  }
  const [, familyText, end] = FAMILY_METHOD.exec(text);
  const words = tokenize(familyText);
  const family = candidates.filter((option) => words.every((word) => tokenize(option.name).includes(word)));
  const versioned = family.filter((option) => option.version);
  if (versioned.length > 0) return byVersion(versioned, end.toLowerCase() === 'low' ? -1 : 1);
  return family[0] ?? null;
}

function cheapestAt(options, level) {
  const candidates = options.filter((option) => !option.disabled && !option.auto);
  if (candidates.length === 0) return null;
  const priced = candidates.filter((option) => option.price !== null);
  const ranked = priced.length > 0
    ? priced.map((option) => [option, option.price])
    : candidates.map((option) => [option, LEVEL_RANK[option.level]]);
  const levels = [...new Set(ranked.map(([, value]) => value))].sort((first, second) => first - second);
  const index = level === 'low' ? 0 : level === 'high' ? levels.length - 1 : Math.floor((levels.length - 1) / 2);
  return ranked.find(([, value]) => value === levels[index])[0];
}

/**
 * Chooses the model a check drives the app with, from the options the app
 * offers and the check's `models` settings:
 *
 * 1. `testDriver`, found by `findModel`. When the app offers it, it wins.
 * 2. When `useFallbackModel` is true: `fallbackModel`, then `fallbackMethod`
 *    (`version`: the same family at the nearest newer version, else the
 *    nearest older one; `model: <family>-low` or `-high`: that family at its
 *    lowest or highest version).
 * 3. `byPrice` (`low`, `mid`, `high`): the price the picker shows, or the
 *    family words when it shows none. `Auto` and disabled options are never ranked.
 * 4. Otherwise a `ModelChoiceError` that lists what the app offers.
 *
 * A wrong value in a key the chain reaches is an error; in a key it never
 * reaches, a note. Returns `{ option, rule, by, wanted, match, notes, offered }`.
 */
export function chooseModel(offered, models) {
  const options = parseAll(offered);
  const settings = isSet(models) && typeof models === 'object' && !Array.isArray(models) ? models : {};
  const problems = keyedProblems(models);
  const reached = new Set(['models']);
  const offers = options.length > 0 ? `The app offers: ${describeOffered(options)}.` : 'The app offers no model the check could read.';
  const reach = (key) => {
    reached.add(key);
    const found = problems.filter((problem) => problem.key === key);
    if (found.length > 0) throw new ModelChoiceError(`${found.map((problem) => problem.message).join(' ')} ${offers}`, { offered: options });
  };
  reach('models');

  const wanted = isSet(settings.testDriver) ? settings.testDriver : null;
  let state = 'unset';
  let ambiguous = [];
  const done = (option, rule, by) => {
    const notes = problems.filter((problem) => !reached.has(problem.key)).map((problem) => problem.message);
    return { option, rule, by, wanted, match: rule === 'testDriver' ? 'found' : state, ambiguous: ambiguous.map((item) => item.name), notes, offered: options };
  };

  reach('testDriver');
  if (wanted !== null) {
    const found = match(options, wanted);
    if (found.option) return done(found.option, 'testDriver', 'models.testDriver');
    state = found.ambiguous.length > 0 ? 'ambiguous' : 'missing';
    ambiguous = found.ambiguous;
  }

  const tried = [];
  reach('useFallbackModel');
  if (settings.useFallbackModel === true) {
    if (isSet(settings.fallbackModel)) {
      reach('fallbackModel');
      const found = match(options, settings.fallbackModel);
      if (found.option) return done(found.option, 'fallbackModel', 'models.fallbackModel');
      tried.push(found.ambiguous.length > 0
        ? `models.fallbackModel ${settings.fallbackModel} matches more than one option (${found.ambiguous.map((item) => item.name).join('; ')})`
        : `models.fallbackModel ${settings.fallbackModel} is not offered either`);
    }
    if (isSet(settings.fallbackMethod)) {
      reach('fallbackMethod');
      const option = fallbackByMethod(options, settings.fallbackMethod, wanted);
      const by = `models.fallbackMethod ${quote(settings.fallbackMethod)}`;
      if (option) return done(option, 'fallbackMethod', by);
      tried.push(/^version$/i.test(settings.fallbackMethod.trim())
        ? `${by} found no other ${familyWords(parseModelOption(String(wanted)).name)} version`
        : `${by} found no model of that family`);
    }
  } else {
    tried.push('models.useFallbackModel is off');
  }

  if (isSet(settings.byPrice)) {
    reach('byPrice');
    const option = cheapestAt(options, settings.byPrice);
    const by = `models.byPrice ${quote(settings.byPrice)}`;
    if (option) return done(option, 'byPrice', by);
    tried.push(`${by} found no model to rank`);
  } else {
    tried.push('models.byPrice is not set');
  }

  let head = 'models.testDriver is not set.';
  if (state === 'missing') head = `The app does not offer the model this check drives it with: ${wanted} (models.testDriver).`;
  if (state === 'ambiguous') {
    head = `The model this check drives the app with, ${wanted} (models.testDriver), matches more than one option the app offers: ${ambiguous.map((item) => item.name).join('; ')}.`;
  }
  const unread = problems.filter((problem) => !reached.has(problem.key)).map((problem) => problem.message);
  const message = [
    head,
    `${series(tried)}.`,
    ...unread,
    offers,
    'Set models.testDriver to one of these, or set models.byPrice to low, mid, or high.',
  ].join(' ');
  throw new ModelChoiceError(message, { offered: options, tried });
}

/** The note a run adds when a fallback chose the model, or null when `testDriver` did. */
export function describeChoice(choice) {
  if (!choice || choice.rule === 'testDriver') return null;
  const name = choice.option.name;
  if (choice.match === 'unset') return `models.testDriver is not set, so the run drove the app with ${name}, found by ${choice.by}.`;
  if (choice.match === 'ambiguous') {
    return `models.testDriver ${choice.wanted} matches more than one model the app offers (${choice.ambiguous.join('; ')}), so the run drove it with ${name}, found by ${choice.by}.`;
  }
  return `models.testDriver ${choice.wanted} is not offered by the app, so the run drove it with ${name}, found by ${choice.by}.`;
}

/**
 * Reads the items of the open menus, list boxes, dialogs, and pop-ups, in
 * document order. Runs inside the page: hand it to `page.evaluate(scanMenuItems)`
 * or `page.evaluate(scanMenuItems, { scope })`, where `scope` is a CSS
 * selector for the layers to read. Items outside an open layer, such as a
 * sidebar's tree rows, are left out.
 *
 * Each item: `{ role, label, text, id, testId, index, layer, disabled, submenu, checked }`.
 * `layer` counts the open layers in document order, so the newest one has the
 * highest number. The check adds `path` before it calls `chooseModel`.
 */
export function scanMenuItems({ scope = null } = {}) {
  const roles = ['menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'radio', 'treeitem'];
  const within = scope || '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [popover]';
  const visible = (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const flag = (element, name) => element.hasAttribute(name) && element.getAttribute(name) !== 'false';
  const layers = [];
  const items = [];
  for (const element of document.querySelectorAll(roles.map((role) => `[role="${role}"]`).join(', '))) {
    const layer = element.closest(within);
    if (!layer || !visible(layer) || !visible(element)) continue;
    if (!layers.includes(layer)) layers.push(layer);
    const popup = element.getAttribute('aria-haspopup');
    const current = element.getAttribute('aria-current');
    const state = element.getAttribute('data-state');
    items.push({
      role: element.getAttribute('role'),
      label: element.getAttribute('aria-label'),
      text: String(element.innerText ?? element.textContent ?? '').trim(),
      id: element.getAttribute('id'),
      testId: element.getAttribute('data-testid'),
      index: items.length,
      layer: layers.indexOf(layer),
      disabled: element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled') || flag(element, 'data-disabled'),
      submenu: (popup !== null && popup !== 'false') || element.hasAttribute('aria-expanded'),
      checked: element.getAttribute('aria-checked') === 'true'
        || element.getAttribute('aria-selected') === 'true'
        || (current !== null && current !== 'false')
        || state === 'checked'
        || state === 'on'
        || flag(element, 'data-checked')
        || flag(element, 'data-selected'),
    });
  }
  return items;
}
