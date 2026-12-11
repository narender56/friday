// Sign FRIDAY's Claude runtime in, once. It is Claude Code's own sign-in (a browser window opens).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, 'claude');
const cmd = process.argv[2] === 'status' ? ['auth', 'status'] : ['auth', 'login'];
process.exit(spawnSync(bin, cmd, { stdio: 'inherit' }).status ?? 1);
