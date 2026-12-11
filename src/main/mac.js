// FRIDAY's hands on the Mac: screenshots, mouse and keyboard (through friday-input), apps,
// links and AppleScript. Each call here is approved by the user before it runs (policy.js).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildNative, BIN } from '../../scripts/build-native.mjs';

const run = promisify(execFile);
const MAX_SHOT_WIDTH = 1366; // wide enough to read, small enough to keep each look quick

async function input(...args) {
  if (!buildNative({ quiet: true })) throw new Error('The mouse and keyboard helper is not built: install Xcode Command Line Tools (xcode-select --install), then restart FRIDAY.');
  try {
    const { stdout } = await run(BIN, args.map(String), { timeout: 20000 });
    return stdout.trim();
  } catch (e) {
    throw new Error((e.stderr || e.message || '').toString().trim());
  }
}

export async function access() {
  try {
    const out = await input('access');
    return { accessibility: /accessibility=true/.test(out), screen: /screen=true/.test(out), helper: true };
  } catch (e) {
    return { accessibility: false, screen: false, helper: false, error: e.message };
  }
}

export const askAccessibility = () => input('ask').catch(() => 'false');

// The screenshot is sized so that its pixel coordinates, times `scale`, are screen points.
let scale = 1;

export async function screenshot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-shot-'));
  const file = path.join(dir, 'screen.png');
  try {
    try {
      await run('screencapture', ['-x', '-C', '-t', 'png', file], { timeout: 15000 });
    } catch (e) {
      throw new Error(/could not create image/i.test(String(e.stderr || e.message)) ? 'macOS does not let FRIDAY see the screen yet: System Settings > Privacy & Security > Screen & System Audio Recording, allow the app she runs in.' : e.message);
    }
    const [pw] = (await input('screen')).split(' ').map(Number);
    await run('sips', ['-Z', String(Math.min(pw, MAX_SHOT_WIDTH)), file], { timeout: 15000 });
    const { stdout } = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]);
    const w = Number(stdout.match(/pixelWidth: (\d+)/)[1]);
    const h = Number(stdout.match(/pixelHeight: (\d+)/)[1]);
    scale = pw / w;
    const data = fs.readFileSync(file).toString('base64');
    return { data, width: w, height: h };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pt = (v) => Math.round(Number(v) * scale);
export const click = (x, y, kind = 'left') => input('click', pt(x), pt(y), kind);
export const typeText = (text) => input('type', text);
export const pressKeys = (keys) => input('key', keys);
export const scroll = (x, y, dx, dy) => input('scroll', pt(x), pt(y), dx, dy);

export async function openApp(name) {
  await run('open', ['-a', name], { timeout: 20000 });
}

export async function openUrl(url, app) {
  if (!/^(https?|mailto|msteams|slack|zoommtg|vscode|x-apple\.systempreferences):/i.test(url)) throw new Error('Only web, mail and app links can be opened.');
  await run('open', app ? ['-a', app, url] : [url], { timeout: 20000 });
}

export async function applescript(script) {
  const { stdout, stderr } = await run('osascript', ['-e', script], { timeout: 60000, maxBuffer: 1024 * 1024 });
  return (stdout || stderr || '').trim();
}

// System Settings panes for the two permissions macOS asks the user for.
export const PANES = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
};
