// A deterministic stand-in for `claude -p`, used by test/goal-mode.js.
//
// Reads the composer prompt on stdin exactly like the real one-shot agents do,
// and echoes back the few facts the test wants to assert travelled through:
// the goal, whether the repository is dirty, how many instructions had already
// been given, and what the agent itself said as it finished.
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const goal = (/^GOAL \(set by the user\): (.*)$/m.exec(input) || [, '?'])[1];
  const dirty = /^uncommitted files: ([1-9]\d*)$/m.test(input) ? 'dirty' : 'clean';
  const listed = input.match(/^\d+\. /gm) || [];
  const said = (/<<<AGENT\n([\s\S]*?)\nAGENT>>>/.exec(input) || [, ''])[1]
    .replace(/\s+/g, ' ').trim();
  process.stdout.write(`STUB: goal=${goal} repo=${dirty} hist=${listed.length} said=${said || 'none'}\n`);
});
