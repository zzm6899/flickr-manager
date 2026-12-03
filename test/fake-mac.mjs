// Test-only: makes the server believe it runs on macOS and answers its /usr/bin/security
// (Keychain) calls from FAKE_STORE_FILE, including the stdin-driven `security -i` save.
import childProcess from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';

const store = process.env.FAKE_STORE_FILE;
if (!store) throw Error('Set FAKE_STORE_FILE.');
const realExecFile = childProcess.execFile;

function fakeSecurity(args, input) {
  const fail = code => Object.assign(Error('security failed'), { code });
  if (args[0] === 'find-generic-password') {
    if (!existsSync(store)) throw fail(44);
    return readFileSync(store, 'utf8') + '\n';
  }
  if (args[0] === 'delete-generic-password') {
    if (!existsSync(store)) throw fail(44);
    rmSync(store);
    return '';
  }
  if (args[0] === '-i') {
    const match = /^add-generic-password -U -a flickr-manager -s flickr-manager -w ([0-9a-f]+)\n$/.exec(input);
    if (match) writeFileSync(store, match[1]);
    return '';
  }
  throw fail(1);
}

childProcess.execFile = function execFile(file, args, options, callback) {
  if (file !== '/usr/bin/security') return realExecFile.apply(this, arguments);
  const child = new EventEmitter();
  const stdin = new PassThrough();
  let input = '';
  stdin.on('data', chunk => { input += chunk; });
  stdin.on('finish', () => {
    try { callback(null, fakeSecurity(args, input), ''); }
    catch (error) { callback(error, '', ''); }
  });
  child.stdin = stdin;
  return child;
};
syncBuiltinESMExports();
Object.defineProperty(process, 'platform', { value: 'darwin' });
