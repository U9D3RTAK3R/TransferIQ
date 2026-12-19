import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiPort = String(process.env.PORT ?? 8787);
const healthUrl = `http://127.0.0.1:${apiPort}/api/health`;
const children = new Set();
let shuttingDown = false;
let exitCode = 0;

async function isApiHealthy() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 500);
  try {
    const res = await fetch(healthUrl, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function spawnChild(command, args) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, PORT: apiPort },
  });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

function shutdown(signal = 'SIGTERM') {
  if (shuttingDown) return;
  shuttingDown = true;
  const active = Array.from(children).filter((child) => child.exitCode === null);
  if (active.length === 0) {
    process.exit(exitCode);
    return;
  }
  let remaining = active.length;
  for (const child of active) {
    child.once('exit', () => {
      remaining -= 1;
      if (remaining <= 0) process.exit(exitCode);
    });
    child.kill(signal);
  }
  const forceKill = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    process.exit(exitCode);
  }, 2000);
  forceKill.unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

let apiChild = null;
if (!(await isApiHealthy())) {
  apiChild = spawnChild(process.execPath, [
    '--experimental-strip-types',
    path.join(root, 'backend/server/dev-api.ts'),
  ]);

  let apiReady = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (apiChild.exitCode !== null) break;
    if (await isApiHealthy()) {
      apiReady = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!apiReady) {
    console.warn('[transferiq] Local API server is not ready; frontend fallbacks remain active.');
  }
}

const viteChild = spawnChild(process.execPath, [
  path.join(root, 'node_modules/vite/bin/vite.js'),
  'frontend',
  ...process.argv.slice(2),
]);

viteChild.once('exit', (code, signal) => {
  if (shuttingDown) return;
  exitCode = code ?? (signal ? 1 : 0);
  shutdown();
});

apiChild?.once('exit', (code) => {
  if (shuttingDown) return;
  console.warn(`[transferiq] Local API server exited (code ${code ?? 'unknown'}).`);
});
