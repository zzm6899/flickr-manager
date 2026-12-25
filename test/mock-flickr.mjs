// Test-only stand-in for the Flickr API. Load it with:
//   node --import ./test/mock-flickr.mjs flickr-server.mjs
// It replaces fetch for flickr.com hosts, checks OAuth signatures and keeps a small in-memory library.
// MOCK_STATE_FILE persists the library between restarts; MOCK_OFFLINE, MOCK_REVOKE_TOKENS and
// MOCK_FAIL_PHOTO / MOCK_FAIL_ADD_TAG simulate outages, revoked sign-ins and per-photo failures.
// MOCK_BUSY_CALLS (with MOCK_BUSY_METHOD) answers that many API calls with HTTP 503 first, and
// MOCK_UPLOAD_DROP=1 stores each new upload but loses the reply, like a dropped connection.
import { createHash, createHmac } from 'node:crypto';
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
  // MOCK_LIBRARY loads photos and albums from a JSON file instead, for screenshots with sample photos.
  if (process.env.MOCK_LIBRARY) return { ...JSON.parse(readFileSync(process.env.MOCK_LIBRARY, 'utf8')), calls: [] };
  const titles = ['ZMO-001', 'ZMO-002', 'ZMO-003', 'ZMO-010', 'ZMO-011', 'ZMO-100', 'Sunset at Bondi', 'IMG_4402.jpg'];
  const tags = [['expo', 'Sea Life'], ['expo', 'sealife', 'cosplay'], ['Red Sea'], ['readsea'], [], [], ['beach', 'Sea Life'], []];
  const photos = titles.map((title, i) => ({
    id: String(5000 + i), title, description: i === 0 ? 'Opening ceremony' : '', tags: tags[i],
    ispublic: i % 3 ? 1 : 0, isfriend: 0, isfamily: 0, dateupload: 1795600000 + i * 3600,
    datetaken: `2026-11-${String(20 - i).padStart(2, '0')} 10:00:00`, views: (i * 37 + 5) % 200,
    license: i < 5 ? 0 : 4, faves: (i * 5) % 7, comments: i % 3, latitude: i < 3 ? -33.89 : 0, longitude: i < 3 ? 151.27 : 0,
  }));
  // A photo Flickr has no date for, and a second upload of an existing photo.
  photos.push({ ...photos[7], id: '5008', title: 'Mystery shot', tags: [], datetaken: '2026-11-25 09:00:00', datetakenunknown: 1, dateupload: 1795700000 });
  photos.push({ ...photos[6], id: '5009', tags: [], dateupload: 1795800000 });
  // MOCK_EXTRA_PHOTOS adds that many older numbered photos (JBU001.jpg…), for testing pages.
  for (let n = 1; n <= Number(process.env.MOCK_EXTRA_PHOTOS || 0); n++) {
    photos.push({ id: String(6000 + n), title: `JBU${String(n).padStart(3, '0')}.jpg`, description: '', tags: [], ispublic: 1, isfriend: 0, isfamily: 0,
      dateupload: 1795000000 + n * 60, datetaken: '2026-10-01 09:00:00', views: 0, license: 0, faves: 0, comments: 0, latitude: 0, longitude: 0 });
  }
  const albums = [{ id: '72157700000000001', title: 'Expo 2026', description: 'Day one', photos: ['5000', '5001', '5002', '5003', '5004', '5005'] }];
  // MOCK_EXTRA_ALBUMS adds albums named like "Show 26 | Stage 1", for testing grouped albums.
  for (let n = 1; n <= Number(process.env.MOCK_EXTRA_ALBUMS || 0); n++) {
    albums.push({ id: '72157700000' + String(100000 + n), title: `Show 26 | Stage ${n}`, description: '', photos: ['5000', '5001', '5002'].slice(0, 1 + n % 3), created: 1790000000 + n * 86400 });
  }
  return {
    photos,
    albums,
    calls: [],
  };
}

const db = stateFile && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : initialState();
const save = () => { if (stateFile) writeFileSync(stateFile, JSON.stringify(db, null, 2)); };
save();

// A verifier of "delete" stands in for approving delete access on Flickr.
const tokenSecrets = { reqtok: 'reqsecret', acctok: 'accsecret', acctokdel: 'accsecret' };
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
    dateupload: String(photo.dateupload), datetaken: photo.datetaken, datetakenunknown: String(photo.datetakenunknown || 0), media: 'photo',
    description: { _content: photo.description }, tags: photo.tags.map(clean).join(' '), views: String(photo.views ?? 0),
    license: String(photo.license ?? 0), count_faves: String(photo.faves ?? 0), count_comments: String(photo.comments ?? 0),
    latitude: photo.latitude ?? 0, longitude: photo.longitude ?? 0, accuracy: photo.latitude ? 16 : 0,
    // A photo's image, when the state file gives one, stands in for its Flickr picture (used for screenshots).
    url_m: photo.image || thumb(photo.title.slice(0, 12), Number(photo.id)), url_l: photo.image || thumb(photo.title.slice(0, 12), Number(photo.id)),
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
    const token = params.get('oauth_token');
    if (process.env.MOCK_REVOKE_TOKENS === '1' || !['acctok', 'acctokdel'].includes(token)) return failure(98, 'Invalid auth token');
    return json({ oauth: { token: { _content: token }, perms: { _content: token === 'acctokdel' ? 'delete' : 'write' }, user: USER }, stat: 'ok' });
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
      photos: album.photos.length, primary: album.primary || album.photos[0], count_views: 321, date_create: String(album.created || 1790000000),
    }))));
  }
  // MOCK_NO_STATS stands in for an account without Flickr Pro stats.
  if (method.startsWith('flickr.stats.') && process.env.MOCK_NO_STATS === '1') return failure(1, 'User does not have stats');
  if (method === 'flickr.stats.getTotalViews') {
    const date = params.get('date');
    if (!date) return json({ stats: { total: { views: 12345 }, photos: { views: 9800 }, photostream: { views: 1900 }, sets: { views: 600 }, galleries: { views: 40 }, collections: { views: 5 } }, stat: 'ok' });
    const day = Number(date.slice(-2));
    return json({ stats: { total: { views: 20 + (day * 7) % 30 }, photos: { views: 10 }, photostream: { views: 5 }, sets: { views: 2 } }, stat: 'ok' });
  }
  if (method === 'flickr.stats.getPopularPhotos') {
    const top = [...db.photos].sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, Number(params.get('per_page')) || 10);
    return json(paged('photos', 'photo', top.map(photo => ({ ...photoListItem(photo), stats: { views: photo.views || 0, comments: 1, favorites: 2 } }))));
  }
  if (method === 'flickr.stats.getPhotostreamDomains') {
    if (!params.get('date')) return failure(3, 'Invalid date');
    return json({ domains: { page: 1, pages: 1, perpage: 10, total: 3, domain: [{ name: 'flickr.com', views: 120 }, { name: 'google.com', views: 34 }, { name: 'photos.example.org', views: 12 }] }, stat: 'ok' });
  }
  const album = () => db.albums.find(item => item.id === params.get('photoset_id'));
  if (method === 'flickr.photosets.create') {
    const id = String(72157700000000001n + BigInt(db.albums.length));
    db.albums.push({ id, title: params.get('title'), description: params.get('description') || '', photos: [params.get('primary_photo_id')] });
    save();
    return json({ photoset: { id, url: '' }, stat: 'ok' });
  }
  if (method === 'flickr.photosets.addPhoto') {
    if (!album()) return failure(1, 'Photoset not found');
    if (album().photos.includes(params.get('photo_id'))) return failure(3, 'Photo already in set');
    album().photos.push(params.get('photo_id'));
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photosets.setPrimaryPhoto') {
    const album = db.albums.find(item => item.id === params.get('photoset_id'));
    if (!album) return failure(1, 'Photoset not found');
    if (!album.photos.includes(params.get('photo_id'))) return failure(2, 'Photo not in set');
    album.primary = params.get('photo_id');
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photos.licenses.getInfo') {
    return json({ licenses: { license: [{ id: 0, name: 'All Rights Reserved', url: '' }, { id: 4, name: 'Attribution License', url: 'https://creativecommons.org/licenses/by/2.0/' }, { id: 7, name: 'No known copyright restrictions', url: '' }, { id: 9, name: 'Public Domain Dedication (CC0)', url: '' }] }, stat: 'ok' });
  }
  if (method === 'flickr.photosets.removePhoto') {
    if (!album()?.photos.includes(params.get('photo_id'))) return failure(3, 'Photo not in set');
    album().photos = album().photos.filter(id => id !== params.get('photo_id'));
    if (!album().photos.length) db.albums = db.albums.filter(item => item !== album());
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photosets.reorderPhotos') {
    album().photos = params.get('photo_ids').split(',');
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photos.delete') {
    if (params.get('oauth_token') !== 'acctokdel') return failure(99, 'Insufficient permissions');
    db.photos = db.photos.filter(item => item.id !== params.get('photo_id'));
    for (const item of db.albums) item.photos = item.photos.filter(id => id !== params.get('photo_id'));
    save();
    return json({ stat: 'ok' });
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
      .map((item, index) => ({ ...photoListItem(item), isprimary: (album.primary ? item.id === album.primary : index === 0) ? '1' : '0' }));
    return json({ photoset: { id: album.id, page: 1, pages: 1, total: list.length, photo: list }, stat: 'ok' });
  }
  if (method === 'flickr.photosets.orderSets') {
    const order = params.get('photoset_ids').split(',');
    db.albums.sort((a, b) => (order.indexOf(a.id) + 1 || 1e9) - (order.indexOf(b.id) + 1 || 1e9));
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.people.getUploadStatus') return json({ user: { id: USER.nsid, ispro: 1, username: { _content: USER.username },
    bandwidth: { usedbytes: 734003200, unlimited: 1 }, filesize: { maxbytes: 209715200 }, videos: { uploaded: 3, remaining: 'lots' } }, stat: 'ok' });
  if (method === 'flickr.people.getLimits') return json({ person: { nsid: USER.nsid, photos: { maxdisplaypx: 6144, maxupload: 209715200 } }, stat: 'ok' });
  if (method === 'flickr.groups.pools.getGroups') {
    if (Number(params.get('per_page')) > 400) return failure(1, 'per_page too large');
    return json({ groups: { page: 1, pages: 1, total: 2, group: [{ nsid: '111@N20', name: 'Sydney Photos', photos: 5120, member_count: 900 }, { nsid: '222@N20', name: 'Cosplay Australia', photos: 88, member_count: 40 }] }, stat: 'ok' });
  }
  if (method === 'flickr.groups.pools.add') {
    // The first group takes three photos; the second has a moderator.
    const pool = (db.pools ||= {})[params.get('group_id')] ||= [];
    if (pool.includes(params.get('photo_id'))) return failure(3, 'Photo already in pool');
    if (params.get('group_id') === '111@N20' && pool.length >= 3) return save(), failure(5, 'Photo limit reached');
    pool.push(params.get('photo_id'));
    save();
    return params.get('group_id') === '222@N20' ? failure(6, 'Your Photo has been added to the Pending Queue for this Pool') : json({ stat: 'ok' });
  }
  const comments = db.comments ||= [{ id: '99-5000-1', photo: '5000', author: '777@N01', authorname: 'Jess', text: 'Love the <b>light</b> &amp; colour', at: 1798000000 }];
  const commentItem = item => ({ id: item.id, author: item.author, authorname: item.authorname, datecreate: String(item.at), permalink: '', _content: item.text });
  if (method === 'flickr.photos.comments.deleteComment') {
    if (!comments.some(item => item.id === params.get('comment_id'))) return failure(2, 'Comment not found.');
    db.comments = comments.filter(item => item.id !== params.get('comment_id'));
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.activity.userPhotos') {
    save();
    const page = Number(params.get('page')) || 1, size = Number(process.env.MOCK_FEED_PAGE || 50);
    return json({ items: { page, pages: Math.ceil(comments.length / size) || 1, item: comments.slice((page - 1) * size, page * size).map(item => ({ type: 'photo', id: item.photo, title: { _content: db.photos.find(one => one.id === item.photo)?.title || '' },
      activity: { event: [{ type: 'comment', user: item.author, username: item.authorname, dateadded: String(item.at), _content: item.text }] } })) }, stat: 'ok' });
  }
  if (method === 'flickr.stats.getPhotoStats') {
    const day = Number(params.get('date').slice(-2));
    if (day % 5 === 0) return failure(2, 'No stats for that date');
    return json({ stats: { views: day, comments: 0, favorites: 1 }, stat: 'ok' });
  }
  if (method === 'flickr.stats.getPhotoDomains') return json({ domains: { total: 1, domain: [{ name: 'flickr.com', views: 9 }] }, stat: 'ok' });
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
  // These change one stored value each. MOCK_FAIL_PHOTO refuses them too.
  const setters = {
    'flickr.photos.licenses.setLicense': () => {
      if (params.get('license_id') === '7') return failure(2, 'License not found');
      target.license = Number(params.get('license_id'));
    },
    'flickr.photos.geo.setLocation': () => {
      if (process.env.MOCK_NO_GEO_PRIVACY === '1') return failure(7, 'User has not configured default viewing settings for location data.');
      target.latitude = Number(params.get('lat')); target.longitude = Number(params.get('lon'));
    },
    'flickr.photos.geo.removeLocation': () => {
      if (!target.latitude && !target.longitude) return failure(2, 'Photo has no location information');
      target.latitude = target.longitude = 0;
    },
    'flickr.photos.setSafetyLevel': () => { target.safety = params.get('safety_level'); },
    'flickr.photos.setContentType': () => { target.content = params.get('content_type'); },
    'flickr.photos.transform.rotate': () => { target.rotated = ((target.rotated || 0) + Number(params.get('degrees'))) % 360; },
    'flickr.photos.comments.addComment': () => {
      comments.push({ id: `99-${target.id}-${comments.length + 1}`, photo: target.id, author: USER.nsid, authorname: USER.username, text: params.get('comment_text'), at: 1798200000 });
    },
  };
  if (setters[method]) {
    if (process.env.MOCK_FAIL_PHOTO === target.id) return failure(2, 'Permission denied');
    const refused = setters[method]();
    if (refused) return refused;
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photos.comments.getList') {
    if (process.env.MOCK_NO_COMMENT_LIST === '1') return failure(105, 'Service currently unavailable');
    const list = comments.filter(item => item.photo === target.id).map(commentItem);
    return json({ comments: { photo_id: target.id, ...(list.length ? { comment: list } : {}) }, stat: 'ok' });
  }
  if (method === 'flickr.photos.getFavorites') return json({ photo: { id: target.id, total: 1, page: 1, pages: 1, person: [{ nsid: '777@N01', username: 'jess', realname: 'Jess', favedate: '1798000000' }] }, stat: 'ok' });
  if (method === 'flickr.photos.getExif') {
    if (target.id === '5001') return failure(2, 'Permission denied');
    return json({ photo: { id: target.id, camera: 'Sony ILCE-7M4', exif: [
      { tag: 'ExposureTime', label: 'Exposure', raw: { _content: '1/250' }, clean: { _content: '0.004 sec (1/250)' } },
      { tag: 'FNumber', label: 'Aperture', raw: { _content: '2.8' }, clean: { _content: 'f/2.8' } }, { tag: 'ISO', label: 'ISO Speed', raw: { _content: '800' } }] }, stat: 'ok' });
  }
  if (method === 'flickr.photos.getAllContexts') {
    const sets = db.albums.filter(item => item.photos.includes(target.id)).map(item => ({ id: item.id, title: item.title }));
    return json({ ...(sets.length ? { set: sets } : {}), stat: 'ok' });
  }
  if (method === 'flickr.photos.getSizes') {
    const size = (label, width, height, name) => ({ label, width, height, media: 'photo', source: `https://live.staticflickr.com/1/${target.id}_${name}.jpg` });
    if (target.id === '5007') return json({ sizes: { size: [size('Large', 1024, 683, 'b'), { ...size('Site MP4', 1280, 720, 'v'), media: 'video' }] }, stat: 'ok' });
    // Photo 5002 has no original to download, like a photo whose owner turned that off.
    return json({ sizes: { size: [size('Medium', 500, 333, 'z'), size('Large', 1024, 683, 'b'), ...(target.id === '5002' ? [] : [size('Original', 6000, 4000, 'o')])] }, stat: 'ok' });
  }
  if (method === 'flickr.photos.setMeta') {
    if (process.env.MOCK_FAIL_PHOTO === target.id) return failure(2, 'Permission denied');
    if (!params.has('title') && !params.has('description')) return failure(3, 'Nothing to set');
    if (params.has('title')) target.title = params.get('title');
    if (params.has('description')) target.description = params.get('description');
    save();
    return json({ stat: 'ok' });
  }
  if (method === 'flickr.photos.setDates') {
    target.datetaken = params.get('date_taken');
    target.datetakenunknown = 0;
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

// GitHub releases for the updater: MOCK_RELEASE_DIR holds release.json and the asset files.
function githubResponse(url) {
  const dir = process.env.MOCK_RELEASE_DIR;
  let response;
  if (!dir) response = new Response('Not found', { status: 404 });
  else if (url.hostname === 'api.github.com' && url.pathname.endsWith('/releases/latest')) {
    response = new Response(readFileSync(`${dir}/release.json`), { headers: { 'Content-Type': 'application/json' } });
  } else {
    const name = decodeURIComponent(url.pathname.split('/').pop());
    response = existsSync(`${dir}/${name}`) ? new Response(readFileSync(`${dir}/${name}`)) : new Response('Not found', { status: 404 });
  }
  Object.defineProperty(response, 'url', { value: url.href });
  return response;
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (/(^|\.)github\.com$/.test(url.hostname)) {
    if (process.env.MOCK_OFFLINE === '1') throw new TypeError('fetch failed');
    return githubResponse(url);
  }
  if (url.hostname === 'live.staticflickr.com') {
    const body = `picture ${url.pathname}`;
    return new Response(body, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(body.length) } });
  }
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
      const token = params.get('oauth_verifier') === 'delete' ? 'acctokdel' : 'acctok';
      return text(`fullname=${encode(USER.fullname)}&oauth_token=${token}&oauth_token_secret=accsecret&user_nsid=${encode(USER.nsid)}&username=${USER.username}`);
    }
  }
  if (path === 'https://api.flickr.com/services/rest') {
    const params = new URLSearchParams(String(options.body));
    if (!verify('POST', path, params)) return failure(96, 'Invalid signature');
    // MOCK_SLOW_METHOD and MOCK_SLOW_MS slow one method down, for watching progress and time left.
    if (process.env.MOCK_SLOW_METHOD === params.get('method')) await new Promise(resolve => setTimeout(resolve, Number(process.env.MOCK_SLOW_MS || 200)));
    const busyMethod = process.env.MOCK_BUSY_METHOD;
    if ((db.busy || 0) < Number(process.env.MOCK_BUSY_CALLS || 0) && (!busyMethod || params.get('method') === busyMethod)) {
      db.busy = (db.busy || 0) + 1;
      save();
      const status = Number(process.env.MOCK_BUSY_STATUS || 503);
      // A 502 stands for a gateway that lost Flickr's reply after the change was made.
      if (status === 502) rest(params);
      return text('Bad gateway', status);
    }
    return rest(params);
  }
  if (url.href === 'https://up.flickr.com/services/upload/') return upload(url.href, options.body);
  return text('Not found', 404);
};

const xml = body => text(`<?xml version="1.0" encoding="utf-8" ?>\n<rsp ${body}</rsp>`);

async function upload(href, form) {
  const params = new URLSearchParams();
  let photo;
  for (const [name, value] of form) {
    if (name === 'photo') photo = value;
    else params.append(name, value);
  }
  if (!verify('POST', href, params)) return xml('stat="fail"><err code="96" msg="Invalid signature" />');
  db.calls.push('upload');
  const fingerprint = createHash('sha1').update(Buffer.from(await photo.arrayBuffer())).digest('hex');
  const existing = db.photos.find(item => item.fingerprint === fingerprint);
  if (params.get('dedup_check') && existing) {
    save();
    return xml(`stat="fail"><err code="9" msg="Duplicate photo" />\n<duplicate_photo_id>${existing.id}</duplicate_photo_id>\n`);
  }
  const id = String(Math.max(...db.photos.map(item => Number(item.id))) + 1);
  db.photos.push({
    id, title: params.get('title') || photo.name, description: params.get('description') || '', tags: parseTags(params.get('tags') || ''),
    ispublic: Number(params.get('is_public') || 0), isfriend: 0, isfamily: 0, dateupload: Math.floor(Date.now() / 1000),
    datetaken: '2026-11-30 12:00:00', views: 0, fingerprint,
  });
  save();
  if (process.env.MOCK_UPLOAD_DROP === '1' && !(db.dropped ||= []).includes(fingerprint)) {
    db.dropped.push(fingerprint);
    save();
    throw new TypeError('fetch failed');
  }
  return xml(`stat="ok">\n<photoid>${id}</photoid>\n`);
}
