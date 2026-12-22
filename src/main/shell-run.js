'use strict';

/**
 * Run a shell command line the way `cmd.exe` actually wants it.
 *
 * Two traps meet here on Windows:
 *
 *  1. `cmd /s /c` strips the first and last quote of its argument. A command
 *     line that merely *contains* quotes — `node "C:\a b\x.js"` — loses the
 *     wrong ones and the path breaks. Wrapping the whole line in one more pair
 *     gives `/s` something correct to strip.
 *  2. Node re-quotes an args array using MSVCRT rules, escaping inner quotes
 *     as `\"`, which cmd does not understand. `windowsVerbatimArguments` turns
 *     that off so the line we built survives intact.
 *
 * The command line is always a constant or user-configured string; nothing
 * model-generated is ever interpolated into it.
 */
function shellInvocation(line) {
  if (process.platform === 'win32') {
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      options: { windowsVerbatimArguments: true, windowsHide: true },
    };
  }
  return { file: '/bin/sh', args: ['-lc', line], options: {} };
}

module.exports = { shellInvocation };
