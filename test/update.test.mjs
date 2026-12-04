// The in-app updater, run against a copy of the app so the real files are never touched.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, tempDir, makeZip } from './helpers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const appFiles = ['index.html', 'app.js', 'bulk-edit.js', 'style.css', 'flickr-server.mjs', 'manifest.webmanifest', 'icon.svg',
  'icon-192.png', 'icon-512.png', 'README.txt', 'README.md', 'version.json', 'flickr-credentials.ps1', 'start-flickr.ps1',
  'Start Flickr Manager.cmd', 'Start Flickr Manager.command', 'montserrat.woff2', 'montserrat-ext.woff2', 'montserrat-OFL.txt'];
const servers = [];
after(async () => { for (const server of servers) await server.stop(); });

function appCopy() {
  const dir = tempDir();
  for (const file of appFiles) cpSync(join(root, file), join(dir, file));
  return dir;
}

// A release whose app-only ZIP changes app.js and version.json and smuggles in files that must be ignored.
function release({ tag = 'v9.9.9', checksum, minNode = 22, node, runtime, runtimeChecksum } = {}) {
  const dir = tempDir();
  const files = new Map(appFiles.map(file => [`Flickr Manager/${file}`, readFileSync(join(root, file))]));
  files.set('Flickr Manager/app.js', Buffer.from('// updated app\n' + readFileSync(join(root, 'app.js'), 'utf8')));
  files.set('Flickr Manager/version.json', JSON.stringify({ version: tag.slice(1), minNode, ...(node ? { node } : {}) }));
  files.set('Flickr Manager/runtime/node', 'not a real runtime');
  files.set('Flickr Manager/../escape.js', 'outside');
  files.set('Flickr Manager/evil.sh', 'rm -rf /');
  const zip = makeZip([...files]);
  writeFileSync(join(dir, 'Flickr-Manager-app-only.zip'), zip);
  const hash = checksum || createHash('sha256').update(zip).digest('hex');
  let sums = `${hash}  Flickr-Manager-app-only.zip\n${'0'.repeat(64)}  Flickr-Manager-Windows-x64.zip\n`;
  const asset = name => ({ name, size: 1, browser_download_url: `https://github.com/zzm6899/flickr-manager/releases/download/${tag}/${name}` });
  const assets = [asset('Flickr-Manager-app-only.zip'), asset('SHA256SUMS.txt'), asset('Flickr-Manager-Windows-x64.zip')];
  if (runtime) {
    const runtimeZip = makeZip([['runtime/node', runtime], ['runtime/NODE-LICENSE.txt', 'Node.js licence']]);
    writeFileSync(join(dir, runtimeName), runtimeZip);
    sums += `${runtimeChecksum || createHash('sha256').update(runtimeZip).digest('hex')}  ${runtimeName}\n`;
    assets.push(asset(runtimeName));
  }
  writeFileSync(join(dir, 'SHA256SUMS.txt'), sums);
  writeFileSync(join(dir, 'release.json'), JSON.stringify({
    tag_name: tag, body: 'Bulk rename and more.', html_url: `https://github.com/zzm6899/flickr-manager/releases/tag/${tag}`, assets,
  }));
  return dir;
}

const runtimeName = `Flickr-Manager-runtime-${process.platform === 'darwin' ? (process.arch === 'arm64' ? 'macOS-Apple-Silicon' : 'macOS-Intel') :
  `Linux-${process.arch === 'arm64' ? 'ARM64' : 'x64'}`}.zip`;
const fakeNode = version => `#!/bin/sh\necho v${version}\n`;

// A copy of the app with its own "bundled" Node.js in runtime/, like the downloads.
function appWithRuntime() {
  const dir = appCopy();
  mkdirSync(join(dir, 'runtime'));
  copyFileSync(process.execPath, join(dir, 'runtime', 'node'));
  return dir;
}

async function start(appDir, releaseDir, options = {}) {
  const server = await startServer({ appDir, env: { MOCK_RELEASE_DIR: releaseDir }, ...options });
  servers.push(server);
  return server;
}

test('reports a newer release', async () => {
  const server = await start(appCopy(), release());
  const status = await (await server.request('/api/update')).json();
  assert.equal(status.current, JSON.parse(readFileSync(join(root, 'version.json'), 'utf8')).version);
  assert.equal(status.latest, '9.9.9');
  assert.equal(status.newer, true);
  assert.equal(status.canInstall, true);
  assert.equal(status.notes, 'Bulk rename and more.');
});

test('an older or equal release is not offered', async () => {
  const server = await start(appCopy(), release({ tag: 'v1.0.0' }));
  const status = await (await server.request('/api/update')).json();
  assert.equal(status.newer, false);
  const response = await server.request('/api/update', { body: {} });
  assert.equal(response.status, 409);
});

test('a download that fails its checksum changes nothing', async () => {
  const appDir = appCopy();
  const server = await start(appDir, release({ checksum: 'f'.repeat(64) }));
  const response = await server.request('/api/update', { body: {} });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /checksum/);
  assert.equal(readFileSync(join(appDir, 'app.js'), 'utf8'), readFileSync(join(root, 'app.js'), 'utf8'));
});

test('a git checkout is told to use git pull', async () => {
  const appDir = appCopy();
  mkdirSync(join(appDir, '.git'));
  const server = await start(appDir, release());
  const status = await (await server.request('/api/update')).json();
  assert.equal(status.canInstall, false);
  assert.match(status.reason, /git pull/);
  assert.equal((await server.request('/api/update', { body: {} })).status, 409);
});

test('a release needing newer Node.js is refused', async () => {
  const server = await start(appCopy(), release({ minNode: 99 }));
  const response = await server.request('/api/update', { body: {} });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Node\.js 99/);
});

test('installs only the listed app files, keeps a backup and restarts', async () => {
  const appDir = appCopy();
  const server = await start(appDir, release());
  const response = await server.request('/api/update', { body: {} });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, version: '9.9.9', changed: 2, restarting: true });
  assert.equal(await server.exited, 75, 'exit code asks the launcher to restart');
  assert.match(readFileSync(join(appDir, 'app.js'), 'utf8'), /^\/\/ updated app/);
  assert.equal(JSON.parse(readFileSync(join(appDir, 'version.json'), 'utf8')).version, '9.9.9');
  assert.equal(readFileSync(join(appDir, '.previous-version', 'app.js'), 'utf8'), readFileSync(join(root, 'app.js'), 'utf8'));
  assert.equal(existsSync(join(appDir, '.previous-version', 'style.css')), false, 'unchanged files are not touched');
  for (const stray of ['runtime', 'evil.sh', 'escape.js']) assert.equal(existsSync(join(appDir, stray)), false, stray);
  assert.equal(existsSync(join(appDir, '..', 'escape.js')), false);
});

test('an installed app copy without launch scripts does not get them from an update', async () => {
  const appDir = appCopy();
  const scripts = ['start-flickr.ps1', 'Start Flickr Manager.cmd', 'Start Flickr Manager.command', 'README.txt', 'README.md'];
  for (const file of scripts) rmSync(join(appDir, file));
  const server = await start(appDir, release());
  const installed = await server.request('/api/update', { body: {} });
  assert.equal(installed.status, 200);
  assert.equal(await server.exited, 75);
  assert.match(readFileSync(join(appDir, 'app.js'), 'utf8'), /^\/\/ updated app/);
  for (const file of scripts) assert.equal(existsSync(join(appDir, file)), false, file);
  assert.ok(existsSync(join(appDir, 'flickr-credentials.ps1')), 'core files are still kept up to date');
});

test('an update can bring a newer Node.js for the bundled runtime', async () => {
  const appDir = appWithRuntime();
  const node = join(appDir, 'runtime', 'node');
  const size = statSync(node).size;
  const server = await start(appDir, release({ node: '99.0.0', runtime: fakeNode('99.0.0') }), { node });
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.node, process.versions.node);
  const installed = await (await server.request('/api/update', { body: {} })).json();
  assert.equal(installed.runtime, '99.0.0');
  assert.equal(await server.exited, 75);
  assert.equal(readFileSync(node, 'utf8'), fakeNode('99.0.0'), 'the new runtime is in place');
  assert.equal(statSync(`${node}.old`).size, size, 'the previous one is kept until the next start');
  assert.equal(readFileSync(join(appDir, 'runtime', 'NODE-LICENSE.txt'), 'utf8'), 'Node.js licence');
  assert.equal(existsSync(`${node}.new`), false);
  assert.match(server.output, /Installed Node\.js 99\.0\.0/);
});

test('a runtime that reports the wrong version, or fails its checksum, is not swapped in', async () => {
  for (const [options, reason] of [
    [{ runtime: fakeNode('98.0.0') }, /reported v98\.0\.0 instead of v99\.0\.0/],
    [{ runtime: fakeNode('99.0.0'), runtimeChecksum: 'f'.repeat(64) }, /didn’t match its checksum/],
  ]) {
    const appDir = appWithRuntime();
    const node = join(appDir, 'runtime', 'node');
    const server = await start(appDir, release({ node: '99.0.0', ...options }), { node });
    const installed = await (await server.request('/api/update', { body: {} })).json();
    assert.equal(installed.ok, true, 'the app update itself still goes ahead');
    assert.equal(installed.runtime, undefined);
    assert.equal(await server.exited, 75);
    assert.equal(statSync(node).size, statSync(process.execPath).size, 'the old runtime is untouched');
    assert.equal(existsSync(`${node}.new`), false);
    assert.equal(existsSync(`${node}.old`), false);
    assert.match(server.output, reason);
  }
});

test('a Node.js installed separately is never replaced', async () => {
  const appDir = appCopy();
  const server = await start(appDir, release({ node: '99.0.0', runtime: fakeNode('99.0.0') }));
  const installed = await (await server.request('/api/update', { body: {} })).json();
  assert.equal(installed.runtime, undefined);
  assert.equal(await server.exited, 75);
  assert.equal(existsSync(join(appDir, 'runtime')), false);
});

test('the update check works offline without breaking the app', async () => {
  const appDir = appCopy();
  const server = await startServer({ appDir, env: { MOCK_OFFLINE: '1' } });
  servers.push(server);
  const response = await server.request('/api/update');
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /Couldn’t reach/);
  rmSync(appDir, { recursive: true, force: true });
});
