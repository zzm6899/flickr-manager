// Flickr Manager.app/Contents/MacOS/Flickr Manager
// Runs the Node.js inside the app with Contents/Resources/launcher.mjs, which starts Flickr Manager
// in the background (or opens the browser if it's already running) and then exits.
// Built as a universal binary by the Release workflow:
//   clang -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 -o "Flickr Manager" launcher.c
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int fail(const char *message) {
  char script[1024];
  snprintf(script, sizeof script,
           "display alert \"Flickr Manager couldn’t start\" message \"%s\" as critical", message);
  execl("/usr/bin/osascript", "osascript", "-e", script, (char *)NULL);
  return 1;
}

int main(void) {
  char exe[PATH_MAX], contents[PATH_MAX], node[PATH_MAX], script[PATH_MAX];
  uint32_t size = sizeof exe;
  if (_NSGetExecutablePath(exe, &size) != 0 || !realpath(exe, contents)) {
    return fail("The app couldn’t find its own folder. Move Flickr Manager to Applications and try again.");
  }
  // contents is .../Flickr Manager.app/Contents/MacOS/Flickr Manager: go up two levels.
  for (int level = 0; level < 2; level++) {
    char *slash = strrchr(contents, '/');
    if (!slash) return fail("The app’s files are not where they should be. Download Flickr Manager again.");
    *slash = '\0';
  }
  snprintf(node, sizeof node, "%s/Resources/runtime/node", contents);
  snprintf(script, sizeof script, "%s/Resources/launcher.mjs", contents);
  if (access(node, X_OK) != 0 || access(script, R_OK) != 0) {
    return fail("Part of the app is missing. Download Flickr Manager again.");
  }
  execl(node, node, script, (char *)NULL);
  return fail("The Node.js runtime inside the app couldn’t be started. Download Flickr Manager again.");
}
