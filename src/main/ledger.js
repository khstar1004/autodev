'use strict';

const fs = require('fs');
const path = require('path');
const { fingerprint, LEDGER_DIR } = require('./signals');

/**
 * The run's memory, kept on disk inside the repository.
 *
 * Long-horizon agent work fails in three documented ways: the agent stops
 * early, it loses coherence once the task outgrows a context window, and
 * compaction quietly drops the constraints it was given at the start
 * ("governance decay"). None of those are fixable from inside a single
 * conversation.
 *
 * So the durable state lives in files instead:
 *
 *   .autodev/GOAL.md     the objective and its constraints, re-stated to the
 *                        agent every cycle so compaction cannot erase them
 *   .autodev/JOURNAL.md  an append-only record of what was asked, what the
 *                        repository did about it, and how that turned out
 *
 * Both are plain markdown: the agent can read them with its own tools, and a
 * human can read them in a diff.
 */

const DIR = LEDGER_DIR;

/**
 * A stable folder name for a session, so two runs in the same repository keep
 * separate books.
 *
 * Without this, a second goal-mode session in the same folder overwrites the
 * first one's GOAL.md and appends to its journal — and the re-entry note after
 * a context reset points both agents at the same, now-nonsense, history.
 */
function slug(name) {
  const out = String(name || '')
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    // Leading dots go too: a session literally named ".." would otherwise
    // slug to ".." and `path.join` would walk out of `.autodev` entirely.
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .slice(0, 40);
  return out || 'session';
}

/**
 * `sub` is the per-session folder. Passing nothing keeps the flat layout, which
 * is what a single session and every existing run already use.
 */
function paths(cwd, sub) {
  const dir = sub ? path.join(cwd, DIR, slug(sub)) : path.join(cwd, DIR);
  return { dir, goal: path.join(dir, 'GOAL.md'), journal: path.join(dir, 'JOURNAL.md') };
}

function ensureDir(cwd, sub) {
  const { dir } = paths(cwd, sub);
  fs.mkdirSync(dir, { recursive: true });
  // A self-ignoring folder: the run's bookkeeping is for the run, and it has
  // no business turning up in the user's `git status` or getting committed by
  // an agent that was told to tidy the tree.
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n', 'utf8');
  return dir;
}

function writeGoal(cwd, { goal, verifyCommand, constraints = [], sub } = {}) {
  ensureDir(cwd, sub);
  const body = [
    '# 목표',
    '',
    goal.trim(),
    '',
    '## 검증',
    '',
    verifyCommand
      ? `이 명령이 통과해야 완료로 본다.\n\n\`\`\`\n${verifyCommand}\n\`\`\``
      : '자동 검증 명령이 설정되어 있지 않다.',
    '',
    '## 제약',
    '',
    ...(constraints.length ? constraints : [
      '테스트를 약화시켜서 통과시키지 않는다 (단언 삭제, skip 추가, 기대값 맞추기 금지).',
      '이미 통과하던 검증을 깨뜨리지 않는다.',
      '한 번에 하나씩, 검증 가능한 단위로 바꾼다.',
    ]).map((c) => `- ${c}`),
    '',
    '---',
    '_AutoDev가 관리한다. 이 파일은 매 사이클마다 에이전트에게 다시 전달된다._',
    '',
  ].join('\n');
  fs.writeFileSync(paths(cwd, sub).goal, body, 'utf8');
  return body;
}

function readGoal(cwd, sub) {
  try {
    return fs.readFileSync(paths(cwd, sub).goal, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Classify what one cycle actually achieved.
 *
 * Deterministic and derived from the repository, not from what the agent says
 * about itself — an agent that reports success while the tests go red is the
 * failure this is here to catch.
 */
function classifyOutcome(prev, next) {
  if (!prev) return 'first';

  const pv = prev.verify && prev.verify.ran ? prev.verify.ok : null;
  const nv = next.verify && next.verify.ran ? next.verify.ok : null;

  if (pv === true && nv === false) return 'regressed';
  if (pv === false && nv === true) return 'fixed';

  // No fingerprint means the tree could not be read — a folder that is not a
  // repository, or a git call that failed. Two blanks are not evidence that
  // nothing happened, and calling them `stalled` is how a run in a non-git
  // folder came to report `변화 없음` on every cycle it ever ran and sit
  // permanently inside the composer's change-tactic warning.
  const a = fingerprint(prev);
  const b = fingerprint(next);
  if (!a || !b) return 'unknown';

  return a === b ? 'stalled' : 'progressed';
}

const OUTCOME_LABEL = {
  first: '시작',
  progressed: '변경됨',
  stalled: '변화 없음',
  regressed: '검증이 깨짐',
  fixed: '검증 복구',
  unknown: '측정 불가',
};

/** One journal entry, as markdown. */
function formatEntry({ n, at, instruction, outcome, signals }) {
  const changed = (signals && signals.changed) || [];
  const commits = (signals && signals.commits) || [];
  const v = signals && signals.verify;

  const lines = [
    `## ${n}. ${OUTCOME_LABEL[outcome] || outcome} — ${at}`,
    '',
    `**지시**: ${instruction}`,
  ];
  if (v && v.ran) lines.push(`**검증**: ${v.ok ? '통과' : `실패 (exit ${v.code})`}`);
  if (commits.length) lines.push(`**커밋**: ${commits.map((c) => c.subject).join(' / ')}`);
  if (changed.length) {
    lines.push(`**변경**: ${changed.slice(0, 8).map((c) => `${c.path} (+${c.adds}/-${c.dels})`).join(', ')}`
      + (changed.length > 8 ? ` 외 ${changed.length - 8}개` : ''));
  }
  lines.push('');
  return lines.join('\n');
}

function appendCycle(cwd, entry, sub) {
  ensureDir(cwd, sub);
  const { journal } = paths(cwd, sub);
  if (!fs.existsSync(journal)) {
    fs.writeFileSync(journal, '# 진행 기록\n\n_최신이 아래._\n\n', 'utf8');
  }
  fs.appendFileSync(journal, formatEntry(entry), 'utf8');
}

/** The last `count` entries, for handing back to the agent or the composer. */
function readJournalTail(cwd, count = 6, sub) {
  let text;
  try {
    text = fs.readFileSync(paths(cwd, sub).journal, 'utf8');
  } catch {
    return '';
  }
  const parts = text.split(/^## /m).slice(1);
  return parts.slice(-count).map((p) => `## ${p}`).join('').trim();
}

/**
 * The instruction that starts a fresh context window.
 *
 * The continuation pattern: rather than letting one conversation grow until it
 * degrades, the agent is restarted clean and told where its own state lives.
 * Everything it needs is on disk, so nothing depends on what survived
 * compaction.
 */
function reentryInstruction(cwd, { cycle, sub }) {
  const rel = sub ? `${DIR}/${slug(sub)}/` : `${DIR}/`;
  return [
    `${rel}GOAL.md 와 ${rel}JOURNAL.md 를 먼저 읽어라.`,
    `이전 컨텍스트는 남아 있지 않다 (${cycle}번째 사이클, 새로 시작한 세션이다).`,
    'GOAL.md의 목표와 제약을 그대로 따르고, JOURNAL.md의 마지막 항목에서 이어서 진행해라.',
    '이미 한 일을 반복하지 말고, 다음 한 단계만 수행해라.',
  ].join(' ');
}

module.exports = {
  DIR, slug, paths, writeGoal, readGoal, appendCycle, readJournalTail,
  classifyOutcome, formatEntry, reentryInstruction, OUTCOME_LABEL,
};
