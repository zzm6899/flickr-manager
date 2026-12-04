// Backups saved before bulk edits, so they can be undone.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, signIn, tempDir } from './helpers.mjs';
import { VALID_KEY, VALID_SECRET } from './mock-flickr.mjs';

const servers = [];
after(async () => { for (const server of servers) await server.stop(); });

async function signedIn(options = {}) {
  const server = await startServer(options);
  servers.push(server);
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  return server;
}

const photo = (id, extra = {}) => ({ id, title: `ZMO-${id}`, description: 'Opening ceremony', tags: ['Sea Life', 'smash'], taken: '2026-11-20 10:00:00', ...extra });
const save = (server, body) => server.request('/api/backups', { body });

test('a backup is saved, listed newest first, read back and downloaded', async () => {
  const server = await signedIn();
  const first = await (await save(server, { label: 'Rename photos', photos: [photo('5000'), photo('5001', { taken: '' })] })).json();
  assert.match(first.id, /^\d{8}-\d{9}-[0-9a-f]{6}$/);
  await new Promise(resolve => setTimeout(resolve, 1100));
  const second = await (await save(server, { label: 'Update descriptions and tags', photos: [photo('5002')] })).json();
  const { backups } = await (await server.request('/api/backups')).json();
  assert.deepEqual(backups.map(b => [b.id, b.label, b.count]), [[second.id, 'Update descriptions and tags', 1], [first.id, 'Rename photos', 2]]);
  assert.ok(Math.abs(backups[0].created - Date.now()) < 60000);
  const full = await (await server.request(`/api/backups/${first.id}`)).json();
  assert.deepEqual(full.photos[0], photo('5000'));
  const download = await server.request(`/api/backups/${first.id}?download=1`);
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="Flickr Manager backup \d{8} Rename photos\.json"$/);
});

test('only the newest 50 backups are kept', async () => {
  const dir = tempDir();
  const server = await signedIn({ dir });
  for (let i = 0; i < 53; i++) assert.equal((await save(server, { label: `Edit ${i}`, photos: [photo('5000')] })).status, 200);
  const { backups } = await (await server.request('/api/backups')).json();
  assert.equal(backups.length, 50);
  assert.equal(readdirSync(join(dir, 'data', 'backups')).length, 50);
  assert.ok(backups.every(b => b.label !== 'Edit 0' && b.label !== 'Edit 1' && b.label !== 'Edit 2'));
});

test('backups are checked, need a sign-in, and unknown ones are not found', async () => {
  const server = await signedIn();
  for (const body of [
    { label: 'x', photos: [] },
    { label: 'x', photos: [photo('not-an-id')] },
    { label: 'x', photos: [photo('5000', { taken: 'yesterday' })] },
    { label: 'x', photos: [photo('5000', { title: 'x'.repeat(301) })] },
    { label: 'x', photos: [photo('5000', { tags: Array(101).fill('tag') })] },
  ]) assert.equal((await save(server, body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await server.request('/api/backups/20260101-000000000-abcdef')).status, 404);
  assert.equal((await server.request('/api/backups/..%2F..%2Fsecret')).status, 404);
  const fresh = await startServer();
  servers.push(fresh);
  assert.equal((await fresh.request('/api/backups')).status, 401);
});

test('tag jobs fill in exact spellings and note spelling changes, for Undo', async () => {
  const server = await signedIn();
  const { id } = await (await save(server, { label: 'Rename tags', photos: [photo('5000', { tags: ['smash', 'sealife'] }), photo('5006', { tags: ['beach', 'sealife'] })] })).json();
  const renamed = await (await server.request('/api/tags', { body: { action: 'rename', from: 'Sea Life', to: 'SEA-life', photoIds: ['5000', '5006'], backup: id } })).json();
  assert.deepEqual(renamed, { done: 2, errors: [] });
  const backup = await (await server.request(`/api/backups/${id}`)).json();
  assert.deepEqual(backup.respell, ['sealife']);
  assert.deepEqual(backup.photos.map(p => [p.id, p.tags, p.exactTags]), [['5000', ['smash', 'Sea Life'], true], ['5006', ['beach', 'Sea Life'], true]]);
  assert.ok(server.flickr().photos.find(p => p.id === '5000').tags.includes('SEA-life'));
});
