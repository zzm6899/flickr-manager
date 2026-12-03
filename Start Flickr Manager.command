#!/bin/sh
# Double-click to start Flickr Manager on macOS. Keep this Terminal window open while you work.
cd "$(dirname "$0")" || exit 1
printf '\033]0;Flickr Manager\007'

node=""
for candidate in ./runtime/node "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then node="$candidate"; break; fi
done

pause() { printf '\nPress Return to close this window.'; read -r _; }

if [ -z "$node" ]; then
  echo "Flickr Manager needs Node.js 22 or newer."
  echo "Download the macOS installer from https://nodejs.org/en/download, then open this file again."
  pause
  exit 1
fi

major=$("$node" -p 'process.versions.node.split(".")[0]' 2>/dev/null)
if [ -z "$major" ] || [ "$major" -lt 22 ]; then
  echo "Flickr Manager requires Node.js 22 or newer. Found: $("$node" --version 2>/dev/null)"
  pause
  exit 1
fi

# Exit code 75 means an update was installed: start the new version without opening another tab.
open="--open"
while :; do
  "$node" flickr-server.mjs $open
  status=$?
  open=""
  [ "$status" -eq 75 ] || break
  echo "Restarting Flickr Manager after the update..."
done
[ "$status" -ne 0 ] && pause
exit $status
