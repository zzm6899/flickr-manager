// The Mac app's launcher, run from a fake app bundle: first start, opening it again, an update
// restart, and Quit. It's plain Node.js, so this runs on any system.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir, makeZip } from './helpers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const appFiles = ['index.html', 'app.js', 'bulk-edit.js', 'style.css', 'flickr-server.mjs', 'manifest.webmanifest', 'icon.svg',
  'icon-192.png', 'icon-512.png', 'version.json', 'flickr-credentials.ps1', 'montserrat.woff2', 'montserrat-ext.woff2', 'montserrat-OFL.txt'];
let cleanup = [];
after(async () => { for (const step of cleanup) await step(); });

const freePort = () => new Promise(resolve => {
  const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

function bundle(version = '1.2.0') {
  const resources = join(tempDir(), 'Flickr Manager.app', 'Contents', 'Resources');
  mkdirSync(join(resources, 'app'), { recursive: true });
  cpSync(join(root, 'packaging', 'mac', 'launcher.mjs'), join(resources, 'launcher.mjs'));
  for (const file of appFiles) cpSync(join(root, file), join(resources, 'app', file));
  writeFileSync(join(resources, 'app', 'version.json'), JSON.stringify({ version, minNode: 22 }));
  return resources;
}

function release(dir, version) {
  const zip = makeZip([['Flickr Manager/version.json', JSON.stringify({ version, minNode: 22 })],
    ['Flickr Manager/flickr-server.mjs', readFileSync(join(root, 'flickr-server.mjs'))],
    ['Flickr Manager/app.js', '// updated\n' + readFileSync(join(root, 'app.js'), 'utf8')],
    ['Flickr Manager/Start Flickr Manager.command', '#!/bin/sh\n']]);
  writeFileSync(join(dir, 'Flickr-Manager-app-only.zip'), zip);
  writeFileSync(join(dir, 'SHA256SUMS.txt'), `${createHash('sha256').update(zip).digest('hex')}  Flickr-Manager-app-only.zip\n`);
  const asset = name => ({ name, size: 1, browser_download_url: `https://github.com/zzm6899/flickr-manager/releases/download/v${version}/${name}` });
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ tag_name: `v${version}`, assets: [asset('Flickr-Manager-app-only.zip'), asset('SHA256SUMS.txt')] }));
}

async function launch(resources, env) {
  const child = spawn(process.execPath, [join(resources, 'launcher.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const started = Date.now();
  const code = await new Promise(resolve => child.once('exit', resolve));
  return { code, output, ms: Date.now() - started };
}

async function status(port, timeout = 15000) {
  const until = Date.now() + timeout;
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/status`);
      if (response.ok) return response.json();
    } catch {}
    if (Date.now() > until) throw Error('Flickr Manager did not answer');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

async function stopped(port, timeout = 10000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    try { await fetch(`http://127.0.0.1:${port}/api/status`); } catch { return true; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

const supervisors = launcher => {
  try {
    return execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n').filter(line => line.includes(launcher)).length;
  } catch { return -1; }
};

test('the Mac app starts in the background, reopens, survives an update restart and quits', async () => {
  const resources = bundle('1.2.0');
  const home = tempDir();
  const releaseDir = tempDir();
  const port = await freePort();
  const env = {
    PATH: process.env.PATH, HOME: home, PORT: String(port), FLICKR_MANAGER_HOME: join(home, 'support'),
    FLICKR_MANAGER_LOG: join(home, 'Flickr Manager.log'), FLICKR_MANAGER_NO_OPEN: '1',
    FLICKR_MANAGER_DATA: join(home, 'data'), MOCK_RELEASE_DIR: releaseDir, MOCK_STATE_FILE: join(home, 'flickr.json'),
    NODE_OPTIONS: `--import=${pathToFileURL(join(root, 'test', 'mock-flickr.mjs')).href}`,
  };
  cleanup.push(async () => { try { await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST', headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' }, body: '{}' }); } catch {} });

  const first = await launch(resources, env);
  assert.equal(first.code, 0, first.output);
  assert.ok(first.ms < 5000, 'the launcher hands off and exits straight away');
  const running = await status(port);
  assert.equal(running.launcher, 'mac-app');
  assert.equal(running.version, '1.2.0');
  assert.ok(existsSync(join(home, 'support', 'app', 'flickr-server.mjs')), 'app files were copied out of the bundle');

  // Opening it again finds the running copy from the address it recorded, even on another port.
  const again = await launch(resources, { ...env, PORT: String(await freePort()) });
  assert.equal(again.code, 0, again.output);
  assert.equal(supervisors(join(resources, 'launcher.mjs')), 1, 'opening it again does not start a second copy');
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'data', 'running.json'), 'utf8')).url, `http://127.0.0.1:${port}/`);

  release(releaseDir, '1.3.0');
  const origin = `http://127.0.0.1:${port}`;
  const installed = await fetch(`${origin}/api/update`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(installed.status, 200, await installed.clone().text());
  await new Promise(resolve => setTimeout(resolve, 800));
  const updated = await status(port);
  assert.equal(updated.version, '1.3.0', 'restarted on the new version');
  assert.equal(readFileSync(join(home, 'support', 'app', 'app.js'), 'utf8').slice(0, 11), '// updated\n');
  assert.equal(existsSync(join(home, 'support', 'app', 'Start Flickr Manager.command')), false, 'no stray launch scripts');
  assert.equal(JSON.parse(readFileSync(join(resources, 'app', 'version.json'), 'utf8')).version, '1.2.0', 'the bundle is never written to');

  // An older bundle doesn't overwrite the updated copy.
  await fetch(`${origin}/api/quit`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  assert.ok(await stopped(port), 'Quit stops the server');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(supervisors(join(resources, 'launcher.mjs')), 0, 'and the background process');
  const restarted = await launch(resources, env);
  assert.equal(restarted.code, 0, restarted.output);
  assert.equal((await status(port)).version, '1.3.0');

  // A newer bundle (a fresh download) replaces it.
  const newer = bundle('2.0.0');
  await fetch(`${origin}/api/quit`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  assert.ok(await stopped(port));
  await launch(newer, env);
  assert.equal((await status(port)).version, '2.0.0');
  const log = readFileSync(env.FLICKR_MANAGER_LOG, 'utf8');
  assert.match(log, /Restarting Flickr Manager after the update/);
  assert.doesNotMatch(log, /Keep this window open/);
});
