// Test-only: makes the server believe it runs on Windows and points it at a stand-in for
// flickr-credentials.ps1 that keeps the "encrypted" store in FAKE_STORE_FILE.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.FAKE_WINDOWS_ROOT;
const store = process.env.FAKE_STORE_FILE;
if (!root || !store) throw Error('Set FAKE_WINDOWS_ROOT and FAKE_STORE_FILE.');

const folder = join(root, 'System32', 'WindowsPowerShell', 'v1.0');
mkdirSync(folder, { recursive: true });
const shell = join(folder, 'powershell.exe');
writeFileSync(shell, `#!/bin/sh
action=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-Action" ]; then action="$2"; fi
  shift
done
case "$action" in
  Load) [ -f "${store}" ] && cat "${store}" ;;
  Save) cat > "${store}.tmp" && mv "${store}.tmp" "${store}" ;;
  Forget) rm -f "${store}" ;;
esac
`);
chmodSync(shell, 0o755);

Object.defineProperty(process, 'platform', { value: 'win32' });
process.env.SystemRoot = root;
process.env.LOCALAPPDATA = root;
