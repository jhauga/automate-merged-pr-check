import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { EmbeddedViewError, describeEmbeddedViews, embeddedViews, waitForEmbeddedView } from '../lib/check-kit.mjs';

const SUBJECT_URL = 'http://127.0.0.1:61000/canvas/demo-app/index.html';
const QUICK = { pollMs: 20, timeoutMs: 3000 };
const isDemoApp = () => document.title === 'Demo App';

let base;
const servers = [];

before(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'auto-check-views-'));
});

after(async () => {
  for (const server of servers) server.closeAllConnections();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  rmSync(base, { recursive: true, force: true });
});

/**
 * A browser behind an embedded view, as the host app runs it: a debugging
 * port that answers /json/version and /json/list from `targets`, which a test
 * changes as the app would open, load, or close a view.
 */
async function viewBrowser(targets = []) {
  const browser = { targets, port: 0 };
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/json/list') {
      response.end(JSON.stringify(browser.targets.map(({ id, type = 'page', url, title = '' }) => ({ id, type, url, title }))));
    } else {
      response.end(JSON.stringify({ Browser: 'Edg/1.0.0.0', 'Protocol-Version': '1.3' }));
    }
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser.port = server.address().port;
  return browser;
}

/** A folder under `root` for one view browser, holding its port in `EBWebView`, as WebView2 writes it. */
function profileFor(root, name, port) {
  const dir = path.join(root, name, 'EBWebView');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'DevToolsActivePort'), `${port}\n/devtools/browser/0000\n`);
  return dir;
}

/** A page target that shows the subject, or another view, loaded at `loadedAt`. */
const target = (id, { subject = true, loadedAt = 1000, url = SUBJECT_URL, title = subject ? 'Demo App' : 'Other' } = {}) => ({ id, url, title, subject, loadedAt });

/**
 * `chromium` whose connectOverCDP answers with the pages of the view browser
 * on that port. Each page answers Target.getTargetInfo with its own target
 * id, `performance.timeOrigin` with when it loaded, and the check's
 * `isSubject` with whether it shows the subject.
 */
function fakeChromium(browsers) {
  const chromium = { connected: [] };
  chromium.connectOverCDP = async (url) => {
    const port = Number(new URL(url).port);
    const view = browsers.find((candidate) => candidate.port === port);
    if (!view) throw new Error(`browserType.connectOverCDP: connect ECONNREFUSED 127.0.0.1:${port}`);
    chromium.connected.push(port);
    const pages = new Map();
    const pageOf = (entry) => {
      if (!pages.has(entry.id)) {
        const page = {
          url: () => entry.url,
          isClosed: () => !view.targets.includes(entry),
          evaluate: async (fn) => (typeof fn === 'string' ? entry.loadedAt : entry.subject),
          context: () => ({
            newCDPSession: async () => ({
              send: async (method) => {
                assert.equal(method, 'Target.getTargetInfo');
                return { targetInfo: { targetId: entry.id, type: 'page', url: entry.url } };
              },
              detach: async () => {},
            }),
          }),
        };
        pages.set(entry.id, page);
      }
      return pages.get(entry.id);
    };
    return {
      isConnected: () => true,
      contexts: () => [{ pages: () => view.targets.map(pageOf) }],
    };
  };
  return chromium;
}

test('embeddedViews lists each view browser that answers, with its page targets', async () => {
  const root = mkdtempSync(path.join(base, 'root-'));
  const first = await viewBrowser([target('AAAA1111'), { id: 'WORKER01', type: 'service_worker', url: 'http://127.0.0.1:61000/sw.js' }]);
  profileFor(root, 'demo-canvas-one', first.port);
  const gone = await viewBrowser();
  profileFor(root, 'demo-canvas-stale', gone.port);
  servers.at(-1).close();
  mkdirSync(path.join(root, 'demo-canvas-empty'));
  writeFileSync(path.join(root, 'not-a-folder.txt'), '');

  const views = await embeddedViews(root);
  assert.equal(views.length, 1);
  assert.equal(views[0].profile, 'demo-canvas-one');
  assert.equal(views[0].port, first.port);
  assert.deepEqual(views[0].targets, [{ id: 'AAAA1111', url: SUBJECT_URL, title: 'Demo App' }]);
  assert.deepEqual(await embeddedViews(path.join(root, 'missing')), []);
});

test('waitForEmbeddedView finds a second view that opens as a new page in a browser already running', async () => {
  const root = mkdtempSync(path.join(base, 'root-'));
  const stored = target('STORED01');
  const running = await viewBrowser([stored]);
  profileFor(root, 'demo-canvas-one', running.port);
  const chromium = fakeChromium([running]);
  const views = await embeddedViews(root);
  setTimeout(() => running.targets.push(target('TEMP0001')), 60);

  const connections = new Map();
  const found = await waitForEmbeddedView({ chromium, profilesRoot: root, before: views, isSubject: isDemoApp, connections, ...QUICK });
  assert.equal(found.how, 'new-page');
  assert.equal(found.targetId, 'TEMP0001');
  assert.equal(found.profile, 'demo-canvas-one');
  assert.equal(found.port, running.port);
  assert.equal(found.url, SUBJECT_URL);
  assert.equal(connections.get(running.port), found.browser);
  assert.deepEqual(chromium.connected, [running.port]);
});

test('waitForEmbeddedView finds a view that opens in a new browser, and passes over another view', async () => {
  const root = mkdtempSync(path.join(base, 'root-'));
  const running = await viewBrowser([target('STORED01')]);
  profileFor(root, 'demo-canvas-one', running.port);
  const opened = await viewBrowser([]);
  const chromium = fakeChromium([running, opened]);
  const views = await embeddedViews(root);
  setTimeout(() => {
    running.targets.push(target('OTHER001', { subject: false, url: 'http://127.0.0.1:61000/canvas/other/index.html' }));
    profileFor(root, 'demo-canvas-two', opened.port);
    opened.targets.push(target('TEMP0001'));
  }, 60);

  const found = await waitForEmbeddedView({ chromium, profilesRoot: root, before: views, isSubject: isDemoApp, ...QUICK });
  assert.equal(found.how, 'new-browser');
  assert.equal(found.targetId, 'TEMP0001');
  assert.equal(found.profile, 'demo-canvas-two');
});

test('waitForEmbeddedView takes a view that was there before only when it loaded again after since, or with allowExisting', async () => {
  const root = mkdtempSync(path.join(base, 'root-'));
  const stored = target('STORED01', { loadedAt: 1000 });
  const running = await viewBrowser([stored]);
  profileFor(root, 'demo-canvas-one', running.port);
  const chromium = fakeChromium([running]);
  const views = await embeddedViews(root);

  await assert.rejects(
    waitForEmbeddedView({ chromium, profilesRoot: root, before: views, isSubject: isDemoApp, since: 5000, pollMs: 20, timeoutMs: 150 }),
    EmbeddedViewError,
  );
  const existing = await waitForEmbeddedView({ chromium, profilesRoot: root, before: views, isSubject: isDemoApp, allowExisting: true, ...QUICK });
  assert.equal(existing.how, 'existing');
  assert.equal(existing.targetId, 'STORED01');

  setTimeout(() => {
    stored.loadedAt = 6000;
  }, 60);
  const reloaded = await waitForEmbeddedView({ chromium, profilesRoot: root, before: views, isSubject: isDemoApp, since: 5000, ...QUICK });
  assert.equal(reloaded.how, 'reloaded');
  assert.equal(reloaded.targetId, 'STORED01');
});

test('waitForEmbeddedView names the browsers and page targets it saw before and after when no view opens', async () => {
  const root = mkdtempSync(path.join(base, 'root-'));
  const running = await viewBrowser([target('STORED01')]);
  profileFor(root, 'demo-canvas-one', running.port);
  const chromium = fakeChromium([running]);
  const views = await embeddedViews(root);
  running.targets.push(target('OTHER001', { subject: false, url: 'http://127.0.0.1:61000/canvas/other/index.html' }));

  const error = await waitForEmbeddedView({
    chromium,
    profilesRoot: root,
    before: views,
    isSubject: isDemoApp,
    name: 'The Demo App canvas',
    pollMs: 20,
    timeoutMs: 120,
  }).catch((caught) => caught);
  assert.ok(error instanceof EmbeddedViewError);
  assert.equal(error.before, views);
  assert.equal(error.after[0].targets.length, 2);
  const listed = `demo-canvas-one on port ${running.port}`;
  assert.equal(
    error.message,
    `The Demo App canvas did not open within 0 seconds. Before: ${listed}, 1 page: STORED01 "Demo App" ${SUBJECT_URL}. After: ${listed}, 2 pages: STORED01 "Demo App" ${SUBJECT_URL}, OTHER001 "Other" http://127.0.0.1:61000/canvas/other/index.html.`,
  );
  assert.equal(describeEmbeddedViews([]), 'no view browser answered');
  await assert.rejects(waitForEmbeddedView({ chromium, profilesRoot: root }), /waitForEmbeddedView needs chromium from playwright-core, profilesRoot, and isSubject\./);
});
