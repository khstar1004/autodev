'use strict';

const fs = require('fs');
const path = require('path');

/**
 * `.autodev/PLAN.md` — the goal broken into checkable steps.
 *
 * A single sentence like "make this production ready" gives the loop nothing
 * to aim at and no way to know how far along it is. Long-horizon harnesses
 * keep a plan document instead: written once, ticked off as work lands, and
 * re-read at the start of every context.
 *
 * The agent maintains it with its own file tools — that is the point. Progress
 * is then something read off the repository rather than inferred from what the
 * agent says about itself, and it survives a context reset because it is on
 * disk.
 */

const CHECKBOX = /^\s*[-*]\s*\[( |x|X)\]\s+(.*\S)\s*$/;

function planPath(cwd, dir) {
  return path.join(cwd, dir, 'PLAN.md');
}

/** Parse a markdown checklist into steps. Anything else in the file is kept. */
function parsePlan(text) {
  const steps = [];
  for (const line of String(text || '').split('\n')) {
    const m = CHECKBOX.exec(line);
    if (m) steps.push({ done: m[1].toLowerCase() === 'x', text: m[2] });
  }
  return {
    steps,
    total: steps.length,
    done: steps.filter((s) => s.done).length,
    current: steps.find((s) => !s.done) || null,
  };
}

function readPlan(cwd, dir) {
  try {
    return parsePlan(fs.readFileSync(planPath(cwd, dir), 'utf8'));
  } catch {
    return { steps: [], total: 0, done: 0, current: null };
  }
}

function hasPlan(cwd, dir) {
  return fs.existsSync(planPath(cwd, dir));
}

/** Render steps as the checklist the agent will edit. */
function formatPlan(goal, steps) {
  return [
    '# 계획',
    '',
    `> 목표: ${goal.trim()}`,
    '',
    '한 단계를 끝낼 때마다 `[ ]`를 `[x]`로 바꾼다. 필요하면 단계를 추가하거나 쪼갠다.',
    '',
    ...steps.map((s) => `- [ ] ${s}`),
    '',
    '---',
    '_AutoDev가 이 파일의 체크 상태로 진행률을 읽는다._',
    '',
  ].join('\n');
}

function writePlan(cwd, dir, goal, steps) {
  fs.mkdirSync(path.join(cwd, dir), { recursive: true });
  fs.writeFileSync(planPath(cwd, dir), formatPlan(goal, steps), 'utf8');
}

/** The prompt that turns one goal sentence into a short checklist. */
function decomposePrompt(goal, language, repoSummary) {
  return [
    'Break the following goal into the smallest number of steps that can each be checked off.',
    '',
    `GOAL: ${goal}`,
    '',
    repoSummary ? `REPOSITORY:\n${repoSummary}\n` : '',
    'RULES:',
    `- Write the steps in ${language}.`,
    '- Between 3 and 7 steps. Fewer is better.',
    '- Each step must be independently verifiable — something you could confirm by',
    '  running a command or reading a file, not "improve the code".',
    '- Order them so each one is possible once the ones above it are done.',
    '- Output ONLY the steps, one per line, no numbering, no bullets, no preamble.',
  ].filter(Boolean).join('\n');
}

/** Turn the model's reply into a clean step list. */
function parseSteps(raw) {
  return String(raw || '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((l) => l && l.length <= 200 && !/^```/.test(l))
    .slice(0, 8);
}

/** One line for a prompt or the window: "3/7 — 다음: …". */
function describePlan(plan) {
  if (!plan || !plan.total) return null;
  const head = `${plan.done}/${plan.total}`;
  return plan.current ? `${head} — 다음: ${plan.current.text}` : `${head} — 모든 단계 완료`;
}

module.exports = {
  planPath, parsePlan, readPlan, hasPlan, writePlan, formatPlan,
  decomposePrompt, parseSteps, describePlan,
};
