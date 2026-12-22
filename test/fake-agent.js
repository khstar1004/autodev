// A stand-in for a TUI coding agent: paints a composer, "works" for a while
// when it receives a line, then paints the composer again.
process.stdout.write('\x1b[2J\x1b[H fake-agent ready\r\n');

function composer() {
  process.stdout.write('\r\n╭' + '─'.repeat(40) + '╮\r\n');
  process.stdout.write('│ > ' + ' '.repeat(36) + '│\r\n');
  process.stdout.write('╰' + '─'.repeat(40) + '╯\r\n');
  process.stdout.write('  ? for shortcuts\r\n');
}

// How many turns before the fake agent exits; tests that need a long-running
// session pass a bigger number.
const TURNS = Number(process.argv[2] || 3);

let n = 0;
let buf = '';
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  for (const ch of s) {
    if (ch === '\r' || ch === '\n') {
      const line = buf.replace(/\x1b\[20[01]~/g, '').trim();
      buf = '';
      if (!line) continue;
      n += 1;
      process.stdout.write(`\x1b[2J\x1b[H⏺ received #${n}: ${line}\r\n`);
      // Simulate a response: busy marker on screen, then back to composer.
      let ticks = 0;
      const iv = setInterval(() => {
        ticks += 1;
        process.stdout.write(`✻ Working... (${ticks}s · esc to interrupt)\r\n`);
        if (ticks >= 2) {
          clearInterval(iv);
          process.stdout.write(`\x1b[2J\x1b[H⏺ done #${n}\r\n`);
          if (n >= TURNS) process.exit(0);
          composer();
        }
      }, 500);
    } else if (ch === '\x03') {
      process.exit(0);
    } else {
      buf += ch;
    }
  }
});

setTimeout(composer, 200);
