// Builds friday-input (FRIDAY's mouse and keyboard helper) from source with the Swift compiler
// that comes with Xcode or its Command Line Tools. Runs after `npm install`; FRIDAY also builds
// it on first use. Without Swift, everything works except clicking and typing on screen.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SRC = path.join(root, 'src', 'native', 'friday-input.swift');
export const BIN = path.join(root, 'native', 'bin', 'friday-input');

export function buildNative({ quiet = false } = {}) {
  if (process.platform !== 'darwin') return false;
  if (fs.existsSync(BIN) && fs.statSync(BIN).mtimeMs >= fs.statSync(SRC).mtimeMs) return true;
  fs.mkdirSync(path.dirname(BIN), { recursive: true });
  try {
    execFileSync('swiftc', ['-O', SRC, '-o', BIN], { stdio: quiet ? 'ignore' : 'inherit', timeout: 300000 });
    if (!quiet) console.log(`built ${path.relative(root, BIN)}`);
    return true;
  } catch {
    if (!quiet) console.warn('friday-input was not built (install Xcode Command Line Tools: xcode-select --install). Clicking and typing on screen stay off; everything else works.');
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildNative();
