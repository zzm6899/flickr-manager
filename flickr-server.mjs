import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const preferredPort = Number(process.env.PORT || 8765);
if (!Number.isInteger(preferredPort) || preferredPort < 1 || preferredPort > 65535) {
  console.error('PORT must be between 1 and 65535.');
  process.exit(1);
}
const address = '127.0.0.1';
const ports = process.env.PORT ? [preferredPort] : [preferredPort, 8766, 0];
let attempt = 0;
let host, origin;
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
// Windows encrypts saved credentials with DPAPI; macOS keeps them in the login Keychain.
const canRemember = (isWindows && Boolean(process.env.LOCALAPPDATA && process.env.SystemRoot)) || isMac;
const storeName = isMac ? 'Keychain' : 'Windows';
const validCredential = value => typeof value === 'string' && /^[!-~]{1,256}$/.test(value);
const key = process.env.FLICKR_KEY?.trim();
const secret = process.env.FLICKR_SECRET?.trim();
let credentials = validCredential(key) && validCredential(secret) ? { key, secret } : null;
delete process.env.FLICKR_KEY;
delete process.env.FLICKR_SECRET;
let remembered = false;
let credentialWarning = false;
let savingCredentials = false;
// A remembered sign-in only restores in the browser that holds the matching device cookie.
let rememberedSession = null;
let restoring = null;
const oauthBase = 'https://www.flickr.com/services/oauth';
const restUrl = 'https://api.flickr.com/services/rest';
const uploadUrl = 'https://up.flickr.com/services/upload/';
const pendingTokens = new Map();
const sessions = new Map();
const reorderingAlbums = new Set();
const extras = 'url_sq,url_t,url_m,url_z,url_l,date_upload,date_taken,media,description,tags';
const uploadLimit = 100 * 1024 * 1024;
const deviceCookieAge = 365 * 24 * 60 * 60;

const log = message => console.log(`[${new Date().toLocaleTimeString()}] ${message}`);

const privacyFlags = {
  public: [1, 0, 0],
  private: [0, 0, 0],
  friends: [0, 1, 0],
  family: [0, 0, 1],
  'friends-family': [0, 1, 1],
};
const asArray = value => Array.isArray(value) ? value : value == null ? [] : [value];
const plain = value => typeof value === 'string' ? value : typeof value?._content === 'string' ? value._content : '';
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const requestTimeout = seconds => ({ signal: AbortSignal.timeout(seconds * 1000), redirect: 'error' });

const keychain = '/usr/bin/security';
const keychainItem = ['-a', 'flickr-manager', '-s', 'flickr-manager'];

function run(file, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout: 10000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

async function keychainStore(action, data) {
  const missing = error => error?.code === 44;
  if (action === 'Load') {
    try {
      const hex = (await run(keychain, ['find-generic-password', ...keychainItem, '-w'])).trim();
      return /^[0-9a-f]*$/i.test(hex) ? Buffer.from(hex, 'hex').toString('utf8') : '';
    } catch (error) {
      if (missing(error)) return '';
      throw Error('Keychain could not read the saved Flickr credentials.');
    }
  }
  if (action === 'Forget') {
    try { await run(keychain, ['delete-generic-password', ...keychainItem]); }
    catch (error) { if (!missing(error)) throw Error('Keychain could not remove the saved Flickr credentials.'); }
    return '';
  }
  // The value goes in through stdin (interactive mode) so it never shows up in the process list.
  const value = JSON.stringify(data);
  const hex = Buffer.from(value, 'utf8').toString('hex');
  await run(keychain, ['-i'], `add-generic-password -U ${keychainItem.join(' ')} -w ${hex}\n`).catch(() => {});
  if (await keychainStore('Load') !== value) throw Error('Keychain could not save the Flickr credentials.');
  return '';
}

function credentialStore(action, data) {
  if (isMac) return keychainStore(action, data);
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = fileURLToPath(new URL('./flickr-credentials.ps1', import.meta.url));
  // Windows PowerShell needs its own module paths when started from PowerShell 7.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action],
      { env, windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 }, (error, stdout) => {
        if (error) reject(Error(`${storeName} could not access the saved Flickr credentials.`));
        else resolve(stdout);
      });
    child.stdin.on('error', () => {});
    child.stdin.end(data ? JSON.stringify(data) : '');
  });
}

// Every write to the credential store goes through this queue so saves never overlap.
let storeQueue = Promise.resolve();
function storeWrite(action, data) {
  const next = storeQueue.then(() => credentialStore(action, data));
  storeQueue = next.catch(() => {});
  return next;
}

const validSessionRecord = value => value && typeof value === 'object' &&
  [value.token, value.secret, value.userId].every(validCredential) &&
  ['write', 'delete'].includes(value.perms) && /^[0-9a-f]{64}$/.test(value.device || '') &&
  typeof value.name === 'string' && value.name.length <= 300;

function storedCredentials() {
  if (!credentials) return null;
  const { key, secret } = credentials;
  return rememberedSession ? { key, secret, session: rememberedSession } : { key, secret };
}

async function persistSession(session) {
  if (!remembered || !canRemember) return null;
  const device = randomBytes(32).toString('hex');
  const record = {
    token: session.token, secret: session.secret, userId: session.userId,
    name: session.name, perms: session.perms, device: createHash('sha256').update(device).digest('hex'),
  };
  const previous = rememberedSession;
  rememberedSession = record;
  restoring = null;
  try {
    await storeWrite('Save', storedCredentials());
    return device;
  } catch {
    rememberedSession = previous;
    log(`${storeName} could not save the sign-in. You will need to log in again after a restart.`);
    return null;
  }
}

async function forgetSession() {
  if (!rememberedSession) return;
  rememberedSession = null;
  restoring = null;
  if (remembered && canRemember) {
    try { await storeWrite('Save', storedCredentials()); }
    catch { log(`${storeName} could not remove the saved sign-in.`); }
  }
}

function deviceMatches(value) {
  if (!rememberedSession || typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return false;
  const hash = createHash('sha256').update(value).digest();
  return timingSafeEqual(hash, Buffer.from(rememberedSession.device, 'hex'));
}

if (!credentials && canRemember) {
  try {
    const stored = await credentialStore('Load');
    if (stored) {
      const loaded = JSON.parse(stored);
      if (!validCredential(loaded?.key) || !validCredential(loaded?.secret)) throw Error();
      credentials = { key: loaded.key, secret: loaded.secret };
      remembered = true;
      if (validSessionRecord(loaded.session)) rememberedSession = loaded.session;
    }
  } catch {
    credentialWarning = true;
  }
}

function oauthParams(method, url, args, app, session) {
  const params = new URLSearchParams({
    ...args,
    oauth_consumer_key: app.key,
    oauth_nonce: randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_version: '1.0',
  });
  if (session) params.set('oauth_token', session.token);
  const pairs = [...params].map(([name, value]) => `${encode(name)}=${encode(value)}`).sort();
  const source = [method, encode(url), encode(pairs.join('&'))].join('&');
  const signingKey = `${encode(app.secret)}&${encode(session?.secret || '')}`;
  params.set('oauth_signature', createHmac('sha1', signingKey).update(source).digest('base64'));
  return params;
}

const oauthProblems = {
  consumer_key_unknown: ['Flickr doesn’t recognise that API key. Check the key in API settings.', 'credentials'],
  consumer_key_rejected: ['Flickr rejected that API key. Check the key in API settings.', 'credentials'],
  consumer_key_refused: ['Flickr rejected that API key. Check the key in API settings.', 'credentials'],
  signature_invalid: ['Flickr rejected the API secret. Make sure the secret belongs to the same key.', 'credentials'],
  timestamp_refused: ['Flickr rejected the request time. Sync your PC clock and try again.', 'retry'],
  nonce_used: ['Flickr saw a repeated request. Try logging in again.', 'retry'],
  token_rejected: ['Flickr sign-in expired. Log in again.', 'retry'],
  token_expired: ['Flickr sign-in expired. Log in again.', 'retry'],
  token_used: ['That Flickr sign-in link was already used. Log in again.', 'retry'],
  permission_denied: ['Flickr sign-in was cancelled.', 'retry'],
};

async function reach(url, options) {
  try {
    return await fetch(url, options);
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw Object.assign(fail(timedOut ? 'Flickr took too long to respond. Try again.' :
      'Couldn’t reach Flickr. Check your internet connection and try again.', 502), { network: true });
  }
}

async function oauth(path, args, app, token) {
  const url = `${oauthBase}/${path}`;
  const params = oauthParams('GET', url, args, app, token);
  const response = await reach(`${url}?${params}`, requestTimeout(30));
  const text = await response.text().catch(() => '');
  const data = new URLSearchParams(text);
  if (!response.ok) {
    const [message, kind] = oauthProblems[data.get('oauth_problem')] ||
      [`Flickr could not authorize the app (HTTP ${response.status}). Check your API key and secret and try again.`, 'credentials'];
    throw Object.assign(fail(message, 502), { authKind: kind });
  }
  if (!data.get('oauth_token') || !data.get('oauth_token_secret')) throw fail('Flickr did not send an authorization token.', 502);
  return data;
}

async function flickr(method, args, session) {
  const params = oauthParams('POST', restUrl, { method, api_key: session.app.key, format: 'json', nojsoncallback: '1', ...args }, session.app, session);
  const response = await reach(restUrl, { ...requestTimeout(30), method: 'POST', body: params });
  if (!response.ok) throw fail(`Flickr returned HTTP ${response.status}.`, 502);
  let data;
  try {
    data = await response.json();
  } catch {
    throw fail('Flickr returned an unreadable response.', 502);
  }
  if (data.stat !== 'ok') {
    throw Object.assign(fail(data.message || 'Flickr rejected the request.', 502), { flickrCode: Number(data.code) });
  }
  return data;
}

async function pages(method, args, session, root, item) {
  const fetchPage = async page => (await flickr(method, { ...args, per_page: 500, page }, session))[root];
  const first = await fetchPage(1);
  const output = [...asArray(first?.[item])];
  const total = Number(first?.pages || 1);
  for (let page = 2; page <= total; page += 4) {
    const next = await Promise.all(Array.from({ length: Math.min(4, total - page + 1) }, (_, i) => fetchPage(page + i)));
    output.push(...next.flatMap(group => asArray(group?.[item])));
  }
  return output;
}

function reply(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

function redirect(res, location, cookies) {
  res.writeHead(303, { Location: location, 'Set-Cookie': cookies });
  res.end();
}

const cookie = (name, value, age, sameSite = 'Lax') => `${name}=${value}; HttpOnly; SameSite=${sameSite}; Path=/${age == null ? '' : `; Max-Age=${age}`}`;
const cookies = req => Object.fromEntries((req.headers.cookie || '').split('; ').map(pair => pair.split('=')));

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw fail('The request is too large.', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw fail('The request is too large.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function json(req, limit = 65536) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail('Expected a JSON request.', 415);
  const body = await readBody(req, limit);
  let value;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    throw fail('The request contains invalid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('Expected a JSON object.');
  return value;
}

const validId = value => typeof value === 'string' && /^[0-9]{1,30}$/.test(value);
function requireId(value) {
  if (!validId(value)) throw fail('Choose a valid Flickr photo or album.');
  return value;
}

function photoList(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(validId)) {
    throw fail('Choose between 1 and 100 valid Flickr photos.');
  }
  return [...new Set(ids)];
}

function textField(value, label, max) {
  if (typeof value !== 'string' || value.length > max) throw fail(`${label} must be at most ${max} characters.`);
  return value;
}

function flags(value) {
  if (typeof value !== 'string' || !Object.hasOwn(privacyFlags, value)) throw fail('Choose a valid visibility.');
  const [is_public, is_friend, is_family] = privacyFlags[value];
  return { is_public, is_friend, is_family };
}

function photoPrivacy(visibility = {}) {
  if (Number(visibility.ispublic)) return 'public';
  if (Number(visibility.isfriend)) return Number(visibility.isfamily) ? 'friends-family' : 'friends';
  return Number(visibility.isfamily) ? 'family' : 'private';
}

async function visibilityEdit(photo, privacy, session) {
  const visibility = flags(privacy);
  const knownFlags = (current = {}) => [current.ispublic, current.isfriend, current.isfamily]
    .every(flag => [0, 1, '0', '1', false, true].includes(flag));
  const knownPermissions = (current = {}) => [current.permcomment, current.permaddmeta]
    .every(level => (typeof level === 'number' || typeof level === 'string') && /^[0-3]$/.test(level));
  const current = photo.visibility || {};
  const known = knownFlags(current);
  if (known && photoPrivacy(current) === privacy) return null;
  let permissions = photo.permissions || {};
  if (!known || !knownPermissions(permissions)) {
    const { perms } = await flickr('flickr.photos.getPerms', { photo_id: photo.id }, session);
    permissions = perms || {};
    if (knownFlags(permissions) && photoPrivacy(permissions) === privacy) return null;
  }
  if (!knownPermissions(permissions)) {
    throw fail('Flickr did not return the existing comment and tag permissions. Visibility was left unchanged.', 502);
  }
  const { permcomment, permaddmeta } = permissions;
  return { ...visibility, perm_comment: permcomment, perm_addmeta: permaddmeta };
}

async function ownPhoto(id, session) {
  const { photo } = await flickr('flickr.photos.getInfo', { photo_id: requireId(id) }, session);
  if (!photo || photo.owner?.nsid !== session.userId) throw fail('The photo is not in your Flickr library.', 404);
  return photo;
}

function photoDetails(photo) {
  return {
    id: String(photo.id),
    title: plain(photo.title),
    description: plain(photo.description),
    tags: asArray(photo.tags?.tag).map(tag => tag.raw || plain(tag)).filter(Boolean),
    privacy: photoPrivacy(photo.visibility),
    owner: photo.owner.nsid,
    url: `https://www.flickr.com/photos/${encode(photo.owner.nsid)}/${encode(photo.id)}/`,
    dateTaken: plain(photo.dates?.taken),
    dateUploaded: Number(photo.dates?.posted) || 0,
  };
}

async function editPhoto(body, session) {
  const photo = await ownPhoto(body.id, session);
  const current = photoDetails(photo);
  const meta = {};
  for (const [field, length] of [['title', 300], ['description', 10000]]) {
    if (Object.hasOwn(body, field)) {
      const value = textField(body[field], field === 'title' ? 'Title' : 'Description', length);
      if (value !== current[field]) meta[field] = value;
    }
  }
  const edits = [];
  if (Object.keys(meta).length) edits.push([Object.keys(meta), 'flickr.photos.setMeta', meta]);
  if (Object.hasOwn(body, 'tags')) {
    const tags = tagList(body.tags);
    if (tags.length !== current.tags.length || !tags.every(tag => current.tags.includes(tag))) {
      edits.push([['tags'], 'flickr.photos.setTags', { tags: encodeTags(tags) }]);
    }
  }
  if (Object.hasOwn(body, 'privacy')) {
    const visibility = await visibilityEdit(photo, body.privacy, session);
    if (visibility) edits.push([['privacy'], 'flickr.photos.setPerms', visibility]);
  }
  const updated = [];
  const errors = [];
  for (const [fields, method, args] of edits) {
    try {
      await flickr(method, { photo_id: current.id, ...args }, session);
      updated.push(...fields);
    } catch (error) {
      errors.push(`${fields.join(' and ')}: ${error.message}`);
    }
  }
  return { ok: errors.length === 0, updated, errors };
}

function tagList(value) {
  if (!Array.isArray(value) || value.length > 75 || !value.every(tag => typeof tag === 'string' && tag.length <= 200)) {
    throw fail('Enter up to 75 tags, with no more than 200 characters per tag.');
  }
  const tags = [...new Set(value.map(tag => tag.trim()).filter(Boolean))];
  if (tags.some(tag => /["\r\n]/.test(tag))) throw fail('Tags cannot contain double quotes or line breaks.');
  return tags;
}

const encodeTags = tags => tags.map(tag => /\s/.test(tag) ? `"${tag}"` : tag).join(' ');

async function eachLimited(items, limit, task) {
  let next = 0;
  const worker = async () => { while (next < items.length) await task(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Applies already-previewed titles, descriptions and extra tags to up to 100 photos.
async function bulkEdit(body, session) {
  const { edits } = body;
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > 100) throw fail('Send between 1 and 100 photo edits.');
  const seen = new Set();
  const plans = edits.map(edit => {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) throw fail('Each edit must be an object.');
    const id = requireId(edit.id);
    if (seen.has(id)) throw fail('Each photo can only appear once in a batch.');
    seen.add(id);
    const meta = {};
    if (Object.hasOwn(edit, 'title')) meta.title = textField(edit.title, 'Title', 300);
    if (Object.hasOwn(edit, 'description')) meta.description = textField(edit.description, 'Description', 10000);
    const tags = Object.hasOwn(edit, 'addTags') ? tagList(edit.addTags) : [];
    if (!Object.keys(meta).length && !tags.length) throw fail('Each edit needs a title, description or tags.');
    return { id, meta, tags };
  });
  const errors = [];
  let done = 0;
  await eachLimited(plans, 4, async ({ id, meta, tags }) => {
    const failed = [];
    if (Object.keys(meta).length) {
      try { await flickr('flickr.photos.setMeta', { photo_id: id, ...meta }, session); }
      catch (error) { failed.push(`${Object.keys(meta).join(' and ')}: ${error.message}`); }
    }
    if (tags.length && !failed.length) {
      try { await flickr('flickr.photos.addTags', { photo_id: id, tags: encodeTags(tags) }, session); }
      catch (error) { failed.push(`tags: ${error.message}`); }
    }
    if (failed.length) errors.push(`${id}: ${failed.join(' ')}`);
    else done++;
  });
  return { done, errors };
}

// Flickr stores each tag in a "clean" form: lower case with spaces and punctuation removed.
const cleanTag = value => String(value).toLowerCase().replace(/[^\p{L}\p{N}:=]/gu, '');

async function userTags(session) {
  const { who } = await flickr('flickr.tags.getListUserRaw', { user_id: session.userId }, session);
  return asArray(who?.tags?.tag).map(tag => ({
    clean: plain(tag.clean) || String(tag.clean ?? ''),
    raw: asArray(tag.raw).map(plain).filter(Boolean),
  })).filter(tag => tag.clean);
}

// Renames or removes one tag on up to 100 photos. Renaming onto an existing tag merges them.
async function tagAction(body, session) {
  const ids = photoList(body.photoIds);
  const { action } = body;
  if (!['rename', 'remove'].includes(action)) throw fail('Unknown tag action.');
  if (typeof body.from !== 'string' || !body.from || body.from.length > 200 || /["\r\n]/.test(body.from)) throw fail('Choose a tag.');
  const from = cleanTag(body.from);
  const [to] = action === 'rename' ? tagList([body.to]) : [];
  if (action === 'rename' && !to) throw fail('Enter the new tag name.');
  const sameTag = to && cleanTag(to) === from;
  const errors = [];
  let done = 0;
  await eachLimited(ids, 3, async id => {
    try {
      const photo = await ownPhoto(id, session);
      const matches = asArray(photo.tags?.tag).filter(tag => cleanTag(plain(tag) || tag.raw) === from);
      if (!matches.length) { done++; return; }
      const remove = async () => {
        for (const tag of matches) await flickr('flickr.photos.removeTag', { tag_id: String(tag.id) }, session);
      };
      const add = () => flickr('flickr.photos.addTags', { photo_id: id, tags: encodeTags([to]) }, session);
      // A spelling change keeps the same clean form, so the old tag has to go before Flickr accepts the new one.
      if (action === 'remove') await remove();
      else if (sameTag) {
        await remove();
        try {
          await add();
        } catch (error) {
          // Put the original spelling back so a failed rename never loses the tag.
          const original = encodeTags(matches.map(tag => tag.raw || plain(tag)));
          try { await flickr('flickr.photos.addTags', { photo_id: id, tags: original }, session); }
          catch (restoreError) { throw fail(`${error.message} The original tag could not be put back: ${restoreError.message}`, 502); }
          throw error;
        }
      } else { await add(); await remove(); }
      done++;
    } catch (error) {
      errors.push(`${id}: ${error.message}`);
    }
  });
  return { done, errors };
}

async function addPhoto(albumId, id, session) {
  try {
    await flickr('flickr.photosets.addPhoto', { photoset_id: albumId, photo_id: id }, session);
  } catch (error) {
    if (error.flickrCode !== 3) throw error;
  }
}

function albumPhotos(photoset_id, session, options = {}) {
  return pages('flickr.photosets.getPhotos', { user_id: session.userId, photoset_id, ...options }, session, 'photoset', 'photo');
}

async function reorderAlbum(body, session) {
  const albumId = requireId(body.albumId);
  const { originalPhotoIds, photoIds } = body;
  if (![originalPhotoIds, photoIds].every(ids => Array.isArray(ids) && ids.length > 0 && ids.length <= 10000 && ids.every(validId))) {
    throw fail('Include every photo in the original and new album order, up to 10,000 photos.');
  }
  const original = new Set(originalPhotoIds);
  const reordered = new Set(photoIds);
  if (original.size !== originalPhotoIds.length || reordered.size !== photoIds.length ||
      original.size !== reordered.size || !photoIds.every(id => original.has(id))) {
    throw fail('The original and new order must contain the same photos exactly once.');
  }
  const lock = `${session.userId}/${albumId}`;
  if (reorderingAlbums.has(lock)) throw fail('This album is already being reordered. Refresh it before trying again.', 409);
  const stale = () => fail('This album changed on Flickr. Refresh the album before reordering it.', 409);
  reorderingAlbums.add(lock);
  try {
    let current;
    try {
      current = await albumPhotos(albumId, session);
    } catch (error) {
      if (error.flickrCode === 1) throw stale();
      throw error;
    }
    if (current.length !== originalPhotoIds.length ||
        !current.every((photo, index) => String(photo.id) === originalPhotoIds[index])) throw stale();
    if (photoIds.some((id, index) => id !== originalPhotoIds[index])) {
      await flickr('flickr.photosets.reorderPhotos', { photoset_id: albumId, photo_ids: photoIds.join(',') }, session);
    }
    return { ok: true };
  } finally {
    reorderingAlbums.delete(lock);
  }
}

async function albumAction(body, session) {
  const { action } = body;
  if (action === 'reorder') return reorderAlbum(body, session);
  if (action === 'cover') {
    const photoset_id = requireId(body.albumId);
    const photo_id = requireId(body.photoId);
    const photos = await albumPhotos(photoset_id, session);
    const photo = photos.find(item => String(item.id) === photo_id);
    if (!photo) throw fail('Choose a photo from this album.');
    if (Number(photo.isprimary) !== 1) {
      await flickr('flickr.photosets.setPrimaryPhoto', { photoset_id, photo_id }, session);
    }
    return { ok: true };
  }
  if (action === 'delete') {
    await flickr('flickr.photosets.delete', { photoset_id: requireId(body.albumId) }, session);
    return { ok: true };
  }
  if (!['create', 'edit'].includes(action)) throw fail('Unknown album action.');
  const title = textField(body.title, 'Album title', 200).trim();
  if (!title) throw fail('Enter an album title.');
  const description = textField(body.description ?? '', 'Description', 10000);
  if (action === 'edit') {
    await flickr('flickr.photosets.editMeta', { photoset_id: requireId(body.albumId), title, description }, session);
    return { ok: true };
  }
  const [cover, ...photos] = photoList(body.photoIds);
  const { photoset } = await flickr('flickr.photosets.create', { title, description, primary_photo_id: cover }, session);
  const id = requireId(photoset?.id);
  const errors = [];
  for (const photoId of photos) {
    try {
      await addPhoto(id, photoId, session);
    } catch (error) {
      errors.push(`${photoId}: ${error.message}`);
    }
  }
  return { id, added: photos.length + 1 - errors.length, errors };
}

async function organize(body, session) {
  const ids = photoList(body.photoIds);
  const { action, privacy } = body;
  const albumAction = ['add', 'remove', 'move'].includes(action);
  if (!albumAction && !['delete', 'visibility'].includes(action)) throw fail('Unknown photo action.');
  if (action === 'delete' && session.perms !== 'delete') throw fail('Authorize Flickr delete access first.', 403);
  if (action === 'visibility') flags(privacy);
  const albumId = albumAction ? requireId(body.albumId) : null;
  const sourceId = action === 'move' ? requireId(body.fromAlbumId) : albumId;
  if (action === 'move' && albumId === sourceId) throw fail('Choose a different destination album.');
  const errors = [];
  for (const id of ids) {
    try {
      if (action === 'delete') {
        await flickr('flickr.photos.delete', { photo_id: id }, session);
        continue;
      }
      if (action === 'visibility') {
        const photo = await ownPhoto(id, session);
        const visibility = await visibilityEdit(photo, privacy, session);
        if (visibility) await flickr('flickr.photos.setPerms', { photo_id: id, ...visibility }, session);
        continue;
      }
      if (action !== 'remove') await addPhoto(albumId, id, session);
      if (action === 'remove' || action === 'move') {
        try {
          await flickr('flickr.photosets.removePhoto', { photoset_id: sourceId, photo_id: id }, session);
        } catch (error) {
          if (error.flickrCode === 3) continue;
          if (action === 'move') throw Error(`In destination. Could not confirm removal from source: ${error.message}`);
          throw error;
        }
      }
    } catch (error) {
      errors.push(`${id}: ${error.message}`);
    }
  }
  return { done: ids.length - errors.length, errors };
}

async function uploadPhoto(req, session) {
  const contentType = req.headers['content-type'] || '';
  if (!/^multipart\/form-data;/i.test(contentType)) throw fail('Choose an image file to upload.', 415);
  const bytes = await readBody(req, uploadLimit + 65536);
  let submitted;
  try {
    submitted = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    throw fail('The image upload could not be read.');
  }
  const file = submitted.get('photo');
  if (!(file instanceof File) || !file.size || file.size > uploadLimit) throw fail('Choose a nonempty image up to 100 MB.');
  if (!file.type.startsWith('image/')) throw fail('Choose an image file.');
  const title = textField(submitted.get('title') || file.name, 'Title', 300);
  const args = { api_key: session.app.key, title };
  if (submitted.get('dedup') === '1') args.dedup_check = '1';
  if (submitted.has('description')) args.description = textField(submitted.get('description'), 'Description', 10000);
  if (submitted.has('tags')) args.tags = textField(submitted.get('tags'), 'Tags', 15000);
  if (submitted.get('privacy')) Object.assign(args, flags(submitted.get('privacy')));
  const form = new FormData();
  for (const [name, value] of oauthParams('POST', uploadUrl, args, session.app, session)) form.set(name, value);
  form.set('photo', file, file.name);
  let response, xml;
  try {
    response = await reach(uploadUrl, { ...requestTimeout(600), method: 'POST', body: form });
    xml = await response.text();
  } catch {
    throw fail('Flickr did not confirm the upload. Check your library before uploading this file again.', 502);
  }
  const id = xml.match(/<photoid(?:\s[^>]*)?>(\d+)<\/photoid>/)?.[1];
  const error = xml.match(/<err\b[^>]*>/)?.[0] || '';
  if (!response.ok || !id || error) {
    const code = error.match(/\bcode="(\d+)"/)?.[1];
    if (args.dedup_check && response.ok && code === '9') return { duplicate: true };
    const rejectedFile = response.ok && ['4', '5', '8'].includes(code);
    throw fail(error.match(/\bmsg="([^"]*)"/)?.[1] || `Flickr could not confirm the upload (HTTP ${response.status}).`, rejectedFile ? 422 : 502);
  }
  return { id };
}

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/bulk-edit.js': ['bulk-edit.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};

const clearDevice = () => cookie('flickr_device', '', 0, 'Strict');

function newSession(authorized) {
  const id = randomBytes(32).toString('hex');
  sessions.set(id, authorized);
  return id;
}

// Restores a remembered sign-in once per server run, then reuses the result.
async function restoreSession() {
  const record = rememberedSession;
  const app = credentials;
  if (!record || !app) return null;
  restoring ??= (async () => {
    const authorized = { app, token: record.token, secret: record.secret };
    try {
      const { oauth: granted } = await flickr('flickr.auth.oauth.checkToken', {}, authorized);
      const perms = plain(granted?.perms);
      if (granted?.user?.nsid !== record.userId || !['write', 'delete'].includes(perms)) {
        throw Object.assign(fail('Token no longer matches.', 401), { flickrCode: 98 });
      }
      log(`Restored sign-in for ${record.name || record.userId}.`);
      return { ...authorized, userId: record.userId, perms, name: record.name || 'Flickr member' };
    } catch (error) {
      restoring = null;
      // Only a rejected token clears the saved sign-in. Outages and timeouts leave it for next time.
      if (!error.flickrCode) throw error;
      log('The saved Flickr sign-in is no longer valid. Log in again.');
      await forgetSession();
      return null;
    }
  })();
  return restoring;
}

const authRedirect = (res, params, cookies = []) => redirect(res, `/?${new URLSearchParams(params)}`, cookies);

async function handle(req, res) {
  if (req.headers.host !== host) throw fail(`Open the organizer at ${origin}/.`, 403);
  if (req.method === 'POST' && req.headers.origin !== origin) throw fail('Open this action from the local organizer.', 403);
  const url = new URL(req.url, origin);
  const path = url.pathname;
  const jar = cookies(req);
  let session = sessions.get(jar.flickr_session);
  const method = req.method;
  if (method === 'GET' && Object.hasOwn(files, path)) {
    const [name, contentType] = files[path];
    const file = await readFile(new URL(name, import.meta.url));
    res.writeHead(200, { 'Content-Type': contentType });
    return res.end(file);
  }
  if (method === 'GET' && path === '/api/status') {
    const headers = {};
    let notice = '';
    if (!session && deviceMatches(jar.flickr_device)) {
      try {
        const restored = await restoreSession();
        if (restored) {
          session = restored;
          headers['Set-Cookie'] = cookie('flickr_session', newSession(restored));
        } else {
          headers['Set-Cookie'] = clearDevice();
          notice = 'Your saved Flickr sign-in expired. Log in again to continue.';
        }
      } catch (error) {
        notice = `Couldn’t restore your Flickr sign-in. ${error.message}`;
      }
    }
    return reply(res, 200, {
      configured: Boolean(credentials),
      canRemember,
      rememberIn: canRemember ? storeName : '',
      platform: isMac ? 'mac' : isWindows ? 'windows' : 'other',
      remembered,
      credentialWarning,
      connected: Boolean(session),
      staySignedIn: Boolean(session && rememberedSession?.userId === session.userId),
      bulkVisibility: true,
      albumReorder: true,
      albumCover: true,
      bulkEdit: true,
      tagTools: true,
      name: session?.name || '',
      canDelete: session?.perms === 'delete',
      notice,
    }, headers);
  }
  if (method === 'POST' && path === '/api/credentials') {
    const body = await json(req);
    const forget = body.action === 'forget';
    const next = forget ? null : {
      key: typeof body.key === 'string' ? body.key.trim() : '',
      secret: typeof body.secret === 'string' ? body.secret.trim() : '',
    };
    if (!forget && (!validCredential(next.key) || !validCredential(next.secret) || typeof body.remember !== 'boolean')) {
      throw fail('Enter your Flickr API key and secret.');
    }
    if (savingCredentials) throw fail('Another credential change is in progress. Try again shortly.', 409);
    savingCredentials = true;
    try {
      if (next && body.remember) {
        if (!canRemember) throw fail('Remembering credentials needs Windows or macOS.');
        try { await storeWrite('Save', next); }
        catch { throw fail(`${storeName} could not save the credentials. Untick Remember on this computer to continue for this session.`, 500); }
      } else if (canRemember && (forget || remembered || credentialWarning)) {
        await storeWrite('Forget');
      }
      credentials = next;
      remembered = Boolean(next && body.remember);
      rememberedSession = null;
      restoring = null;
      credentialWarning = false;
      sessions.clear();
      pendingTokens.clear();
      log(forget ? 'API credentials removed.' : `API credentials updated${remembered ? ' and saved on this computer' : ' for this session'}.`);
      return reply(res, 200, { configured: Boolean(credentials), remembered }, {
        'Set-Cookie': [cookie('flickr_session', '', 0), cookie('flickr_pending', '', 0), clearDevice()],
      });
    } finally {
      savingCredentials = false;
    }
  }
  if (method === 'GET' && path === '/api/connect') {
    if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw fail('Start Flickr authorization inside the organizer.', 403);
    const app = credentials;
    if (!app) return authRedirect(res, { auth_error: 'Enter your Flickr API key and secret to log in.', auth_kind: 'credentials' });
    try {
      const perms = url.searchParams.get('perms') === 'delete' ? 'delete' : 'write';
      const now = Date.now();
      for (const [id, item] of pendingTokens) if (item.expires < now) pendingTokens.delete(id);
      const token = await oauth('request_token', { oauth_callback: `${origin}/api/callback` }, app);
      if (credentials !== app) throw fail('Your API credentials changed. Start Flickr sign-in again.');
      if (token.get('oauth_callback_confirmed') !== 'true') throw fail('Flickr did not confirm the local callback.', 502);
      const id = randomBytes(24).toString('hex');
      pendingTokens.set(id, { app, token: token.get('oauth_token'), secret: token.get('oauth_token_secret'), perms, expires: now + 600000 });
      log(`Sent you to Flickr to approve ${perms} access.`);
      return redirect(res, `${oauthBase}/authorize?${new URLSearchParams({ oauth_token: token.get('oauth_token'), perms })}`, cookie('flickr_pending', id, 600));
    } catch (error) {
      log(`Sign-in could not start: ${error.message}`);
      return authRedirect(res, { auth_error: error.message, auth_kind: error.authKind || 'retry' });
    }
  }
  if (method === 'GET' && path === '/api/callback') {
    try {
      const pending = pendingTokens.get(jar.flickr_pending);
      const verifier = url.searchParams.get('oauth_verifier');
      if (!pending || pending.expires < Date.now() || !verifier || url.searchParams.get('oauth_token') !== pending.token) {
        throw fail('Flickr sign-in expired or was cancelled. Choose Log in to Flickr to try again.');
      }
      pendingTokens.delete(jar.flickr_pending);
      const token = await oauth('access_token', { oauth_verifier: verifier }, pending.app, pending);
      const authorized = { app: pending.app, token: token.get('oauth_token'), secret: token.get('oauth_token_secret') };
      const { oauth: granted } = await flickr('flickr.auth.oauth.checkToken', {}, authorized);
      const perms = plain(granted?.perms);
      const userId = granted?.user?.nsid || token.get('user_nsid');
      if (credentials !== pending.app) throw fail('Your API credentials changed. Start Flickr sign-in again.');
      if (!userId || !['write', 'delete'].includes(perms)) throw fail('Flickr did not grant write access. Log in again and approve the app.', 403);
      if (pending.perms === 'delete' && perms !== 'delete') throw fail('Flickr did not grant delete access. You can keep working with your current access.', 403);
      if (pending.perms === 'delete' && session && userId !== session.userId) {
        throw fail('Sign in to the same Flickr account to authorize deletion.', 403);
      }
      const signedIn = { ...authorized, userId, perms, name: token.get('fullname') || token.get('username') || 'Flickr member' };
      sessions.delete(jar.flickr_session);
      const id = newSession(signedIn);
      const device = await persistSession(signedIn);
      log(`Signed in as ${signedIn.name}${device ? ' (remembered on this computer)' : ''}.`);
      const set = [cookie('flickr_session', id), cookie('flickr_pending', '', 0)];
      if (device) set.push(cookie('flickr_device', device, deviceCookieAge, 'Strict'));
      return redirect(res, `/?${new URLSearchParams({ signed_in: pending.perms === 'delete' ? 'delete' : '1' })}`, set);
    } catch (error) {
      log(`Sign-in failed: ${error.message}`);
      return authRedirect(res, { auth_error: error.message, auth_kind: error.authKind || 'retry' }, [cookie('flickr_pending', '', 0)]);
    }
  }
  if (path.startsWith('/api/') && !session) throw fail('Log in to Flickr first.', 401);
  if (method === 'POST' && path === '/api/disconnect') {
    for (const [id, item] of sessions) if (item.token === session.token) sessions.delete(id);
    await forgetSession();
    log(`Logged out ${session.name}.`);
    return reply(res, 200, { ok: true }, { 'Set-Cookie': [cookie('flickr_session', '', 0), clearDevice()] });
  }
  if (method === 'GET' && path === '/api/library') {
    const [sets, unfiled, photos] = await Promise.all([
      pages('flickr.photosets.getList', { user_id: session.userId }, session, 'photosets', 'photoset'),
      pages('flickr.photos.getNotInSet', { extras }, session, 'photos', 'photo'),
      pages('flickr.people.getPhotos', { user_id: session.userId, extras }, session, 'photos', 'photo'),
    ]);
    const albums = sets.map(album => ({
      ...album,
      title: plain(album.title),
      description: plain(album.description),
      url: `https://www.flickr.com/photos/${encode(session.userId)}/albums/${encode(album.id)}/`,
    }));
    return reply(res, 200, { albums, unfiled, photos });
  }
  if (method === 'GET' && path === '/api/album') {
    const photoset_id = requireId(url.searchParams.get('id'));
    const photo = await albumPhotos(photoset_id, session, { extras });
    return reply(res, 200, { photo });
  }
  if (method === 'GET' && path === '/api/photo') return reply(res, 200, photoDetails(await ownPhoto(url.searchParams.get('id'), session)));
  if (method === 'POST' && path === '/api/photo') return reply(res, 200, await editPhoto(await json(req), session));
  if (method === 'POST' && path === '/api/albums') return reply(res, 200, await albumAction(await json(req, 768 * 1024), session));
  if (method === 'POST' && path === '/api/organize') return reply(res, 200, await organize(await json(req), session));
  if (method === 'GET' && path === '/api/tags') return reply(res, 200, { tags: await userTags(session) });
  if (method === 'POST' && path === '/api/tags') {
    const body = await json(req);
    const result = await tagAction(body, session);
    log(`Tag ${body.action}: ${result.done} photos updated${result.errors.length ? `, ${result.errors.length} failed` : ''}.`);
    return reply(res, 200, result);
  }
  if (method === 'POST' && path === '/api/bulk-edit') {
    const result = await bulkEdit(await json(req, 2 * 1024 * 1024), session);
    log(`Bulk edit: ${result.done} updated${result.errors.length ? `, ${result.errors.length} failed` : ''}.`);
    return reply(res, 200, result);
  }
  if (method === 'POST' && path === '/api/upload') return reply(res, 200, await uploadPhoto(req, session));
  throw fail('This page was not found.', 404);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  try {
    await handle(req, res);
  } catch (error) {
    const status = error.status || 502;
    if (status >= 500) log(`${req.method} ${req.url?.split('?')[0]} failed: ${error.message}`);
    if (!res.headersSent) reply(res, status, { error: error.message });
  }
});

server.on('error', error => {
  const port = ports[attempt];
  if (['EADDRINUSE', 'EACCES'].includes(error.code) && attempt + 1 < ports.length) {
    console.log(`Port ${port} is unavailable. Trying another local port.`);
    server.listen(ports[++attempt], address);
    return;
  }
  console.error(port && ['EADDRINUSE', 'EACCES'].includes(error.code)
    ? `Port ${port} is unavailable. Clear the PORT override or choose a different port.`
    : error.message);
  process.exitCode = 1;
});

server.once('listening', () => {
  host = `${address}:${server.address().port}`;
  origin = `http://${host}`;
  console.log(`Flickr Manager: ${origin}/`);
  if (process.argv.includes('--open')) {
    const env = { ...process.env };
    delete env.FLICKR_KEY;
    delete env.FLICKR_SECRET;
    const [command, args] = isWindows ? ['rundll32.exe', ['url.dll,FileProtocolHandler', `${origin}/`]] :
      isMac ? ['/usr/bin/open', [`${origin}/`]] : ['xdg-open', [`${origin}/`]];
    const browser = spawn(command, args, { env, stdio: 'ignore', detached: true, windowsHide: true });
    browser.on('error', () => console.log(`Open ${origin}/ in your browser.`));
    browser.unref();
  }
  console.log('Keep this window open while you use Flickr Manager. Close it or press Ctrl+C to stop.');
});
server.listen(ports[attempt], address);
