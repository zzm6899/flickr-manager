// "Start when I sign in": the Windows app's Run key and the Mac app's LaunchAgent.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, tempDir } from './helpers.mjs';

const servers = [];
after(async () => { for (const server of servers) await server.stop(); });

async function start(options) {
  const server = await startServer(options);
  servers.push(server);
  return server;
}
const startup = async server => (await server.request('/api/startup')).json();
const set = async (server, enabled) => server.request('/api/startup', { body: { enabled } });

test('the Windows app adds and removes itself from the Run key, starting in the background', async () => {
  const dir = tempDir();
  const exe = 'C:\\Users\\zac\\AppData\\Local\\Programs\\Flickr Manager\\Flickr Manager.exe';
  const server = await start({ dir, platform: 'windows', env: { FLICKR_MANAGER_LAUNCHER: 'windows-app', FLICKR_MANAGER_EXE: exe } });
  assert.deepEqual(await startup(server), { supported: true, enabled: false });
  assert.deepEqual(await (await set(server, true)).json(), { supported: true, enabled: true });
  assert.equal(readFileSync(join(dir, 'windows', 'registry.txt'), 'utf8'), `"${exe}" --background`);
  assert.deepEqual(await startup(server), { supported: true, enabled: true });
  assert.deepEqual(await (await set(server, false)).json(), { supported: true, enabled: false });
  assert.equal(existsSync(join(dir, 'windows', 'registry.txt')), false);
  assert.match(server.output, /will start when you sign in/);
});

test('the Mac app adds and removes a LaunchAgent that opens it in the background', async () => {
  const home = tempDir();
  const app = '/Applications/Flickr Manager.app';
  const server = await start({ platform: 'mac', env: { HOME: home, FAKE_STORE_FILE: join(home, 'keychain'), FLICKR_MANAGER_LAUNCHER: 'mac-app', FLICKR_MANAGER_APP: app } });
  assert.deepEqual(await startup(server), { supported: true, enabled: false });
  assert.deepEqual(await (await set(server, true)).json(), { supported: true, enabled: true });
  const agent = join(home, 'Library', 'LaunchAgents', 'io.github.zzm6899.flickr-manager.plist');
  const plist = readFileSync(agent, 'utf8');
  assert.match(plist, /<string>\/usr\/bin\/open<\/string>/);
  assert.match(plist, /<string>\/Applications\/Flickr Manager\.app<\/string>/);
  assert.match(plist, /<string>--background<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  await set(server, false);
  assert.equal(existsSync(agent), false);
  assert.deepEqual(await startup(server), { supported: true, enabled: false });
});

test('copies started from the scripts do not offer it', async () => {
  const server = await start();
  assert.deepEqual(await startup(server), { supported: false, enabled: false });
  const refused = await set(server, true);
  assert.equal(refused.status, 409);
  assert.equal((await server.request('/api/startup', { body: { enabled: 'yes' } })).status, 400);
});
