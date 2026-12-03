// Test-only stand-in for the Flickr API. Load it with:
//   node --import ./test/mock-flickr.mjs flickr-server.mjs
// It replaces fetch for flickr.com hosts, checks OAuth signatures and keeps a small in-memory library.
// MOCK_STATE_FILE persists the library between restarts; MOCK_OFFLINE, MOCK_REVOKE_TOKENS and
// MOCK_FAIL_PHOTO / MOCK_FAIL_ADD_TAG simulate outages, revoked sign-ins and per-photo failures.
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const VALID_KEY = '0123456789abcdef0123456789abcdef';
export const VALID_SECRET = 'fedcba9876543210';
export const USER = { nsid: '12345678@N00', username: 'zacmorgan', fullname: 'Zac Morgan' };

const stateFile = process.env.MOCK_STATE_FILE;
const realFetch = globalThis.fetch;
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

const colours = ['#a8412d', '#3b6547', '#2f4f6f', '#8a6d1f', '#6b3f6f', '#1f6b66'];
const thumb = (label, i) => 'data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${colours[i % colours.length]}"/>` +
  `<text x="200" y="165" font-family="sans-serif" font-size="40" fill="#fffef9" text-anchor="middle">${label}</text></svg>`);

function initialState() {
  const titles = ['ZMO-001', 'ZMO-002', 'ZMO-003', 'ZMO-010', 'ZMO-011', 'ZMO-100', 'Sunset at Bondi', 'IMG_4402.jpg'];
  const tags = [['smash', 'Sea Life'], ['smash', 'sealife', 'cosplay'], ['Red Sea'], ['readsea'], [], [], ['beach', 'Sea Life'], []];
  const photos = titles.map((title, i) => ({
    id: String(5000 + i), title, description: i === 0 ? 'Opening ceremony' : '', tags: tags[i],
    ispublic: i % 3 ? 1 : 0, isfriend: 0, isfamily: 0, dateupload: 1764000000 + i * 3600,
    datetaken: `2026-11-${String(20 - i).padStart(2, '0')} 10:00:00`,
  }));
  return {
    photos,
    albums: [{ id: '72157700000000001', title: 'SMASH! 2026', description: 'Day one', photos: ['5000', '5001', '5002', '5003', '5004', '5005'] }],
    calls: [],
  };
}

const db = stateFile && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : initialState();
const save = () => { if (stateFile) writeFileSync(stateFile, JSON.stringify(db, null, 2)); };
save();

const tokenSecrets = { reqtok: 'reqsecret', acctok: 'accsecret' };
const clean = tag => tag.toLowerCase().replace(/[^\p{L}\p{N}:=]/gu, '');

function verify(method, url, params) {
  const signature = params.get('oauth_signature');
  const pairs = [...params].filter(([name]) => name !== 'oauth_signature')
    .map(([name, value]) => `${encode(name)}=${encode(value)}`).sort();
  const base = [method, encode(url), encode(pairs.join('&'))].join('&');
  const token = params.get('oauth_token');
  const key = `${encode(VALID_SECRET)}&${encode(token ? tokenSecrets[token] || '' : '')}`;
  return params.get('oauth_consumer_key') === VALID_KEY &&
    createHmac('sha1', key).update(base).digest('base64') === signature;
}

const text = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
const json = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const failure = (code, message) => json({ stat: 'fail', code, message });

function photoListItem(photo) {
  return {
    id: photo.id, owner: USER.nsid, secret: 'abc', server: '1', farm: 1, title: photo.title,
    ispublic: photo.ispublic, isfriend: photo.isfriend, isfamily: photo.isfamily,
    dateupload: String(photo.dateupload), datetaken: photo.datetaken, media: 'photo',
    description: { _content: photo.description }, tags: photo.tags.map(clean).join(' '),
    url_m: thumb(photo.title.slice(0, 12), Number(photo.id)), url_l: thumb(photo.title.slice(0, 12), Number(photo.id)),
  };
}

const paged = (root, item, list) => ({ [root]: { page: 1, pages: 1, perpage: 500, total: list.length, [item]: list }, stat: 'ok' });

function parseTags(value) {
  return [...String(value).matchAll(/"([^"]+)"|(\S+)/g)].map(match => match[1] || match[2]);
}

function rest(params) {
  const method = params.get('method');
  db.calls.push(method);
  const photo = () => db.photos.find(item => item.id === params.get('photo_id'));
  if (method === 'flickr.auth.oauth.checkToken') {
    if (process.env.MOCK_REVOKE_TOKENS === '1' || params.get('oauth_token') !== 'acctok') return failure(98, 'Invalid auth token');
    return json({ oauth: { token: { _content: 'acctok' }, perms: { _content: 'write' }, user: USER }, stat: 'ok' });
  }
  if (method === 'flickr.tags.getListUserRaw') {
    const raw = new Map();
    for (const tag of db.photos.flatMap(item => item.tags)) raw.set(clean(tag), new Set([...(raw.get(clean(tag)) || []), tag]));
    return json({ who: { id: USER.nsid, tags: { tag: [...raw].map(([key, forms]) => ({ clean: key, raw: [...forms].map(form => ({ _content: form })) })) } }, stat: 'ok' });
  }
  if (method === 'flickr.photos.removeTag') {
    const [photoId, key] = String(params.get('tag_id')).split('-');
    const owner = db.photos.find(item => item.id === photoId);
    if (!owner || !owner.tags.some(tag => clean(tag) === key)) return failure(1, 'Tag not found');
    owner.tags = owner.tags.filter(tag => clean(tag) !== key);
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photosets.getList') {
    return json(paged('photosets', 'photoset', db.albums.map(album => ({
      id: album.id, title: { _content: album.title }, description: { _content: album.description },
      photos: album.photos.length, primary: album.photos[0],
    }))));
  }
  if (method === 'flickr.people.getPhotos') return json(paged('photos', 'photo', db.photos.map(photoListItem)));
  if (method === 'flickr.photos.getNotInSet') {
    const filed = new Set(db.albums.flatMap(album => album.photos));
    return json(paged('photos', 'photo', db.photos.filter(item => !filed.has(item.id)).map(photoListItem)));
  }
  if (method === 'flickr.photosets.getPhotos') {
    const album = db.albums.find(item => item.id === params.get('photoset_id'));
    if (!album) return failure(1, 'Photoset not found');
    const list = album.photos.map(id => db.photos.find(item => item.id === id)).filter(Boolean)
      .map((item, index) => ({ ...photoListItem(item), isprimary: index === 0 ? '1' : '0' }));
    return json({ photoset: { id: album.id, page: 1, pages: 1, total: list.length, photo: list }, stat: 'ok' });
  }
  const target = photo();
  if (method.startsWith('flickr.photos.') && !target) return failure(1, 'Photo not found');
  if (method === 'flickr.photos.getInfo') {
    return json({ photo: {
      id: target.id, owner: { nsid: USER.nsid }, title: { _content: target.title }, description: { _content: target.description },
      tags: { tag: target.tags.map(tag => ({ id: `${target.id}-${clean(tag)}`, raw: tag, _content: clean(tag) })) },
      visibility: { ispublic: target.ispublic, isfriend: target.isfriend, isfamily: target.isfamily },
      permissions: { permcomment: 3, permaddmeta: 2 }, dates: { taken: target.datetaken, posted: String(target.dateupload) },
    }, stat: 'ok' });
  }
  if (method === 'flickr.photos.setMeta') {
    if (process.env.MOCK_FAIL_PHOTO === target.id) return failure(2, 'Permission denied');
    if (!params.has('title') && !params.has('description')) return failure(3, 'Nothing to set');
    if (params.has('title')) target.title = params.get('title');
    if (params.has('description')) target.description = params.get('description');
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photos.addTags') {
    if (process.env.MOCK_FAIL_ADD_TAG && parseTags(params.get('tags')).includes(process.env.MOCK_FAIL_ADD_TAG)) return failure(1, 'Tag rejected');
    // Like Flickr, a tag whose clean form is already on the photo is ignored.
    for (const tag of parseTags(params.get('tags'))) if (!target.tags.some(old => clean(old) === clean(tag))) target.tags.push(tag);
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photos.setTags') {
    target.tags = parseTags(params.get('tags'));
    save();
    return json({ stat: 'ok' });
  }
  return failure(112, `Method "${method}" not found`);
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (!/(^|\.)flickr\.com$/.test(url.hostname)) return realFetch(input, options);
  if (process.env.MOCK_OFFLINE === '1') throw new TypeError('fetch failed');
  const path = `${url.origin}${url.pathname}`;
  if (url.hostname === 'www.flickr.com' && url.pathname.startsWith('/services/oauth/')) {
    const params = url.searchParams;
    if (params.get('oauth_consumer_key') !== VALID_KEY) return text('oauth_problem=consumer_key_unknown', 401);
    if (!verify('GET', path, params)) return text('oauth_problem=signature_invalid', 401);
    if (url.pathname.endsWith('/request_token')) {
      return text('oauth_callback_confirmed=true&oauth_token=reqtok&oauth_token_secret=reqsecret');
    }
    if (url.pathname.endsWith('/access_token')) {
      if (params.get('oauth_token') !== 'reqtok' || !params.get('oauth_verifier')) return text('oauth_problem=token_rejected', 401);
      return text(`fullname=${encode(USER.fullname)}&oauth_token=acctok&oauth_token_secret=accsecret&user_nsid=${encode(USER.nsid)}&username=${USER.username}`);
    }
  }
  if (path === 'https://api.flickr.com/services/rest') {
    const params = new URLSearchParams(String(options.body));
    if (!verify('POST', path, params)) return failure(96, 'Invalid signature');
    return rest(params);
  }
  return text('Not found', 404);
};
