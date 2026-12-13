import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HostAppQuitError, attachHostApp, devToolsVersion, isClosedError, pinView, profileLock, readDevToolsPort, waitForProfileRelease } from '../lib/check-kit.mjs';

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

/** Ends the server on `port`, as when the browser behind that debugging port is gone. */
function stopAnswering(port) {
  const server = servers.find((candidate) => candidate.address()?.port === port);
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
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

test('profileLock and waitForProfileRelease follow the lockfile a browser keeps in its profile folder', async () => {
  const dir = profile();
  assert.equal(profileLock(dir), null);
  assert.equal(await waitForProfileRelease(dir, { timeoutMs: 1000, pollMs: 20 }), true);

  const lockfile = path.join(dir, 'lockfile');
  const started = new Date(Date.now() - 60000);
  writeFileSync(lockfile, '');
  utimesSync(lockfile, started, started);
  assert.ok(Math.abs(profileLock(dir).at - started.getTime()) < 2500);
  assert.equal(await waitForProfileRelease(dir, { timeoutMs: 100, pollMs: 20 }), false);

  setTimeout(() => rmSync(lockfile), 80);
  assert.equal(await waitForProfileRelease(dir, { timeoutMs: 2000, pollMs: 20 }), true);
});

test('attachHostApp names the browser lock when a start with no launch function opens no debugging port', async () => {
  const dir = profile();
  const attached = attachHostApp({
    chromium: fakeChromium(new Map()),
    profileDir: dir,
    since: Date.now(),
    urlPrefix: URL_PREFIX,
    ready: () => true,
    isRunning: () => true,
    ...QUICK,
    timeoutMs: 300,
  });
  await assert.rejects(
    attached.page(),
    /^Error: The Acme Desktop app never showed its conversation list: no DevToolsActivePort written after the launch; its profile folder has no browser lock\.$/,
  );
  assert.deepEqual(attached.events, []);
});

test('attachHostApp launches the app again when its start opened no debugging port', async () => {
  const dir = profile();
  const port = await debuggingPort();
  const old = new Date(Date.now() - 60000);
  writePort(dir, 51234);
  utimesSync(path.join(dir, 'DevToolsActivePort'), old, old);
  const lockfile = path.join(dir, 'lockfile');
  writeFileSync(lockfile, '');
  utimesSync(lockfile, old, old);
  let launches = 0;
  const launch = async () => {
    launches += 1;
    if (launches < 2) return;
    rmSync(lockfile);
    await pause(50);
    writePort(dir, port);
  };
  await launch();
  const attached = attachHostApp({
    chromium: fakeChromium(new Map([[port, fakeBrowser([fakePage('interface')])]])),
    profileDir: dir,
    since: Date.now(),
    urlPrefix: URL_PREFIX,
    ready: () => true,
    isRunning: () => true,
    launch,
    portWaitMs: 100,
    ...QUICK,
    timeoutMs: 1500,
  });
  assert.equal((await attached.page()).id, 'interface');
  assert.equal(launches, 2);
  assert.deepEqual(attached.events, [
    'The Acme Desktop app started without a debugging port (the browser lock in its profile folder is from before the launch), so the check launched it again.',
  ]);
});

test('attachHostApp says how many launches it tried when no start opens a debugging port', async () => {
  const dir = profile();
  const lockfile = path.join(dir, 'lockfile');
  let launches = 0;
  const attached = attachHostApp({
    chromium: fakeChromium(new Map()),
    profileDir: dir,
    since: Date.now(),
    urlPrefix: URL_PREFIX,
    ready: () => true,
    isRunning: () => true,
    launch: async () => {
      launches += 1;
      const later = new Date(Date.now() + 5000);
      writeFileSync(lockfile, '');
      utimesSync(lockfile, later, later);
    },
    launchAttempts: 3,
    portWaitMs: 60,
    ...QUICK,
    timeoutMs: 300,
  });
  await assert.rejects(
    attached.page(),
    /^Error: The Acme Desktop app never showed its conversation list in 3 launches: no DevToolsActivePort written after the launch; the browser lock in its profile folder is from after the launch\.$/,
  );
  assert.equal(launches, 2);
  assert.equal(attached.events.length, 2);
  assert.match(attached.events[0], /\(its profile folder has no browser lock\), so the check launched it again\.$/);
  assert.match(attached.events[1], /\(the browser lock in its profile folder is from after the launch\), so the check launched it again\.$/);
});

test('attachHostApp launches again an app that quit and started again with no debugging port', async () => {
  const dir = profile();
  const oldPort = await debuggingPort();
  const newPort = await debuggingPort();
  writePort(dir, oldPort);
  const before = fakeBrowser([fakePage('before')]);
  const afterLaunch = fakeBrowser([fakePage('after')]);
  let running = true;
  let launches = 0;
  const attached = attachHostApp({
    chromium: fakeChromium(new Map([[oldPort, before], [newPort, afterLaunch]])),
    profileDir: dir,
    urlPrefix: URL_PREFIX,
    ready: () => true,
    isRunning: () => running,
    launch: async () => {
      launches += 1;
      await pause(50);
      writePort(dir, newPort);
    },
    portWaitMs: 100,
    ...QUICK,
  });
  assert.equal((await attached.page()).id, 'before');

  running = false;
  before.connected = false;
  before.pages[0].closed = true;
  await stopAnswering(oldPort);
  setTimeout(() => {
    running = true;
  }, 100);
  assert.equal(await attached.step(async (page) => page.id), 'after');
  assert.equal(launches, 1);
  assert.deepEqual(attached.events, [
    'The Acme Desktop app quit and started again without a debugging port (its profile folder has no browser lock), so the check launched it again.',
  ]);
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

/**
 * A page inside a host app's side panel, `panel` wide and high, with the
 * DevTools session Playwright opens on it. The session records what it is
 * sent, and the page reports the size an override gives it, after `lagMs`.
 */
function panelPage(panel, { lagMs = 0, follows = true } = {}) {
  const sent = [];
  let size = { ...panel };
  const session = {
    detached: false,
    send: async (method, params = {}) => {
      sent.push({ method, params });
      if (method === 'Emulation.setDeviceMetricsOverride' && follows) {
        setTimeout(() => {
          size = { width: params.width, height: params.height };
        }, lagMs);
      }
      if (method === 'Emulation.clearDeviceMetricsOverride') size = { ...panel };
      return {};
    },
    detach: async () => {
      session.detached = true;
    },
  };
  const page = {
    sent,
    session,
    context: () => ({ newCDPSession: async (target) => (target === page ? session : null) }),
    evaluate: async () => ({ width: size.width, height: size.height }),
  };
  return page;
}

test('pinView holds an embedded view at a fixed size and scale until it is unpinned', async () => {
  const page = panelPage({ width: 1727, height: 988 }, { lagMs: 30 });
  const unpin = await pinView(page, { width: 792, height: 988, pollMs: 5 });
  assert.deepEqual(page.sent[0], {
    method: 'Emulation.setDeviceMetricsOverride',
    params: { width: 792, height: 988, deviceScaleFactor: 1, mobile: false },
  });
  assert.deepEqual(await page.evaluate(), { width: 792, height: 988 });
  assert.equal(page.session.detached, false);
  await unpin();
  await unpin();
  assert.deepEqual(page.sent.map((entry) => entry.method), ['Emulation.setDeviceMetricsOverride', 'Emulation.clearDeviceMetricsOverride']);
  assert.equal(page.session.detached, true);
  assert.deepEqual(await page.evaluate(), { width: 1727, height: 988 });
});

test('pinView throws, and lets the view go, when the view never takes the size', async () => {
  const page = panelPage({ width: 1727, height: 988 }, { follows: false });
  await assert.rejects(pinView(page, { width: 792, height: 988, timeoutMs: 60, pollMs: 5 }), /^Error: The embedded view stayed 1727x988 after the check pinned it to 792x988\.$/);
  assert.deepEqual(page.sent.map((entry) => entry.method), ['Emulation.setDeviceMetricsOverride', 'Emulation.clearDeviceMetricsOverride']);
  assert.equal(page.session.detached, true);
  await assert.rejects(pinView(page, { width: 0, height: 988 }), /pinView needs a whole width and height above 0; got 0x988\./);
});
