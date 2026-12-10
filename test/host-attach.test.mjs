import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HostAppQuitError, attachHostApp, devToolsVersion, isClosedError, readDevToolsPort } from '../lib/check-kit.mjs';

const CLOSED = 'page.evaluate: Target page, context or browser has been closed';
const URL_PREFIX = 'http://app.localhost';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let base;
const servers = [];

before(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'auto-check-attach-'));
});

after(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  rmSync(base, { recursive: true, force: true });
});

/** A loopback server that answers /json/version, as a browser's debugging port does. */
async function debuggingPort() {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ Browser: 'Edg/1.0.0.0', 'Protocol-Version': '1.3' }));
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

function profile() {
  return mkdtempSync(path.join(base, 'EBWebView-'));
}

function writePort(dir, port) {
  writeFileSync(path.join(dir, 'DevToolsActivePort'), `${port}\n/devtools/browser/0000\n`);
}

/** A page as Playwright shows it: a URL, whether it closed, and evaluate. */
function fakePage(id, { ready = true, url = `${URL_PREFIX}/` } = {}) {
  const page = {
    id,
    closed: false,
    ready,
    url: () => url,
    isClosed: () => page.closed,
    evaluate: async () => {
      if (page.closed) throw new Error(CLOSED);
      return page.ready;
    },
  };
  return page;
}

/** A connection over the DevTools Protocol, holding one context of pages. */
function fakeBrowser(pages = []) {
  const browser = {
    connected: true,
    pages,
    closedByCheck: false,
    isConnected: () => browser.connected,
    contexts: () => [{ pages: () => browser.pages }],
    close: async () => {
      browser.closedByCheck = true;
      browser.connected = false;
    },
  };
  return browser;
}

/** `chromium` with connectOverCDP answering from `byPort`, recording each URL. */
function fakeChromium(byPort) {
  const chromium = {
    urls: [],
    connectOverCDP: async (url) => {
      chromium.urls.push(url);
      const port = Number(new URL(url).port);
      if (!byPort.has(port)) throw new Error(`browserType.connectOverCDP: connect ECONNREFUSED 127.0.0.1:${port}`);
      return byPort.get(port);
    },
  };
  return chromium;
}

const QUICK = { settleMs: 120, pollMs: 20, timeoutMs: 4000, quitAfterMs: 400, name: 'The Acme Desktop app', waitingFor: 'its conversation list' };

test('isClosedError knows the errors of a page, context, or browser that went away', () => {
  assert.equal(isClosedError(new Error(CLOSED)), true);
  assert.equal(isClosedError(new Error('locator.click: Target closed')), true);
  assert.equal(isClosedError(new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation')), true);
  assert.equal(isClosedError(new Error('The model menu showed no item that could be read.')), false);
  assert.equal(isClosedError(null), false);
});

test('readDevToolsPort reads the port and ignores a file written before the launch', async () => {
  const dir = profile();
  assert.equal(readDevToolsPort(dir), null);
  writePort(dir, 51234);
  assert.equal(readDevToolsPort(dir).port, 51234);
  const old = new Date(Date.now() - 60000);
  utimesSync(path.join(dir, 'DevToolsActivePort'), old, old);
  assert.equal(readDevToolsPort(dir, Date.now() - 1000), null);
  writeFileSync(path.join(dir, 'DevToolsActivePort'), 'not a port\n');
  assert.equal(readDevToolsPort(dir), null);
  assert.deepEqual(await devToolsVersion(await debuggingPort(), 1000), { Browser: 'Edg/1.0.0.0', 'Protocol-Version': '1.3' });
});

test('attachHostApp does not keep a start-up page that closes a moment after it shows the controls', async () => {
  const dir = profile();
  const port = await debuggingPort();
  writePort(dir, port);
  const first = fakePage('start-up');
  const next = fakePage('interface');
  const browser = fakeBrowser([first]);
  setTimeout(() => {
    first.closed = true;
    browser.pages.push(next);
  }, 50);
  const attached = attachHostApp({ chromium: fakeChromium(new Map([[port, browser]])), profileDir: dir, urlPrefix: URL_PREFIX, ready: () => true, ...QUICK });
  assert.equal((await attached.page()).id, 'interface');
  assert.deepEqual(attached.events, []);
});

test('attachHostApp finds the interface page again when the app replaces it after its controls showed', async () => {
  const dir = profile();
  const port = await debuggingPort();
  writePort(dir, port);
  const first = fakePage('first');
  const second = fakePage('second');
  const browser = fakeBrowser([fakePage('other', { url: 'https://example.com/' }), first]);
  const attached = attachHostApp({ chromium: fakeChromium(new Map([[port, browser]])), profileDir: dir, urlPrefix: URL_PREFIX, ready: () => true, ...QUICK });
  assert.equal((await attached.page()).id, 'first');

  let calls = 0;
  const value = await attached.step(async (page) => {
    calls += 1;
    if (page === first) {
      first.closed = true;
      browser.pages.push(second);
      throw new Error(CLOSED);
    }
    return page.id;
  });
  assert.equal(value, 'second');
  assert.equal(calls, 2);
  assert.equal((await attached.page()).id, 'second');
  assert.equal(attached.events.length, 1);
  assert.match(attached.events[0], /^The Acme Desktop app replaced its interface page/);
});

test('attachHostApp connects again when the app restarts its interface browser on a new port', async () => {
  const dir = profile();
  const oldPort = await debuggingPort();
  const newPort = await debuggingPort();
  writePort(dir, oldPort);
  const before = fakeBrowser([fakePage('before')]);
  const afterRestart = fakeBrowser([fakePage('after')]);
  const chromium = fakeChromium(new Map([[oldPort, before], [newPort, afterRestart]]));
  const attached = attachHostApp({ chromium, profileDir: dir, urlPrefix: URL_PREFIX, ready: () => true, ...QUICK });
  assert.equal((await attached.page()).id, 'before');

  before.connected = false;
  before.pages[0].closed = true;
  writePort(dir, newPort);
  assert.equal((await attached.page()).id, 'after');
  assert.deepEqual(chromium.urls, [`http://127.0.0.1:${oldPort}`, `http://127.0.0.1:${newPort}`]);
  assert.equal(attached.port, newPort);
  assert.match(attached.events[0], /^The Acme Desktop app restarted the browser behind its interface/);

  await attached.release();
  assert.equal(before.closedByCheck, true);
  assert.equal(afterRestart.closedByCheck, true);
});

test('attachHostApp waits while the app quits and starts again, as it does to apply an update', async () => {
  const dir = profile();
  const oldPort = await debuggingPort();
  const newPort = await debuggingPort();
  writePort(dir, oldPort);
  const before = fakeBrowser([fakePage('before')]);
  const afterRestart = fakeBrowser([fakePage('after')]);
  let running = true;
  const attached = attachHostApp({
    chromium: fakeChromium(new Map([[oldPort, before], [newPort, afterRestart]])),
    profileDir: dir,
    urlPrefix: URL_PREFIX,
    ready: () => true,
    isRunning: () => running,
    ...QUICK,
  });
  assert.equal((await attached.page()).id, 'before');

  running = false;
  before.connected = false;
  before.pages[0].closed = true;
  setTimeout(() => {
    writePort(dir, newPort);
    running = true;
  }, 150);
  const value = await attached.step(async (page) => page.id);
  assert.equal(value, 'after');
  assert.match(attached.events[0], /^The Acme Desktop app quit and started again/);
});

test('attachHostApp says the app quit when it does not start again', async () => {
  const dir = profile();
  const port = await debuggingPort();
  writePort(dir, port);
  const browser = fakeBrowser([fakePage('only')]);
  let running = true;
  const attached = attachHostApp({ chromium: fakeChromium(new Map([[port, browser]])), profileDir: dir, urlPrefix: URL_PREFIX, ready: () => true, isRunning: () => running, ...QUICK });
  await attached.page();

  running = false;
  browser.connected = false;
  browser.pages[0].closed = true;
  await assert.rejects(attached.step(async (page) => page.id), (error) => {
    assert.ok(error instanceof HostAppQuitError);
    assert.match(error.message, /^The Acme Desktop app quit during the run and did not start again within 0 seconds\.$/);
    return true;
  });
});

test('attachHostApp names what it last saw when the controls never show', async () => {
  const dir = profile();
  const port = await debuggingPort();
  writePort(dir, port);
  const attached = attachHostApp({
    chromium: fakeChromium(new Map([[port, fakeBrowser([fakePage('waiting', { ready: false })])]])),
    profileDir: dir,
    urlPrefix: URL_PREFIX,
    ready: () => true,
    ...QUICK,
    timeoutMs: 300,
  });
  await assert.rejects(attached.page(), /^Error: The Acme Desktop app never showed its conversation list: 1 page at http:\/\/app\.localhost, none showing its conversation list\.$/);
});

test('a step that fails for another reason, or must not run twice, runs once', async () => {
  const dir = profile();
  const port = await debuggingPort();
  writePort(dir, port);
  const first = fakePage('first');
  const browser = fakeBrowser([first]);
  const attached = attachHostApp({ chromium: fakeChromium(new Map([[port, browser]])), profileDir: dir, urlPrefix: URL_PREFIX, ready: () => true, ...QUICK });

  let calls = 0;
  await assert.rejects(attached.step(async () => {
    calls += 1;
    throw new Error('The model menu showed no item that could be read.');
  }), /no item that could be read/);
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(attached.step(async () => {
    calls += 1;
    first.closed = true;
    browser.pages.push(fakePage('second'));
    throw new Error(CLOSED);
  }, { retry: false }), /has been closed/);
  assert.equal(calls, 1);
  await pause(10);
  assert.equal((await attached.page()).id, 'second');
});
