import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));

export const tempDir = () => mkdtempSync(join(tmpdir(), 'flickr-manager-test-'));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    }).on('error', reject);
  });
}

// Starts flickr-server.mjs with the mock Flickr API (and optionally the fake Windows store).
const testModule = name => pathToFileURL(join(root, 'test', name)).href;

// appDir runs a copy of the app from another folder (the updater test rewrites its files).
export async function startServer({ dir = tempDir(), platform = '', env = {}, port, appDir = root, node = process.execPath } = {}) {
  port ??= await freePort();
  const imports = platform ? ['--import', testModule(`fake-${platform}.mjs`)] : [];
  const child = spawn(node, [...imports, '--import', testModule('mock-flickr.mjs'), join(appDir, 'flickr-server.mjs')], {
    cwd: appDir,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port),
      MOCK_STATE_FILE: join(dir, 'flickr.json'), FLICKR_MANAGER_DATA: join(dir, 'data'),
      FLICKR_RETRY_DELAYS: '50,100,150',
      FAKE_WINDOWS_ROOT: join(dir, 'windows'), FAKE_STORE_FILE: join(dir, 'credentials.dat'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Server did not start.\n' + output)), 10000);
    const read = chunk => {
      output += chunk;
      const match = output.match(/Flickr Manager[^:\n]*: (http:\/\/127\.0\.0\.1:\d+)\//);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', code => { clearTimeout(timer); reject(Error(`Server exited with ${code}.\n${output}`)); });
  });
  const jar = new Map();
  const remember = response => {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split('; ');
      const [name, value] = pair.split('=');
      if (attributes.includes('Max-Age=0')) jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  };
  const request = async (path, { body, method, headers = {}, cookies = true } = {}) => {
    const options = { method: method || (body ? 'POST' : 'GET'), redirect: 'manual', headers: { ...headers } };
    if (cookies && jar.size) options.headers.Cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.headers.Origin = origin;
      options.body = JSON.stringify(body);
    }
    return remember(await fetch(origin + path, options));
  };
  return {
    origin, port, dir, jar, request, exited,
    get output() { return output; },
    flickr: () => JSON.parse(readFileSync(join(dir, 'flickr.json'), 'utf8')),
    stop: () => new Promise(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill();
    }),
  };
}

// Runs the full sign-in: save credentials, start OAuth, then return from Flickr.
export async function signIn(server, { key, secret, remember = false } = {}) {
  const saved = await server.request('/api/credentials', { body: { key, secret, remember } });
  if (!saved.ok) throw Error('Saving credentials failed: ' + await saved.text());
  const start = await server.request('/api/connect');
  const location = start.headers.get('location') || '';
  if (!location.startsWith('https://www.flickr.com/services/oauth/authorize')) return { start, location };
  const token = new URL(location).searchParams.get('oauth_token');
  const back = await server.request(`/api/callback?oauth_token=${token}&oauth_verifier=verified`);
  return { start, back, location: back.headers.get('location') };
}

// Builds a ZIP with deflated entries, like the release workflow's zip -r.
export function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const fileName = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(packed.length, 18); header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(fileName.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(fileName.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(header, fileName, packed);
    centrals.push(central, fileName);
    offset += header.length + fileName.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
