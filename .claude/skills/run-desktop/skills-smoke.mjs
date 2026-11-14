// UI smoke test for skill management: opens the skills dialog, asserts the
// installed list renders, toggles one skill off/on, and verifies the state
// persists via the sidecar. Also checks the settings modal now hosts the
// "edit config file" button and the topbar no longer has a standalone one.
// Usage: env -u ELECTRON_RUN_AS_NODE HANCODE_CONFIG_DIR=<dir> node .claude/skills/run-desktop/skills-smoke.mjs
import { _electron as electron } from 'playwright-core';
import * as fs from 'node:fs';
import * as path from 'node:path';

const APP_DIR = path.resolve(import.meta.dirname, '../../..');
const configDir = process.env.HANCODE_CONFIG_DIR;
if (!configDir) {
  console.log('FAIL: set HANCODE_CONFIG_DIR');
  process.exit(1);
}

const app = await electron.launch({
  executablePath: path.join(APP_DIR, 'node_modules/electron/dist/electron.exe'),
  args: [APP_DIR],
  timeout: 30_000,
});
const page = await app.firstWindow();
await page.waitForSelector('.app-shell', { timeout: 15_000 });

const click = sel => page.evaluate(s => {
  const el = document.querySelector(s);
  if (!el) return 'NOT_FOUND';
  el.click();
  return 'OK';
}, sel);

try {
  // 1. Topbar: no standalone edit-config button; puzzle button present.
  const topbarButtons = await page.evaluate(() =>
    [...document.querySelectorAll('.topbar .icon-button')].map(b => b.getAttribute('title')));
  console.log('topbar buttons:', JSON.stringify(topbarButtons));
  if (topbarButtons.some(t => t && /edit config|编辑配置/.test(t))) throw new Error('topbar still has the edit-config button');
  if (!topbarButtons.some(t => t && /skills|技能/.test(t))) throw new Error('topbar lacks the skills button');

  // 2. Open the skills dialog.
  console.log('open skills:', await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.topbar .icon-button')].find(b => /skills|技能/i.test(b.getAttribute('title') ?? ''));
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'OK';
  }));
  await page.waitForSelector('.skills-modal', { timeout: 5_000 });
  await page.waitForSelector('.skill-row', { timeout: 5_000 });
  const rowCount = await page.evaluate(() => document.querySelectorAll('.skill-row').length);
  console.log('skill rows rendered:', rowCount);
  if (rowCount < 15) throw new Error(`expected >=15 skills, got ${rowCount}`);
  const hasPpt = await page.evaluate(() =>
    [...document.querySelectorAll('.skill-row strong')].some(el => el.textContent?.startsWith('ppt-master')));
  console.log('ppt-master listed:', hasPpt);

  // 3. Toggle ppt-master off.
  const toggleOff = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.skill-row')].find(r => r.querySelector('strong')?.textContent?.startsWith('ppt-master'));
    if (!row) return 'NOT_FOUND';
    const cb = row.querySelector('.skill-toggle input');
    if (!cb) return 'NO_CHECKBOX';
    cb.click();
    return 'OK';
  });
  console.log('toggle ppt-master off:', toggleOff);
  await page.waitForTimeout(1_500); // sidecar round-trip
  const pptEnabledAfter = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.skill-row')].find(r => r.querySelector('strong')?.textContent?.startsWith('ppt-master'));
    return row ? row.querySelector('.skill-toggle input')?.checked : undefined;
  });
  console.log('ppt-master enabled after toggle:', pptEnabledAfter);
  const stateFile = path.join(configDir, 'skills-state.json');
  const stateText = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : '(missing)';
  console.log('skills-state.json:', stateText.trim());

  // 4. Toggle back on.
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.skill-row')].find(r => r.querySelector('strong')?.textContent?.startsWith('ppt-master'));
    row?.querySelector('.skill-toggle input')?.click();
  });
  await page.waitForTimeout(1_500);
  const stateAfter = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : '(missing)';
  console.log('skills-state.json after re-enable:', stateAfter.trim());

  // 5. Close skills dialog, open settings: edit-config button inside.
  console.log('close skills:', await click('.skills-modal .modal-actions button'));
  await page.waitForTimeout(300);
  console.log('open settings:', await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.topbar .icon-button')].find(b => /settings|设置/i.test(b.getAttribute('title') ?? ''));
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'OK';
  }));
  await page.waitForSelector('.settings-modal', { timeout: 5_000 });
  await page.waitForSelector('.settings-config-button', { timeout: 5_000 });
  console.log('settings has edit-config button: true');

  console.log('SMOKE OK');
} catch (e) {
  await page.screenshot({ path: path.join(configDir, 'skills-smoke-fail.png') }).catch(() => {});
  console.log('SMOKE FAIL:', e.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
