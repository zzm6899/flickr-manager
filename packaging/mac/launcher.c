// Flickr Manager.app/Contents/MacOS/Flickr Manager
// Runs the Node.js inside the app with Contents/Resources/launcher.mjs, which starts Flickr Manager
// in the background (or opens the browser if it's already running) and then exits.
// The app carries Node.js for both kinds of Mac (runtime/arm64 and runtime/x64). This launcher is a
// universal binary, so the half that runs picks the matching Node.js: Apple Silicon gets arm64, an
// Intel Mac (or Rosetta) gets x64.
// Built as a universal binary by the Release workflow:
//   clang -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 -o "Flickr Manager" launcher.c
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#if defined(__arm64__) || defined(__aarch64__)
#define NODE_ARCH "arm64"
#else
#define NODE_ARCH "x64"
#endif

static int fail(const char *message) {
  char script[1024];
  snprintf(script, sizeof script,
           "display alert \"Flickr Manager couldn’t start\" message \"%s\" as critical", message);
  execl("/usr/bin/osascript", "osascript", "-e", script, (char *)NULL);
  return 1;
}

int main(int argc, char **argv) {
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
  snprintf(node, sizeof node, "%s/Resources/runtime/" NODE_ARCH "/node", contents);
  // Older apps had one Node.js straight in runtime/.
  if (access(node, X_OK) != 0) snprintf(node, sizeof node, "%s/Resources/runtime/node", contents);
  snprintf(script, sizeof script, "%s/Resources/launcher.mjs", contents);
  if (access(node, X_OK) != 0 || access(script, R_OK) != 0) {
    return fail("Part of the app is missing. Download Flickr Manager again.");
  }
  // Pass on any arguments, such as --background when it starts at sign-in.
  char *args[argc + 2];
  args[0] = node;
  args[1] = script;
  for (int i = 1; i < argc; i++) args[i + 1] = argv[i];
  args[argc + 1] = NULL;
  execv(node, args);
  return fail("The Node.js runtime inside the app couldn’t be started. Download Flickr Manager again.");
}
