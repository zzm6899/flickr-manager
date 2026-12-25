import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signIn } from './helpers.mjs';
import { VALID_KEY, VALID_SECRET } from './mock-flickr.mjs';

let server;
before(async () => { server = await startServer(); });
after(async () => { await server?.stop(); });

test('serves the app and its scripts', async () => {
  for (const path of ['/', '/app.js', '/bulk-edit.js', '/style.css', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/montserrat.woff2', '/montserrat-ext.woff2']) {
    const response = await server.request(path);
    assert.equal(response.status, 200, path);
  }
});

test('reports a fresh install as not configured', async () => {
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.configured, false);
  assert.equal(status.connected, false);
  assert.equal(status.bulkEdit, true);
});

test('an unknown API key comes back to the app with a readable error', async () => {
  const { location } = await signIn(server, { key: 'a'.repeat(32), secret: VALID_SECRET });
  const url = new URL(location, server.origin);
  assert.equal(url.pathname, '/');
  assert.equal(url.searchParams.get('auth_kind'), 'credentials');
  assert.match(url.searchParams.get('auth_error'), /doesn’t recognise that API key/);
});

test('a wrong secret is reported as a secret problem', async () => {
  const { location } = await signIn(server, { key: VALID_KEY, secret: '0'.repeat(16) });
  const url = new URL(location, server.origin);
  assert.match(url.searchParams.get('auth_error'), /rejected the API secret/);
});

test('a callback without a pending sign-in redirects instead of showing JSON', async () => {
  const response = await server.request('/api/callback?oauth_token=nope&oauth_verifier=x');
  assert.equal(response.status, 303);
  assert.match(new URL(response.headers.get('location'), server.origin).searchParams.get('auth_error'), /expired or was cancelled/);
});

test('signs in through OAuth and lands back on the app', async () => {
  const { location } = await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  assert.equal(location, '/?signed_in=1');
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.connected, true);
  assert.equal(status.name, 'Zac Morgan');
  assert.equal(status.staySignedIn, false);
});

test('the library includes descriptions and dates taken for bulk edits', async () => {
  const library = await (await server.request('/api/library')).json();
  const first = library.photos.find(photo => photo.id === '5000');
  assert.equal(first.description._content, 'Opening ceremony');
  assert.match(first.datetaken, /^2026-11-20/);
});

test('the library brings licences, locations, faves and album views for the Stats page', async () => {
  const library = await (await server.request('/api/library')).json();
  assert.deepEqual(library.licenses, { 0: 'All Rights Reserved', 4: 'Attribution License', 7: 'No known copyright restrictions', 9: 'Public Domain Dedication (CC0)' });
  const first = library.photos.find(photo => photo.id === '5000');
  assert.equal(first.license, '0');
  assert.equal(Number(first.latitude), -33.89);
  assert.ok('count_faves' in first && 'count_comments' in first);
  assert.equal(library.albums[0].count_views, 321);
  const lookups = () => server.flickr().calls.filter(method => method === 'flickr.photos.licenses.getInfo').length;
  const before = lookups();
  assert.ok(before <= 1);
  await server.request('/api/library');
  assert.equal(lookups(), before, 'licence names are fetched once per run');
});

test('sets an album cover from one of its photos', async () => {
  const albumId = server.flickr().albums[0].id;
  const response = await server.request('/api/albums', { body: { action: 'cover', albumId, photoId: '5003' } });
  assert.equal(response.status, 200);
  assert.equal(server.flickr().albums[0].primary, '5003');
  const album = await (await server.request('/api/album?id=' + albumId)).json();
  assert.equal(album.photo.find(photo => photo.isprimary === '1').id, '5003');
  const outside = await server.request('/api/albums', { body: { action: 'cover', albumId, photoId: '5007' } });
  assert.notEqual(outside.status, 200, 'a photo from outside the album can’t be its cover');
});

test('bulk edit renames photos and adds descriptions and tags', async () => {
  const response = await server.request('/api/bulk-edit', { body: { edits: [
    { id: '5000', title: 'zmo_001' },
    { id: '5001', title: 'zmo_002', description: 'Day one', addTags: ['expo 2026', 'cosplay'] },
  ] } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { done: 2, errors: [] });
  const photos = server.flickr().photos;
  assert.equal(photos[0].title, 'zmo_001');
  assert.equal(photos[0].description, 'Opening ceremony', 'description untouched when not sent');
  assert.equal(photos[1].title, 'zmo_002');
  assert.equal(photos[1].description, 'Day one');
  assert.deepEqual(photos[1].tags, ['expo', 'sealife', 'cosplay', 'expo 2026']);
});

test('bulk edit removes tags by any spelling', async () => {
  const result = await (await server.request('/api/bulk-edit', { body: { edits: [
    { id: '5001', removeTags: ['COSPLAY', 'not-there'] },
  ] } })).json();
  assert.deepEqual(result, { done: 1, errors: [] });
  assert.ok(!server.flickr().photos[1].tags.includes('cosplay'));
  assert.ok(server.flickr().photos[1].tags.includes('expo'));
});

test('bulk edit sets dates taken', async () => {
  const result = await (await server.request('/api/bulk-edit', { body: { edits: [
    { id: '5008', taken: '2026-11-21 18:45:00' },
  ] } })).json();
  assert.deepEqual(result, { done: 1, errors: [] });
  assert.equal(server.flickr().photos[8].datetaken, '2026-11-21 18:45:00');
  for (const taken of ['2026-02-30 10:00:00', '2026-11-21T18:45', '1800-01-01 00:00:00', '2999-01-01 00:00:00', '2026-11-21 24:00:00']) {
    const response = await server.request('/api/bulk-edit', { body: { edits: [{ id: '5008', taken }] } });
    assert.equal(response.status, 400, taken);
  }
});

test('bulk edit reports per-photo failures without stopping the batch', async () => {
  await server.stop();
  server = await startServer({ dir: server.dir, env: { MOCK_FAIL_PHOTO: '5002' } });
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  const result = await (await server.request('/api/bulk-edit', { body: { edits: [
    { id: '5002', title: 'zmo_003' }, { id: '5003', title: 'zmo_004' },
  ] } })).json();
  assert.equal(result.done, 1);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^5002: title: Permission denied/);
  assert.equal(server.flickr().photos[3].title, 'zmo_004');
});

test('bulk edit validates its input', async () => {
  const cases = [
    { edits: [] },
    { edits: Array.from({ length: 101 }, (_, i) => ({ id: String(i + 1), title: 'x' })) },
    { edits: [{ id: 'abc', title: 'x' }] },
    { edits: [{ id: '5000' }] },
    { edits: [{ id: '5000', title: 'a' }, { id: '5000', title: 'b' }] },
    { edits: [{ id: '5000', title: 'x'.repeat(301) }] },
    { edits: [{ id: '5000', addTags: ['bad "quote"'] }] },
  ];
  for (const body of cases) {
    const response = await server.request('/api/bulk-edit', { body });
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80));
  }
});

test('lists every tag with its raw spellings', async () => {
  const { tags } = await (await server.request('/api/tags')).json();
  const sea = tags.find(tag => tag.clean === 'sealife');
  assert.deepEqual(sea.raw.sort(), ['Sea Life', 'sealife']);
  assert.ok(tags.some(tag => tag.clean === 'readsea'));
});

test('merges a misspelt tag into another across photos', async () => {
  const result = await (await server.request('/api/tags', { body: { action: 'rename', from: 'readsea', to: 'Red Sea', photoIds: ['5003', '5004'] } })).json();
  assert.deepEqual(result, { done: 2, errors: [] }, 'a photo without the tag counts as done');
  assert.deepEqual(server.flickr().photos[3].tags, ['Red Sea']);
});

test('fixes the spelling of a tag that keeps the same clean form', async () => {
  const result = await (await server.request('/api/tags', { body: { action: 'rename', from: 'sealife', to: 'Sea Life', photoIds: ['5001'] } })).json();
  assert.equal(result.done, 1);
  assert.ok(server.flickr().photos[1].tags.includes('Sea Life'));
  assert.ok(!server.flickr().photos[1].tags.includes('sealife'));
});

test('removes a tag from photos', async () => {
  const result = await (await server.request('/api/tags', { body: { action: 'remove', from: 'beach', photoIds: ['5006'] } })).json();
  assert.equal(result.done, 1);
  assert.deepEqual(server.flickr().photos[6].tags, ['Sea Life']);
});

test('a failed spelling change puts the original tag back', async () => {
  await server.stop();
  server = await startServer({ dir: server.dir, env: { MOCK_FAIL_ADD_TAG: 'EXPO' } });
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  const result = await (await server.request('/api/tags', { body: { action: 'rename', from: 'expo', to: 'EXPO', photoIds: ['5000'] } })).json();
  assert.equal(result.done, 0);
  assert.match(result.errors[0], /^5000: Tag rejected/);
  assert.ok(server.flickr().photos[0].tags.includes('expo'), 'original tag restored');
});

test('tag actions validate their input', async () => {
  for (const body of [
    { action: 'rename', from: 'expo', to: '', photoIds: ['5000'] },
    { action: 'explode', from: 'expo', photoIds: ['5000'] },
    { action: 'remove', from: '', photoIds: ['5000'] },
    { action: 'remove', from: 'expo', photoIds: [] },
    { action: 'rename', from: 'expo', to: 'has "quotes"', photoIds: ['5000'] },
  ]) assert.equal((await server.request('/api/tags', { body })).status, 400, JSON.stringify(body));
});

test('stats combine all-time totals, 14 days, popular photos and referrers', async () => {
  const stats = await (await server.request('/api/stats')).json();
  assert.equal(stats.available, true);
  assert.equal(stats.totals.all, 12345);
  assert.equal(stats.totals.albums, 600);
  assert.equal(stats.daily.length, 14);
  assert.match(stats.daily[13].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(stats.daily.every(day => day.views > 0));
  assert.ok(stats.popular.length > 0 && stats.popular[0].views >= stats.popular.at(-1).views);
  assert.deepEqual(stats.domains.map(domain => domain.name), ['flickr.com', 'google.com', 'photos.example.org']);
  const library = await (await server.request('/api/library')).json();
  assert.ok(library.photos.some(photo => Number(photo.views) > 0), 'photos carry view counts');
});

test('POST requests from another origin are refused', async () => {
  const response = await fetch(server.origin + '/api/bulk-edit', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: `flickr_session=${server.jar.get('flickr_session')}` },
    body: JSON.stringify({ edits: [{ id: '5000', title: 'pwned' }] }),
  });
  assert.equal(response.status, 403);
});

test('logging out ends the session', async () => {
  const response = await server.request('/api/disconnect', { body: {} });
  assert.equal(response.status, 200);
  const status = await (await server.request('/api/status')).json();
  assert.equal(status.connected, false);
  assert.equal((await server.request('/api/library')).status, 401);
});

test('an account without stats gets a clear reason, not an error', async () => {
  await server.stop();
  server = await startServer({ dir: server.dir, env: { MOCK_NO_STATS: '1' } });
  await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  const response = await server.request('/api/stats');
  assert.equal(response.status, 200);
  const stats = await response.json();
  assert.equal(stats.available, false);
  assert.match(stats.reason, /Flickr Pro/);
  assert.deepEqual(stats.popular, []);
});

test('an offline PC gets a readable error instead of "fetch failed"', async () => {
  await server.stop();
  server = await startServer({ dir: server.dir, env: { MOCK_OFFLINE: '1' } });
  const { location } = await signIn(server, { key: VALID_KEY, secret: VALID_SECRET });
  assert.match(new URL(location, server.origin).searchParams.get('auth_error'), /Couldn’t reach Flickr/);
});
