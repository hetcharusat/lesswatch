// Optional browser regression: requires Playwright + a Chromium installation,
// both frontend dependencies and ffmpeg. No production endpoint is contacted.
// node tests/ui-interactions.cjs
// Set PLAYWRIGHT_MODULE to an existing Playwright package if it is not local.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const media = path.join(root, 'client/tests/ui/fixture.mp4');
const port = 5179;
const origin = `http://127.0.0.1:${port}`;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  let browser;
  let createdMedia = false;
  const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: path.join(root, 'client'), stdio: 'pipe'
  });
  try {
    assert.ok(!fs.existsSync(media), 'Do not overwrite existing fixture media');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x211527:size=640x360:rate=10', '-t', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', media]);
    createdMedia = true;
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(origin + '/tests/ui/')).ok) { ready = true; break; } } catch {} await wait(100); }
    assert.ok(ready, 'Local Vite fixture did not start');
    browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => route.request().url().includes('/api/media/stream/')
      ? route.fulfill({ path: media, contentType: 'video/mp4' }) : route.fulfill({ json: {} }));
    await page.goto(origin + '/tests/ui/');
    await page.waitForSelector('.wchat-feed-content');
    const gap = () => page.locator('.wchat-feed').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    const bottom = async label => { await page.waitForFunction(() => { const el = document.querySelector('.wchat-feed'); return el && el.scrollHeight - el.clientHeight - el.scrollTop < 3; }); console.log('PASS:', label); };
    await bottom('opening a long chat starts at the latest message');
    await page.evaluate(() => window.uiFixture.append()); await bottom('incoming message follows while pinned');
    await page.locator('.wchat-feed').evaluate(el => { el.scrollTop -= 70; }); await wait(80);
    await page.evaluate(() => window.uiFixture.append()); await bottom('incoming message follows within 120px of latest');
    await page.locator('.wchat-feed').evaluate(el => { el.scrollTop = 100; }); await wait(80);
    await page.waitForSelector('.wchat-jump-latest');
    const historyTop = await page.locator('.wchat-feed').evaluate(el => el.scrollTop);
    await page.evaluate(() => window.uiFixture.append()); await wait(150);
    assert.equal(await page.locator('.wchat-feed').evaluate(el => el.scrollTop), historyTop);
    assert.equal(await page.locator('.wchat-new-count').innerText(), '1'); console.log('PASS: history stays put; new-message jump appears');
    await page.getByRole('button', { name: /Jump to latest/ }).click(); await bottom('jump returns to latest');
    await page.waitForSelector('.wchat-jump-latest', { state: 'detached' });
    await page.evaluate(() => window.uiFixture.cappedAppend()); await bottom('bounded history still follows with unchanged message count');
    await page.locator('.wchat-feed').evaluate(el => { el.scrollTop = 10; }); await wait(80);
    await page.evaluate(() => window.uiFixture.append('Sam')); await bottom('own outgoing message returns to latest');
    await page.evaluate(() => window.uiFixture.setOpen(false)); await wait(30);
    await page.evaluate(() => window.uiFixture.append()); await page.evaluate(() => window.uiFixture.setOpen(true)); await bottom('reopening chat returns to latest');
    await page.getByRole('button', { name: /Users \(/ }).click(); await page.evaluate(() => window.uiFixture.append());
    await page.getByRole('button', { name: 'Chat', exact: true }).click(); await bottom('switching back from Users shows latest');
    await page.evaluate(() => window.uiFixture.setNarrow(true)); await bottom('viewport height changes keep latest visible');
    // An image grows after the message commit, as a slow GIF would.
    await page.evaluate(() => window.uiFixture.append('Alex', { image: '/delayed-fixture.svg' }));
    await page.locator('.wchat-feed-content').evaluate(el => { const image = el.querySelector('img'); image.style.height = '180px'; image.style.width = '200px'; });
    await bottom('late image growth stays pinned');
    for (const width of [1366, 820, 640, 390, 320]) {
      await page.evaluate(() => window.uiFixture.setOpen(false));
      await page.setViewportSize({ width, height: 820 });
      const boxes = await page.locator('.neko-toolbar button').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return { x:r.x,y:r.y,r:r.right,b:r.bottom }; }));
      for (let i=0;i<boxes.length;i++) {
        assert.ok(boxes[i].x >= 0 && boxes[i].r <= width + 1, `Toolbar fits ${width}px`);
        for (let j=i+1;j<boxes.length;j++) assert.ok(!(boxes[i].x < boxes[j].r && boxes[i].r > boxes[j].x && boxes[i].y < boxes[j].b && boxes[i].b > boxes[j].y), `Toolbar buttons do not overlap at ${width}px`);
      }
    }
    console.log('PASS: toolbar + camera restore do not overlap at five viewport widths');
    await page.setViewportSize({ width:1366, height:820 });
    await page.evaluate(() => window.uiFixture.setPlayerVisible(true));
    await page.waitForFunction(() => document.querySelector('.pouf-player-container video')?.currentTime > 0);
    await page.mouse.move(500, 400);
    await page.waitForSelector('.pouf-player-container.is-viewer-idle', { timeout: 7000 });
    assert.equal(await page.locator('.pouf-player-container video').evaluate(el => getComputedStyle(el).cursor), 'none');
    assert.equal(await page.locator('.pouf-hud-overlay').evaluate(el => el.classList.contains('is-hidden')), true);
    await page.mouse.move(510, 410); await page.waitForSelector('.pouf-player-container:not(.is-viewer-idle)');
    console.log('PASS: real media playback hides HUD/cursor on idle and restores on movement');
    await page.evaluate(() => window.uiFixture.setPlayerVisible(false));
    // Real iframe events: verify wake-up without events bubbling to its parent.
    await page.evaluate(async () => {
      const frame = document.createElement('iframe'); frame.id='idle-fixture'; document.body.append(frame);
      frame.srcdoc='<button>Viewer</button>'; await new Promise(resolve => frame.onload=resolve);
      window.idleCleanup=window.installIdleSurface({ sources:[frame.contentDocument], delay:120,
        onChange: idle => frame.dataset.idle=String(idle) });
    });
    await page.waitForFunction(() => document.querySelector('#idle-fixture').dataset.idle === 'true');
    await page.evaluate(() => document.querySelector('#idle-fixture').contentDocument.dispatchEvent(new PointerEvent('pointermove', { bubbles:true })));
    assert.equal(await page.locator('#idle-fixture').getAttribute('data-idle'), 'false');
    await page.evaluate(() => window.idleCleanup()); await wait(180);
    assert.equal(await page.locator('#idle-fixture').getAttribute('data-idle'), 'false');
    console.log('PASS: iframe movement wakes idle state; cleanup cancels timer');
    await page.evaluate(() => { document.querySelector('#idle-fixture').remove(); window.uiFixture.setOpen(true); });
    await bottom('final chat state');
    await page.locator('.wchat-feed').evaluate(el => { el.scrollTop = 150; }); await wait(60); await page.evaluate(() => window.uiFixture.append());
    await page.screenshot({ path: path.join(root,'tmp/ui-regression-desktop.png') });
    assert.deepEqual(errors, [], 'No uncaught browser errors');
    console.log('UI regression checks passed. Screenshot: tmp/ui-regression-desktop.png');
  } finally {
    await browser?.close(); server.kill();
    if (createdMedia && fs.existsSync(media)) fs.unlinkSync(media);
  }
})().catch(error => { console.error(error); process.exitCode=1; });
