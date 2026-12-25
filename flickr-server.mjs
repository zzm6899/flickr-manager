import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, writeFile, rename, copyFile, mkdir, stat, chmod, rm } from 'node:fs/promises';
import { existsSync, readFileSync, realpathSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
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
// Licence names hardly ever change, so they're fetched once per run. Stats fall back to numbers without them.
let licences = null;
async function licenceNames(session) {
  if (licences) return licences;
  try {
    const data = await flickr('flickr.photos.licenses.getInfo', {}, session);
    licences = Object.fromEntries(asArray(data.licenses?.license).map(item => [String(item.id), plain(item.name)]));
    return licences;
  } catch { return {}; }
}

// license, geo and the fave and comment counts feed the Stats page. Flickr leaves out any it doesn't send back.
const extras = 'url_sq,url_t,url_m,url_z,url_l,date_upload,date_taken,media,description,tags,views,license,geo,count_faves,count_comments';
const uploadLimit = 100 * 1024 * 1024;
const deviceCookieAge = 365 * 24 * 60 * 60;

const log = message => console.log(`[${new Date().toLocaleTimeString()}] ${message}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// How the app was started: the Windows tray app and the Mac app set this; the scripts don't.
const launcher = ['windows-app', 'mac-app'].includes(process.env.FLICKR_MANAGER_LAUNCHER) ? process.env.FLICKR_MANAGER_LAUNCHER : 'script';
// Small state files (the Flickr call counter) live here. Credentials have their own store.
const dataDir = process.env.FLICKR_MANAGER_DATA ||
  (isWindows && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Flickr Manager') :
    isMac ? join(homedir(), 'Library', 'Application Support', 'Flickr Manager') :
      join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'flickr-manager'));

const appDir = fileURLToPath(new URL('.', import.meta.url));
const appVersion = (() => {
  try { return String(JSON.parse(readFileSync(join(appDir, 'version.json'), 'utf8')).version || '0.0.0'); }
  catch { return '0.0.0'; }
})();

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
    // These mean the connection never opened, so Flickr can't have received anything.
    const neverSent = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']
      .includes(error?.cause?.code || error?.code);
    throw Object.assign(fail(timedOut ? 'Flickr took too long to respond. Try again.' :
      'Couldn’t reach Flickr. Check your internet connection and try again.', 502), { network: true, timedOut, neverSent });
  }
}

// Flickr asks each API key to stay under 3,600 calls an hour, counting everyone who uses the key,
// and has switched off keys that went over. Every call to Flickr takes a turn from this counter
// first. It counts per key in one-minute buckets, is saved so a restart doesn't reset it, and stops
// short of 3,600 to leave room for anything else using the same key.
const hourlyLimit = Math.max(1, Math.floor(Number(process.env.FLICKR_HOURLY_LIMIT)) || 3300);
const usageFile = join(dataDir, 'flickr-usage.json');
const usage = (() => {
  try {
    const saved = JSON.parse(readFileSync(usageFile, 'utf8'));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
})();
let usageDirty = false;
let usageTimer = null;
let limitLogged = 0;
const keyId = app => createHash('sha256').update(app.key).digest('hex').slice(0, 16);
const minuteNow = () => Math.floor(Date.now() / 60000);

function usageFor(app) {
  const now = minuteNow();
  const buckets = usage[keyId(app)] ||= {};
  // A bucket only drops off once every call in it is more than an hour old.
  for (const minute of Object.keys(buckets)) {
    if (!(Number(minute) > now - 61) || !(Number(buckets[minute]) > 0)) delete buckets[minute];
  }
  const used = Object.values(buckets).reduce((sum, calls) => sum + calls, 0);
  return { buckets, used, remaining: Math.max(0, hourlyLimit - used) };
}

// Milliseconds until `need` more calls fit under the limit.
function usageWait(app, need = 1) {
  const { buckets, used } = usageFor(app);
  let over = used + Math.min(need, hourlyLimit) - hourlyLimit;
  if (over <= 0) return 0;
  for (const minute of Object.keys(buckets).map(Number).sort((a, b) => a - b)) {
    over -= buckets[minute];
    if (over <= 0) return Math.max(1000, (minute + 61) * 60000 - Date.now());
  }
  return 61 * 60000;
}

function saveUsage() {
  if (!usageDirty) return;
  usageDirty = false;
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(usageFile, JSON.stringify(usage));
  } catch {}
}
process.on('exit', saveUsage);
// Ctrl+C, closing the window, or the system stopping the app: save the counter on the way out.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));

// Bulk work checks for room before each batch (see /api/usage) and waits there, where it shows
// and can be stopped. Here a call only waits briefly; past that it's turned away straight away.
const limitMaxWait = 30000;

async function takeCall(app) {
  for (;;) {
    const wait = usageWait(app);
    if (!wait) break;
    const minutes = Math.max(1, Math.ceil(wait / 60000));
    if (Date.now() - limitLogged > 5 * 60000) {
      limitLogged = Date.now();
      log(`Flickr’s hourly limit for this API key is used up. Calls can go again in about ${minutes} min.`);
    }
    if (wait > limitMaxWait) {
      throw fail(`Flickr’s hourly limit for your API key is used up, so this wasn’t sent. Try again in about ${minutes} min.`, 429);
    }
    await sleep(wait);
  }
  const { buckets } = usageFor(app);
  const minute = minuteNow();
  buckets[minute] = (buckets[minute] || 0) + 1;
  usageDirty = true;
  if (!usageTimer) {
    usageTimer = setTimeout(() => { usageTimer = null; saveUsage(); }, 5000);
    usageTimer.unref?.();
  }
}

async function oauth(path, args, app, token) {
  await takeCall(app);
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

// Waits before retrying a call that failed for a reason that usually clears up on its own.
const retryDelays = (process.env.FLICKR_RETRY_DELAYS || '1000,4000,10000').split(',').map(Number);
const busyStatus = new Set([429, 502, 503, 504]);
// 105: service currently unavailable. 106: write operation failed (Flickr calls it temporary).
const busyCodes = new Set([105, 106]);
const retryAfter = response => Math.min(60, Number(response.headers.get('retry-after')) || 0) * 1000;

async function withRetries(label, attempt) {
  for (let tries = 0; ; tries++) {
    try {
      return await attempt(tries);
    } catch (error) {
      if (!error.retry || tries >= retryDelays.length) throw error;
      const wait = Math.max(error.retryAfter || 0, retryDelays[tries]);
      log(`${label}: ${error.message} Trying again in ${Math.round(wait / 1000)} s.`);
      await sleep(wait);
    }
  }
}

// Writes that leave the same result when sent twice. Anything else (creating an album, deleting,
// removing a tag) is only sent again when Flickr clearly never acted on the first one.
const repeatable = new Set(['flickr.photos.setMeta', 'flickr.photos.setDates', 'flickr.photos.setPerms', 'flickr.photos.addTags',
  'flickr.photosets.editMeta', 'flickr.photosets.reorderPhotos', 'flickr.photosets.setPrimaryPhoto',
  'flickr.photosets.addPhoto', 'flickr.photosets.removePhoto', 'flickr.photosets.orderSets',
  'flickr.photos.licenses.setLicense', 'flickr.photos.geo.setLocation', 'flickr.photos.setSafetyLevel', 'flickr.photos.setContentType',
  'flickr.activity.userPhotos']);
// Answers that mean Flickr turned the request away without doing it.
const turnedAway = new Set([429, 503]);

async function flickr(method, args, session) {
  // A dropped connection or a gateway error can arrive after Flickr made the change, so those
  // are only retried for reads and for writes that are safe to repeat.
  const safe = /\.(get|check)/i.test(method) || repeatable.has(method);
  return withRetries(method, async () => {
    await takeCall(session.app);
    const params = oauthParams('POST', restUrl, { method, api_key: session.app.key, format: 'json', nojsoncallback: '1', ...args }, session.app, session);
    let response;
    try {
      response = await reach(restUrl, { ...requestTimeout(30), method: 'POST', body: params });
    } catch (error) {
      throw Object.assign(error, { retry: safe || error.neverSent });
    }
    if (!response.ok) {
      throw Object.assign(fail(`Flickr returned HTTP ${response.status}.`, 502), {
        retry: turnedAway.has(response.status) || (safe && (busyStatus.has(response.status) || response.status >= 500)), retryAfter: retryAfter(response),
      });
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw Object.assign(fail('Flickr returned an unreadable response.', 502), { retry: safe });
    }
    if (data.stat !== 'ok') {
      const code = Number(data.code);
      throw Object.assign(fail(data.message || 'Flickr rejected the request.', 502), { flickrCode: code, retry: busyCodes.has(code) });
    }
    return data;
  });
}

async function pages(method, args, session, root, item) {
  const fetchPage = async page => (await flickr(method, { per_page: 500, ...args, page }, session))[root];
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

// Flickr's date taken is local wall-clock time written as "YYYY-MM-DD HH:MM:SS".
function takenDate(value) {
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw fail('Dates taken must look like 2026-11-04 10:30:00.');
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day &&
    hour < 24 && minute < 60 && second < 60;
  if (!valid || year < 1826 || date.getTime() > Date.now() + 2 * 86400000) throw fail(`${value} isn’t a date a photo could be taken.`);
  return value;
}

// Applies already-previewed titles, descriptions, dates and extra tags to up to 100 photos.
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
    const taken = Object.hasOwn(edit, 'taken') ? takenDate(edit.taken) : '';
    const removeTags = Object.hasOwn(edit, 'removeTags') ? tagList(edit.removeTags).map(cleanTag).filter(Boolean) : [];
    const license = Object.hasOwn(edit, 'license') ? licenceId(edit.license) : '';
    const place = Object.hasOwn(edit, 'place') ? photoPlace(edit.place) : undefined;
    if (!Object.keys(meta).length && !tags.length && !taken && !removeTags.length && !license && place === undefined) throw fail('Each edit needs a title, description, date, tags, licence or location.');
    return { id, meta, tags, taken, removeTags, license, place };
  });
  const errors = [];
  const exact = new Map();
  let done = 0;
  await eachLimited(plans, 4, async ({ id, meta, tags, taken, removeTags, license, place }) => {
    const failed = [];
    if (removeTags.length) {
      try {
        const photo = await ownPhoto(id, session);
        exact.set(id, rawTags(photo));
        for (const tag of asArray(photo.tags?.tag)) {
          if (removeTags.includes(cleanTag(plain(tag) || tag.raw))) await flickr('flickr.photos.removeTag', { tag_id: String(tag.id) }, session);
        }
      } catch (error) { failed.push(`removing tags: ${error.message}`); }
    }
    if (Object.keys(meta).length) {
      try { await flickr('flickr.photos.setMeta', { photo_id: id, ...meta }, session); }
      catch (error) { failed.push(`${Object.keys(meta).join(' and ')}: ${error.message}`); }
    }
    if (taken) {
      try { await flickr('flickr.photos.setDates', { photo_id: id, date_taken: taken, date_taken_granularity: '0' }, session); }
      catch (error) { failed.push(`date taken: ${error.message}`); }
    }
    if (license) {
      try { await flickr('flickr.photos.licenses.setLicense', { photo_id: id, license_id: license }, session); }
      catch (error) { failed.push(`licence: ${error.message}`); }
    }
    if (place !== undefined) {
      try {
        if (place) await flickr('flickr.photos.geo.setLocation', { photo_id: id, ...place }, session);
        else await flickr('flickr.photos.geo.removeLocation', { photo_id: id }, session);
      } catch (error) {
        // 2 when removing: it had no location, which is what was asked for.
        if (place) failed.push(`location: ${error.flickrCode === 7 ? 'Flickr needs to know who can see your locations first. Choose that in your Flickr privacy settings, then try again.' : error.message}`);
        else if (error.flickrCode !== 2) failed.push(`location: ${error.message}`);
      }
    }
    if (tags.length && !failed.length) {
      try { await flickr('flickr.photos.addTags', { photo_id: id, tags: encodeTags(tags) }, session); }
      catch (error) { failed.push(`tags: ${error.message}`); }
    }
    if (failed.length) errors.push(`${id}: ${failed.join(' ')}`);
    else done++;
  });
  await recordExactTags(body.backup, session, exact, '');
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
  const exact = new Map();
  let done = 0;
  await eachLimited(ids, 3, async id => {
    try {
      const photo = await ownPhoto(id, session);
      exact.set(id, rawTags(photo));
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
  await recordExactTags(body.backup, session, exact, sameTag ? from : '');
  return { done, errors };
}

// Flickr keeps daily stats for 28 days, with days starting at midnight GMT.
const statsDay = daysAgo => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
const statsCache = new Map();

async function viewStats(session, force) {
  const cached = statsCache.get(session.userId);
  if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.stats;
  const views = value => Number(value?.views) || 0;
  // Each part can fail on its own (no Pro, stats turned off, an outage) without hiding the rest.
  const attempt = async task => {
    try { return { ok: true, value: await task() }; }
    catch (error) { return { ok: false, code: error.flickrCode || 0, error: error.message }; }
  };
  const days = Array.from({ length: 14 }, (_, index) => statsDay(14 - index));
  const [totals, daily, popular, domains] = await Promise.all([
    attempt(async () => (await flickr('flickr.stats.getTotalViews', {}, session)).stats),
    attempt(() => Promise.all(days.map(async date => {
      try { return { date, views: views((await flickr('flickr.stats.getTotalViews', { date }, session)).stats?.total) }; }
      catch (error) { if (error.flickrCode === 2) return { date, views: 0 }; throw error; }
    }))),
    attempt(async () => asArray((await flickr('flickr.stats.getPopularPhotos', { sort: 'views', per_page: 12, extras: 'url_m,url_q' }, session)).photos?.photo)
      .map(photo => ({ id: String(photo.id), title: plain(photo.title), thumb: photo.url_m || photo.url_q || '', views: Number(photo.stats?.views) || 0,
        favorites: Number(photo.stats?.favorites) || 0, comments: Number(photo.stats?.comments) || 0 }))),
    attempt(async () => asArray((await flickr('flickr.stats.getPhotostreamDomains', { date: statsDay(1), per_page: 10 }, session)).domains?.domain)
      .map(domain => ({ name: plain(domain.name) || String(domain.name || ''), views: Number(domain.views) || 0 }))),
  ]);
  const disabled = !totals.ok && totals.code === 1;
  const stats = {
    available: totals.ok,
    reason: totals.ok ? '' : disabled ? 'Flickr stats are turned off for this account. They need Flickr Pro, and you switch them on from your Stats page on flickr.com.' : totals.error,
    totals: totals.ok ? { all: views(totals.value?.total), photos: views(totals.value?.photos), photostream: views(totals.value?.photostream),
      albums: views(totals.value?.sets), galleries: views(totals.value?.galleries), collections: views(totals.value?.collections) } : null,
    daily: daily.ok ? daily.value : [],
    popular: popular.ok ? popular.value : [],
    domains: domains.ok ? domains.value : [],
    domainsDate: statsDay(1),
    fetched: new Date().toISOString(),
  };
  if (totals.ok) statsCache.set(session.userId, { at: Date.now(), stats });
  return stats;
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
  if (action === 'order') {
    const order = body.albumIds;
    if (!Array.isArray(order) || !order.length || order.length > 5000 || !order.every(validId) || new Set(order).size !== order.length) throw fail('Send every album once, in the new order.');
    await flickr('flickr.photosets.orderSets', { photoset_ids: order.join(',') }, session);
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

// One setting changed on each photo: what to send to Flickr, and the error codes that mean it was already so.
const oneOf = (value, allowed, message) => {
  if (!allowed.includes(String(value))) throw fail(message);
  return String(value);
};
function coordinate(value, limit) {
  const number = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(number) || Math.abs(number) > limit) throw fail('Choose a valid latitude and longitude.');
  return String(Math.round(number * 1e6) / 1e6);
}
// Where a photo was taken: { lat, lon, accuracy }, or null for no location.
function photoPlace(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object') throw fail('Choose a valid latitude and longitude.');
  const accuracy = value.accuracy ?? 16;
  if (!Number.isInteger(accuracy) || accuracy < 1 || accuracy > 16) throw fail('Choose how exact the location is.');
  return { lat: coordinate(value.lat, 90), lon: coordinate(value.lon, 180), accuracy: String(accuracy) };
}
// 7 is “No known copyright restrictions”, which Flickr only gives to museums and archives.
const licenceId = value => {
  if (typeof value !== 'string' || !/^\d{1,2}$/.test(value) || value === '7') throw fail('Choose one of Flickr’s licences.');
  return value;
};
const groupId = value => {
  if (typeof value !== 'string' || !/^\d{1,20}@N\d{2}$/.test(value)) throw fail('Choose one of your groups.');
  return value;
};
const photoSettings = {
  safety: body => ({ method: 'flickr.photos.setSafetyLevel', args: { safety_level: oneOf(body.level, ['1', '2', '3'], 'Choose a safety level.') } }),
  content: body => ({ method: 'flickr.photos.setContentType', args: { content_type: oneOf(body.type, ['1', '2', '3', '4'], 'Choose a content type.') } }),
  rotate: body => ({ method: 'flickr.photos.transform.rotate', args: { degrees: oneOf(body.degrees, ['90', '180', '270'], 'Choose how far to rotate.') } }),
  // 3: already in the group. 2, 5, 10 and 11: the group is gone, your posting limit is reached, or the pool
  // is full or closed, so the rest would fail too.
  group: body => ({ method: 'flickr.groups.pools.add', args: { group_id: groupId(body.groupId) }, already: [3], stopOn: [2, 5, 10, 11],
    // 6 and 7: waiting for a moderator, which counts as sent.
    pending: [6, 7] }),
};

async function settingAction(ids, body, session) {
  const { method, args, already = [], pending = [], stopOn = [] } = await photoSettings[body.action](body, session);
  const errors = [];
  let done = 0, waiting = 0, stopped = '';
  for (const id of ids) {
    if (stopped) { errors.push(`${id}: Not sent. ${stopped}`); continue; }
    try {
      await flickr(method, { photo_id: id, ...args }, session);
      done++;
    } catch (error) {
      if (already.includes(error.flickrCode)) done++;
      else if (pending.includes(error.flickrCode)) { done++; waiting++; }
      else {
        // Rotating twice turns the photo too far, so an unanswered call isn't called a failure.
        const unsure = body.action === 'rotate' && !error.flickrCode && !error.neverSent;
        errors.push(`${id}: ${unsure ? 'Flickr didn’t confirm this one. Look at the photo before rotating it again.' : error.message}`);
        if (stopOn.includes(error.flickrCode)) stopped = error.message;
      }
    }
  }
  return { done, errors, waiting, stopped };
}

// Downloads go to a folder in Downloads, one file per photo, named after the photo's title.
const downloadsDir = process.env.FLICKR_MANAGER_DOWNLOADS || join(homedir(), 'Downloads', 'Flickr Manager');
const fileSafe = (value, max) => {
  const name = String(value).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, max).trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name;
};
const sizeOf = file => stat(file).then(info => info.size, () => -1);
const claimedFiles = new Set();
// Which photo each file came from: { file: { id, url, size } }. It's how a second run knows what it already has,
// since two photos can share a title.
const savedFile = join(dataDir, 'downloads.json');
let savedFiles;
// Keeps the promise, not the result, so downloads that start together share one list.
const readSaved = () => savedFiles ??= readFile(savedFile, 'utf8').then(text => new Map(Object.entries(JSON.parse(text) || {}))).catch(() => new Map());
const cutBytes = (value, max) => {
  let name = value;
  while (Buffer.byteLength(name) > max) name = [...name].slice(0, -1).join('');
  return name;
};

async function largestSize(id, session) {
  const { sizes } = await flickr('flickr.photos.getSizes', { photo_id: id }, session);
  if (asArray(sizes?.size).some(size => /video/i.test(size.media || ''))) throw fail('This is a video. Download it from its page on Flickr.');
  const list = asArray(sizes?.size).filter(size => size.source);
  const area = size => (Number(size.width) || 0) * (Number(size.height) || 0);
  const best = list.find(size => size.label === 'Original') || list.sort((a, b) => area(b) - area(a))[0];
  if (!best) throw fail('Flickr has no picture to download for this photo.', 502);
  const url = new URL(best.source);
  if (url.protocol !== 'https:' || !/(^|\.)(staticflickr|flickr)\.com$/.test(url.hostname)) throw fail('Flickr sent an unexpected download address.', 502);
  return { url: url.href, original: best.label === 'Original' };
}

async function downloadPhoto(id, title, folder, session) {
  const { url, original } = await largestSize(id, session);
  const saved = await readSaved();
  for (const [file, from] of saved) {
    if (from.id === id && from.url === url && dirname(file) === folder && await sizeOf(file) === from.size) return { original, kept: true };
  }
  const ending = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)?.[1].toLowerCase() || 'jpg';
  const base = cutBytes(fileSafe(String(title || '').replace(/\.(jpe?g|png|gif|heic|heif|tiff?|webp)$/i, ''), 120), 180).trim() || id;
  // The first name nobody has: the title, then the title with the photo's Flickr number. Nothing is ever replaced.
  // Each name is claimed before looking at the disk, because several photos download at once.
  let file = '';
  for (let n = 0; !file; n++) {
    const candidate = join(folder, `${base}${n ? `_${id}` : ''}${n > 1 ? `_${n}` : ''}.${ending}`);
    const lower = candidate.toLowerCase();
    if (claimedFiles.has(lower)) continue;
    claimedFiles.add(lower);
    if (await sizeOf(candidate) < 0) file = candidate;
    else claimedFiles.delete(lower);
  }
  const partial = `${file}.${id}.part`;
  try {
    const response = await reach(url, requestTimeout(300));
    if (!response.ok) throw fail(`Flickr returned HTTP ${response.status} for the file.`, 502);
    const size = Number(response.headers.get('content-length')) || 0;
    const data = Buffer.from(await response.arrayBuffer());
    if (size && data.length !== size) throw fail('The download was cut short.', 502);
    await writeFile(partial, data);
    await rename(partial, file);
    saved.set(file, { id, url, size: data.length });
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {});
    throw error;
  } finally { claimedFiles.delete(file.toLowerCase()); }
  return { original, kept: false };
}

async function downloadPhotos(ids, body, session) {
  const names = body.titles && typeof body.titles === 'object' && !Array.isArray(body.titles) ? body.titles : {};
  const folder = join(downloadsDir, fileSafe(textField(body.folder ?? '', 'Folder', 200), 100) || 'Photos');
  await mkdir(folder, { recursive: true });
  const errors = [];
  let smaller = 0, kept = 0;
  await eachLimited(ids, 3, async id => {
    try {
      const result = await downloadPhoto(id, typeof names[id] === 'string' ? names[id].slice(0, 300) : '', folder, session);
      if (!result.original) smaller++;
      if (result.kept) kept++;
    } catch (error) { errors.push(`${id}: ${error.message}`); }
  });
  await writeFile(savedFile, JSON.stringify(Object.fromEntries(await readSaved()))).catch(() => {});
  return { done: ids.length - errors.length, errors, folder, smaller, kept };
}

// Everything about one photo beyond its editable details. Each part can fail without hiding the rest.
const part = async task => {
  try { return await task(); } catch (error) { return { error: error.message, code: error.flickrCode || 0 }; }
};
const person = item => ({ name: plain(item.realname) || item.realname || item.authorname || item.username || 'Someone', id: item.nsid || item.author || '' });
const plainText = value => String(value || '').replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'' })[name]);
const commentList = async (id, session) => asArray((await flickr('flickr.photos.comments.getList', { photo_id: id }, session)).comments?.comment)
  .map(item => ({ id: String(item.id), author: person(item), mine: item.author === session.userId, at: Number(item.datecreate) || 0,
    text: plainText(plain(item) || item._content), link: /^https:\/\/www\.flickr\.com\//.test(item.permalink || '') ? item.permalink : '' }));

// A photo's daily views take about 15 calls and only change once a day.
const viewsCache = new Map();
async function photoMore(id, what, session) {
  requireId(id);
  if (what === 'people') {
    const [comments, faves] = await Promise.all([
      part(() => commentList(id, session)),
      part(async () => {
        const { photo } = await flickr('flickr.photos.getFavorites', { photo_id: id, per_page: 50 }, session);
        return { total: Number(photo?.total) || 0, people: asArray(photo?.person).map(item => ({ ...person(item), at: Number(item.favedate) || 0 })) };
      }),
    ]);
    return { comments, faves };
  }
  if (what === 'info') {
    const [exif, places, sizes] = await Promise.all([
      part(async () => {
        const { photo } = await flickr('flickr.photos.getExif', { photo_id: id }, session);
        return { camera: plain(photo?.camera) || photo?.camera || '', tags: asArray(photo?.exif).map(item => ({ tag: item.tag, label: item.label, value: plain(item.clean) || plain(item.raw) })) };
      }),
      part(async () => {
        const data = await flickr('flickr.photos.getAllContexts', { photo_id: id }, session);
        return { albums: asArray(data.set).map(item => ({ id: String(item.id), title: plain(item.title) || item.title || '' })),
          groups: asArray(data.pool).map(item => ({ id: String(item.id), title: plain(item.title) || item.title || '' })) };
      }),
      part(async () => asArray((await flickr('flickr.photos.getSizes', { photo_id: id }, session)).sizes?.size)
        .map(item => ({ label: item.label, width: Number(item.width) || 0, height: Number(item.height) || 0 }))),
    ]);
    return { exif, places, sizes };
  }
  if (what === 'views') {
    const key = `${session.userId} ${id} ${statsDay(1)}`;
    if (viewsCache.has(key)) return viewsCache.get(key);
    const days = Array.from({ length: 14 }, (_, index) => statsDay(14 - index));
    const daily = await part(async () => {
      const rows = [];
      await eachLimited(days, 4, async date => {
        let stats = {};
        try { stats = (await flickr('flickr.stats.getPhotoStats', { date, photo_id: id }, session)).stats; }
        catch (error) { if (error.flickrCode !== 2) throw error; } // 2: nothing counted that day
        rows.push({ date, views: Number(stats?.views) || 0, faves: Number(stats?.favorites) || 0, comments: Number(stats?.comments) || 0 });
      });
      return rows.sort((a, b) => a.date.localeCompare(b.date));
    });
    // Accounts without stats would fail this the same way, so it's only asked when the first part worked.
    const domains = Array.isArray(daily) ? await part(async () => asArray((await flickr('flickr.stats.getPhotoDomains', { date: statsDay(1), photo_id: id, per_page: 10 }, session)).domains?.domain)
      .map(item => ({ name: String(item.name || ''), views: Number(item.views) || 0 }))) : [];
    if (Array.isArray(daily) && Array.isArray(domains)) {
      if (viewsCache.size > 2000) viewsCache.clear();
      viewsCache.set(key, { daily, domains });
    }
    return { daily, domains };
  }
  throw fail('Unknown photo information.');
}

async function commentAction(body, session) {
  const photo_id = requireId(body.photoId);
  if (body.action === 'add') {
    const comment_text = textField(body.text, 'Comment', 5000).trim();
    if (!comment_text) throw fail('Write a comment first.');
    await flickr('flickr.photos.comments.addComment', { photo_id, comment_text }, session);
  } else if (body.action === 'delete') {
    if (typeof body.commentId !== 'string' || !/^[\d-]{1,80}$/.test(body.commentId)) throw fail('Choose a valid comment.');
    await flickr('flickr.photos.comments.deleteComment', { comment_id: body.commentId }, session);
  } else throw fail('Unknown comment action.');
  // The change is made by now, so trouble reading the list back must not look like it failed.
  return { ok: true, comments: await part(() => commentList(photo_id, session)) };
}

// New comments and faves on your photos. Flickr asks apps to fetch this at most once an hour, so it's kept that long.
const feedCache = new Map();
async function activityFeed(session) {
  const cached = feedCache.get(session.userId);
  if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.feed;
  const list = [];
  for (let page = 1, last = 1; page <= last; page++) {
    const { items } = await flickr('flickr.activity.userPhotos', { timeframe: '30d', per_page: 50, page }, session);
    list.push(...asArray(items?.item));
    last = Math.min(Number(items?.pages) || 1, 40); // up to 2,000 photos with news
  }
  const events = list.filter(item => item.type === 'photo').flatMap(item => asArray(item.activity?.event).map(event => ({
    type: String(event.type || ''), photoId: String(item.id), title: plain(item.title), who: event.realname || event.username || 'Someone',
    mine: event.user === session.userId, at: Number(event.dateadded) || 0, text: plainText(plain(event)).slice(0, 600),
  })));
  const feed = { events: events.sort((a, b) => b.at - a.at), fetched: Date.now() };
  feedCache.set(session.userId, { at: Date.now(), feed });
  return feed;
}

const groupsCache = new Map();
async function myGroups(session, force) {
  const cached = groupsCache.get(session.userId);
  if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.groups;
  const groups = (await pages('flickr.groups.pools.getGroups', { per_page: 400 }, session, 'groups', 'group')).map(group => ({
    id: String(group.nsid || group.id), name: plain(group.name) || String(group.name || 'Group'), photos: Number(group.photos ?? group.pool_count) || 0,
    members: Number(group.member_count) || 0 })).sort((a, b) => a.name.localeCompare(b.name));
  groupsCache.set(session.userId, { at: Date.now(), groups });
  return groups;
}

async function accountInfo(session) {
  const [plan, limits] = await Promise.all([
    part(async () => {
      const { user } = await flickr('flickr.people.getUploadStatus', {}, session);
      return { pro: Number(user?.ispro) === 1, maxBytes: Number(user?.filesize?.maxbytes) || 0,
        usedBytes: Number(user?.bandwidth?.usedbytes) || 0, videos: Number(user?.videos?.uploaded) || 0 };
    }),
    part(async () => {
      const { person: owner } = await flickr('flickr.people.getLimits', {}, session);
      return { maxUpload: Number(owner?.photos?.maxupload) || 0, maxDisplay: Number(owner?.photos?.maxdisplaypx) || 0 };
    }),
  ]);
  return { plan, limits };
}

async function organize(body, session) {
  const ids = photoList(body.photoIds);
  if (Object.hasOwn(photoSettings, body.action)) return settingAction(ids, body, session);
  if (body.action === 'download') return downloadPhotos(ids, body, session);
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

// Bulk edits and tag changes first save the titles, descriptions, tags and dates they're about
// to change, so they can be undone. Backups stay on this computer, newest 50 per Flickr account.
const backupDir = join(dataDir, 'backups');
const backupLimit = 50;
const validBackupId = value => typeof value === 'string' && /^\d{8}-\d{9}-[0-9a-f]{6}$/.test(value);
let lastBackup = 0;
const backupOwner = session => createHash('sha256').update(session.userId).digest('hex').slice(0, 12);

function backupPhoto(photo) {
  if (!photo || typeof photo !== 'object' || Array.isArray(photo)) throw fail('Each backed-up photo must be an object.');
  const tags = Array.isArray(photo.tags) ? photo.tags : [];
  if (tags.length > 100 || !tags.every(tag => typeof tag === 'string' && tag.length <= 200)) throw fail('A backed-up photo has too many tags.');
  if (typeof photo.taken !== 'string' || (photo.taken && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(photo.taken))) throw fail('A backed-up date taken is not valid.');
  return {
    id: requireId(photo.id), title: textField(photo.title, 'Title', 300), description: textField(photo.description, 'Description', 10000),
    tags, taken: photo.taken,
    ...(photo.license == null ? {} : { license: textField(photo.license, 'Licence', 2) }),
    ...(photo.place === undefined ? {} : { place: photo.place === null ? null : (({ lat, lon, accuracy }) => ({ lat: Number(lat), lon: Number(lon), accuracy: Number(accuracy) }))(photoPlace(photo.place)) }),
  };
}

async function backupFiles(session) {
  const owner = backupOwner(session);
  const names = await readdir(backupDir).catch(() => []);
  return names.filter(name => name.startsWith(`${owner}-`) && name.endsWith('.json')).sort().reverse();
}

async function saveBackup(body, session) {
  const label = textField(body.label, 'Label', 200).trim() || 'Bulk edit';
  if (!Array.isArray(body.photos) || body.photos.length < 1 || body.photos.length > 20000) throw fail('Back up between 1 and 20,000 photos.');
  const photos = body.photos.map(backupPhoto);
  // Ids sort in the order the backups were made, even several in the same millisecond.
  lastBackup = Math.max(Date.now(), lastBackup + 1);
  const now = new Date(lastBackup);
  const id = `${now.toISOString().slice(0, 23).replace(/[-:.]/g, '').replace('T', '-')}-${randomBytes(3).toString('hex')}`;
  await mkdir(backupDir, { recursive: true });
  const file = join(backupDir, `${backupOwner(session)}-${id}.json`);
  await writeFile(`${file}.tmp`, JSON.stringify({ id, label, created: now.getTime(), count: photos.length, photos }));
  await rename(`${file}.tmp`, file);
  for (const old of (await backupFiles(session)).slice(backupLimit)) await rm(join(backupDir, old), { force: true }).catch(() => {});
  return { id };
}

async function readBackup(id, session) {
  if (!validBackupId(id)) throw fail('That backup was not found.', 404);
  try {
    return JSON.parse(await readFile(join(backupDir, `${backupOwner(session)}-${id}.json`), 'utf8'));
  } catch {
    throw fail('That backup was not found.', 404);
  }
}

// The library only knows each tag's clean form, so the backup saved before a job can't tell
// "Sea Life" from "sealife". Jobs that read photos from Flickr anyway fill in the exact spellings,
// and note tags whose spelling they change, so Undo can put the spelling back too.
let backupWrites = Promise.resolve();
function recordExactTags(id, session, exact, respelled) {
  if (!validBackupId(id) || (!exact.size && !respelled)) return Promise.resolve();
  const write = backupWrites.then(async () => {
    const file = join(backupDir, `${backupOwner(session)}-${id}.json`);
    const backup = JSON.parse(await readFile(file, 'utf8'));
    for (const photo of backup.photos) {
      if (exact.has(photo.id)) Object.assign(photo, { tags: exact.get(photo.id), exactTags: true });
    }
    if (respelled) backup.respell = [...new Set([...(backup.respell || []), respelled])];
    await writeFile(`${file}.tmp`, JSON.stringify(backup));
    await rename(`${file}.tmp`, file);
  });
  backupWrites = write.catch(() => {});
  return write.catch(error => log(`Couldn’t add exact tag spellings to the backup: ${error.message}`));
}
const rawTags = photo => asArray(photo.tags?.tag).map(tag => tag.raw || plain(tag)).filter(Boolean);

async function listBackups(session) {
  const backups = [];
  for (const name of await backupFiles(session)) {
    try {
      const { id, label, created, count } = JSON.parse(await readFile(join(backupDir, name), 'utf8'));
      backups.push({ id, label, created, count });
    } catch {}
  }
  return backups;
}

async function postedSince(id, since, session) {
  try {
    const { photo } = await flickr('flickr.photos.getInfo', { photo_id: id }, session);
    return photo?.owner?.nsid === session.userId && Number(photo?.dates?.posted) >= since;
  } catch {
    return false;
  }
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
  const asked = Boolean(args.dedup_check);
  // Allows for a small difference between this computer's clock and Flickr's.
  const began = Math.floor(Date.now() / 1000) - 120;
  // A retry always asks Flickr to check for duplicates: if the first try landed after all,
  // Flickr says so instead of storing the photo twice.
  return withRetries(`Upload of ${file.name}`, async tries => {
    const retrying = tries > 0;
    if (retrying) args.dedup_check = '1';
    await takeCall(session.app);
    const form = new FormData();
    for (const [name, value] of oauthParams('POST', uploadUrl, args, session.app, session)) form.set(name, value);
    form.set('photo', file, file.name);
    let response, xml;
    try {
      response = await reach(uploadUrl, { ...requestTimeout(600), method: 'POST', body: form });
      xml = await response.text();
    } catch {
      throw Object.assign(fail('Flickr did not confirm the upload. Check your library before uploading this file again.', 502), { retry: true });
    }
    const id = xml.match(/<photoid(?:\s[^>]*)?>(\d+)<\/photoid>/)?.[1];
    const error = xml.match(/<err\b[^>]*>/)?.[0] || '';
    if (!response.ok || !id || error) {
      const code = error.match(/\bcode="(\d+)"/)?.[1];
      if (response.ok && code === '9') {
        const existing = xml.match(/<duplicate_photo_id>(\d+)<\/duplicate_photo_id>/)?.[1] || error.match(/\bduplicate_photo_id="(\d+)"/)?.[1];
        // The match only counts as this upload's first try if Flickr got it after this upload began.
        // An identical photo that was already there means the first try's fate is unknown.
        if (retrying && existing && await postedSince(existing, began, session)) return { id: existing, recovered: true };
        if (retrying && !asked) return { duplicate: true, unconfirmed: true, ...(existing ? { existing } : {}) };
        if (asked || retrying) return { duplicate: true, ...(existing ? { existing } : {}) };
      }
      const rejectedFile = response.ok && ['4', '5', '8'].includes(code);
      throw Object.assign(fail(error.match(/\bmsg="([^"]*)"/)?.[1] || `Flickr could not confirm the upload (HTTP ${response.status}).`, rejectedFile ? 422 : 502), {
        retry: busyStatus.has(response.status) || busyCodes.has(Number(code)), retryAfter: retryAfter(response),
      });
    }
    return { id };
  });
}

// Updates come from this repository's GitHub releases. A release carries a small app-only ZIP
// (no Node.js runtime) and SHA256SUMS.txt, and only the files listed here are ever written.
const updateRepo = 'zzm6899/flickr-manager';
const updateAsset = 'Flickr-Manager-app-only.zip';
const appFiles = new Set(['index.html', 'app.js', 'bulk-edit.js', 'style.css', 'flickr-server.mjs', 'manifest.webmanifest',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'README.txt', 'README.md', 'version.json', 'flickr-credentials.ps1',
  'start-flickr.ps1', 'Start Flickr Manager.cmd', 'Start Flickr Manager.command', 'montserrat.woff2', 'montserrat-ext.woff2', 'montserrat-OFL.txt']);
// Launch scripts and readmes are only refreshed where they already exist, so the installed
// Windows app and the Mac app (which start differently) don't collect stray script files.
const optionalFiles = new Set(['start-flickr.ps1', 'Start Flickr Manager.cmd', 'Start Flickr Manager.command', 'README.txt', 'README.md']);
const restartCode = 75;
let updateCache = null;
let installing = false;

const versionParts = value => String(value).replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
function newerVersion(candidate, current) {
  const [a, b] = [versionParts(candidate), versionParts(current)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

const githubHost = host => host === 'github.com' || host.endsWith('.github.com') || host.endsWith('.githubusercontent.com');

async function github(url, limit) {
  const response = await reach(url, {
    signal: AbortSignal.timeout(30000), redirect: 'follow',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Flickr-Manager/${appVersion}` },
  });
  if (!githubHost(new URL(response.url).hostname)) throw fail('The update download left GitHub, so it was stopped.', 502);
  if (!response.ok) throw Object.assign(fail(`GitHub returned HTTP ${response.status}.`, 502), { githubStatus: response.status });
  if (Number(response.headers.get('content-length')) > limit) throw fail('The update download is larger than expected.', 502);
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length > limit) throw fail('The update download is larger than expected.', 502);
  return body;
}

const platformAssets = () => {
  if (process.platform === 'darwin') return ['Flickr-Manager-macOS.dmg', `Flickr-Manager-macOS-${process.arch === 'arm64' ? 'Apple-Silicon' : 'Intel'}.zip`];
  if (process.platform !== 'win32') return [];
  const arch = process.arch === 'arm64' ? 'ARM64' : 'x64';
  const setup = `Flickr-Manager-Setup-Windows-${arch}.exe`, zip = `Flickr-Manager-Windows-${arch}.zip`;
  return launcher === 'windows-app' ? [setup, zip] : [zip, setup];
};
// The Node.js that ships with the app sits in a "runtime" folder beside the app files (Windows,
// and copies started from the scripts) or beside the app folder (the Mac app's copy in
// Application Support). Only that copy is ever replaced; a Node.js installed separately is left alone.
// Paths are compared after resolving links (macOS's /var is /private/var) and, on Windows, ignoring case.
const samePath = path => {
  try { const real = realpathSync.native(path); return isWindows ? real.toLowerCase() : real; }
  catch { return ''; }
};
const runtimeDir = [join(appDir, 'runtime'), join(appDir, '..', 'runtime')].map(dir => resolve(dir))
  .find(dir => samePath(dir) && samePath(dir) === samePath(dirname(process.execPath))) || '';
const runtimeAsset = () => {
  const arch = process.arch === 'arm64' ? 'ARM64' : 'x64';
  const label = isMac ? (process.arch === 'arm64' ? 'macOS-Apple-Silicon' : 'macOS-Intel') : isWindows ? `Windows-${arch}` : `Linux-${arch}`;
  return `Flickr-Manager-runtime-${label}.zip`;
};
const checksumFor = (sums, name) => sums.toString('utf8').split(/\r?\n/).map(line => line.trim().split(/\s+\*?/))
  .find(([, file]) => file === name)?.[0]?.toLowerCase();

// The previous runtime is kept as node.old until the next start, when it's no longer running.
if (runtimeDir) {
  const old = join(runtimeDir, `${basename(process.execPath)}.old`);
  if (existsSync(old)) rm(old, { force: true }).catch(() => {});
}

// Downloads the release's Node.js for this computer, checks it runs and reports the right
// version, then swaps it in. The running copy is renamed (Windows allows that) and the new one
// starts after the restart.
async function installRuntime(asset, sums, wanted) {
  const zip = await github(asset.browser_download_url, 160 * 1024 * 1024);
  const expected = checksumFor(sums, asset.name);
  if (!expected || createHash('sha256').update(zip).digest('hex') !== expected) throw fail('the download didn’t match its checksum');
  const exe = basename(process.execPath);
  const entries = new Map([...readZip(zip, 256 * 1024 * 1024)].map(([name, data]) => [name.replace(/^.*?runtime\//, ''), data]));
  const binary = entries.get(exe);
  if (!binary) throw fail('the download has no Node.js for this computer');
  const current = join(runtimeDir, exe), fresh = `${current}.new`, old = `${current}.old`;
  await rm(fresh, { force: true });
  await writeFile(fresh, binary, { mode: 0o755 });
  await chmod(fresh, 0o755);
  try {
    const { stdout } = await promisify(execFile)(fresh, ['--version'], { timeout: 60000, windowsHide: true });
    if (stdout.trim() !== `v${wanted}`) throw fail(`it reported ${stdout.trim() || 'nothing'} instead of v${wanted}`);
  } catch (error) {
    await rm(fresh, { force: true }).catch(() => {});
    throw error.status ? error : fail(`it wouldn’t run on this computer (${error.code || error.message})`);
  }
  await rm(old, { force: true }).catch(() => {});
  await rename(current, old);
  try {
    await rename(fresh, current);
  } catch (error) {
    await rename(old, current).catch(() => {});
    throw error;
  }
  if (entries.has('NODE-LICENSE.txt')) await writeFile(join(runtimeDir, 'NODE-LICENSE.txt'), entries.get('NODE-LICENSE.txt')).catch(() => {});
  return wanted;
}

const sourceCheckout = () => existsSync(join(appDir, '.git'));

async function latestRelease(force) {
  if (!force && updateCache && Date.now() - updateCache.at < 6 * 60 * 60 * 1000) return updateCache.release;
  let release = null;
  try {
    release = JSON.parse((await github(`https://api.github.com/repos/${updateRepo}/releases/latest`, 1024 * 1024)).toString('utf8'));
  } catch (error) {
    if (error.githubStatus !== 404) throw error; // 404 just means nothing has been released yet
  }
  updateCache = { at: Date.now(), release };
  return release;
}

async function updateStatus(force) {
  const release = await latestRelease(force) || { tag_name: appVersion, assets: [] };
  const latest = String(release.tag_name || '').replace(/^v/i, '');
  const assets = asArray(release.assets);
  const download = platformAssets().map(name => assets.find(asset => asset.name === name)).find(Boolean) || null;
  const installable = assets.some(asset => asset.name === updateAsset) && assets.some(asset => asset.name === 'SHA256SUMS.txt');
  return {
    current: appVersion, latest, newer: newerVersion(latest, appVersion),
    notes: String(release.body || '').slice(0, 6000), url: String(release.html_url || ''), published: release.published_at || '',
    download: download ? { name: download.name, url: download.browser_download_url, size: download.size } : null,
    canInstall: installable && !sourceCheckout(),
    reason: sourceCheckout() ? 'This copy is a git checkout. Run git pull to update it.' :
      installable ? '' : 'This release can only be installed by downloading it.',
  };
}

// Reads a ZIP (stored or deflated entries) into a map of file name -> contents.
function readZip(buffer, maxSize = 16 * 1024 * 1024) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw fail('The update file isn’t a valid ZIP.', 502);
  const entries = new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let n = buffer.readUInt16LE(end + 10); n > 0; n--) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw fail('The update file is damaged.', 502);
    const method = buffer.readUInt16LE(offset + 10);
    const packed = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
    if (name.endsWith('/')) continue;
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw fail('The update file is damaged.', 502);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + packed);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: maxSize }) : null;
    if (!data || data.length !== size) throw fail('The update file uses a format this version can’t read.', 502);
    entries.set(name, data);
  }
  return entries;
}

async function installUpdate() {
  if (installing) throw fail('An update is already being installed.', 409);
  if (sourceCheckout()) throw fail('This copy is a git checkout. Run git pull to update it.', 409);
  installing = true;
  const backup = join(appDir, '.previous-version');
  const replaced = [];
  try {
    const release = await latestRelease(true) || { tag_name: appVersion, assets: [] };
    const version = String(release.tag_name || '').replace(/^v/i, '');
    if (!newerVersion(version, appVersion)) throw fail('You already have the latest version.', 409);
    const asset = name => asArray(release.assets).find(item => item.name === name);
    if (!asset(updateAsset) || !asset('SHA256SUMS.txt')) throw fail('This release can only be installed by downloading it.', 409);
    const [zip, sums] = await Promise.all([
      github(asset(updateAsset).browser_download_url, 20 * 1024 * 1024),
      github(asset('SHA256SUMS.txt').browser_download_url, 64 * 1024),
    ]);
    const expected = checksumFor(sums, updateAsset);
    if (!expected || createHash('sha256').update(zip).digest('hex') !== expected) {
      throw fail('The update download didn’t match its checksum, so nothing was changed.', 502);
    }
    // Entries may sit inside one top-level folder. Anything not on the app file list is ignored.
    const incoming = new Map();
    for (const [name, data] of readZip(zip)) {
      const file = name.replace(/^[^/]+\//, '');
      if (appFiles.has(file) && (!optionalFiles.has(file) || existsSync(join(appDir, file)))) incoming.set(file, data);
    }
    if (!incoming.has('flickr-server.mjs') || !incoming.has('app.js') || !incoming.has('version.json')) {
      throw fail('The update download is missing app files, so nothing was changed.', 502);
    }
    const needs = Number(JSON.parse(incoming.get('version.json').toString('utf8')).minNode || 22);
    if (Number(process.versions.node.split('.')[0]) < needs) {
      throw fail(`Version ${version} needs Node.js ${needs} or newer. Download the full ZIP for your computer instead.`, 409);
    }
    await rm(backup, { recursive: true, force: true });
    await mkdir(backup, { recursive: true });
    for (const [file, data] of incoming) {
      const target = join(appDir, file);
      const current = existsSync(target) ? await readFile(target) : null;
      // Unchanged files (the running launcher in particular) are left alone.
      if (current && current.equals(data)) continue;
      if (current) await copyFile(target, join(backup, file));
      const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(temp, data);
      const mode = current ? (await stat(target)).mode : file.endsWith('.command') ? 0o755 : 0o644;
      await chmod(temp, mode & 0o777);
      await rename(temp, target);
      replaced.push({ file, existed: Boolean(current) });
    }
    // A newer Node.js, if the release brings one. If that fails the app update still stands.
    let runtime = '';
    const wantedNode = String(JSON.parse(incoming.get('version.json').toString('utf8')).node || '');
    const runtimeFile = asset(runtimeAsset());
    if (runtimeDir && /^\d+\.\d+\.\d+$/.test(wantedNode) && newerVersion(wantedNode, process.versions.node) && runtimeFile) {
      try {
        runtime = await installRuntime(runtimeFile, sums, wantedNode);
        log(`Installed Node.js ${runtime} (was ${process.versions.node}).`);
      } catch (error) {
        log(`Kept Node.js ${process.versions.node}: Node.js ${wantedNode} couldn’t be installed because ${error.message}.`);
      }
    }
    log(`Installed version ${version} (${replaced.length} files changed). Restarting…`);
    return { ok: true, version, changed: replaced.length, ...(runtime ? { runtime } : {}) };
  } catch (error) {
    for (const { file, existed } of replaced.reverse()) {
      try {
        if (existed) await copyFile(join(backup, file), join(appDir, file));
        else await rm(join(appDir, file), { force: true });
      } catch {}
    }
    if (replaced.length) log('The update failed part way, so the previous files were put back.');
    throw error;
  } finally {
    installing = false;
  }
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
  '/montserrat.woff2': ['montserrat.woff2', 'font/woff2'],
  '/montserrat-ext.woff2': ['montserrat-ext.woff2', 'font/woff2'],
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
    res.writeHead(200, { 'Content-Type': contentType, ...(name.endsWith('.woff2') ? { 'Cache-Control': 'max-age=31536000' } : {}) });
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
      app: 'flickr-manager',
      launcher,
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
      dateEdit: true,
      photoTools: true,
      stats: true,
      version: appVersion,
      node: process.versions.node,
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
  if (method === 'GET' && path === '/api/usage') {
    const need = Math.max(1, Math.min(hourlyLimit, Math.floor(Number(url.searchParams.get('need'))) || 1));
    const counted = credentials ? usageFor(credentials) : { used: 0, remaining: hourlyLimit };
    return reply(res, 200, { used: counted.used, remaining: counted.remaining, limit: hourlyLimit, resumeIn: credentials ? usageWait(credentials, need) : 0 });
  }
  if (method === 'GET' && path === '/api/startup') return reply(res, 200, { supported: startupSupported(), enabled: await startupEnabled() });
  if (method === 'POST' && path === '/api/startup') {
    const body = await json(req);
    if (typeof body.enabled !== 'boolean') throw fail('Choose whether to start at sign-in.');
    try { await setStartup(body.enabled); }
    catch (error) { throw error.status ? error : fail(`Couldn’t change the sign-in setting: ${error.message}`, 500); }
    const enabled = await startupEnabled();
    log(enabled ? 'Flickr Manager will start when you sign in.' : 'Flickr Manager won’t start when you sign in.');
    return reply(res, 200, { supported: true, enabled });
  }
  if (method === 'POST' && path === '/api/quit') {
    await json(req);
    log('Flickr Manager stopped from the app.');
    reply(res, 200, { ok: true });
    stopServer(0, 200);
    return;
  }
  if (method === 'GET' && path === '/api/update') return reply(res, 200, await updateStatus(url.searchParams.get('force') === '1'));
  if (method === 'POST' && path === '/api/update') {
    await json(req);
    const result = await installUpdate();
    reply(res, 200, { ...result, restarting: true });
    stopServer(restartCode, 300);
    return;
  }
  if (path.startsWith('/api/') && !session) throw fail('Log in to Flickr first.', 401);
  if (method === 'POST' && path === '/api/disconnect') {
    for (const [id, item] of sessions) if (item.token === session.token) sessions.delete(id);
    await forgetSession();
    log(`Logged out ${session.name}.`);
    return reply(res, 200, { ok: true }, { 'Set-Cookie': [cookie('flickr_session', '', 0), clearDevice()] });
  }
  if (method === 'GET' && path === '/api/library') {
    const [sets, unfiled, photos, licenses] = await Promise.all([
      pages('flickr.photosets.getList', { user_id: session.userId }, session, 'photosets', 'photoset'),
      pages('flickr.photos.getNotInSet', { extras }, session, 'photos', 'photo'),
      pages('flickr.people.getPhotos', { user_id: session.userId, extras }, session, 'photos', 'photo'),
      licenceNames(session),
    ]);
    const albums = sets.map(album => ({
      ...album,
      title: plain(album.title),
      description: plain(album.description),
      url: `https://www.flickr.com/photos/${encode(session.userId)}/albums/${encode(album.id)}/`,
    }));
    return reply(res, 200, { albums, unfiled, photos, licenses });
  }
  if (method === 'GET' && path === '/api/album') {
    const photoset_id = requireId(url.searchParams.get('id'));
    const photo = await albumPhotos(photoset_id, session, { extras });
    return reply(res, 200, { photo });
  }
  if (method === 'GET' && path === '/api/photo') return reply(res, 200, photoDetails(await ownPhoto(url.searchParams.get('id'), session)));
  if (method === 'GET' && path === '/api/photo-more') return reply(res, 200, await photoMore(url.searchParams.get('id'), url.searchParams.get('part'), session));
  if (method === 'POST' && path === '/api/comments') return reply(res, 200, await commentAction(await json(req), session));
  if (method === 'GET' && path === '/api/feed') return reply(res, 200, await activityFeed(session));
  if (method === 'GET' && path === '/api/groups') return reply(res, 200, { groups: await myGroups(session, url.searchParams.get('force') === '1') });
  if (method === 'GET' && path === '/api/account') return reply(res, 200, await accountInfo(session));
  if (method === 'POST' && path === '/api/photo') return reply(res, 200, await editPhoto(await json(req), session));
  if (method === 'POST' && path === '/api/albums') return reply(res, 200, await albumAction(await json(req, 768 * 1024), session));
  if (method === 'POST' && path === '/api/organize') return reply(res, 200, await organize(await json(req), session));
  if (method === 'GET' && path === '/api/stats') return reply(res, 200, await viewStats(session, url.searchParams.get('force') === '1'));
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
  if (method === 'GET' && path === '/api/backups') return reply(res, 200, { backups: await listBackups(session) });
  if (method === 'POST' && path === '/api/backups') return reply(res, 200, await saveBackup(await json(req, 64 * 1024 * 1024), session));
  if (method === 'GET' && path.startsWith('/api/backups/')) {
    const backup = await readBackup(decodeURIComponent(path.slice('/api/backups/'.length)), session);
    if (url.searchParams.get('download') !== '1') return reply(res, 200, backup);
    const name = `Flickr Manager backup ${backup.id.slice(0, 8)} ${backup.label}`.replace(/[^\w .-]+/g, '').slice(0, 120).trim();
    return reply(res, 200, backup, { 'Content-Disposition': `attachment; filename="${name}.json"` });
  }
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

// Start when I sign in: the Windows app adds itself to the current user's Run key, and the Mac app
// adds a LaunchAgent. Both start it with --background, so it doesn't open the browser at sign-in.
const appExe = process.env.FLICKR_MANAGER_EXE || '';
const appBundle = process.env.FLICKR_MANAGER_APP || '';
const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const agentLabel = 'io.github.zzm6899.flickr-manager';
const agentFile = () => join(homedir(), 'Library', 'LaunchAgents', `${agentLabel}.plist`);
const startupSupported = () => (isWindows && launcher === 'windows-app' && /\.exe$/i.test(appExe)) ||
  (isMac && launcher === 'mac-app' && /\.app$/.test(appBundle));
const reg = args => promisify(execFile)(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), args, { timeout: 10000, windowsHide: true });
const xml = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

async function startupEnabled() {
  if (!startupSupported()) return false;
  if (isWindows) {
    try {
      const { stdout } = await reg(['query', runKey, '/v', 'Flickr Manager']);
      return stdout.toLowerCase().includes(appExe.toLowerCase());
    } catch { return false; }
  }
  try { return readFileSync(agentFile(), 'utf8').includes(xml(appBundle)); } catch { return false; }
}

async function setStartup(enabled) {
  if (!startupSupported()) throw fail('Starting at sign-in works in the installed Windows app and the Mac app.', 409);
  if (isWindows) {
    if (enabled) await reg(['add', runKey, '/v', 'Flickr Manager', '/t', 'REG_SZ', '/d', `"${appExe}" --background`, '/f']);
    else await reg(['delete', runKey, '/v', 'Flickr Manager', '/f']).catch(() => {});
    return;
  }
  if (!enabled) return rm(agentFile(), { force: true });
  await mkdir(dirname(agentFile()), { recursive: true });
  await writeFile(agentFile(), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${agentLabel}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string>
    <string>-g</string>
    <string>-j</string>
    <string>-a</string>
    <string>${xml(appBundle)}</string>
    <string>--args</string>
    <string>--background</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`);
}

// Stops once the reply has gone out. The browser's open connections are closed rather than
// waited for, so Quit and update restarts are immediate.
function stopServer(code, delay) {
  setTimeout(() => {
    server.close(() => process.exit(code));
    server.closeAllConnections?.();
  }, delay).unref?.();
  setTimeout(() => process.exit(code), 3000);
}

function openBrowser(url) {
  if (process.env.FLICKR_MANAGER_NO_OPEN === '1') return;
  const env = { ...process.env };
  delete env.FLICKR_KEY;
  delete env.FLICKR_SECRET;
  const [command, args] = isWindows ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] :
    isMac ? ['/usr/bin/open', [url]] : ['xdg-open', [url]];
  const browser = spawn(command, args, { env, stdio: 'ignore', detached: true, windowsHide: true });
  browser.on('error', () => console.log(`Open ${url} in your browser.`));
  browser.unref();
}

// True when the port already has Flickr Manager on it (any version), rather than some other program.
async function runningHere(port) {
  try {
    const response = await fetch(`http://${address}:${port}/api/status`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
    const body = await response.json();
    return body?.app === 'flickr-manager' || (typeof body?.version === 'string' && 'bulkEdit' in body);
  } catch {
    return false;
  }
}

// The address in use is written down, so a second start (and the Mac app) can find it even on a
// port picked at random because 8765 and 8766 were taken.
const runningFile = join(dataDir, 'running.json');
function recordRunning() {
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(runningFile, JSON.stringify({ url: `${origin}/`, pid: process.pid }));
    process.on('exit', () => {
      try { if (JSON.parse(readFileSync(runningFile, 'utf8')).pid === process.pid) rmSync(runningFile); } catch {}
    });
  } catch {}
}

async function recordedInstance() {
  try {
    const { url } = JSON.parse(readFileSync(runningFile, 'utf8'));
    const port = Number(new URL(url).port);
    return /^http:\/\/127\.0\.0\.1:\d+\/$/.test(url) && await runningHere(port) ? url : '';
  } catch {
    return '';
  }
}

function handOver(url) {
  console.log(`Flickr Manager is already running at ${url}`);
  if (process.argv.includes('--open')) openBrowser(url);
}

server.on('error', async error => {
  const port = ports[attempt];
  // Starting it a second time just brings up the copy that's already running.
  if (error.code === 'EADDRINUSE' && port && await runningHere(port)) return handOver(`http://${address}:${port}/`);
  if (error.code === 'EADDRINUSE' && ports[attempt + 1] === 0) {
    const recorded = await recordedInstance();
    if (recorded) return handOver(recorded);
  }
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
  console.log(`Flickr Manager ${appVersion}: ${origin}/`);
  recordRunning();
  if (process.argv.includes('--open')) openBrowser(`${origin}/`);
  if (launcher === 'script') console.log('Keep this window open while you use Flickr Manager. Close it or press Ctrl+C to stop.');
});
server.listen(ports[attempt], address);
