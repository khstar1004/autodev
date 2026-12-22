import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

const api = window.autodev;
const view = api.view();

const STATE_LABEL = {
  booting: '시작 중',
  busy: '작업 중',
  idle: '대기 중',
  question: '확인 필요',
  limited: '한도 도달',
  shell: '에이전트 없음',
};

/**
 * The detector's reasons are internal English strings. Showing the whole
 * decision back to the user makes a mis-tuned pattern diagnosable at a glance.
 */
const REASON_LABEL = {
  'not started': '시작 전',
  'no output yet': '출력 대기',
  'still emitting output': '출력 중',
  'busy marker on screen': '작업 표시 감지',
  'modal prompt on screen': '확인창 감지',
  'usage limit on screen': '한도 메시지 감지',
  'composer visible + silent': '입력창 복귀 + 무음',
  'silent but composer not visible': '무음이지만 입력창 없음',
  'silent (no idle signature)': '무음 감지',
  'waiting out fallback window': '무음 확인 중',
  'shell prompt, agent not running': '에이전트가 종료됨',
  'just injected': '방금 주입함',
  'composing next instruction': '저장소를 보고 지시 작성 중',
};

const PRESETS = ['계속 고도화해', '테스트 통과시켜', '리팩터링 계속해', '버그 찾아서 고쳐', '문서 업데이트해'];
const REPEATS = [[null, '무한'], [10, '10회'], [30, '30회'], [50, '50회']];

/**
 * How long to wait after the agent finishes before injecting again.
 *
 * A floor, not a schedule — the loop is driven by the agent going idle, so a
 * long turn is followed by this gap rather than interrupted by it. Worth
 * raising when you want a window to read what happened, or to slow down what
 * an unattended run spends.
 */
const INTERVALS = [
  [0, '바로'], [5000, '5초'], [30000, '30초'], [120000, '2분'], [600000, '10분'],
];

/**
 * What one run may spend writing its own instructions, in dollars.
 *
 * Sized against the measured price of a composer call (~$0.09): $2 is about
 * twenty cycles, $20 is a night that got away from you.
 */
const BUDGETS = [[0, '없음'], [2, '$2'], [5, '$5'], [10, '$10'], [20, '$20']];

const state = { sessions: [], activeId: null, config: {}, profiles: [] };

/** Terminal instances live outside the render cycle so scrollback survives. */
const terms = new Map();

/**
 * One persistent host node for every xterm. Re-created on each detail render,
 * it would detach the terminals the Map still references and the pane would go
 * blank, so the same node is moved into whichever card is current.
 */
const termHost = h('div', { class: 'terms', id: 'terms', style: 'position:absolute;inset:0' });

// ------------------------------------------------------------------ helpers

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** `replaceChildren` turns a null child into the text "null"; filter first. */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}


/**
 * SF-Symbols-style glyphs, drawn here rather than imported.
 *
 * Apple licenses SF Symbols for use in Apple-platform UI only, so the real set
 * cannot ship in a Windows build. These follow the same drawing rules — one
 * 24pt optical box, rounded terminals, a stroke weight that sits with 13pt
 * text — so they read as part of the same family.
 */
const GLYPHS = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16.2 16.2 20.5 20.5',
  folder: 'M3.5 7.2a2 2 0 0 1 2-2h3.1a2 2 0 0 1 1.5.7l1 1.2h7.4a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z',
  // A toothed cog, not a circle with spokes — spokes read as a sunburst.
  gear: 'M12 15.1a3.1 3.1 0 1 0 0-6.2 3.1 3.1 0 0 0 0 6.2'
      + 'M19.3 13.4a7.5 7.5 0 0 0 0-2.8l1.8-1.4-1.8-3.1-2.1.8a7.5 7.5 0 0 0-2.4-1.4L14.4 3h-3.6l-.4 2.5a7.5 7.5 0 0 0-2.4 1.4l-2.1-.8-1.8 3.1 1.8 1.4a7.5 7.5 0 0 0 0 2.8l-1.8 1.4 1.8 3.1 2.1-.8a7.5 7.5 0 0 0 2.4 1.4l.4 2.5h3.6l.4-2.5a7.5 7.5 0 0 0 2.4-1.4l2.1.8 1.8-3.1z',
  panel: 'M4.2 5.2h15.6a1.5 1.5 0 0 1 1.5 1.5v10.6a1.5 1.5 0 0 1-1.5 1.5H4.2a1.5 1.5 0 0 1-1.5-1.5V6.7a1.5 1.5 0 0 1 1.5-1.5M14.6 5.2v13.6',
  close: 'M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6',
  expand: 'M14.4 4.6h5v5M9.6 19.4h-5v-5M19.4 4.6 13.6 10.4M4.6 19.4l5.8-5.8',
  restart: 'M20 12a8 8 0 1 1-2.6-5.9M20 4.4V10h-5.6',
  plus: 'M12 5.4v13.2M5.4 12h13.2',
  chevron: 'M9.6 5.8 15.8 12l-6.2 6.2',
  bolt: 'M13.2 3.2 5.6 13.4h5.1l-.9 7.4 7.6-10.2h-5.1z',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  stop: 'M7.6 7.6h8.8v8.8H7.6z',
};

function icon(name, size = 16) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', name === 'more' ? '2.6' : '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', GLYPHS[name] || '');
  svg.append(p);
  return svg;
}

const cmd = (msg) => api.cmd(msg);
const byId = (id) => state.sessions.find((s) => s.id === id) || null;

function toggleEl(checked, onChange, small) {
  return h('button', {
    class: `switch${small ? ' sm' : ''}`,
    role: 'switch',
    'aria-checked': String(!!checked),
    onclick: () => onChange(!checked),
  });
}

/**
 * macOS-style segmented control.
 * `options` is [value, label, disabled?] so a choice an agent cannot support
 * is visibly present but unselectable, rather than silently missing.
 */
function segEl(options, value, onPick) {
  return h('div', { class: 'seg' }, options.map(([v, label, disabled]) =>
    h('button', {
      'aria-pressed': String(v === value),
      disabled: !!disabled,
      title: disabled ? '이 에이전트는 지원하지 않음' : '',
      onclick: () => onPick(v),
    }, label)));
}

function reasonText(reason) {
  const exited = /^agent exited \((-?\d+)\)$/.exec(reason || '');
  if (exited) return `종료 코드 ${exited[1]}`;
  return REASON_LABEL[reason] || reason;
}

function statusText(s) {
  if (s.exited) return '종료됨';
  if (s.paused) return s.pausedReason;
  // A stopped run sits at an idle composer looking exactly like one that is
  // about to be fed. Saying which it is answers the question the user has
  // right after pressing 중단: did that take?
  if (!s.autopilot && s.state === 'idle') return '자동 주입 꺼짐';
  return STATE_LABEL[s.state] || s.state;
}

function dotClass(s) {
  if (s.paused || s.exited || !s.autopilot) return 'status-dot';
  return `status-dot ${s.state}`;
}

function shortPath(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join(' / ');
}


/**
 * macOS traffic lights.
 *
 * The window is frameless so these are the only window controls. Colours,
 * 12pt diameter, 8pt gaps and the hover-only glyphs follow the system
 * buttons; they desaturate together when the window loses focus, and the
 * glyphs appear on hover over the *group*, not the individual button.
 */
function trafficLights() {
  const mk = (kind, label, glyph, action) => h('button', {
    class: `tl tl-${kind}`,
    title: label,
    'aria-label': label,
    onclick: () => cmd({ cmd: 'win', action }),
  }, h('span', { class: 'tl-glyph' }, glyph));

  return h('div', { class: 'tl-group', id: 'tl-group' },
    mk('close', '닫기', '✕', 'close'),
    mk('min', '최소화', '−', 'minimize'),
    mk('zoom', '확대/축소', '⤢', 'zoom'),
  );
}

// ---------------------------------------------------------------- terminals

function termTheme() {
  const css = getComputedStyle(document.body);
  const v = (n) => css.getPropertyValue(n).trim();
  return {
    background: v('--term-bg'),
    foreground: v('--label'),
    cursor: v('--accent'),
    selectionBackground: v('--fill-strong'),
  };
}

function ensureTerm(id) {
  if (terms.has(id)) return terms.get(id);
  const el = h('div', { class: 'term', hidden: true });
  termHost.append(el);

  const term = new Terminal({
    fontFamily: '"SF Mono", "Cascadia Mono", Consolas, monospace',
    fontSize: 12.5,
    lineHeight: 1.25,
    cursorBlink: true,
    scrollback: 8000,
    allowProposedApi: true,
    theme: termTheme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  term.onData((d) => cmd({ cmd: 'write', id, data: d }));

  const entry = { term, fit, el, ready: false };
  terms.set(id, entry);

  cmd({ cmd: 'scrollback', id }).then((sb) => {
    if (sb) term.write(sb);
    entry.ready = true;
  });
  return entry;
}

function showTerm(id) {
  for (const [sid, t] of terms) t.el.hidden = sid !== id;
  if (!id) return;
  const t = ensureTerm(id);
  t.el.hidden = false;
  requestAnimationFrame(() => {
    try {
      t.fit.fit();
      cmd({ cmd: 'resize', id, cols: t.term.cols, rows: t.term.rows });
    } catch {
      // The pane can be zero-sized while the window is hidden; the next
      // activation refits.
    }
  });
}

// -------------------------------------------------------------- main window

function buildMain() {
  fill(document.getElementById('root'),
    h('div', { class: 'sidebar' },
      h('div', { class: 'top' }, trafficLights()),
      h('div', { class: 'sidebar-head' }, '세션'),
      h('div', { class: 'scroll', id: 'sidebar-list' }),
      h('div', { class: 'bottom' },
        h('div', { class: 'row', style: 'padding:4px 6px 8px' },
          h('span', { class: 'grow tiny dim' }, '전체 자동 주입'),
          toggleEl(state.config.master, (v) => setConfig({ master: v }), true),
        ),
        h('button', {
          class: 'btn filled pill',
          style: 'width:100%',
          onclick: () => openNewSheet(),
        }, icon('plus', 14), '새 세션'),
      ),
    ),
    h('div', { class: 'detail' },
      h('div', { class: 'titlebar', id: 'titlebar' }),
      h('div', { class: 'content', id: 'content' }),
    ),
  );
  document.getElementById('root').className = 'main';
  renderSidebar();
  renderDetail(true);
}

/**
 * Sessions grouped by the folder they run in.
 *
 * A flat list stops working as soon as one repository holds several runs:
 * `repo`, `repo 2`, `repo 3` sit next to `other-repo` with nothing to say
 * which belongs to which, and the names say nothing about what each one is
 * doing. Grouping answers the first question, and showing the prompt under
 * the name answers the second — the prompt is the only thing that actually
 * differs between siblings.
 */
function renderSidebar() {
  const list = document.getElementById('sidebar-list');
  if (!list) return;

  if (!state.sessions.length) {
    fill(list, h('div', { class: 'tiny dim', style: 'padding:10px 8px' }, '세션 없음'));
    return;
  }

  // Folders in the order their first session appears, so the list does not
  // reshuffle under the pointer as states change.
  const groups = new Map();
  for (const s of state.sessions) {
    if (!groups.has(s.cwd)) groups.set(s.cwd, []);
    groups.get(s.cwd).push(s);
  }

  fill(list, [...groups].map(([cwd, sessions]) => h('div', { class: 'group-block' },
    h('div', { class: 'folder-head', title: cwd },
      h('span', { class: 'grow ellipsis' }, shortPath(cwd)),
      sessions.length > 1 ? h('span', { class: 'folder-count' }, String(sessions.length)) : null,
      h('button', {
        class: 'icon-btn f-add',
        title: '이 폴더에 세션 추가',
        onclick: (e) => { e.stopPropagation(); openNewSheet(cwd); },
      }, icon('plus', 13)),
    ),
    ...sessions.map((s) => sessionRow(s, sessions.length > 1)),
  )));
}

/**
 * One session.
 *
 * The second line is the prompt, because that is what tells two runs in the
 * same folder apart. When something is wrong — paused, waiting on a dialog,
 * exited — that takes the line instead: a stuck session has to say so before
 * it says what it was going to do.
 */
function sessionRow(s, sibling) {
  const normal = !s.paused && !s.exited && s.autopilot
    && (s.state === 'busy' || s.state === 'idle' || s.state === 'booting');
  const label = s.mode === 'goal' ? (s.goal || '목표 미설정') : (s.prompts[0] || '');

  return h('div', {
    class: `s-row${s.id === state.activeId ? ' on' : ''}`,
    onclick: () => selectSession(s.id),
    ondblclick: () => renameSession(s),
    title: `${s.name}\n${label}`,
  },
    h('span', { class: dotClass(s) }),
    h('div', { class: 'grow' },
      h('div', { class: 'row', style: 'gap:6px' },
        h('span', { class: 'name ellipsis grow' }, sibling ? s.name : shortName(s)),
        h('span', { class: 'tiny dim' }, String(s.injections)),
      ),
      h('div', { class: 'tiny dim ellipsis' }, normal ? label : `${statusText(s)} · ${label}`),
    ),
  );
}

/** A lone session in a folder repeats the folder header; show the agent instead. */
function shortName(s) {
  return s.name;
}

/** Double-clicking a row renames it — siblings need names a human chose. */
function renameSession(s) {
  const input = h('input', { class: 'input', placeholder: '세션 이름' });
  input.value = s.name;
  sheet('세션 이름', h('div', {},
    input,
    h('div', { class: 'tiny dim', style: 'margin-top:6px' },
      '같은 폴더에 여러 세션을 돌릴 때, 무엇을 맡았는지 적어두면 알림에도 그 이름이 뜹니다.'),
  ), (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn', onclick: dismiss }, '취소'),
    h('button', {
      class: 'btn filled',
      onclick: () => {
        const name = input.value.trim();
        if (name) cmd({ cmd: 'update', id: s.id, patch: { name } });
        dismiss();
      },
    }, '저장'),
  ));
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

/**
 * The toolbar for the selected session.
 *
 * Its primary button follows the state: while the agent is working the useful
 * action is to stop it, and while it is free the useful action is to say the
 * next thing. One button that is always the right one beats two that are
 * mostly wrong.
 */
function renderTitlebar(s) {
  const bar = document.getElementById('titlebar');
  if (!bar) return;

  const working = s && !s.exited && !s.paused
    && (s.state === 'busy' || s.state === 'booting' || s.composing);

  fill(bar,
    h('h1', { class: 'ellipsis' }, s ? s.name : ''),
    s && h('span', { class: 'tiny dim ellipsis mono' }, shortPath(s.cwd)),
    h('div', { class: 'grow' }),
    s && (s.exited
      ? h('button', { class: 'btn', onclick: () => cmd({ cmd: 'restart', id: s.id }) },
          icon('restart', 13), '다시 실행')
      : working
        ? h('button', { class: 'btn danger', title: '⌘.', onclick: () => cmd({ cmd: 'stop', id: s.id }) },
            icon('stop', 12), '중단')
        : h('button', { class: 'btn', title: '⌘↩', onclick: () => injectNow(s) }, '지금 주입')),
    s && h('button', { class: 'icon-btn', title: '더 보기', onclick: (e) => openMoreMenu(e, s) }, icon('more')),
    h('button', { class: 'icon-btn', title: '오버레이', onclick: () => cmd({ cmd: 'overlay', show: true }) }, icon('panel')),
    h('button', { class: 'icon-btn', title: '설정  ⌘,', onclick: openSettingsSheet }, icon('gear')),
  );
}

function renderDetail(rebuild) {
  const content = document.getElementById('content');
  if (!content) return;
  const s = byId(state.activeId);
  renderTitlebar(s);

  if (!s) {
    fill(content, dropZone());
    return;
  }

  if (rebuild || content.dataset.sid !== s.id) {
    content.dataset.sid = s.id;
    fill(content,
      h('div', { class: 'statusline', id: 'status-row' }),
      h('div', { class: 'group', id: 'settings-group' }),
      h('div', { class: 'term-card' }, termHost),
    );
  }
  renderSettingsGroup(s);
  renderStatusRow(s);
  showTerm(s.id);
}

/**
 * Is there something in flight worth stopping?
 *
 * Anything but a free composer: the agent working, a dialog waiting, or a
 * round of ours out collecting signals and writing the next instruction.
 */
function working(s) {
  return !s.exited && (s.composing || (s.state !== 'idle' && s.state !== 'shell'));
}

function injectNow(s) {
  cmd({ cmd: 'inject', id: s.id, text: s.prompts[0] || '' });
}

function renderSettingsGroup(s) {
  const g = document.getElementById('settings-group');
  if (!g) return;
  const goalMode = s.mode === 'goal';

  fill(g,
    h('div', { class: 'item' },
      h('span', { class: 'k grow' }, '자동 주입',
        h('div', { class: 'tiny dim', style: 'font-weight:400' }, '응답이 끝나면 바로 다음 말을 넣습니다')),
      toggleEl(s.autopilot, (v) => cmd({ cmd: 'update', id: s.id, patch: { autopilot: v } })),
    ),

    h('div', { class: 'item' },
      h('span', { class: 'k grow' }, '무엇을 넣을지',
        h('div', { class: 'tiny dim', style: 'font-weight:400' },
          goalMode ? '매번 저장소 상태를 보고 다음 지시를 새로 씁니다' : '적어둔 프롬프트를 순서대로 넣습니다')),
      segEl([['fixed', '고정'], ['goal', '목표 기반']], s.mode || 'fixed',
        (v) => cmd({ cmd: 'update', id: s.id, patch: { mode: v } })),
    ),

    goalMode
      ? h('button', { class: 'item disclosure', onclick: () => openGoalSheet(s) },
          h('span', { class: 'k' }, '목표'),
          h('span', { class: 'grow ellipsis dim', style: 'text-align:right' },
            s.goal || '설정해야 시작합니다'),
          h('span', { class: 'dim' }, icon('chevron', 12)),
        )
      // A disclosure row, not a text field: prompts are a list, and a single
      // field would have to invent a separator that collides with real prompts.
      : h('button', { class: 'item disclosure', onclick: () => openPromptSheet(s) },
          h('span', { class: 'k' }, '프롬프트'),
          h('span', { class: 'grow ellipsis dim', style: 'text-align:right' },
            s.prompts[0] + (s.prompts.length > 1 ? `  외 ${s.prompts.length - 1}개` : '')),
          h('span', { class: 'dim' }, icon('chevron', 12)),
        ),

    goalMode && s.plan
      ? h('button', { class: 'item disclosure', onclick: () => cmd({ cmd: 'openFolder', cwd: s.cwd }) },
          h('span', { class: 'k' }, '진행'),
          h('div', { class: 'grow', style: 'display:flex;align-items:center;gap:10px;justify-content:flex-end' },
            h('span', { class: 'tiny dim ellipsis' },
              s.plan.current ? `다음: ${s.plan.current}` : '모든 단계 완료'),
            h('div', { class: 'progress' },
              h('div', { class: 'progress-fill', style: `width:${Math.round(100 * s.plan.done / s.plan.total)}%` })),
            h('span', { class: 'tiny dim', style: 'font-variant-numeric:tabular-nums' },
              `${s.plan.done}/${s.plan.total}`),
          ),
        )
      : null,

    s.history && s.history.length
      ? h('button', { class: 'item disclosure', onclick: () => openHistorySheet(s) },
          h('span', { class: 'k' }, '보낸 지시'),
          h('span', { class: 'grow ellipsis dim', style: 'text-align:right' },
            s.history[s.history.length - 1]),
          h('span', { class: 'dim' }, icon('chevron', 12)),
        )
      : null,

    h('div', { class: 'item' },
      h('span', { class: 'k grow' }, '주입 간격',
        h('div', { class: 'tiny dim', style: 'font-weight:400' }, '응답이 끝난 뒤 최소 대기')),
      segEl(INTERVALS, nearestInterval(s.effectiveInterval),
        (v) => cmd({ cmd: 'update', id: s.id, patch: { intervalMs: v } })),
    ),

    h('div', { class: 'item' },
      h('span', { class: 'k grow' }, '반복'),
      segEl(REPEATS, s.remaining == null ? null : nearestRepeat(s.remaining),
        (v) => cmd({ cmd: 'update', id: s.id, patch: { remaining: v } })),
    ),
  );
}

/** Goal, and the command that decides whether the goal is met. */
function openGoalSheet(s) {
  const goal = h('textarea', { class: 'input', rows: 4, placeholder: '예: 테스트를 모두 통과시키고 README를 최신으로 유지한다' });
  goal.value = s.goal || '';
  const verify = h('input', { class: 'input mono', placeholder: '예: npm test  (비우면 실행 안 함)' });
  verify.value = s.verifyCommand || '';

  const body = h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
    h('div', {}, h('div', { class: 'label' }, '목표'), goal),
    h('div', {},
      h('div', { class: 'label' }, '검증 명령'),
      verify,
      h('div', { class: 'tiny dim', style: 'margin-top:6px' },
        '매 주입 직전에 이 명령을 돌려서 결과를 다음 지시에 넣습니다. 실패하면 그 실패를 고치라고 시킵니다.'),
    ),
    h('div', { class: 'warn' }, '⚠', h('span', {}, '이 명령은 작업 폴더에서 그대로 실행됩니다.')),
    h('div', {},
      h('div', { class: 'label' }, '컨텍스트 리셋'),
      segEl([[0, '안 함'], [8, '8사이클'], [12, '12사이클'], [24, '24사이클']],
        state.config.contextResetCycles || 0,
        (v) => { setConfig({ contextResetCycles: v }); }),
      h('div', { class: 'tiny dim', style: 'margin-top:6px' },
        '오래 이어진 대화는 흐트러지고, 컴팩션이 초기 제약을 지웁니다. '
        + '주기적으로 에이전트를 새로 띄우고 .autodev/GOAL.md·JOURNAL.md에서 이어가게 합니다.'),
    ),
  );

  sheet('목표 기반 진행', body, (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn', onclick: dismiss }, '취소'),
    h('button', {
      class: 'btn filled',
      onclick: () => {
        cmd({ cmd: 'update', id: s.id, patch: { goal: goal.value.trim(), verifyCommand: verify.value.trim() } });
        dismiss();
      },
    }, '저장'),
  ));
  setTimeout(() => goal.focus(), 60);
}

/** What the session has actually been told, oldest first. */
function openHistorySheet(s) {
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
    ...s.history.map((t, i) => h('div', { class: 'hist-row' },
      h('span', { class: 'hist-n' }, String(s.injections - s.history.length + i + 1)),
      h('span', { class: 'grow' }, t),
    )),
    s.lastComposeError
      ? h('div', { class: 'warn' }, '⚠', h('span', {}, `지시 작성 실패로 고정 프롬프트를 썼습니다 — ${s.lastComposeError}`))
      : null,
  );
  sheet('보낸 지시', body, (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn filled', onclick: dismiss }, '닫기'),
  ));
}

function renderStatusRow(s) {
  const row = document.getElementById('status-row');
  if (!row) return;
  row.dataset.sid = s.id;
  const bits = [
    `주입 ${s.injections}회`,
    s.lastInjectAt && relTime(s.lastInjectAt),
    duration(s.startedAt),
    s.resumeAt && `${new Date(s.resumeAt).toLocaleTimeString()} 재개`,
    s.stalledRounds >= 2 && `정체 ${s.stalledRounds}회`,
    s.contextResets ? `컨텍스트 리셋 ${s.contextResets}회` : null,
    s.composerCalls ? costLabel(s) : null,
    waitLabel(s),
  ].filter(Boolean);

  const OUTCOME = {
    progressed: ['변경됨', 'ok'],
    fixed: ['검증 복구', 'ok'],
    stalled: ['변화 없음', 'warn'],
    regressed: ['검증이 깨짐', 'bad'],
    // The tree could not be read — a folder that is not a repository, or a git
    // call that failed. Saying so beats showing "변화 없음", which is a claim.
    unknown: ['측정 불가', 'warn'],
  };
  const oc = OUTCOME[s.lastOutcome];

  fill(row,
    h('span', { class: dotClass(s) }),
    h('span', { class: 'st' }, s.composing ? '지시 작성 중' : statusText(s)),
    h('span', { class: 'tiny dim' }, bits.join('  ·  ')),
    s.verify
      ? h('span', { class: `verify ${s.verify.ok ? 'ok' : 'bad'}` },
          (s.verify.ok ? '검증 통과' : `검증 실패 (${s.verify.code})`)
          + (s.verify.cached ? ' (캐시)' : ''))
      : null,
    oc ? h('span', { class: `verify ${oc[1]}` }, oc[0]) : null,
    s.tampering
      ? h('span', { class: 'verify bad', title: '테스트를 약화시켜 통과시키려는 변경이 감지됨' },
          `테스트 약화 감지`)
      : null,
    h('div', { class: 'grow' }),
    h('span', { class: 'tiny dim ellipsis', title: '판정 근거' }, reasonText(s.reason)),
  );
}

/** Snap an arbitrary millisecond value onto the nearest preset. */
function nearestInterval(ms) {
  const vals = INTERVALS.map(([v]) => v);
  return vals.includes(ms) ? ms : vals.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a));
}

/** Map a live countdown back onto the nearest preset so the segment lights up. */
function nearestRepeat(n) {
  const opts = REPEATS.map(([v]) => v).filter((v) => v != null);
  return opts.includes(n) ? n : opts.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
}

/**
 * "3분 전", "1시간 24분째" — an unattended run is judged by elapsed time far
 * more than by a raw counter, so the status line leads with it.
 */
/**
 * What the run has spent writing its own instructions.
 *
 * A loop that calls a model on every cycle is spending money while the user is
 * asleep; the number belongs on screen next to the counters, not hidden.
 */
/**
 * Time left before the next injection is allowed.
 *
 * Without this the pacing is invisible: a run that looks like it is firing
 * constantly and a run that is waiting two minutes are the same screen.
 */
function waitLabel(s) {
  if (!s.autopilot || s.paused || s.exited || s.state !== 'idle') return null;
  const left = (s.nextInjectAt || 0) - Date.now();
  if (left <= 500) return null;
  return left >= 60000
    ? `다음 주입까지 ${Math.ceil(left / 60000)}분`
    : `다음 주입까지 ${Math.ceil(left / 1000)}초`;
}

function costLabel(s) {
  const calls = `지시 작성 ${s.composerCalls}회`;
  if (!s.composerCostUsd) return calls;
  const usd = s.composerCostUsd;
  const spent = `$${usd < 1 ? usd.toFixed(2) : usd.toFixed(1)}`;
  // With a ceiling set, the number only means something next to the ceiling:
  // "$1.07" is unreadable, "$1.07 / $5" says how much of the night is left.
  return `${calls} · ${spent}${s.composerBudgetUsd ? ` / $${s.composerBudgetUsd}` : ''}`;
}

function relTime(ms) {
  if (!ms) return null;
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 10) return '방금';
  if (sec < 60) return `${sec}초 전`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}분 전`;
  const hr = Math.floor(min / 60);
  return `${hr}시간 ${min % 60}분 전`;
}

function duration(ms) {
  if (!ms) return null;
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (min < 1) return '1분째';
  if (min < 60) return `${min}분째`;
  return `${Math.floor(min / 60)}시간 ${min % 60}분째`;
}

/** Popover menu for the actions that should not sit in the toolbar. */
function openMoreMenu(e, s) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const rect = e.currentTarget.getBoundingClientRect();
  const item = (label, onclick, danger) => h('button', {
    class: `menu-item${danger ? ' danger' : ''}`,
    onclick: () => { menu.remove(); onclick(); },
  }, label);

  const menu = h('div', { class: 'menu', style: `top:${rect.bottom + 6}px; right:${window.innerWidth - rect.right}px` },
    // Several sessions in one folder is a normal way to work — a second
    // prompt against the same repository. It had no button anywhere, only a
    // `--new` flag on the CLI, which is not a feature anyone will find.
    item('이 폴더에 세션 추가…', () => openNewSheet(s.cwd)),
    item('다시 실행', () => cmd({ cmd: 'restart', id: s.id })),
    item('폴더 열기', () => cmd({ cmd: 'openFolder', cwd: s.cwd })),
    s.checkpoints && s.checkpoints.length
      ? item('사이클 되돌리기…', () => openRestoreSheet(s))
      : null,
    item('지금 중단', () => cmd({ cmd: 'stop', id: s.id })),
    item(s.paused ? '재개' : '일시정지', () => cmd({ cmd: 'update', id: s.id, patch: { paused: !s.paused } })),
    h('div', { class: 'menu-sep' }),
    item('세션 종료…', () => confirmSheet({
      title: `"${s.name}" 세션을 종료할까요?`,
      body: '실행 중인 에이전트가 함께 종료됩니다. 되돌릴 수 없습니다.',
      confirm: '종료',
      danger: true,
      onConfirm: () => cmd({ cmd: 'remove', id: s.id }),
    }), true),
  );
  document.body.append(menu);
  // Dismiss on the next click anywhere, like a native menu.
  setTimeout(() => document.addEventListener('click', function once() {
    menu.remove();
    document.removeEventListener('click', once);
  }, { once: true }), 0);
}

/**
 * Restore points, newest first.
 *
 * Undoing an agent's work is never done automatically — the run is unattended,
 * and that is exactly when a silent revert would be hardest to notice. This
 * makes it one click when a cycle turns out to have broken something.
 */
function openRestoreSheet(s) {
  const list = [...s.checkpoints].reverse();
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
    h('div', { class: 'tiny dim' },
      '선택한 지시를 보내기 *직전* 상태로 추적 중인 파일을 되돌립니다. '
      + '그 뒤에 새로 만들어진 파일은 지우지 않습니다.'),
    ...list.map((c) => h('button', {
      class: 'pickrow',
      style: 'padding:9px 12px',
      onclick: async () => {
        const r = await cmd({ cmd: 'restore', id: s.id, sha: c.sha });
        if (!r || r.ok === false) alert(`되돌리지 못했습니다: ${(r && r.error) || '알 수 없는 오류'}`);
        document.querySelectorAll('.scrim').forEach((e) => e.remove());
      },
    },
      h('span', { class: 'hist-n' }, String(c.cycle)),
      h('div', { class: 'grow' },
        h('div', { class: 'ellipsis tiny' }, c.instruction),
        h('div', { class: 'tiny dim mono' }, `${c.sha.slice(0, 8)} · ${relTime(c.at)}`),
      ),
    )),
  );
  sheet('되돌릴 지점 선택', body, (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn', onclick: dismiss }, '취소'),
  ));
}

/** Prompt list editor — one prompt per line, cycled in order. */
function openPromptSheet(s) {
  const area = h('textarea', { class: 'input mono', rows: 6, placeholder: '한 줄에 하나씩' });
  area.value = s.prompts.join('\n');

  const body = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
    h('div', { class: 'chips' }, PRESETS.map((p) => h('button', {
      class: 'chip',
      onclick: () => {
        const lines = area.value.split('\n').map((x) => x.trim()).filter(Boolean);
        area.value = lines.includes(p) ? lines.filter((x) => x !== p).join('\n') : [...lines, p].join('\n');
      },
    }, p))),
    area,
    h('div', { class: 'tiny dim' }, '여러 줄을 넣으면 주입할 때마다 순서대로 돌아가며 들어갑니다.'),
  );

  sheet('프롬프트', body, (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn', onclick: dismiss }, '취소'),
    h('button', {
      class: 'btn filled',
      onclick: () => {
        const prompts = area.value.split('\n').map((x) => x.trim()).filter(Boolean);
        if (prompts.length) cmd({ cmd: 'update', id: s.id, patch: { prompts } });
        dismiss();
      },
    }, '저장'),
  ));
  setTimeout(() => area.focus(), 60);
}

/** macOS-style alert for anything destructive. */
function confirmSheet({ title, body, confirm, danger, onConfirm }) {
  sheet(title,
    h('div', { class: 'dim', style: 'text-align:center' }, body),
    (dismiss) => h('div', { class: 'foot' },
      h('button', { class: 'btn', onclick: dismiss }, '취소'),
      h('button', {
        class: `btn filled${danger ? ' destructive' : ''}`,
        onclick: () => { onConfirm(); dismiss(); },
      }, confirm),
    ));
}

function dropZone() {
  const hot = state.config.launcherHotkey || 'Control+Alt+Space';
  const zone = h('div', { class: 'empty' },
    h('div', { class: 'big' }, '폴더를 여기에 놓으세요'),
    h('div', { class: 'dim' }, '또는 아래 버튼으로 고르면 됩니다'),
    h('button', { class: 'btn filled pill', onclick: () => openNewSheet() }, '폴더 선택하고 시작'),
    h('div', { class: 'tiny dim', style: 'margin-top:10px;line-height:1.9' },
      h('div', {}, h('kbd', {}, hot), ' 어디서든 퀵 런처'),
      h('div', {}, h('kbd', {}, 'autodev'), ' 터미널에서 현재 폴더 바로 시작'),
    ),
  );
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  zone.addEventListener('dragover', (e) => { stop(e); zone.classList.add('drag'); });
  zone.addEventListener('dragleave', (e) => { stop(e); zone.classList.remove('drag'); });
  zone.addEventListener('drop', (e) => {
    stop(e);
    zone.classList.remove('drag');
    const file = e.dataTransfer.files[0];
    if (file) openNewSheet(api.pathForFile(file));
  });
  return zone;
}

function selectSession(id) {
  state.activeId = id;
  renderSidebar();
  renderDetail(true);
}

// ------------------------------------------------------------------- sheets

function sheet(title, body, actions) {
  const scrim = h('div', { class: 'scrim' });
  const close = () => scrim.remove();
  scrim.append(h('div', { class: 'sheet' }, h('h2', {}, title), body, actions(close)));
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) close(); });
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
  });
  document.body.append(scrim);
  return close;
}

function labelled(text, control) {
  return h('div', {}, h('div', { class: 'label' }, text), control);
}

/**
 * The launcher. Everything here is a click: folder, agent, fresh-or-resume,
 * permissions, prompt, repeat count. The composed command line is shown so the
 * user can see exactly what will run — and override it if an agent changes.
 */
async function openNewSheet(presetFolder) {
  state.config = await cmd({ cmd: 'config' });
  const recent = dedupeByCwd(state.config.history || []);

  const pick = {
    cwd: presetFolder || '',
    profileId: firstInstalled(),
    resume: false,
    unattended: false,
    prompt: PRESETS[0],
    times: null,
    override: '',
    mode: 'fixed',
    goal: '',
    verifyCommand: '',
    name: '',
  };

  const body = h('div', { style: 'display:flex;flex-direction:column;gap:16px' });

  const render = async () => {
    const prof = state.profiles.find((p) => p.id === pick.profileId) || {};
    const canResume = !!(prof.launch && (prof.launch.resumeArgs || prof.launch.resumeCommand));
    if (!canResume) pick.resume = false;
    const composed = pick.override
      || await cmd({ cmd: 'buildCommand', profileId: pick.profileId, resume: pick.resume, unattended: pick.unattended });

    fill(body,
      // Several sessions in one folder is a normal way to work — different
      // prompts against the same repository. Say so rather than letting it
      // look like a mistake.
      (() => {
        const here = state.sessions.filter((x) => x.cwd === pick.cwd);
        return here.length
          ? h('div', { class: 'tiny dim', style: 'text-align:center' },
              `이 폴더에 이미 ${here.length}개 실행 중 — 다른 프롬프트로 하나 더 추가합니다`)
          : null;
      })(),

      labelled('작업 폴더',
        h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
          h('button', {
            class: `pickrow${pick.cwd ? ' chosen' : ''}`,
            onclick: async () => {
              const d = await cmd({ cmd: 'pickDir', defaultPath: pick.cwd });
              if (d) { pick.cwd = d; render(); }
            },
          },
            h('span', { class: 'pickrow-icon' }, icon('folder', 17)),
            h('span', { class: 'grow ellipsis' + (pick.cwd ? '' : ' dim') },
              pick.cwd || '폴더 선택…'),
            h('span', { class: 'dim' }, icon('chevron', 13)),
          ),
          ...recent.slice(0, 3).map((r) => h('button', {
            class: 'pickrow',
            style: 'padding:8px 14px',
            onclick: () => { pick.cwd = r.cwd; if (r.prompts && r.prompts[0]) pick.prompt = r.prompts[0]; render(); },
          },
            h('span', { class: 'tiny dim' }, '최근'),
            h('span', { class: 'grow ellipsis tiny' }, shortPath(r.cwd)),
          )),
        )),

      labelled('에이전트', segEl(
        state.profiles.filter((p) => p.id !== 'generic')
          .map((p) => [p.id, p.label.replace(/ (Code|CLI)$/, ''), !p.installed]),
        pick.profileId,
        (v) => { pick.profileId = v; pick.override = ''; render(); })),

      labelled('시작 방식', segEl(
        [[false, '새 대화'], [true, '최근 대화 이어서', !canResume]],
        pick.resume,
        (v) => { pick.resume = v; pick.override = ''; render(); })),

      h('div', { class: 'group' },
        h('div', { class: 'item' },
          h('span', { class: 'k grow' }, '확인 없이 진행',
            h('div', { class: 'tiny dim', style: 'font-weight:400' }, '권한 질문에서 멈추지 않습니다')),
          toggleEl(pick.unattended, (v) => { pick.unattended = v; pick.override = ''; render(); }),
        )),
      pick.unattended && h('div', { class: 'warn' }, '⚠', h('span', {},
        '에이전트가 파일 수정·명령 실행을 승인 없이 합니다. 되돌릴 수 있는 저장소에서만 쓰세요.')),

      labelled('무엇을 넣을지', h('div', {},
        segEl([['fixed', '고정 프롬프트'], ['goal', '목표 기반 (자동 작성)']], pick.mode,
          (v) => { pick.mode = v; render(); }),
        h('div', { class: 'tiny dim', style: 'margin-top:6px' }, pick.mode === 'goal'
          ? '매번 커밋·변경 파일·검증 결과를 읽고 다음 지시를 새로 씁니다.'
          : '적어둔 문장을 순서대로 반복해서 넣습니다.'),
      )),

      pick.mode === 'goal' ? labelled('목표', (() => {
        const t = h('textarea', { class: 'input', rows: 3, placeholder: '예: 테스트를 모두 통과시키고 README를 최신으로 유지한다' });
        t.value = pick.goal;
        t.addEventListener('input', () => { pick.goal = t.value; });
        return t;
      })()) : null,

      pick.mode === 'goal' ? labelled('검증 명령 (선택)', (() => {
        const i = h('input', { class: 'input mono', placeholder: '예: npm test' });
        i.value = pick.verifyCommand;
        i.addEventListener('input', () => { pick.verifyCommand = i.value; });
        return i;
      })()) : null,

      labelled(pick.mode === 'goal' ? '기본 프롬프트 (작성 실패 시 사용)' : '프롬프트',
        h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
          h('div', { class: 'chips' }, PRESETS.map((p) => h('button', {
            class: 'chip',
            'aria-pressed': String(p === pick.prompt),
            onclick: () => { pick.prompt = p; render(); },
          }, p))),
          (() => {
            const inp = h('input', { class: 'input', placeholder: '직접 입력' });
            inp.value = pick.prompt;
            inp.addEventListener('input', () => { pick.prompt = inp.value; });
            return inp;
          })(),
        )),

      labelled('반복', segEl(REPEATS, pick.times, (v) => { pick.times = v; render(); })),

      // Siblings in one folder auto-name to `repo`, `repo 2`, `repo 3`, which
      // says nothing about what each is for. A name the user picked shows up
      // in the sidebar and in every notification.
      labelled('이름 (선택)', (() => {
        const i = h('input', { class: 'input', placeholder: pick.cwd ? shortPath(pick.cwd).split(' / ').pop() : '폴더 이름' });
        i.value = pick.name;
        i.addEventListener('input', () => { pick.name = i.value; });
        return i;
      })()),

      h('details', { class: 'adv' },
        h('summary', {}, `실행: ${composed || '(명령 없음)'}`),
        h('div', { class: 'body' },
          labelled('명령 직접 편집', (() => {
            const inp = h('input', { class: 'input mono' });
            inp.value = composed;
            inp.addEventListener('input', () => { pick.override = inp.value; });
            return inp;
          })()),
        )),
    );

    const start = document.getElementById('sheet-start');
    if (start) start.disabled = !pick.cwd || !composed || (pick.mode === 'goal' && !pick.goal.trim());
  };

  const close = sheet('새 세션', body, (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn', onclick: dismiss }, '취소'),
    h('button', {
      class: 'btn filled',
      id: 'sheet-start',
      onclick: async () => {
        const composed = pick.override
          || await cmd({ cmd: 'buildCommand', profileId: pick.profileId, resume: pick.resume, unattended: pick.unattended });
        await cmd({
          cmd: 'new',
          cwd: pick.cwd,
          command: composed,
          profileId: pick.profileId,
          prompts: [pick.prompt],
          times: pick.times == null ? undefined : pick.times,
          mode: pick.mode,
          goal: pick.goal.trim(),
          verifyCommand: pick.verifyCommand.trim(),
          name: pick.name.trim() || undefined,
        });
        dismiss();
      },
    }, '시작'),
  ));

  await render();
  return close;
}

function firstInstalled() {
  const p = state.profiles.find((x) => x.id !== 'generic' && x.installed);
  return p ? p.id : 'claude';
}

function dedupeByCwd(list) {
  const seen = new Set();
  return list.filter((r) => r.cwd && !seen.has(r.cwd) && seen.add(r.cwd));
}

function openSettingsSheet() {
  const c = state.config;
  const draft = { ...c };
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:16px' });

  const speeds = [[800, '빠름'], [1500, '보통'], [3000, '느긋'], [6000, '아주 느긋']];

  const render = () => fill(body,
    labelled('외관',
      segEl([['system', '시스템'], ['light', '라이트'], ['dark', '다크']],
        draft.appearance || 'system', (v) => { draft.appearance = v; setConfig({ appearance: v }); })),

    labelled('기본 주입 간격',
      h('div', {},
        segEl(INTERVALS, nearestInterval(draft.cooldownMs), (v) => { draft.cooldownMs = v; render(); }),
        h('div', { class: 'tiny dim', style: 'margin-top:6px' },
          '새 세션의 기본값입니다. 세션마다 따로 바꿀 수 있습니다.'),
      )),

    labelled('완료 판정 감도',
      h('div', {},
        segEl(speeds, nearest(speeds, draft.quietMs), (v) => { draft.quietMs = v; render(); }),
        h('div', { class: 'tiny dim', style: 'margin-top:6px' },
          `출력이 ${draft.quietMs}ms 멈추고 입력창이 보이면 완료로 봅니다. 오탐이 나면 느긋하게.`),
      )),

    h('div', { class: 'group' },
      h('div', { class: 'item' },
        h('span', { class: 'k grow' }, '확인창을 만나면'),
        segEl([['pause', '멈춤'], ['auto-yes', '자동 승인'], ['ignore', '무시']],
          draft.onQuestion, (v) => { draft.onQuestion = v; render(); }),
      ),
      h('div', { class: 'item' },
        h('span', { class: 'k grow' }, '지시를 쓸 모델',
          h('div', { class: 'tiny dim', style: 'font-weight:400' },
            // A custom command silently replaces the model picked here, so the
            // row has to say when one is in effect. Left invisible, a stale
            // value keeps writing every instruction while the UI still shows
            // "Claude" — which is exactly how a test stub ended up steering a
            // real session on this machine.
            draft.composerCommand
              ? `아래 "직접 지정" 명령이 대신 쓰이는 중: ${draft.composerCommand}`
              : '목표 기반 모드에서 다음 지시를 작성합니다')),
        segEl([['claude', 'Claude'], ['codex', 'Codex']], draft.composerAgent || 'claude',
          (v) => { draft.composerAgent = v; render(); }),
      ),
      hotkeyRow('퀵 런처 단축키', 'launcherHotkey', draft),
      hotkeyRow('오버레이 단축키', 'overlayHotkey', draft),
    ),

    labelled('지시 작성 예산',
      h('div', {},
        segEl(BUDGETS, nearest(BUDGETS, draft.composerBudgetUsd || 0),
          (v) => { draft.composerBudgetUsd = v; render(); }),
        h('div', { class: 'tiny dim', style: 'margin-top:6px' },
          draft.composerBudgetUsd
            ? `세션이 지시를 쓰는 데 $${draft.composerBudgetUsd}를 쓰면 스스로 멈춥니다. `
              + '값을 아는 호출이 끝난 뒤에 판정하므로 한 번(약 $0.09)까지 넘길 수 있습니다.'
            : '상한 없이 계속 씁니다. 밤새 돌릴 거라면 걸어두는 편이 낫습니다.'),
        h('div', { class: 'tiny dim', style: 'margin-top:4px' },
          'AutoDev가 쓰는 돈만 셉니다 — 터미널의 에이전트가 쓰는 돈은 보이지 않습니다. '
          + '비용을 보고하지 않는 작성기(직접 지정한 명령 등)에서는 이 상한이 걸리지 않습니다.'),
      )),

    h('details', { class: 'adv' },
      h('summary', {}, '고급 — 지시 작성 명령과 감지 패턴'),
      h('div', { class: 'body' },
        labelled('지시를 쓸 명령 직접 지정', (() => {
          const i = h('input', { class: 'input mono tiny', placeholder: '비우면 위에서 고른 모델을 씁니다' });
          i.value = draft.composerCommand || '';
          i.addEventListener('input', () => { draft.composerCommand = i.value.trim(); });
          return i;
        })()),
        h('div', { class: 'tiny dim' },
          '프롬프트를 표준입력으로 받아 지시 한 줄을 출력하는 명령이면 무엇이든 됩니다. 채워두면 위의 모델 선택은 무시됩니다.'),
        h('div', { class: 'tiny dim' },
          '에이전트가 화면 문구를 바꾸면 여기서 정규식만 갈아끼우면 됩니다. 한 줄에 하나, 비우면 기본값.'),
        ...state.profiles.filter((p) => p.id !== 'generic').map((p) => {
          const ov = (draft.overrides && draft.overrides[p.id]) || {};
          const area = (key, note) => {
            const t = h('textarea', { class: 'input mono tiny', rows: 2 });
            t.value = (ov[key] || []).join('\n');
            t.dataset.pid = p.id;
            t.dataset.key = key;
            return labelled(note, t);
          };
          return h('details', {}, h('summary', { class: 'tiny' }, p.label),
            h('div', { style: 'display:flex;flex-direction:column;gap:10px;padding:10px 0' },
              area('busy', 'busy — 보이면 주입 금지'),
              area('idle', 'idle — 보이면 완료로 판단'),
              area('question', 'question — 확인창'),
              area('limit', 'limit — 사용량 한도'),
            ));
        }),
      )),
  );

  render();
  sheet('설정', body, (dismiss) => h('div', { class: 'foot' },
    h('button', { class: 'btn', onclick: dismiss }, '취소'),
    h('button', {
      class: 'btn filled',
      onclick: async () => {
        const overrides = {};
        for (const t of document.querySelectorAll('textarea[data-pid]')) {
          const lines = t.value.split('\n').map((x) => x.trim()).filter(Boolean);
          if (!lines.length) continue;
          overrides[t.dataset.pid] = { ...(overrides[t.dataset.pid] || {}), [t.dataset.key]: lines };
        }
        await setConfig({
          appearance: draft.appearance,
          cooldownMs: draft.cooldownMs,
          composerAgent: draft.composerAgent,
          composerCommand: draft.composerCommand || '',
          composerBudgetUsd: draft.composerBudgetUsd || 0,
          quietMs: draft.quietMs,
          onQuestion: draft.onQuestion,
          launcherHotkey: draft.launcherHotkey,
          overlayHotkey: draft.overlayHotkey,
          overrides,
        });
        dismiss();
      },
    }, '저장'),
  ));
}

function hotkeyRow(label, key, draft) {
  const inp = h('input', { class: 'input mono', style: 'width:170px;text-align:center' });
  inp.value = draft[key] || '';
  inp.addEventListener('change', () => { draft[key] = inp.value.trim(); });
  return h('div', { class: 'item' }, h('span', { class: 'k grow' }, label), inp);
}

function nearest(options, n) {
  const vals = options.map(([v]) => v);
  return vals.includes(n) ? n : vals.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
}

async function setConfig(patch) {
  state.config = await cmd({ cmd: 'config', patch });
  if (view === 'overlay') buildOverlay();
  else { buildMain(); if (state.activeId) selectSession(state.activeId); }
}

// ---------------------------------------------------------------- overlay

function buildOverlay() {
  fill(document.getElementById('root'),
    h('div', { class: 'hover' },
      h('div', { class: 'bar' },
        h('span', { class: 'wordmark grow' }, 'AutoDev'),
        h('span', { class: 'tiny dim', id: 'overlay-count' }, ''),
        toggleEl(state.config.master, (v) => setConfig({ master: v }), true),
        h('button', { class: 'icon-btn', title: '새 세션', onclick: () => cmd({ cmd: 'openSheet', cwd: '' }) }, icon('plus', 15)),
        h('button', { class: 'icon-btn', title: '창 열기', onclick: () => cmd({ cmd: 'show' }) }, icon('expand', 15)),
        h('button', { class: 'icon-btn', title: '숨기기', onclick: () => cmd({ cmd: 'overlay', show: false }) }, icon('close', 15)),
      ),
      h('div', { class: 'scroll', id: 'overlay-list' }),
    ),
  );
  document.getElementById('root').className = 'overlay';
  renderOverlayList();
}

/**
 * One row per session: what it is doing, and the two things worth doing to it
 * without opening the window.
 *
 * The point of the panel is glanceability, so the row leads with state and
 * time rather than a name you already know. Actions stay hidden until the
 * pointer is on the row — an always-on-top panel full of buttons is a panel
 * you end up hiding.
 */
function renderOverlayList() {
  const list = document.getElementById('overlay-list');
  if (!list) return;

  const count = document.getElementById('overlay-count');
  if (count) {
    const live = state.sessions.filter((x) => x.autopilot && !x.paused && !x.exited).length;
    count.textContent = state.sessions.length ? `${live}/${state.sessions.length}` : '';
  }

  if (!state.sessions.length) {
    fill(list, h('div', { style: 'padding:22px 12px;text-align:center' },
      h('div', { class: 'tiny dim', style: 'margin-bottom:10px' }, '실행 중인 세션이 없습니다'),
      h('button', { class: 'btn filled', onclick: () => cmd({ cmd: 'show' }) }, '창 열기')));
    fitOverlay();
    return;
  }

  fill(list, state.sessions.map((s) => {
    const sub = [
      statusText(s),
      `${s.injections}회`,
      s.lastInjectAt && relTime(s.lastInjectAt),
      waitLabel(s),
    ].filter(Boolean).join(' · ');

    return h('div', {
      class: `o-row${s.id === state.activeId ? ' on' : ''}`,
      title: s.cwd,
      // Clicking a row opens that session in the window — the panel is a way
      // in, not a dead end.
      onclick: () => { cmd({ cmd: 'show' }); cmd({ cmd: 'select', id: s.id }); },
    },
      h('span', { class: dotClass(s) }),
      h('div', { class: 'grow' },
        h('div', { class: 'ellipsis' }, s.name),
        h('div', { class: 'tiny dim ellipsis' }, sub),
      ),
      h('div', { class: 'o-actions' },
        s.exited
          ? h('button', {
              class: 'icon-btn', title: '다시 실행',
              onclick: (e) => { e.stopPropagation(); cmd({ cmd: 'restart', id: s.id }); },
            }, icon('restart', 14))
          : h('button', {
              class: 'icon-btn', title: '지금 주입',
              onclick: (e) => { e.stopPropagation(); cmd({ cmd: 'inject', id: s.id, text: s.prompts[0] || '' }); },
            }, icon('bolt', 14)),
        h('button', {
          class: 'icon-btn', title: '중단',
          onclick: (e) => { e.stopPropagation(); cmd({ cmd: 'stop', id: s.id }); },
        }, icon('stop', 13)),
      ),
      toggleEl(s.autopilot, (v) => cmd({ cmd: 'update', id: s.id, patch: { autopilot: v } }), true),
    );
  }));
  fitOverlay();
}

/**
 * Ask the main process to shrink-wrap the panel around its content.
 *
 * The panel stretches to fill its window, so measuring the panel itself only
 * reports the window height back. Summing the rows is the one measurement
 * that does not depend on the current size.
 */
function fitOverlay() {
  requestAnimationFrame(() => {
    const bar = document.querySelector('.hover .bar');
    const list = document.getElementById('overlay-list');
    if (!bar || !list) return;
    const rows = [...list.children].reduce((a, el) => a + el.offsetHeight, 0);
    const listPad = 12;
    const windowPad = 20;
    cmd({ cmd: 'overlayHeight', height: bar.offsetHeight + rows + listPad + windowPad });
  });
}


// ---------------------------------------------------------------- launcher

/**
 * Spotlight-style palette: type a few letters of a folder, press return, the
 * run starts. This is the terminal's speed without a terminal — the whole
 * point is that it takes one keystroke to reach and one to commit.
 */
const launcher = { items: [], filtered: [], index: 0, query: '' };

function buildLauncher() {
  const field = h('input', {
    class: 'lq',
    id: 'lq',
    placeholder: '폴더 이름을 입력하거나 경로를 붙여넣으세요',
    spellcheck: 'false',
  });
  field.addEventListener('input', () => { launcher.query = field.value; filterLauncher(); });
  field.addEventListener('keydown', onLauncherKey);

  fill(document.getElementById('root'),
    h('div', { class: 'palette' },
      h('div', { class: 'lq-row' }, h('span', { class: 'lq-glyph' }, icon('search', 21)), field),
      h('div', { class: 'lq-list', id: 'lq-list' }),
      h('div', { class: 'lq-hint' },
        h('span', {}, h('kbd', {}, '↩'), ' 시작'),
        h('span', {}, h('kbd', {}, '⇧'), h('kbd', {}, '↩'), ' 옵션 · 세션 추가'),
        h('span', {}, h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' 이동'),
        h('span', {}, h('kbd', {}, 'esc'), ' 닫기'),
      ),
    ),
  );
  document.getElementById('root').className = 'launcher';
}

async function refreshLauncher(seed) {
  launcher.items = await cmd({ cmd: 'quickList' });
  launcher.query = seed || '';
  const field = document.getElementById('lq');
  if (field) { field.value = launcher.query; field.focus(); field.select(); }
  filterLauncher();
}

/** Subsequence match, so "efi" finds "elephantfish". */
function fuzzy(needle, hay) {
  if (!needle) return true;
  const n = needle.toLowerCase();
  const t = hay.toLowerCase();
  let i = 0;
  for (const ch of t) if (ch === n[i] && ++i === n.length) return true;
  return false;
}

function looksLikePath(q) {
  return /^([a-zA-Z]:[\\/]|[\\/]|~[\\/])/.test(q.trim());
}

function filterLauncher() {
  const q = launcher.query.trim();
  launcher.filtered = launcher.items.filter((it) =>
    fuzzy(q, it.name || '') || fuzzy(q, it.cwd || ''));
  if (looksLikePath(q) && !launcher.filtered.some((it) => it.cwd === q)) {
    launcher.filtered.unshift({ kind: 'path', cwd: q, name: q.split(/[\\/]/).filter(Boolean).pop() || q });
  }
  launcher.index = 0;
  renderLauncherList();
}

function renderLauncherList() {
  const list = document.getElementById('lq-list');
  if (!list) return;
  if (!launcher.filtered.length) {
    fill(list, h('div', { class: 'lq-none' },
      launcher.query ? '일치하는 폴더가 없습니다 — 전체 경로를 붙여넣어 보세요' : '아직 실행한 폴더가 없습니다'));
    fitLauncher();
    return;
  }
  fill(list, launcher.filtered.slice(0, 7).map((it, i) =>
    h('div', {
      class: `lq-item${i === launcher.index ? ' on' : ''}`,
      onmousemove: () => { if (launcher.index !== i) { launcher.index = i; renderLauncherList(); } },
      onclick: () => runLauncher(false),
    },
      h('span', { class: 'lq-icon' },
        it.kind === 'running' ? h('span', { class: 'status-dot idle' }) : icon('folder', 16)),
      h('div', { class: 'grow' },
        h('div', { class: 'ellipsis' }, it.name),
        h('div', { class: 'tiny dim ellipsis mono' }, it.cwd),
      ),
      h('span', { class: 'lq-tag' },
        it.kind === 'running' ? '실행 중' : it.kind === 'path' ? '새 폴더' : (it.prompts && it.prompts[0]) || '최근'),
    )));
  fitLauncher();
}

/** Shrink-wrap the palette around the field, the results and the hint bar. */
function fitLauncher() {
  requestAnimationFrame(() => {
    const q = document.querySelector('.lq-row');
    const list = document.getElementById('lq-list');
    const hint = document.querySelector('.lq-hint');
    if (!q || !list || !hint) return;
    const rows = [...list.children].reduce((a, el) => a + el.offsetHeight, 0);
    const listPad = list.children.length ? 18 : 0;
    cmd({ cmd: 'launcherHeight', height: q.offsetHeight + rows + listPad + hint.offsetHeight + 24 });
  });
}

function onLauncherKey(e) {
  const max = Math.min(launcher.filtered.length, 7);
  if (e.key === 'ArrowDown') { launcher.index = (launcher.index + 1) % Math.max(max, 1); renderLauncherList(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { launcher.index = (launcher.index - 1 + max) % Math.max(max, 1); renderLauncherList(); e.preventDefault(); }
  else if (e.key === 'Enter') { runLauncher(e.shiftKey); e.preventDefault(); }
  else if (e.key === 'Escape') { cmd({ cmd: 'launcher', show: false }); e.preventDefault(); }
}

/**
 * Return starts immediately with what the folder was last run with.
 * Shift+Return opens the full sheet for anything that needs a decision — and
 * a folder we have never seen always takes that path, since there is nothing
 * to remember.
 */
async function runLauncher(withOptions) {
  const it = launcher.filtered[launcher.index];
  if (!it) return;
  if (withOptions || it.kind === 'path') {
    await cmd({ cmd: 'launcher', show: false });
    await cmd({ cmd: 'openSheet', cwd: it.cwd });
    return;
  }
  await cmd({ cmd: 'quickStart', cwd: it.cwd });
}


/**
 * Keyboard shortcuts.
 *
 * A tool you leave running is a tool you come back to briefly — the common
 * moves should not need the mouse. Bindings mirror the Mac conventions the
 * rest of the UI borrows.
 */
function bindKeys() {
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    const sheetOpen = !!document.querySelector('.scrim');

    if (e.key === 'Escape' && !sheetOpen) {
      document.querySelectorAll('.menu').forEach((m) => m.remove());
      return;
    }
    if (!mod) {
      // Space toggles the selected session's autopilot — the one control you
      // reach for most — but never while typing into a field.
      if (e.code === 'Space' && !typing && !sheetOpen) {
        const s = byId(state.activeId);
        if (s) {
          cmd({ cmd: 'update', id: s.id, patch: { autopilot: !s.autopilot } });
          e.preventDefault();
        }
      }
      return;
    }

    if (e.key === 'n') { openNewSheet(); e.preventDefault(); }
    else if (e.key === ',') { openSettingsSheet(); e.preventDefault(); }
    else if (e.key === 'k') { cmd({ cmd: 'launcher', show: true }); e.preventDefault(); }
    else if (e.key === 'w') { cmd({ cmd: 'win', action: 'close' }); e.preventDefault(); }
    else if (e.key === '.') {
      const s = byId(state.activeId);
      if (s) { cmd({ cmd: 'stop', id: s.id }); e.preventDefault(); }
    } else if (e.key === 'Enter') {
      const s = byId(state.activeId);
      if (s && !s.exited) { injectNow(s); e.preventDefault(); }
    } else if (/^[1-9]$/.test(e.key)) {
      const s = state.sessions[Number(e.key) - 1];
      if (s) { selectSession(s.id); e.preventDefault(); }
    }
  });
}

// ------------------------------------------------------------------ wiring

async function boot() {
  state.config = await cmd({ cmd: 'config' });
  state.profiles = await cmd({ cmd: 'profiles' });
  state.sessions = await cmd({ cmd: 'list' });
  if (!state.activeId && state.sessions.length) state.activeId = state.sessions[0].id;

  if (view === 'launcher') {
    buildLauncher();
    await refreshLauncher();
    api.onLauncherOpen((seed) => refreshLauncher(seed));
    return;
  }
  if (view === 'overlay') buildOverlay();
  else { buildMain(); bindKeys(); }

  api.onSheetOpen((cwd) => openNewSheet(cwd));

  api.onList((list) => {
    state.sessions = list;
    if (!byId(state.activeId)) state.activeId = list.length ? list[0].id : null;
    for (const [id, t] of terms) {
      if (!list.some((s) => s.id === id)) { t.term.dispose(); t.el.remove(); terms.delete(id); }
    }
    if (view === 'overlay') renderOverlayList();
    else { renderSidebar(); renderDetail(true); }
  });

  api.onState((snap) => {
    const i = state.sessions.findIndex((s) => s.id === snap.id);
    if (i < 0) state.sessions.push(snap); else state.sessions[i] = snap;
    if (view === 'overlay') renderOverlayList();
    else {
      renderSidebar();
      if (snap.id === state.activeId) {
        // The toolbar too: its primary button is 중단 while the agent is
        // working and 지금 주입 when it is free, so it has to follow the state.
        renderTitlebar(snap);
        renderSettingsGroup(snap);
        renderStatusRow(snap);
      }
    }
  });

  api.onReset((id) => {
    const t = terms.get(id);
    if (t) t.term.reset();
  });

  api.onConfig((c) => { state.config = c; });

  // Relative times go stale on their own; nothing else would repaint them.
  if (view !== 'launcher') {
    setInterval(() => {
      const s = byId(state.activeId);
      if (view === 'main' && s) renderStatusRow(s);
      if (view === 'overlay') renderOverlayList();
    }, 1000);
  }

  api.onSelect((id) => { if (byId(id)) selectSession(id); });

  if (view === 'main') {
    api.onWinFocus((on) => document.body.classList.toggle('unfocused', !on));
    api.onTheme(() => {
      for (const t of terms.values()) t.term.options.theme = termTheme();
    });
  }

  if (view !== 'overlay') {
    api.onData((id, d) => {
      const t = terms.get(id);
      if (t && t.ready) t.term.write(d);
    });
    window.addEventListener('resize', () => { if (state.activeId) showTerm(state.activeId); });

    // Dropping a folder anywhere in the window starts the launcher on it.
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (file && !document.querySelector('.scrim')) openNewSheet(api.pathForFile(file));
    });

    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      for (const t of terms.values()) t.term.options.theme = termTheme();
    });
  }
}

/**
 * A failed boot has to be visible.
 *
 * When `boot()` threw partway through, the window still looked alive — the
 * sidebar and the empty state had already rendered — but nothing was wired to
 * the session events, so the list never updated and no shortcut worked. It
 * looked like an app with nothing running rather than a broken one.
 */
boot().catch((e) => {
  const root = document.getElementById('root');
  if (!root) return;
  root.className = 'main';
  root.style.cssText = 'display:grid;place-items:center;padding:32px;text-align:center';
  fill(root, h('div', {},
    h('div', { style: 'font-size:15px;font-weight:650;margin-bottom:8px' }, '시작하지 못했습니다'),
    h('div', { class: 'tiny dim mono', style: 'white-space:pre-wrap;max-width:560px' },
      String((e && (e.stack || e.message)) || e)),
  ));
});
