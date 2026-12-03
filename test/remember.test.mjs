// "Remember on this PC" keeps the sign-in across restarts, but only for the browser that signed in.
import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, signIn, tempDir } from './helpers.mjs';
import { VALID_KEY, VALID_SECRET } from './mock-flickr.mjs';

for (const platform of ['windows', 'mac']) describe(`on ${platform}`, () => {
const dir = tempDir();
// The fake Keychain stores hex like the real one; the fake Windows store keeps the JSON as given.
const store = () => {
  const file = join(dir, 'credentials.dat');
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8');
  return JSON.parse(platform === 'mac' ? Buffer.from(raw, 'hex').toString('utf8') : raw);
};
let server;
after(async () => { await server?.stop(); });

test('remembering saves the key and the sign-in, bound to a device cookie', async () => {
  server = await startServer({ dir, platform });
  const before = await (await server.request('/api/status')).json();
  assert.equal(before.canRemember, true);
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET, remember: true });
  assert.ok(server.jar.get('flickr_device'), 'device cookie set');
  const saved = store();
  assert.equal(saved.key, VALID_KEY);
  assert.equal(saved.session.token, 'acctok');
  assert.match(saved.session.device, /^[0-9a-f]{64}$/);
  assert.notEqual(saved.session.device, server.jar.get('flickr_device'), 'only a hash of the cookie is stored');
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.staySignedIn, true);
});

test('after a restart the same browser is signed straight back in', async () => {
  const device = server.jar.get('flickr_device');
  await server.stop();
  server = await startServer({ dir, platform });
  server.jar.set('flickr_device', device);
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.connected, true);
  assert.equal(status.name, 'Zac Morgan');
  assert.ok(server.jar.get('flickr_session'));
  assert.equal((await server.request('/api/library')).status, 200);
});

test('another browser or local program without the device cookie is not signed in', async () => {
  const response = await fetch(server.origin + '/api/status');
  const status = await response.json();
  assert.equal(status.connected, false);
  assert.equal(response.headers.getSetCookie().length, 0);
  const forged = await (await fetch(server.origin + '/api/status', { headers: { Cookie: 'flickr_device=' + 'f'.repeat(64) } })).json();
  assert.equal(forged.connected, false);
});

test('a revoked sign-in is forgotten and the user is asked to log in again', async () => {
  const device = server.jar.get('flickr_device');
  await server.stop();
  server = await startServer({ dir, platform, env: { MOCK_REVOKE_TOKENS: '1' } });
  server.jar.set('flickr_device', device);
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.connected, false);
  assert.match(status.notice, /expired/);
  assert.equal(store().session, undefined, 'saved sign-in removed');
  assert.equal(store().key, VALID_KEY, 'API key kept');
});

test('an outage keeps the saved sign-in for next time', async () => {
  await server.stop();
  server = await startServer({ dir, platform });
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET, remember: true });
  const device = server.jar.get('flickr_device');
  await server.stop();
  server = await startServer({ dir, platform, env: { MOCK_OFFLINE: '1' } });
  server.jar.set('flickr_device', device);
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.connected, false);
  assert.match(status.notice, /Couldn’t reach Flickr/);
  assert.equal(store().session.token, 'acctok');
});

test('logging out removes the saved sign-in but keeps the API key', async () => {
  const device = server.jar.get('flickr_device');
  await server.stop();
  server = await startServer({ dir, platform });
  server.jar.set('flickr_device', device);
  assert.equal((await (await server.request('/api/status')).json()).connected, true);
  await server.request('/api/disconnect', { body: {} });
  assert.equal(server.jar.has('flickr_device'), false);
  assert.equal(store().session, undefined);
  assert.equal(store().key, VALID_KEY);
});

test('forgetting credentials deletes the store', async () => {
  await server.request('/api/credentials', { body: { action: 'forget' } });
  assert.equal(store(), null);
});
});
