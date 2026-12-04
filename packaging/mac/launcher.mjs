// Starts Flickr Manager from the Mac app (Flickr Manager.app/Contents/Resources/launcher.mjs).
//
// The app bundle itself is never written to: macOS may run it from a read-only spot, and changing
// a signed bundle breaks it. So the app files are copied to ~/Library/Application Support/Flickr Manager/app
// the first time (and whenever the bundle holds a newer version), and in-app updates go there.
//
// Opening the app when it's already running just opens the browser again. Otherwise a small
// background process starts the server, restarts it after an update (exit code 75) and stops
// when the server stops (Quit in the app, or logging out).
//
// The Node.js inside the bundle is copied out too (to .../Flickr Manager/runtime), so in-app
// updates can bring a newer Node.js without touching the bundle.
//
// --background (used when it starts at sign-in) starts it without opening the browser.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const bundled = join(dirname(self), 'app');
const home = process.env.FLICKR_MANAGER_HOME || join(homedir(), 'Library', 'Application Support', 'Flickr Manager');
const appDir = join(home, 'app');
const runtimeDir = join(home, 'runtime');
const background = process.argv.includes('--background');
// The .app this launcher belongs to (Contents/Resources/launcher.mjs → the .app folder).
const appBundle = (() => {
  const bundle = dirname(dirname(dirname(self)));
  return bundle.endsWith('.app') ? bundle : '';
})();
const logFile = process.env.FLICKR_MANAGER_LOG || join(homedir(), 'Library', 'Logs', 'Flickr Manager.log');
const ports = process.env.PORT ? [Number(process.env.PORT)] : [8765, 8766];
const restartCode = 75;

const versionOf = dir => {
  try { return String(JSON.parse(readFileSync(join(dir, 'version.json'), 'utf8')).version || ''); }
  catch { return ''; }
};
const parts = value => String(value).split(/[.+-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// The server writes the address it's using here (it may be a random port if 8765 and 8766 were taken).
const dataDir = process.env.FLICKR_MANAGER_DATA || join(homedir(), 'Library', 'Application Support', 'Flickr Manager');

async function running() {
  let recorded = [];
  try {
    const { url } = JSON.parse(readFileSync(join(dataDir, 'running.json'), 'utf8'));
    if (/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) recorded = [Number(new URL(url).port)];
  } catch {}
  for (const port of [...new Set([...recorded, ...ports])]) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
      const body = await response.json();
      if (body?.app === 'flickr-manager' || (typeof body?.version === 'string' && 'bulkEdit' in body)) return `http://127.0.0.1:${port}/`;
    } catch {}
  }
  return '';
}

// Shows a Mac alert, since nothing else is on screen when the app can't start.
function alert(message) {
  if (process.env.FLICKR_MANAGER_NO_OPEN === '1' || process.platform !== 'darwin') return;
  const text = message.replace(/["\\]/g, '');
  spawn('/usr/bin/osascript', ['-e', `display alert "Flickr Manager couldn’t start" message "${text}" as critical giving up after 120`],
    { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function openUrl(url) {
  if (process.env.FLICKR_MANAGER_NO_OPEN === '1') return;
  spawn('/usr/bin/open', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

// Copies the bundled app files out unless the copy there is already as new (or was updated past it).
function installAppFiles() {
  const have = versionOf(appDir);
  const ready = have && existsSync(join(appDir, 'flickr-server.mjs'));
  if (ready && !newer(versionOf(bundled), have)) return;
  mkdirSync(home, { recursive: true });
  const fresh = `${appDir}.new-${process.pid}`;
  const old = `${appDir}.old-${process.pid}`;
  rmSync(fresh, { recursive: true, force: true });
  cpSync(bundled, fresh, { recursive: true });
  if (existsSync(appDir)) renameSync(appDir, old);
  renameSync(fresh, appDir);
  rmSync(old, { recursive: true, force: true });
}

// Copies the bundled Node.js out unless the copy there is already as new (an update may have
// brought a newer one). Falls back to the bundled one if that can't be done.
function installRuntime() {
  const target = join(runtimeDir, 'node');
  let have = '';
  try { have = execFileSync(target, ['--version'], { timeout: 30000, encoding: 'utf8' }).trim().replace(/^v/, ''); } catch {}
  if (have && !newer(process.versions.node, have)) return;
  try {
    mkdirSync(runtimeDir, { recursive: true });
    const fresh = `${target}.new-${process.pid}`;
    copyFileSync(process.execPath, fresh);
    chmodSync(fresh, 0o755);
    renameSync(fresh, target);
    const licence = join(dirname(process.execPath), 'NODE-LICENSE.txt');
    if (existsSync(licence)) copyFileSync(licence, join(runtimeDir, 'NODE-LICENSE.txt'));
  } catch (error) {
    console.error(`Using the Node.js inside the app: ${error.message}`);
  }
}

const serverNode = () => existsSync(join(runtimeDir, 'node')) ? join(runtimeDir, 'node') : process.execPath;

function openLog() {
  mkdirSync(dirname(logFile), { recursive: true });
  try { if (statSync(logFile).size > 1024 * 1024) renameSync(logFile, `${logFile}.old`); } catch {}
  return openSync(logFile, 'a');
}

const env = () => {
  const vars = { ...process.env, FLICKR_MANAGER_LAUNCHER: 'mac-app', ...(appBundle ? { FLICKR_MANAGER_APP: appBundle } : {}) };
  delete vars.FLICKR_MANAGER_SUPERVISE;
  delete vars.FLICKR_MANAGER_BACKGROUND;
  return vars;
};

async function supervise() {
  let open = process.env.FLICKR_MANAGER_NO_OPEN !== '1' && process.env.FLICKR_MANAGER_BACKGROUND !== '1';
  const started = Date.now();
  let child = null;
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { if (child) child.kill('SIGTERM'); else process.exit(0); });
  for (;;) {
    const code = await new Promise(resolve => {
      child = spawn(serverNode(), [join(appDir, 'flickr-server.mjs'), ...(open ? ['--open'] : [])], { cwd: appDir, env: env(), stdio: 'inherit' });
      child.once('error', () => resolve(1));
      child.once('exit', (exitCode, signal) => resolve(exitCode ?? (signal ? 0 : 1)));
    });
    child = null;
    open = false;
    if (code !== restartCode) {
      if (code !== 0) alert(`It stopped ${Date.now() - started < 15000 ? 'while starting' : 'unexpectedly'}. Details are in ${logFile.replace(homedir(), '~')}.`);
      process.exit(code);
    }
    console.log(`[${new Date().toLocaleTimeString()}] Restarting Flickr Manager after the update…`);
  }
}

async function launch() {
  const url = await running();
  if (url) {
    if (!background) openUrl(url);
    return;
  }
  installAppFiles();
  installRuntime();
  const log = openLog();
  const child = spawn(process.execPath, [self], {
    detached: true, stdio: ['ignore', log, log], cwd: appDir,
    env: { ...process.env, FLICKR_MANAGER_SUPERVISE: '1', ...(background ? { FLICKR_MANAGER_BACKGROUND: '1' } : {}) },
  });
  child.unref();
}

if (process.env.FLICKR_MANAGER_SUPERVISE === '1') await supervise();
else {
  try {
    await launch();
  } catch (error) {
    console.error(`Flickr Manager couldn’t start: ${error.message}`);
    alert(error.message);
    process.exitCode = 1;
  }
}
