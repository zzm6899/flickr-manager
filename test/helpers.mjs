import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
export async function startServer({ dir = tempDir(), platform = '', env = {}, port } = {}) {
  port ??= await freePort();
  const imports = platform ? ['--import', `./test/fake-${platform}.mjs`] : [];
  const child = spawn(process.execPath, [...imports, '--import', './test/mock-flickr.mjs', 'flickr-server.mjs'], {
    cwd: root,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port),
      MOCK_STATE_FILE: join(dir, 'flickr.json'),
      FAKE_WINDOWS_ROOT: join(dir, 'windows'), FAKE_STORE_FILE: join(dir, 'credentials.dat'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Server did not start.\n' + output)), 10000);
    const read = chunk => {
      output += chunk;
      const match = output.match(/Flickr Manager: (http:\/\/127\.0\.0\.1:\d+)\//);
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
    origin, port, dir, jar, request,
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
