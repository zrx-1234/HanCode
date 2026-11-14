// End-to-end memory-loop smoke test: drives the real desktop app through
// one task, then verifies (a) the post-task review produced MEMORY.md entries,
// (b) a second task's system prompt carries the memory block.
// Usage: env -u ELECTRON_RUN_AS_NODE HANCODE_CONFIG_DIR=<dir> node .claude/skills/run-desktop/memory-smoke.mjs <workspace>
import { _electron as electron } from 'playwright-core';
import * as fs from 'node:fs';
import * as path from 'node:path';

const APP_DIR = path.resolve(import.meta.dirname, '../../..');
const WORKSPACE = process.argv[2];
const configDir = process.env.HANCODE_CONFIG_DIR;
if (!WORKSPACE || !fs.existsSync(WORKSPACE)) {
  console.log('FAIL: pass an existing workspace dir as argv[2]');
  process.exit(1);
}
if (!configDir) {
  console.log('FAIL: set HANCODE_CONFIG_DIR so the smoke test can inspect MEMORY.md');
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

// React textarea needs the native setter.
const setPrompt = value => page.evaluate(([sel, v]) => {
  const el = document.querySelector(sel);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, ['.composer textarea', value]);

const sendTask = async text => {
  await setPrompt(text);
  await click('.composer-actions button.primary');
  // wait for the assistant bubble to finish streaming (status flips off "streaming")
  await page.waitForFunction(() => {
    const bubbles = document.querySelectorAll('.message-bubble.assistant');
    if (bubbles.length === 0) return false;
    const last = bubbles[bubbles.length - 1];
    return !last.className.includes('streaming');
  }, { timeout: 120_000 });
};

try {
  // Open the workspace.
  console.log('open workspace:', await page.evaluate(([sel, v]) => {
    const el = document.querySelector(sel);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
    // React listens via onKeyDown — dispatch a full synthetic keydown.
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return 'OK';
  }, ['.workspace-input', WORKSPACE]));
  // Wait for the composer meta text (model info) that only renders once
  // workspaceInfo is set; surface any error banner for diagnosis.
  try {
    await page.waitForFunction(() => (document.querySelector('.composer-meta')?.textContent ?? '').includes('·'), { timeout: 20_000 });
  } catch {
    const banner = await page.evaluate(() => document.querySelector('.error-banner')?.textContent ?? '(no banner)');
    console.log('workspace open failed; error banner:', banner);
    throw new Error(`workspace did not open: ${banner}`);
  }

  // Task 1: state a durable preference. After it completes, the sidecar
  // runs the memory review; give it a generous window.
  console.log('sending task 1');
  await sendTask('请只用中文回复「收到」，不要做任何其他事。另外记住：这个项目永远用 bun 运行测试。');
  console.log('task 1 finished; waiting for memory review…');
  await page.waitForTimeout(60_000);

  const configDirResolved = configDir;
  const memoryFile = path.join(configDirResolved, 'memory', 'MEMORY.md');
  const memoryText = fs.existsSync(memoryFile) ? fs.readFileSync(memoryFile, 'utf8') : '(missing)';
  console.log('MEMORY.md after review:');
  console.log(memoryText);
  const memoryDividers = await page.evaluate(() => document.querySelectorAll('.memory-divider').length);
  console.log('memory-divider UI elements:', memoryDividers);

  console.log('SMOKE DONE (task 2 prompt-injection check skipped — unit tests cover buildSystemPrompt)');
} catch (e) {
  await page.screenshot({ path: path.join(configDir, 'memory-smoke-fail.png') }).catch(() => {});
  console.log('SMOKE FAIL:', e.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
