// Run after npm run build:android. Exercise the built UI with simulated Capacitor callbacks.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boldCards } from '../cloudflare/feedback-worker/src/bold-cards.js';
import { hardcoreCards } from '../cloudflare/feedback-worker/src/hardcore-cards.js';
import { latestReleaseApiUrl, releaseApkName } from '../src/lib/appRelease.js';
import { fileURLToPath } from 'node:url';

const browser = await chromium.launch({ executablePath: process.env.UI_BROWSER_PATH });
const catalogKey = 'enmegsosem.catalog.v1';
const cards = [
  { ...boldCards[0], text: 'a mentett tesztpakli lapja' },
  hardcoreCards[0],
];
const tag = 'v9.0.0';
const apkUrl = `https://github.com/MKristof64/Jatek/releases/download/${tag}/${releaseApkName}`;
const digest = 'b'.repeat(64);
const release = {
  tag_name: tag,
  html_url: `https://github.com/MKristof64/Jatek/releases/tag/${tag}`,
  assets: [{ name: releaseApkName, digest: 'sha256:' + digest, browser_download_url: apkUrl }],
};

function installBridge() {
  const callbacks = new Map();
  window.androidBridge = {};
  window.installs = [];
  window.emit = (event, data) => callbacks.get(event)?.(data);
  window.Capacitor = {
    PluginHeaders: Object.entries({
      App: ['getInfo', 'minimizeApp'],
      AppUpdater: ['getInstallState', 'downloadAndInstall'],
      ScreenOrientation: ['lock', 'unlock'],
    }).map(([name, methods]) => ({
      name,
      methods: [...methods, 'addListener', 'removeListener'].map((method) => ({
        name: method, rtype: method === 'addListener' ? 'callback' : 'promise',
      })),
    })),
    nativeCallback(plugin, method, options, fn) {
      callbacks.set(options.eventName, fn);
      return options.eventName;
    },
    async nativePromise(plugin, method, options) {
      if (method === 'getInfo') return { version: '1.3.2' };
      if (method === 'getInstallState') return { status: 'idle' };
      if (method === 'downloadAndInstall') {
        window.installs.push(options);
        window.emit('downloadProgress', { percent: 42 });
        return new Promise((resolve, reject) => {
          window.interrupt = () => reject({ code: 'DOWNLOAD_FAILED' });
          window.confirm = () => resolve({ status: 'pending-confirmation', version: options.version });
        });
      }
    },
  };
}

try {
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  let releaseChecks = 0;
  let catalog = cards;
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(installBridge);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://localhost' && /^\/(?:assets\/|icons\/|fonts\/|$)/.test(url.pathname)) {
      return route.fulfill({ path: fileURLToPath(new URL('../dist' + (url.pathname === '/' ? '/index.html' : url.pathname), import.meta.url)) });
    }
    const headers = { 'Access-Control-Allow-Origin': 'https://localhost' };
    if (url.href === latestReleaseApiUrl) {
      releaseChecks += 1;
      return route.fulfill({ headers, json: release });
    }
    if (url.pathname === '/api/cards') {
      return catalog ? route.fulfill({ headers, json: { cards: catalog } }) : route.abort();
    }
    errors.push('Unexpected request: ' + url.origin + url.pathname);
    return route.abort();
  });
  await page.goto('https://localhost/');
  const button = (name) => page.getByRole('button', { name });
  await button(/Frissítés 9/).click();
  const progress = button(/Letöltés 42%/);
  await progress.waitFor();
  assert.ok(await progress.isDisabled());
  await page.evaluate(() => window.interrupt());
  await page.getByText(/A letöltés megszakadt/).waitFor();
  await button(/Újrapróbálom/).click();
  await progress.waitFor();
  await page.evaluate(() => window.confirm());
  await button(/Jóváhagyás/).waitFor();
  const send = (status) => page.evaluate((status) =>
    window.emit('installState', { status, version: '9.0.0' }), status);
  await send('cancelled');
  await button(/Frissítés 9/).click();
  await progress.waitFor();
  await page.evaluate(() => window.confirm());
  await send('installing');
  await button(/Telepítés/).waitFor();
  await send('installed');
  await button(/Frissítve/).waitFor();
  const installs = await page.evaluate(() => window.installs);
  assert.equal(installs.length, 3);
  for (const call of installs) assert.deepEqual(call, { url: apkUrl, version: '9.0.0', sha256: digest });
  assert.equal(context.pages().length, 1);
  assert.equal(page.url(), 'https://localhost/');
  assert.equal(releaseChecks, 1);
  console.log('PASS: simulated interrupted download, retry, confirmation, cancel and install');

  await button('Beállítások').click();
  await button('Paklik frissítése').click();
  await page.getByText(/A paklik naprakészek/).waitFor();
  const cached = () => page.evaluate((key) => localStorage.getItem(key), catalogKey);
  const valid = await cached();
  assert.equal(JSON.parse(valid).length, 2);
  catalog = [cards[0]];
  await button('Paklik frissítése').click();
  await page.getByText(/Nem sikerült frissíteni/).waitFor();
  assert.equal(await cached(), valid);
  catalog = null;
  await page.reload();
  await button('Beállítások').click();
  await button('Paklik frissítése').click();
  await page.getByText(/Nem sikerült frissíteni/).waitFor();
  assert.equal(await cached(), valid);
  await button('Vissza').click();
  await button('Játékosok').click();
  for (const name of ['Anna', 'Bence']) {
    await page.getByPlaceholder('Játékos neve').fill(name);
    await page.getByPlaceholder('Játékos neve').press('Enter');
  }
  await button(/Tovább a módokhoz/).click();
  await page.getByText('Merész', { exact: true }).click();
  await button('Kezdés').click();
  await page.getByText(cards[0].text, { exact: false }).waitFor();
  console.log('PASS: refresh, invalid response, offline restart, cached card in play');

  await page.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, key, {
        get() { throw new DOMException('Storage blocked', 'SecurityError'); },
      });
    }
  });
  await page.reload();
  await button('Játékosok').click();
  await page.getByPlaceholder('Játékos neve').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: storage unavailable, no external browser, no page errors');
} finally {
  await browser.close();
}
