import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pngjs from 'pngjs';
import { ModelChoiceError, chooseModel, describeChoice } from './model-choice.mjs';

export * from './model-choice.mjs';

const { PNG } = pngjs;

/** Layers a check can have: the subject on its own, and the subject inside its host app. */
export const LAYERS = Object.freeze(['page', 'hostApp']);

/** Exit codes of a check run. */
export const CHECK_EXIT = Object.freeze({ PASS: 0, FAIL: 1, ERROR: 2 });

/** Share of pixels in one color at which a screenshot counts as blank. */
export const BLANK_SHARE = 0.97;

/** File in baseline/ that records which layer each baseline capture belongs to. */
export const BASELINE_MANIFEST = 'baseline.manifest.json';

const OPTIONS = {
  out: { type: 'string' },
  source: { type: 'string' },
  phase: { type: 'string' },
  'capture-baseline': { type: 'boolean' },
  'simulate-fail': { type: 'string' },
  layers: { type: 'string' },
};

/** Reads a PNG file into { width, height, data } with RGBA bytes. */
export function readImage(file) {
  const png = PNG.sync.read(readFileSync(file));
  return { width: png.width, height: png.height, data: png.data };
}

/** Writes RGBA pixels to a PNG file. */
export function writeImage(file, { width, height, data }) {
  const png = new PNG({ width, height });
  data.copy(png.data);
  writeFileSync(file, PNG.sync.write(png));
}

/** An opaque black image of the given size. */
export function blackImage(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let index = 3; index < data.length; index += 4) data[index] = 255;
  return { width, height, data };
}

/**
 * Color statistics of an image: the share of pixels in its most common color
 * (colors bucketed to 16 levels per channel), that color, and the mean color.
 */
export function imageStats({ width, height, data }) {
  const buckets = new Map();
  const sum = [0, 0, 0];
  const pixels = width * height;
  for (let index = 0; index < data.length; index += 4) {
    const key = ((data[index] >> 4) << 8) | ((data[index + 1] >> 4) << 4) | (data[index + 2] >> 4);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
    sum[0] += data[index];
    sum[1] += data[index + 1];
    sum[2] += data[index + 2];
  }
  let topKey = 0;
  let topCount = 0;
  for (const [key, count] of buckets) {
    if (count > topCount) {
      topKey = key;
      topCount = count;
    }
  }
  const level = (bits) => bits * 16 + 8;
  return {
    width,
    height,
    uniformShare: pixels > 0 ? topCount / pixels : 1,
    dominant: [level(topKey >> 8), level((topKey >> 4) & 15), level(topKey & 15)],
    mean: sum.map((total) => Math.round(total / Math.max(pixels, 1))),
    colors: buckets.size,
  };
}

/** True when nearly every pixel shares one color, as in a black or empty view. */
export function isBlank(image, maxUniformShare = BLANK_SHARE) {
  return imageStats(image).uniformShare >= maxUniformShare;
}

function parseOptions(argv) {
  const { values } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: false, strict: true });
  if (!values.out) throw new Error('run.mjs needs --out <folder>.');
  if (values.phase !== undefined && !['start', 'collect'].includes(values.phase)) throw new Error('--phase must be start or collect.');
  const layers = values.layers?.split(',').map((layer) => layer.trim()).filter(Boolean);
  for (const layer of layers ?? []) {
    if (!LAYERS.includes(layer)) throw new Error(`--layers takes ${LAYERS.join(', ')}; got "${layer}".`);
  }
  return {
    out: values.out,
    source: values.source ?? null,
    phase: values.phase ?? null,
    captureBaseline: Boolean(values['capture-baseline']),
    simulateFail: values['simulate-fail'] ?? null,
    layers: layers ?? null,
  };
}

/** What result.json keeps of each model the app offered. */
const recordOption = ({ name, label, price, checked, disabled, path: trail }) => ({ name, label, price, checked, disabled, path: trail });

const firstLines = (error) => String(error?.stack ?? error).split('\n').slice(0, 4).join('\n');

/**
 * Runs a check. `moduleUrl` is the check's own import.meta.url, which locates
 * its folder and check.config.json. `body(ctx)` does the work through ctx:
 *
 * - ctx.layer(name, fn): runs fn when that layer is enabled, filing what it records under it.
 * - ctx.image(name, capture): capture(file) writes a PNG; returns { name, file, width, height, data }.
 * - ctx.text(name, produce) and ctx.json(name, produce): save what produce() returns and return it.
 * - ctx.assert(name, ok, detail) and ctx.assertNotBlank(name, image).
 * - ctx.note(text), ctx.readState(), ctx.writeState(patch), ctx.baselinePath(file).
 * - ctx.chooseModel(offered): picks the host app's model from the items scanMenuItems
 *   read, by the check's `models` settings; records it as `testDriver` in result.json.
 * - ctx.source, ctx.config, ctx.dir, ctx.out, ctx.phase, ctx.capturingBaseline, ctx.layers.
 *
 * Writes <out>/result.json and exits 0 for a pass or a captured baseline, 1
 * when an assertion fails, and 2 when the check throws or asserts nothing. A
 * layer that throws stops only itself; the run then reports an error unless an
 * assertion failed. Under --simulate-fail every capture still runs, and its
 * value is then replaced (a black or given image, empty text, null), so a sound
 * check fails. With --capture-baseline, each layer that finished with all of
 * its assertions passing has its artifacts copied into baseline/; any other
 * layer saves nothing.
 */
export async function runCheck(moduleUrl, body, { argv = process.argv.slice(2), exit = (code) => process.exit(code) } = {}) {
  const dir = path.dirname(fileURLToPath(moduleUrl));
  const startedAt = new Date().toISOString();
  const result = { outcome: null, startedAt, finishedAt: null, phase: null, layers: {}, artifacts: [], assertions: [], notes: [] };
  let options;
  let config;
  try {
    options = parseOptions(argv);
    config = JSON.parse(readFileSync(path.join(dir, 'check.config.json'), 'utf8'));
  } catch (error) {
    process.stderr.write(`run.mjs: ${error.message}\n`);
    return exit(CHECK_EXIT.ERROR);
  }

  const out = path.resolve(options.out);
  mkdirSync(out, { recursive: true });
  const enabled = options.layers ?? LAYERS.filter((layer) => config.layers?.[layer]?.enabled);
  const statePath = path.join(dir, 'state.json');
  const layerErrors = {};
  let current = null;
  result.phase = options.phase;

  const record = (entry) => ({ ...entry, layer: current ?? 'check' });
  const artifact = (name, extension, kind) => {
    if (`${name}${extension}` === BASELINE_MANIFEST) throw new Error(`"${name}" is reserved for the baseline manifest; name the capture something else.`);
    const file = path.join(out, `${name}${extension}`);
    result.artifacts.push(record({ name, file: path.basename(file), kind }));
    return file;
  };
  const ctx = {
    dir,
    config,
    out,
    source: path.resolve(options.source ?? path.join(dir, config.source?.clonePath ?? 'repo')),
    phase: options.phase,
    capturingBaseline: options.captureBaseline,
    simulatingFailure: Boolean(options.simulateFail),
    layers: enabled,
    async layer(name, fn) {
      if (!LAYERS.includes(name)) throw new Error(`Unknown layer "${name}". Use one of ${LAYERS.join(', ')}.`);
      if (!enabled.includes(name)) {
        result.layers[name] = 'skipped';
        return;
      }
      current = name;
      result.layers[name] = 'ran';
      try {
        await fn();
      } catch (error) {
        result.layers[name] = 'error';
        layerErrors[name] = firstLines(error);
      } finally {
        current = null;
      }
    },
    assert(name, ok, detail = '') {
      result.assertions.push(record({ name, ok: Boolean(ok), detail: String(detail) }));
      return Boolean(ok);
    },
    note(text) {
      result.notes.push(record({ text: String(text) }));
    },
    async image(name, capture) {
      const file = path.join(out, `${name}.png`);
      await capture(file);
      if (!existsSync(file)) throw new Error(`The capture for "${name}" wrote no file.`);
      if (options.simulateFail === 'black') {
        const { width, height } = readImage(file);
        writeImage(file, blackImage(width, height));
      } else if (options.simulateFail) {
        copyFileSync(path.resolve(options.simulateFail), file);
      }
      artifact(name, '.png', 'image');
      return { name, file, ...readImage(file) };
    },
    async text(name, produce) {
      const produced = String(await produce());
      const value = options.simulateFail ? '' : produced;
      writeFileSync(artifact(name, '.txt', 'text'), value);
      return value;
    },
    async json(name, produce) {
      const produced = await produce();
      const value = options.simulateFail ? null : (produced ?? null);
      writeFileSync(artifact(name, '.json', 'json'), `${JSON.stringify(value, null, 2)}\n`);
      return value === null ? null : JSON.parse(JSON.stringify(value));
    },
    assertNotBlank(name, image, maxUniformShare = BLANK_SHARE) {
      const stats = imageStats(image);
      return ctx.assert(name, stats.uniformShare < maxUniformShare, `${Math.round(stats.uniformShare * 100)}% of pixels share one color`);
    },
    baselinePath(file) {
      return path.join(dir, 'baseline', file);
    },
    chooseModel(offered) {
      let choice;
      try {
        choice = chooseModel(offered, config.models);
      } catch (error) {
        if (error instanceof ModelChoiceError) {
          const wanted = config.models?.testDriver ?? null;
          result.testDriver = { wanted, used: null, price: null, rule: null, by: null, offered: error.offered.map(recordOption) };
        }
        throw error;
      }
      const fallback = describeChoice(choice);
      for (const text of [...choice.notes, fallback].filter(Boolean)) {
        if (!result.notes.some((entry) => entry.text === text)) ctx.note(text);
      }
      result.testDriver = {
        wanted: choice.wanted,
        used: choice.option.name,
        price: choice.option.price,
        rule: choice.rule,
        by: choice.by,
        match: choice.match,
        offered: choice.offered.map(recordOption),
      };
      return choice.option;
    },
    readState() {
      return existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
    },
    writeState(patch) {
      writeFileSync(statePath, `${JSON.stringify({ ...ctx.readState(), ...patch }, null, 2)}\n`);
    },
  };

  let failure = null;
  try {
    await body(ctx);
  } catch (error) {
    failure = error;
  }

  const byLayer = new Map();
  for (const assertion of result.assertions) {
    if (!byLayer.has(assertion.layer)) byLayer.set(assertion.layer, []);
    byLayer.get(assertion.layer).push(assertion);
  }
  const failed = result.assertions.find((assertion) => !assertion.ok);
  const errors = Object.entries(layerErrors).map(([layer, text]) => `${layer}: ${text}`);

  if (failure) {
    result.outcome = 'error';
    result.error = firstLines(failure);
  } else if (failed) {
    result.outcome = 'fail';
  } else if (errors.length > 0) {
    result.outcome = 'error';
  } else if (result.assertions.length === 0) {
    result.outcome = 'error';
    result.error = 'The check made no assertions.';
  } else {
    result.outcome = options.captureBaseline ? 'baseline' : 'pass';
  }
  if (errors.length > 0) result.error = [result.error, ...errors].filter(Boolean).join('\n');

  if (options.captureBaseline && !failure) {
    result.baseline = {};
    const baselineDir = path.join(dir, 'baseline');
    const manifestFile = path.join(baselineDir, BASELINE_MANIFEST);
    const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : { artifacts: {} };
    const layers = new Set([...byLayer.keys(), ...Object.keys(result.layers).filter((layer) => result.layers[layer] !== 'skipped')]);
    for (const layer of layers) {
      const assertions = byLayer.get(layer) ?? [];
      const first = assertions.find((assertion) => !assertion.ok);
      if (layerErrors[layer]) {
        result.baseline[layer] = 'not captured: the layer stopped with an error';
      } else if (assertions.length === 0) {
        result.baseline[layer] = 'not captured: the layer made no assertions';
      } else if (first) {
        result.baseline[layer] = `not captured: ${first.name} failed${first.detail ? ` (${first.detail})` : ''}`;
      } else {
        mkdirSync(baselineDir, { recursive: true });
        const captured = result.artifacts.filter((item) => item.layer === layer);
        for (const [file, info] of Object.entries(manifest.artifacts)) {
          if (info.layer !== layer || captured.some((item) => item.file === file)) continue;
          rmSync(path.join(baselineDir, file), { force: true });
          delete manifest.artifacts[file];
        }
        for (const entry of captured) {
          copyFileSync(path.join(out, entry.file), path.join(baselineDir, entry.file));
          manifest.artifacts[entry.file] = { name: entry.name, kind: entry.kind, layer, capturedAt: startedAt };
        }
        result.baseline[layer] = 'captured';
      }
    }
    if (Object.values(result.baseline).includes('captured')) {
      manifest.updatedAt = new Date().toISOString();
      writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    }
  }

  result.finishedAt = new Date().toISOString();
  writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  const code = { pass: CHECK_EXIT.PASS, baseline: CHECK_EXIT.PASS, fail: CHECK_EXIT.FAIL }[result.outcome] ?? CHECK_EXIT.ERROR;
  return exit(code);
}

/** What Playwright says when the page, context, or browser of a call went away under it. */
const CLOSED_TARGET = /Target page, context or browser has been closed|Target closed|Browser has been closed|browser has disconnected|Execution context was destroyed|frame was detached|Session closed/i;

/** True when `error` says the page, its context, or its browser closed under a call. */
export function isClosedError(error) {
  return CLOSED_TARGET.test(String(error?.message ?? error ?? ''));
}

/** Thrown by `attachHostApp` when the host app quit and did not start again. */
export class HostAppQuitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HostAppQuitError';
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The port a Chromium-family browser wrote to the first line of
 * `DevToolsActivePort` in its profile folder, as `{ port, at }`. Null when
 * there is none, or when the file was written before `since` (milliseconds
 * since the epoch, such as the time the app was launched).
 */
export function readDevToolsPort(profileDir, since = 0) {
  try {
    const file = path.join(profileDir, 'DevToolsActivePort');
    const { mtimeMs } = statSync(file);
    if (mtimeMs < since) return null;
    const port = Number(readFileSync(file, 'utf8').split('\n')[0].trim());
    return Number.isInteger(port) && port > 0 ? { port, at: mtimeMs } : null;
  } catch {
    return null;
  }
}

/** What `http://127.0.0.1:<port>/json/version` answers within `timeoutMs`, or null. */
export async function devToolsVersion(port, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const wait = Math.max(250, Math.min(2000, deadline - Date.now()));
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(wait) });
      if (response.ok) return await response.json();
    } catch {
      // Nothing answers on that port yet, or any more.
    }
    if (Date.now() >= deadline) return null;
    await pause(250);
  }
}

/**
 * The hold a Chromium-family browser keeps on its profile folder, as
 * `{ at }`, the time the browser took it, or null when the folder shows none.
 * On Windows the browser keeps a `lockfile` in the folder for as long as its
 * process lives. Other systems keep no such file, so this reports no hold
 * there.
 */
export function profileLock(profileDir) {
  try {
    return { at: statSync(path.join(profileDir, 'lockfile')).mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Waits until no browser holds `profileDir`, and returns whether it let go
 * within `timeoutMs`. The browser behind a host app's interface outlives the
 * app's own process for a moment, and an app launched while that browser
 * still holds the folder can come up with no debugging port. So a check
 * waits here after it stopped the app and before it launches it.
 */
export async function waitForProfileRelease(profileDir, { timeoutMs = 15000, pollMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (profileLock(profileDir)) {
    if (Date.now() >= deadline) return false;
    await pause(pollMs);
  }
  return true;
}

/**
 * Pins a page to `width` by `height` CSS pixels at `deviceScaleFactor`, over
 * the DevTools Protocol, and returns an async `unpin()` that lets it go. A
 * view inside a host app's side panel takes the panel's size, which belongs to
 * the user's layout and changes between runs, so a capture of it changes size
 * too. A check pins the view before it captures, so every run captures the
 * same frame, and calls `unpin()` in a `finally` block.
 *
 * `page` is a Playwright page of a Chromium-family browser, such as the
 * embedded view a check attached to. The pin lasts while the DevTools session
 * it opens stays attached, so it waits until the page reports the new size and
 * keeps the session until `unpin()`. Throws, after letting the view go, when
 * the page does not take the size within `timeoutMs`.
 */
export async function pinView(page, { width, height, deviceScaleFactor = 1, timeoutMs = 10000, pollMs = 100 } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`pinView needs a whole width and height above 0; got ${width}x${height}.`);
  }
  const session = await page.context().newCDPSession(page);
  let released = false;
  const unpin = async () => {
    if (released) return;
    released = true;
    await session.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await session.detach().catch(() => {});
  };
  try {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const size = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      if (size?.width === width && size?.height === height) return unpin;
      if (Date.now() >= deadline) {
        throw new Error(`The embedded view stayed ${size?.width ?? 0}x${size?.height ?? 0} after the check pinned it to ${width}x${height}.`);
      }
      await pause(pollMs);
    }
  } catch (error) {
    await unpin();
    throw error;
  }
}

/** The page targets `http://127.0.0.1:<port>/json/list` lists, as `[{ id, url, title }]`, or null when nothing answers. */
export async function pageTargets(port, timeoutMs = 1500) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const targets = await response.json();
    return targets.filter((entry) => entry.type === 'page').map(({ id, url = '', title = '' }) => ({ id, url, title }));
  } catch {
    return null;
  }
}

/**
 * The browsers a host app runs its embedded views in, as
 * `[{ profile, dir, port, at, targets }]`, oldest first. `profilesRoot` holds
 * one profile folder per browser, with its `DevToolsActivePort` in the folder
 * itself or in its `EBWebView` folder, as WebView2 writes it. Only a browser
 * whose debugging port answers is listed, with the page targets it lists at
 * `/json/list`: a folder left behind by a browser that is gone is skipped.
 *
 * A check takes this list just before it sends the prompt that opens a view,
 * and passes it to `waitForEmbeddedView` as `before`.
 */
export async function embeddedViews(profilesRoot, { timeoutMs = 1500 } = {}) {
  let entries;
  try {
    entries = readdirSync(profilesRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const views = await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
    const folder = path.join(profilesRoot, entry.name);
    for (const dir of [path.join(folder, 'EBWebView'), folder]) {
      const found = readDevToolsPort(dir);
      if (!found) continue;
      const targets = await pageTargets(found.port, timeoutMs);
      return targets ? { profile: entry.name, dir, port: found.port, at: found.at, targets } : null;
    }
    return null;
  }));
  return views.filter(Boolean).sort((first, second) => first.at - second.at);
}

/** One line on each view browser and its page targets, for an error or a note. */
export function describeEmbeddedViews(views) {
  if (!views?.length) return 'no view browser answered';
  const clip = (text, length) => (text.length > length ? `${text.slice(0, length - 3)}...` : text);
  return views.map((view) => {
    const count = `${view.targets.length} page${view.targets.length === 1 ? '' : 's'}`;
    const pages = view.targets.map((entry) => `${entry.id.slice(0, 8)} "${clip(entry.title, 40)}" ${clip(entry.url, 100)}`);
    return `${view.profile} on port ${view.port}, ${count}${pages.length ? `: ${pages.join(', ')}` : ''}`;
  }).join('; ');
}

/** Thrown by `waitForEmbeddedView` when no view opened; `before` and `after` hold what it saw. */
export class EmbeddedViewError extends Error {
  constructor(message, { before = [], after = [] } = {}) {
    super(message);
    this.name = 'EmbeddedViewError';
    this.before = before;
    this.after = after;
  }
}

const targetIds = new WeakMap();

/** The DevTools target id of a Playwright page, which stays the same when the page loads another document. */
async function targetIdOf(page) {
  if (targetIds.has(page)) return targetIds.get(page);
  const session = await page.context().newCDPSession(page);
  try {
    const { targetInfo } = await session.send('Target.getTargetInfo');
    targetIds.set(page, targetInfo.targetId);
    return targetInfo.targetId;
  } finally {
    await session.detach().catch(() => {});
  }
}

/**
 * Waits for the embedded view a prompt opens in a host app, and returns
 * `{ page, browser, profile, port, targetId, url, how }`.
 *
 * A host app can open a new view in a browser of its own, with a new profile
 * folder, or as another page target in a view browser it already runs, and it
 * can load the view again in a page it already has. So the new view is found
 * by its page target, never by its folder. `before` is what `embeddedViews`
 * listed just before the prompt was sent. A page target counts when it shows
 * the subject (`isSubject` runs inside the page, through `page.evaluate`, and
 * returns true) and:
 *
 * - it was not in `before`: `how` is `'new-browser'` when its browser was not
 *   there either, and `'new-page'` when the browser was already running;
 * - it was in `before` and loaded its document after `since`, when the check
 *   gives `since`: `how` is `'reloaded'`;
 * - it was in `before`, and the check gives `allowExisting`, as for a stored
 *   conversation whose view the app restores: `how` is `'existing'`.
 *
 * `connections` maps a port to the connection the check holds to that
 * browser; the helper reuses it and adds the ones it makes. Close them only
 * once the app has stopped, because closing a connection to a running host app
 * can close the view or the app. When no view opens within `timeoutMs`, it
 * throws an `EmbeddedViewError` that names `name` and lists the browsers and
 * page targets it saw before and after, so a view that never opened can be
 * told apart from one that opened where nobody looked.
 */
export async function waitForEmbeddedView({
  chromium,
  profilesRoot,
  before = [],
  isSubject,
  since = null,
  allowExisting = false,
  connections = new Map(),
  name = 'The embedded view',
  timeoutMs = 120000,
  pollMs = 1000,
  log = () => {},
} = {}) {
  if (typeof chromium?.connectOverCDP !== 'function' || !profilesRoot || typeof isSubject !== 'function') {
    throw new TypeError('waitForEmbeddedView needs chromium from playwright-core, profilesRoot, and isSubject.');
  }
  const known = new Set(before.flatMap((view) => view.targets.map((entry) => `${view.port}/${entry.id}`)));
  const knownPorts = new Set(before.map((view) => view.port));
  const deadline = Date.now() + timeoutMs;

  /** The connection to the browser on `port`, made once and kept in `connections`. */
  async function browserOn(port) {
    const held = connections.get(port);
    if (held?.isConnected()) return held;
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (browser) connections.set(port, browser);
    return browser;
  }

  /** The Playwright page of a page target, or null while the connection does not show it yet. */
  async function pageOf(browser, id) {
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      if (page.isClosed()) continue;
      if ((await targetIdOf(page).catch(() => null)) === id) return page;
    }
    return null;
  }

  const shows = (page) => page.evaluate(isSubject).then(Boolean, () => false);
  let after = before;
  for (;;) {
    after = await embeddedViews(profilesRoot);
    const candidates = after
      .flatMap((view) => view.targets.map((entry) => ({ view, entry, fresh: !known.has(`${view.port}/${entry.id}`) })))
      .filter((candidate) => candidate.fresh || since !== null || allowExisting)
      .sort((first, second) => Number(second.fresh) - Number(first.fresh));
    for (const { view, entry, fresh } of candidates) {
      const browser = await browserOn(view.port);
      const page = browser && (await pageOf(browser, entry.id));
      if (!page) continue;
      let how = fresh ? (knownPorts.has(view.port) ? 'new-page' : 'new-browser') : null;
      if (!fresh && since !== null) {
        const loadedAt = await page.evaluate('performance.timeOrigin').catch(() => 0);
        if (loadedAt >= since) how = 'reloaded';
      }
      if (!how && allowExisting) how = 'existing';
      if (!how || !(await shows(page))) continue;
      log(`${name} showed in ${how === 'new-browser' ? 'a new view browser' : 'the view browser'} ${view.profile} on port ${view.port}, page ${entry.id.slice(0, 8)} (${how}).`);
      return { page, browser, profile: view.profile, port: view.port, targetId: entry.id, url: page.url(), how };
    }
    if (Date.now() >= deadline) break;
    await pause(pollMs);
  }
  const message = `${name} did not open within ${Math.round(timeoutMs / 1000)} seconds. Before: ${describeEmbeddedViews(before)}. After: ${describeEmbeddedViews(after)}.`;
  log(message);
  throw new EmbeddedViewError(message, { before, after });
}

/** What `attachHostApp` has seen while no debugging port file was written since the launch. */
const NO_PORT_FILE = 'no DevToolsActivePort written after the launch';

/**
 * Holds a check's hold on a desktop host app's own interface, over the
 * Chrome DevTools Protocol, for a whole run.
 *
 * A host app can replace its interface page after the page first showed its
 * controls, restart the browser behind it on a new port, or quit and start
 * again, as an app does to apply an update. A check that keeps the first page
 * it found then fails at random with "Target page, context or browser has
 * been closed". `page()` always yields the live interface page instead: it
 * reads `DevToolsActivePort` again, connects again when the connection
 * dropped or the port changed, and finds the page again when the one it held
 * closed. It accepts a page only once that same page has passed `ready` for
 * `settleMs`. `step(fn)` runs `fn(page)`, and runs it once more on the next
 * live page when its page closed under it.
 *
 * A start of the app can also come up with no debugging port at all, as when
 * the browser of the instance just closed still held the profile folder, or
 * when the app starts itself again without the check's environment. Such a
 * start never opens a port, however long the wait. Given `launch`, the hold
 * launches the app again instead of waiting that start out.
 *
 * Options:
 * - `chromium`: `chromium` from the check's own `playwright-core`.
 * - `profileDir`: the profile folder of the app's interface browser, which holds `DevToolsActivePort`.
 * - `since`: when the app was launched. An older `DevToolsActivePort` is ignored.
 * - `urlPrefix`: the start of the interface page's URL.
 * - `ready`: runs inside a page, through `page.evaluate`, and returns true once the controls the check needs are there.
 * - `isRunning`: optional, returns (or resolves to) whether the app's process runs. With it, an app that quit
 *   and did not start again within `quitAfterMs` ends the wait with a `HostAppQuitError`.
 * - `launch`: optional, the check's own async function that closes the app and starts it again with a
 *   debugging port, keeping this hold. With it, an app that has run for `portWaitMs` with no debugging
 *   port that answers is launched again. One wait uses at most `launchAttempts` launches, counting the
 *   one before it, and each launch gets `timeoutMs` to show the controls.
 * - `name` and `waitingFor`: how errors and events name the app and what `ready` waits for,
 *   such as `'The Acme Desktop app'` and `'its conversation list'`.
 * - `settleMs`, `timeoutMs`, `quitAfterMs`, `pollMs`, and `log(line)`. A `log` that prints its lines
 *   puts them in the run's log.
 *
 * `events` holds a sentence for each time the app replaced its page,
 * restarted its browser, quit and started again, or was launched again; a
 * check passes each one to `ctx.note`. `release()` closes every connection it
 * made: call it only once the app has stopped, because closing a connection
 * to a running host app can close the app.
 */
export function attachHostApp({
  chromium,
  profileDir,
  since = 0,
  urlPrefix,
  ready,
  isRunning = null,
  launch = null,
  launchAttempts = 3,
  portWaitMs = 45000,
  name = 'The host app',
  waitingFor = 'the controls the check needs',
  settleMs = 1500,
  timeoutMs = 120000,
  quitAfterMs = 90000,
  pollMs = 500,
  log = () => {},
} = {}) {
  if (typeof chromium?.connectOverCDP !== 'function') throw new TypeError('attachHostApp needs chromium from playwright-core.');
  if (!profileDir || !urlPrefix || typeof ready !== 'function') throw new TypeError('attachHostApp needs profileDir, urlPrefix, and ready.');
  if (launch !== null && typeof launch !== 'function') throw new TypeError('attachHostApp takes launch as a function.');
  let launchedAt = since;
  let browser = null;
  let port = null;
  let current = null;
  let finding = null;
  const connections = [];
  const events = [];

  const isReady = (page) => page.evaluate(ready).then(Boolean, () => false);

  /** Connects to the browser on `found.port`, unless the live connection is already to it. */
  async function connectTo(found) {
    if (browser?.isConnected() && port === found.port) return true;
    if (!(await devToolsVersion(found.port, 1500))) return false;
    const next = await chromium.connectOverCDP(`http://127.0.0.1:${found.port}`).catch(() => null);
    if (!next) return false;
    connections.push(next);
    browser = next;
    port = found.port;
    return true;
  }

  /** What the profile folder shows of the browser behind an app that has no debugging port. */
  function browserLock() {
    const lock = profileLock(profileDir);
    if (!lock) return 'its profile folder has no browser lock';
    return `the browser lock in its profile folder is from ${lock.at < launchedAt ? 'before' : 'after'} the launch`;
  }

  /** Looks for the interface page until one has stayed ready for `settleMs`. */
  async function find() {
    let lost = null;
    if (current) lost = !browser?.isConnected() ? 'browser' : current.isClosed() ? 'page' : 'reloaded';
    current = null;
    let deadline = Date.now() + timeoutMs;
    let launches = 1;
    let portlessAt = null;
    let quitAt = null;
    let quit = false;
    let candidate = null;
    let readyAt = 0;
    let seen = NO_PORT_FILE;
    while (Date.now() < deadline) {
      if (isRunning && !(await isRunning())) {
        quit = true;
        quitAt ??= Date.now();
        candidate = null;
        portlessAt = null;
        if (Date.now() - quitAt >= quitAfterMs) {
          const during = lost ? ' during the run' : '';
          throw new HostAppQuitError(`${name} quit${during} and did not start again within ${Math.round(quitAfterMs / 1000)} seconds.`);
        }
        seen = 'the app is not running';
        await pause(pollMs);
        continue;
      }
      quitAt = null;
      const lookedAt = Date.now();
      const found = readDevToolsPort(profileDir, launchedAt);
      if (!found || !(await connectTo(found))) {
        candidate = null;
        seen = found ? `a debugging port, ${found.port}, that does not answer` : NO_PORT_FILE;
        portlessAt ??= lookedAt;
        if (launch && launches < launchAttempts && Date.now() - portlessAt >= portWaitMs) {
          const how = quit ? 'quit and started again without a debugging port' : lost ? 'lost its debugging port' : 'started without a debugging port';
          events.push(`${name} ${how} (${browserLock()}), so the check launched it again.`);
          log(events.at(-1));
          const at = Date.now();
          await launch();
          launchedAt = at;
          launches += 1;
          portlessAt = null;
          quit = false;
          lost = null;
          deadline = Date.now() + timeoutMs;
          continue;
        }
      } else {
        portlessAt = null;
        const pages = browser.contexts().flatMap((context) => context.pages()).filter((page) => !page.isClosed() && page.url().startsWith(urlPrefix));
        let shown = null;
        for (const page of pages) {
          if (await isReady(page)) {
            shown = page;
            break;
          }
        }
        if (!shown) {
          candidate = null;
          seen = pages.length > 0 ? `${pages.length} page${pages.length === 1 ? '' : 's'} at ${urlPrefix}, none showing ${waitingFor}` : `no page at ${urlPrefix}`;
        } else if (shown !== candidate) {
          candidate = shown;
          readyAt = Date.now();
        } else if (Date.now() - readyAt >= settleMs && browser.isConnected()) {
          current = shown;
          const what = quit ? 'quit and started again' : {
            browser: 'restarted the browser behind its interface',
            page: 'replaced its interface page',
            reloaded: 'reloaded its interface page',
          }[lost];
          if (what) {
            events.push(`${name} ${what}, so the check attached to it again.`);
            log(events.at(-1));
          }
          log(`${name} shows ${waitingFor}, on the debugging port ${port}.`);
          return current;
        }
      }
      await pause(pollMs);
    }
    const tried = launches > 1 ? ` in ${launches} launches` : '';
    const lock = portlessAt !== null ? `; ${browserLock()}` : '';
    throw new Error(`${name} never showed ${waitingFor}${tried}: ${seen}${lock}.`);
  }

  /** Looks again, sharing one search between callers. */
  function refresh() {
    finding ??= find().finally(() => {
      finding = null;
    });
    return finding;
  }

  /** The live interface page. */
  async function page() {
    if (!finding && current && !current.isClosed() && browser?.isConnected()) return current;
    return refresh();
  }

  /**
   * Runs `fn(page)` on the live page. When the page closed under it, runs it
   * once more on the next live page. A step that sends or creates something,
   * and so must not run twice, takes `{ retry: false }`.
   */
  async function step(fn, { retry = true } = {}) {
    const first = await page();
    try {
      return await fn(first);
    } catch (error) {
      if (!retry || !isClosedError(error)) throw error;
      log(`${name} closed its interface page under a step, so the step runs once more.`);
      if (current === first) await refresh();
      const next = await page();
      try {
        return await fn(next);
      } catch (again) {
        if (!isClosedError(again)) throw again;
        throw new Error(`${name} closed its interface page under the same step twice: ${again.message}`, { cause: again });
      }
    }
  }

  /** Closes every connection this hold made. Call it only once the app has stopped. */
  async function release() {
    const all = connections.splice(0);
    browser = null;
    port = null;
    current = null;
    await Promise.all(all.map((connection) => Promise.race([connection.close().catch(() => {}), pause(5000)])));
  }

  return {
    page,
    step,
    release,
    events,
    get browser() {
      return browser;
    },
    get port() {
      return port;
    },
  };
}
