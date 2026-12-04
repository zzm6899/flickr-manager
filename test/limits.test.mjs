// Flickr's hourly call limit, retries when Flickr is busy, Quit, and starting the app twice.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startServer, signIn, tempDir } from './helpers.mjs';
import { VALID_KEY, VALID_SECRET } from './mock-flickr.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const servers = [];
after(async () => { for (const server of servers) await server.stop(); });

async function signedIn(options = {}) {
  const server = await startServer(options);
  servers.push(server);
  const { location } = await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  assert.equal(location, '/?signed_in=1');
  return server;
}

const usage = async (server, need = 1) => (await server.request(`/api/usage?need=${need}`)).json();
const rename = (server, ids) => server.request('/api/bulk-edit', { body: { edits: ids.map(id => ({ id, title: `Renamed ${id}` })) } });

test('every Flickr call counts toward the hourly limit, and the count survives a restart', async () => {
  const dir = tempDir();
  const env = { FLICKR_HOURLY_LIMIT: '8' };
  const server = await signedIn({ dir, env });
  // Sign-in is three calls: request token, access token and the token check.
  assert.deepEqual(await usage(server), { used: 3, remaining: 5, limit: 8, resumeIn: 0 });
  const edited = await (await rename(server, ['5000', '5001', '5002'])).json();
  assert.deepEqual(edited, { done: 3, errors: [] });
  const counted = await usage(server, 4);
  assert.equal(counted.used, 6);
  assert.ok(counted.resumeIn > 55 * 60000, 'four more calls have to wait for the oldest minute to age out');
  assert.equal((await usage(server, 2)).resumeIn, 0);
  await server.stop();

  const again = await startServer({ dir, env });
  servers.push(again);
  assert.equal((await usage(again)).used, 0, 'nothing is counted before the API key is entered');
  await again.request('/api/credentials', { body: { key: VALID_KEY, secret: VALID_SECRET, remember: false } });
  assert.equal((await usage(again)).used, 6, 'the count was saved when the app stopped');
});

test('a call past the hourly limit is turned away instead of going to Flickr', async () => {
  const server = await signedIn({ env: { FLICKR_HOURLY_LIMIT: '4' } });
  assert.equal((await (await rename(server, ['5000'])).json()).done, 1);
  const before = server.flickr().calls.length;
  const started = Date.now();
  const result = await (await rename(server, ['5001'])).json();
  assert.ok(Date.now() - started < 5000, 'it answers straight away rather than holding the request for an hour');
  assert.equal(result.done, 0);
  assert.match(result.errors[0], /hourly limit for your API key is used up, so this wasn’t sent\. Try again in about \d+ min/);
  const library = await server.request('/api/library');
  assert.equal(library.status, 429);
  assert.match((await library.json()).error, /hourly limit/);
  assert.equal(server.flickr().calls.length, before, 'no call went out over the limit');
  assert.match(server.output, /hourly limit for this API key is used up/);
});

test('calls Flickr answers as busy are tried again', async () => {
  const server = await signedIn({ env: { MOCK_BUSY_CALLS: '2', MOCK_BUSY_METHOD: 'flickr.photos.setMeta' } });
  const result = await (await rename(server, ['5003'])).json();
  assert.deepEqual(result, { done: 1, errors: [] });
  assert.equal(server.flickr().photos.find(photo => photo.id === '5003').title, 'Renamed 5003');
  assert.equal(server.flickr().busy, 2);
  assert.match(server.output, /flickr\.photos\.setMeta: Flickr returned HTTP 503\. Trying again/);
});

test('creating an album is not sent again after an unclear failure, so it never makes two', async () => {
  const server = await signedIn({ env: { MOCK_BUSY_CALLS: '1', MOCK_BUSY_METHOD: 'flickr.photosets.create', MOCK_BUSY_STATUS: '502' } });
  const albums = server.flickr().albums.length;
  const created = await server.request('/api/albums', { body: { action: 'create', title: 'Once only', photoIds: ['5006'] } });
  assert.equal(created.status, 502);
  assert.equal(server.flickr().albums.length, albums + 1, 'exactly one album, not two');
  assert.equal(server.flickr().busy, 1, 'tried once');
});

test('Flickr turning a write away as busy is safe to send again', async () => {
  const server = await signedIn({ env: { MOCK_BUSY_CALLS: '1', MOCK_BUSY_METHOD: 'flickr.photosets.create', MOCK_BUSY_STATUS: '503' } });
  const created = await (await server.request('/api/albums', { body: { action: 'create', title: 'After a busy moment', photoIds: ['5006'] } })).json();
  assert.match(String(created.id), /^\d+$/);
  assert.equal(server.flickr().albums.filter(album => album.title === 'After a busy moment').length, 1);
});

test('a call that stays busy gives up after three retries', async () => {
  const server = await signedIn({ env: { MOCK_BUSY_CALLS: '10', MOCK_BUSY_METHOD: 'flickr.photos.setMeta' } });
  const result = await (await rename(server, ['5004'])).json();
  assert.equal(result.done, 0);
  assert.match(result.errors[0], /5004: title: Flickr returned HTTP 503/);
  assert.equal(server.flickr().busy, 4, 'one try and three retries');
});

async function upload(server, name, content, extra = {}) {
  const form = new FormData();
  form.set('photo', new File([content], name, { type: 'image/jpeg' }));
  form.set('title', name);
  form.set('privacy', 'private');
  for (const [field, value] of Object.entries(extra)) form.set(field, value);
  const response = await fetch(`${server.origin}/api/upload`, {
    method: 'POST', body: form,
    headers: { Origin: server.origin, Cookie: [...server.jar].map(([n, v]) => `${n}=${v}`).join('; ') },
  });
  return { status: response.status, body: await response.json() };
}

test('an upload whose reply was lost is recovered without a second copy', async () => {
  const server = await signedIn({ env: { MOCK_UPLOAD_DROP: '1' } });
  const before = server.flickr().photos.length;
  const { status, body } = await upload(server, 'IMG_9001.jpg', 'first photo bytes');
  assert.equal(status, 200);
  assert.equal(body.recovered, true);
  const photos = server.flickr().photos;
  assert.equal(photos.length, before + 1, 'only one copy on Flickr');
  assert.equal(body.id, photos.at(-1).id);
  assert.deepEqual(server.flickr().calls.filter(call => call === 'upload').length, 2);
});

test('a lost reply is not mistaken for an identical photo that was already on Flickr', async () => {
  const dir = tempDir();
  const first = await signedIn({ dir });
  const { body: earlier } = await upload(first, 'IMG_9100.jpg', 'same bytes');
  await first.stop();
  // Pretend that copy went up last year.
  const state = JSON.parse(readFileSync(join(dir, 'flickr.json'), 'utf8'));
  state.photos.find(photo => photo.id === earlier.id).dateupload = 1765000000;
  writeFileSync(join(dir, 'flickr.json'), JSON.stringify(state));
  const server = await startServer({ dir, env: { MOCK_UPLOAD_DROP: '1' } });
  servers.push(server);
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  const { status, body } = await upload(server, 'IMG_9100 again.jpg', 'same bytes');
  assert.equal(status, 200);
  assert.deepEqual(body, { duplicate: true, unconfirmed: true, existing: earlier.id });
});

test('uploads still skip real duplicates when asked, and upload normally otherwise', async () => {
  const server = await signedIn();
  const first = await upload(server, 'IMG_9002.jpg', 'second photo bytes');
  assert.equal(first.status, 200);
  assert.match(first.body.id, /^\d+$/);
  const again = await upload(server, 'IMG_9002 copy.jpg', 'second photo bytes', { dedup: '1' });
  assert.deepEqual(again.body, { duplicate: true, existing: first.body.id });
});

test('Quit stops the app, but only from the app itself', async () => {
  const server = await startServer();
  servers.push(server);
  const outside = await fetch(`${server.origin}/api/quit`, { method: 'POST', headers: { Origin: 'https://example.com' }, body: '{}' });
  assert.equal(outside.status, 403);
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.app, 'flickr-manager');
  assert.equal(status.launcher, 'script');
  const quit = await server.request('/api/quit', { body: {} });
  assert.deepEqual(await quit.json(), { ok: true });
  assert.equal(await server.exited, 0);
  assert.match(server.output, /stopped from the app/);
});

test('starting a second copy hands over to the one already running', async () => {
  const server = await startServer();
  servers.push(server);
  const second = spawn(process.execPath, ['--import', pathToFileURL(join(root, 'test', 'mock-flickr.mjs')).href, join(root, 'flickr-server.mjs'), '--open'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(server.port), FLICKR_MANAGER_NO_OPEN: '1', FLICKR_MANAGER_DATA: join(server.dir, 'data'), MOCK_STATE_FILE: join(server.dir, 'flickr.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  second.stdout.on('data', chunk => { output += chunk; });
  second.stderr.on('data', chunk => { output += chunk; });
  const code = await new Promise(resolve => second.once('exit', resolve));
  assert.equal(code, 0, output);
  assert.match(output, new RegExp(`already running at ${server.origin.replace(/[.:/]/g, '\\$&')}/`));
  assert.equal((await server.request('/api/status')).status, 200, 'the first copy keeps running');
});

test('a busy port held by another program is still reported clearly', async () => {
  const { createServer } = await import('node:http');
  const other = createServer((req, res) => res.end('not flickr manager')).listen(0, '127.0.0.1');
  await new Promise(resolve => other.once('listening', resolve));
  const { port } = other.address();
  const child = spawn(process.execPath, [join(root, 'flickr-server.mjs')], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), FLICKR_MANAGER_DATA: join(tempDir(), 'data') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  const code = await new Promise(resolve => child.once('exit', resolve));
  other.close();
  assert.equal(code, 1);
  assert.match(output, new RegExp(`Port ${port} is unavailable`));
});

test('the usage file is plain JSON keyed by a hash, never the API key itself', async () => {
  const dir = tempDir();
  const server = await signedIn({ dir });
  await server.stop();
  const saved = readFileSync(join(dir, 'data', 'flickr-usage.json'), 'utf8');
  assert.ok(!saved.includes(VALID_KEY));
  const [buckets] = Object.values(JSON.parse(saved));
  assert.equal(Object.values(buckets).reduce((a, b) => a + b, 0), 3);
});
