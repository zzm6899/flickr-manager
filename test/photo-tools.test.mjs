// Licences, locations, groups, downloads, comments and the other one-setting changes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
const get = async (server, path) => (await server.request(path)).json();
const post = async (server, path, body) => (await server.request(path, { body })).json();
const stored = (server, id) => server.flickr().photos.find(photo => photo.id === id);

test('bulk edits set licences and locations, and take locations off', async () => {
  const server = await signedIn();
  const result = await post(server, '/api/bulk-edit', { edits: [
    { id: '5000', license: '4', place: { lat: -33.8599, lon: 151.211 } }, { id: '5001', place: null }, { id: '5005', place: null }] });
  assert.equal(result.done, 3, JSON.stringify(result));
  assert.deepEqual([stored(server, '5000').license, stored(server, '5000').latitude, stored(server, '5000').longitude], [4, -33.8599, 151.211]);
  assert.equal(stored(server, '5001').latitude, 0);
  for (const edit of [{ id: '5000', license: '7' }, { id: '5000', license: 4 }, { id: '5000', place: { lat: 91, lon: 0 } }, { id: '5000', place: { lat: '1', lon: 2 } }, { id: '5000', place: 'home' }]) {
    assert.equal((await server.request('/api/bulk-edit', { body: { edits: [edit] } })).status, 400, JSON.stringify(edit));
  }
});

test('an account with no location privacy setting is told what to do', async () => {
  const server = await signedIn({ env: { MOCK_NO_GEO_PRIVACY: '1' } });
  const result = await post(server, '/api/bulk-edit', { edits: [{ id: '5005', place: { lat: 1, lon: 2 } }] });
  assert.equal(result.done, 0);
  assert.match(result.errors.join(), /privacy settings/);
});

test('backups keep the licence and location', async () => {
  const server = await signedIn();
  const base = { title: 'a', description: '', tags: [], taken: '' };
  const saved = await post(server, '/api/backups', { label: 'x', photos: [
    { id: '5000', ...base, license: '0', place: { lat: -33.89, lon: 151.27, accuracy: 16 } }, { id: '5001', ...base, license: '4', place: null }, { id: '5002', ...base }] });
  const { photos } = await get(server, `/api/backups/${saved.id}`);
  assert.deepEqual(photos[0].place, { lat: -33.89, lon: 151.27, accuracy: 16 });
  assert.equal(photos[0].license, '0');
  assert.equal(photos[1].place, null);
  assert.ok(!('place' in photos[2]) && !('license' in photos[2]));
});

test('safety, type and rotation change each photo', async () => {
  const server = await signedIn();
  const photoIds = ['5000', '5001'];
  for (const body of [{ action: 'safety', level: '2' }, { action: 'content', type: '3' }, { action: 'rotate', degrees: '270' }]) {
    assert.equal((await post(server, '/api/organize', { photoIds, ...body })).done, 2);
  }
  const photo = stored(server, '5001');
  assert.deepEqual([photo.safety, photo.content, photo.rotated], ['2', '3', 270]);
  assert.equal((await server.request('/api/organize', { body: { action: 'rotate', degrees: '45', photoIds } })).status, 400);
});

test('groups are listed, stop at their limit, and count photos waiting for a moderator', async () => {
  const server = await signedIn();
  const { groups } = await get(server, '/api/groups');
  assert.deepEqual(groups.map(group => group.name), ['Cosplay Australia', 'Sydney Photos']);
  const photoIds = ['5000', '5001', '5002', '5003', '5004'];
  const limited = await post(server, '/api/organize', { action: 'group', groupId: '111@N20', photoIds });
  assert.equal(limited.done, 3);
  assert.equal(limited.stopped, 'Photo limit reached');
  assert.match(limited.errors[1], /Not sent/);
  const calls = server.flickr().calls.filter(name => name === 'flickr.groups.pools.add').length;
  assert.equal(calls, 4, 'nothing is sent after the limit');
  const moderated = await post(server, '/api/organize', { action: 'group', groupId: '222@N20', photoIds });
  assert.deepEqual([moderated.done, moderated.waiting], [5, 5]);
});

test('downloads use the original, keep same-named photos apart and skip what is there', async () => {
  const downloads = tempDir();
  const server = await signedIn({ env: { FLICKR_MANAGER_DOWNLOADS: downloads } });
  const body = { action: 'download', folder: '../Expo: 2026', photoIds: ['5000', '5002', '5003'], titles: { 5000: 'ZMO/001.jpg', 5002: 'Same', 5003: 'same' } };
  const first = await post(server, '/api/organize', body);
  assert.deepEqual([first.done, first.smaller, first.kept, first.errors], [3, 1, 0, []]);
  const folders = readdirSync(downloads);
  assert.equal(folders.length, 1, 'the folder name can’t leave Downloads');
  const files = readdirSync(join(downloads, folders[0]));
  assert.equal(files.length, 3, files.join());
  assert.ok(files.includes('ZMO_001.jpg'));
  assert.equal(readFileSync(join(downloads, folders[0], 'ZMO_001.jpg'), 'utf8'), 'picture /1/5000_o.jpg');
  const second = await post(server, '/api/organize', body);
  assert.deepEqual([second.done, second.kept], [3, 3]);
  assert.equal(readdirSync(join(downloads, folders[0])).length, 3);
});

test('photo details: people, camera and views, each able to fail alone', async () => {
  const server = await signedIn();
  const people = await get(server, '/api/photo-more?part=people&id=5000');
  assert.equal(people.comments[0].text, 'Love the light & colour');
  assert.equal(people.faves.total, 1);
  assert.deepEqual((await get(server, '/api/photo-more?part=people&id=5003')).comments, []);
  const info = await get(server, '/api/photo-more?part=info&id=5000');
  assert.equal(info.exif.camera, 'Sony ILCE-7M4');
  assert.equal(info.exif.tags.find(item => item.tag === 'ISO').value, '800');
  assert.equal(info.places.albums[0].title, 'Expo 2026');
  const hidden = await get(server, '/api/photo-more?part=info&id=5001');
  assert.equal(hidden.exif.code, 2);
  assert.equal(hidden.sizes.length, 3);
  const views = await get(server, '/api/photo-more?part=views&id=5000');
  assert.equal(views.daily.length, 14);
  assert.ok(views.daily.some(day => day.views === 0) && views.daily.some(day => day.views > 0));
  assert.equal((await server.request('/api/photo-more?part=nope&id=5000')).status, 400);
});

test('comments can be posted and deleted, and show up in the feed', async () => {
  const server = await signedIn();
  const added = await post(server, '/api/comments', { action: 'add', photoId: '5003', text: ' Thanks! ' });
  assert.deepEqual(added.comments.map(item => [item.text, item.mine]), [['Thanks!', true]]);
  const { events } = await get(server, '/api/feed');
  assert.deepEqual(events.map(event => [event.photoId, event.mine]), [['5003', true], ['5000', false]]);
  await get(server, '/api/feed');
  assert.equal(server.flickr().calls.filter(name => name === 'flickr.activity.userPhotos').length, 1, 'the feed is kept for an hour');
  assert.deepEqual((await post(server, '/api/comments', { action: 'delete', photoId: '5003', commentId: added.comments[0].id })).comments, []);
  assert.equal((await server.request('/api/comments', { body: { action: 'add', photoId: '5003', text: '  ' } })).status, 400);
});

test('album order and account limits', async () => {
  const server = await signedIn({ env: { MOCK_EXTRA_ALBUMS: '3' } });
  const order = server.flickr().albums.map(album => album.id).reverse();
  assert.ok((await post(server, '/api/albums', { action: 'order', albumIds: order })).ok);
  assert.deepEqual(server.flickr().albums.map(album => album.id), order);
  assert.equal((await server.request('/api/albums', { body: { action: 'order', albumIds: [order[0], order[0]] } })).status, 400);
  const account = await get(server, '/api/account');
  assert.deepEqual([account.plan.pro, account.limits.maxUpload], [true, 209715200]);
});

test('downloads never replace a file, even when many photos share a title', async () => {
  const downloads = tempDir(), dir = tempDir();
  const env = { FLICKR_MANAGER_DOWNLOADS: downloads };
  const server = await signedIn({ env, dir });
  const photoIds = ['5000', '5001', '5003', '5004', '5005'];
  const body = { action: 'download', folder: 'Set', photoIds, titles: Object.fromEntries(photoIds.map(id => [id, 'Same'])) };
  mkdirSync(join(downloads, 'Set'));
  writeFileSync(join(downloads, 'Set', 'Same.jpg'), 'my own edit');
  assert.deepEqual((await post(server, '/api/organize', body)).errors, []);
  const read = () => readdirSync(join(downloads, 'Set')).map(name => readFileSync(join(downloads, 'Set', name), 'utf8')).sort();
  const expected = ['my own edit', ...photoIds.map(id => `picture /1/${id}_o.jpg`)].sort();
  assert.deepEqual(read(), expected);
  // A restart still knows which file belongs to which photo.
  await server.stop();
  const again = await signedIn({ env, dir });
  assert.equal((await post(again, '/api/organize', body)).kept, 5);
  assert.deepEqual(read(), expected);
});

test('videos are refused and long titles in any script are shortened to fit', async () => {
  const downloads = tempDir();
  const server = await signedIn({ env: { FLICKR_MANAGER_DOWNLOADS: downloads } });
  const result = await post(server, '/api/organize', { action: 'download', folder: 'Set', photoIds: ['5007', '5000'], titles: { 5000: '写真'.repeat(100) } });
  assert.equal(result.done, 1);
  assert.match(result.errors.join(), /5007: This is a video/);
});

test('a posted comment is not reported as failed when the list can’t be read back', async () => {
  const server = await signedIn({ env: { MOCK_NO_COMMENT_LIST: '1' } });
  const result = await post(server, '/api/comments', { action: 'add', photoId: '5000', text: 'Hi' });
  assert.equal(result.ok, true);
  assert.ok(result.comments.error);
  assert.equal(server.flickr().comments.length, 2);
});

test('the feed reads every page', async () => {
  const server = await signedIn({ env: { MOCK_FEED_PAGE: '1' } });
  for (const photoId of ['5003', '5004']) await post(server, '/api/comments', { action: 'add', photoId, text: 'Hi' });
  assert.equal((await get(server, '/api/feed')).events.length, 3);
});
