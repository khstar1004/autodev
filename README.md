<div align="center">

# AutoDev

**AI 코딩 에이전트가 응답을 끝낸 순간을 감지해서, 다음 프롬프트를 자동으로 넣어주는 데스크탑 앱**

`계속 고도화해`를 10분마다 손으로 치는 대신 — 폴더 하나 지정해놓고 자리를 비우면 됩니다.

<br>

![macOS · Windows · Linux](https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux-1d1d1f?style=flat-square)
![Claude · Codex · Gemini · Aider](https://img.shields.io/badge/Claude%20·%20Codex%20·%20Gemini%20·%20Aider-007AFF?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-44-47848F?style=flat-square)
![License MIT](https://img.shields.io/badge/License-MIT-28C840?style=flat-square)

</div>

<br>

![AutoDev 메인 화면 — 세 개의 세션이 각자 자동 주입을 돌고 있다](docs/screenshots/main-window.png)

<br>

## 이게 뭔가요?

에이전트에게 일을 시켜놓으면 몇 분 뒤에 멈춰 있습니다. 그럼 또 `계속해`를 칩니다.
AutoDev는 **그 반복을 대신합니다.**

|  | |
|---|---|
| ⏱️ **시간 간격이 아닙니다** | 에이전트가 *실제로 응답을 끝냈는지*를 화면으로 판정합니다. 오래 걸리든 빨리 끝나든 낭비가 없습니다 |
| 🗂️ **여러 세션을 동시에** | 폴더별로 각각 다른 프롬프트를 돌립니다. 세션 하나가 막혀도 나머지는 계속 갑니다 |
| 🔔 **막히면 사람을 부릅니다** | 확인창 · 사용량 한도 · 무반응 · 에이전트 종료 — OS 알림이 뜨고, 누르면 그 세션이 열립니다 |
| 🧰 **에이전트를 안 가립니다** | Claude Code · Codex CLI · Gemini CLI · Aider, 그리고 아무 명령어나 |

<br>

## 시작하기

### 1. 설치

```bash
git clone https://github.com/khstar1004/autodev.git
cd autodev
npm install
npm start          # 빌드 후 바로 실행
```

설치본(`.exe` / `.dmg` / `.AppImage`)을 만들려면:

```bash
npm run dist       # → release/AutoDev-Setup-x.y.z.exe
```

터미널에서 `autodev` 명령을 쓰려면 한 번만:

```bash
npm link
```

> **필요한 것**: Node.js 20+ 그리고 **쓰려는 에이전트가 이미 설치되어 있을 것**
> (`claude`, `codex`, `gemini`, `aider` 중 하나 — 설치 안 된 건 앱에서 자동으로 흐려집니다)

<br>

### 2. 세션 만들기 — 세 가지 방법

가장 빠른 것부터.

<br>

#### ⌘ 퀵 런처 — `Ctrl+Alt+Space`

어느 앱에 있든 단축키를 누르면 Spotlight 같은 팔레트가 뜹니다.
폴더 이름 몇 글자를 치고 `↩` — 끝. 그 폴더를 **지난번과 같은 설정으로** 바로 시작합니다.

![퀵 런처 — 폴더를 검색해서 바로 시작한다](docs/screenshots/quick-launcher.png)

- `↩` 시작 · `⇧↩` 옵션 열기 · `↑` `↓` 이동 · `esc` 닫기
- 오른쪽 배지가 상태입니다 — `실행 중`이거나, 그 폴더에서 **마지막에 썼던 프롬프트**
- 처음 보는 폴더는 기억할 게 없으니 자동으로 옵션 시트로 넘어갑니다

<br>

#### ⌨️ 터미널 — `autodev`

이미 그 폴더에 `cd`해 있다면 플래그 없이 한 단어면 됩니다.

```bash
autodev                      # 이 폴더를 지난번 설정 그대로 다시 시작
autodev "테스트 통과시켜"      # 이 폴더를 이 프롬프트로 시작
autodev open                 # 퀵 런처 열기
autodev ls                   # 상태 보기
autodev off all              # 전부 정지
```

앱이 꺼져 있으면 알아서 띄웁니다. 처음 보는 폴더면 앱에서 옵션 시트를 열어줍니다 —
**터미널에서 에이전트 이름이나 플래그를 외울 일이 없습니다.**

<details>
<summary>전체 명령어</summary>

```bash
autodev run [프롬프트]        # 세션 생성 후 자동 주입 시작
    --cwd <path>              #   작업 폴더 (기본: 현재 폴더)
    --agent <cmd>             #   실행 명령 (기본: claude)
    --profile <id>            #   감지 프로파일 (기본: 명령에서 추론)
    --times <n>               #   반복 횟수 (기본: 무한)
    --name <label>            #   세션 이름

autodev ls                    # 세션 목록
autodev on|off [id|all]       # 자동 주입 켜기/끄기
autodev prompt <id> <text>    # 프롬프트 교체
autodev send <id> <text>      # 지금 한 번 주입
autodev kill <id|all>         # 세션 종료
autodev show                  # 창 열기
autodev overlay [on|off]      # 오버레이 토글
```

</details>

<br>

#### 🖱️ 창에서 — 드래그 & 클릭

폴더를 창에 끌어다 놓거나 `+ 새 세션`을 누르면 시트가 열립니다. 전부 클릭입니다.

![새 세션 시트 — 폴더, 에이전트, 시작 방식, 프롬프트, 반복 횟수](docs/screenshots/new-session-sheet.png)

| 항목 | 선택지 | 하는 일 |
|---|---|---|
| **작업 폴더** | 선택 / 드래그 / 최근 목록 | 에이전트가 실행될 곳 |
| **에이전트** | Claude · Codex · Gemini · Aider | **설치 안 된 건 자동으로 흐려집니다** |
| **시작 방식** | 새 대화 / 최근 대화 이어서 | 컨텍스트를 이어받을지 |
| **확인 없이 진행** | 스위치 | 권한 질문에서 안 멈춤 (위험 — 아래 경고 참고) |
| **프롬프트** | 프리셋 칩 또는 직접 입력 | 완료될 때마다 넣을 말 |
| **반복** | 무한 / 10 / 30 / 50회 | 상한 |

무슨 명령이 실행되는지는 시트 아래 `실행: claude` 로 항상 보입니다.
에이전트가 플래그를 바꾸면 거기서 바로 고치면 됩니다.

<br>

## 자리를 비웠을 때

방치용 도구라서 **막혔을 때 사람을 부르는 것**이 본체입니다.

에이전트가 권한을 물으면 AutoDev는 **주입을 멈추고 기다립니다.** 산문을 대화상자에 답해버리면
안 되기 때문입니다. 상태줄 오른쪽에 왜 멈췄는지가 그대로 뜹니다.

![확인창을 만나 자동 주입이 멈춘 세션](docs/screenshots/paused-on-question.png)

이 상황들에서 OS 알림이 뜹니다. **알림을 누르면 그 세션이 바로 열립니다.**

| 상황 | 알림 |
|---|---|
| 확인창에서 멈춤 | 확인이 필요합니다 — 에이전트가 승인을 기다리는 중 |
| 사용량 한도 | 사용량 한도 — 5:00 PM에 자동 재개 |
| 주입 무반응 | 주입이 먹히지 않습니다 — 화면이 반응하지 않아 멈췄습니다 |
| 에이전트 종료 | 에이전트가 종료됨 — 종료 코드 1 |
| 반복 횟수 소진 | 반복을 마쳤습니다 |

상태줄은 숫자가 아니라 **시간을 먼저** 보여줍니다 — `작업 중 · 주입 5회 · 5분 전 · 7분째`.

<br>

### 오버레이 — `Ctrl+Alt+O`

항상 위에 뜨는 작은 패널. 다른 일을 하면서 곁눈질로 보라고 만들었습니다.
세션 수에 맞춰 크기가 줄었다 늘었다 합니다.

<div align="center">

![오버레이 — 항상 위에 뜨는 상태 패널](docs/screenshots/overlay.png)

</div>

창을 닫아도 트레이에 남아 자동 주입은 계속 돕니다.
트레이 메뉴의 `Start again in ▸`에는 최근 폴더가 쌓여서 클릭 한 번으로 재시작됩니다.

<br>

## 단축키

| 키 | 동작 |
|---|---|
| `Ctrl+Alt+Space` | 퀵 런처 **(전역)** |
| `Ctrl+Alt+O` | 오버레이 **(전역)** |
| `⌘K` / `Ctrl+K` | 퀵 런처 |
| `⌘N` | 새 세션 |
| `⌘,` | 설정 |
| `⌘↩` | 지금 주입 |
| `⌘1`–`⌘9` | 세션 전환 |
| `⌘W` | 창 닫기 (트레이에 남아 계속 돕니다) |
| `Space` | 선택한 세션 자동 주입 on/off |
| `Esc` | 시트 · 메뉴 닫기 |

<br>

## 완료 감지는 어떻게 하나요

터미널 출력을 그대로 grep하면 스피너·진행바 리렌더 때문에 쓰레기가 나옵니다.
그래서 PTY 바이트를 **`@xterm/headless`에 먹여 실제 화면 버퍼를 재구성**하고,
**사람이 보는 것과 같은 화면**을 판정합니다.

한 세션은 250ms마다 이렇게 분류됩니다 (`src/main/detector.js`):

| 상태 | 조건 | 주입? |
|---|---|---|
| `limited` | 사용량 한도 메시지 | ✗ — 리셋 시각을 파싱해 그때까지 자동 대기 |
| `busy` | `esc to interrupt` 같은 작업 표시가 화면에 있음 | ✗ |
| `question` | 권한 · 승인 확인창 | ✗ — 산문을 대화상자에 답하게 되므로 |
| `shell` | 마지막 줄이 셸 프롬프트 (= 에이전트가 죽음) | ✗ — **텍스트가 셸 명령으로 실행됨** |
| `idle` | 입력창 복귀 **+ N ms 무음** | ✓ |

`busy`가 `idle`보다 우선합니다. 응답을 스트리밍하는 중에도 입력창 박스는 그려져 있는
에이전트가 많기 때문입니다.

주입 자체에도 안전장치가 걸려 있습니다.

- **엣지 트리거** — `idle`에 *새로* 진입해야 주입합니다. 계속 idle이라고 연타하지 않습니다
- **쿨다운** — 두 주입 사이 최소 간격
- **무반응 감지** — 주입 후 화면이 안 움직이면 세션을 세우고 알립니다
- **에이전트 종료 = 정지** — 에이전트가 PTY의 주 프로세스라서, 종료되면 자동 주입이 꺼집니다
- **bracketed paste** — `/`로 시작하는 프롬프트가 슬래시 메뉴를 여는 걸 막습니다

<br>

### 감지가 어긋나면

에이전트가 화면 문구를 바꾸는 일은 자주 있습니다. 그럴 땐 **설정 → 고급 — 감지 패턴 직접 손보기**에서
`busy` / `idle` / `question` / `limit` 정규식만 갈아끼우면 됩니다. **코드 수정이나 재빌드가 필요 없습니다.**

<br>

## 설정

![설정 — 외관, 완료 판정 감도, 확인창 정책, 단축키](docs/screenshots/settings.png)

| 항목 | 기본값 | 의미 |
|---|---|---|
| **외관** | 시스템 | 시스템 / 라이트 / 다크 |
| **완료 판정 감도** | 보통 (1500ms) | 이만큼 조용해야 완료로 인정. 오탐이 나면 느긋하게 |
| **확인창을 만나면** | 멈춤 | 자동 승인 / 무시로 바꿀 수 있음 |
| **퀵 런처 단축키** | `Control+Alt+Space` | |
| **오버레이 단축키** | `Control+Alt+O` | |

`%APPDATA%/AutoDev/config.json` (macOS는 `~/Library/Application Support/AutoDev/`)에 저장됩니다.

> [!WARNING]
> **`확인 없이 진행`이나 `확인창 → 자동 승인`을 켜면 에이전트의 권한 요청을 전부 통과시킵니다.**
> 무인 실행에는 편하지만 그만큼 위험합니다. **되돌릴 수 있는 저장소에서만** 쓰세요.

<br>

## 다크 모드

![다크 모드](docs/screenshots/dark-mode.png)

<br>

## 왜 직접 만들었나

기존 도구를 먼저 뒤졌고, 이 조합을 만족하는 게 없었습니다.

| 도구 | 왜 안 맞나 |
|---|---|
| Claude Code `/loop` | 세션 종속 · 단일 세션, Codex/Gemini엔 없음 |
| [prompt-scheduler/cli](https://github.com/prompt-scheduler/cli) | tmux 필수 → Windows 불가, GUI 없음 |
| [claude-scheduler](https://github.com/nicholasjackson/claude-scheduler) | 헤드리스 `claude -p` → 대화형 세션에 못 넣음 |
| [claude-code-scheduler](https://github.com/jshchnz/claude-code-scheduler) | OS 스케줄러로 매번 새 세션 = 컨텍스트 소실 |
| [ccmanager](https://github.com/kbwo/ccmanager) / [claude-squad](https://github.com/smtg-ai/claude-squad) | 다중 세션 *관리*만, 반복 주입 기능 없음 |

전부 **시간 간격** 기반이거나 **세션을 새로 띄웁니다.**
"응답이 끝나면 넣는다"를 하는 건 없었습니다.

<br>

## 개발

```bash
npm install
npm start        # 빌드 후 실행
npm run dev      # 렌더러 watch 빌드
npm test         # 판정 로직 + 실제 PTY 통합 테스트
npm link         # autodev 명령 등록
npm run dist     # 설치본 빌드 → release/AutoDev-Setup-x.y.z.exe
```

`test/detector.test.js`는 판정 로직을 순수 함수로 검증하고,
`test/integration.js`는 진짜 PTY에 가짜 에이전트(`test/fake-agent.js`)를 띄워
**완료 감지 → 주입 → 프롬프트 순환 → 에이전트 종료 시 정지**까지 확인합니다.

`scripts/dist.mjs`는 프로젝트 밖에서 스테이징합니다. 에디터 인덱서나 실시간 백신이
방금 풀린 파일을 물고 있으면 electron-builder가 `EBUSY`로 죽기 때문입니다.

<br>

### 구조

```
src/main/
  detector.js        화면 텍스트 → 상태 분류 (순수 함수, 테스트 대상)
  profiles.js        에이전트별 감지 정규식 + 실행 레시피 + 사용자 재정의
  session.js         PTY + headless 화면 미러 + 주입 제어 루프(tick)
  manager.js         전체 세션을 타이머 하나로 구동 + 폴더 히스토리
  index.js           메인 창 · 오버레이 · 퀵 런처 · 트레이 · 단축키 · 명령 라우터
  control-server.js  로컬 named pipe (JSON lines)
src/renderer/        xterm 터미널 · 시트 · 퀵 런처 (프레임워크 없음)
src/cli/             같은 제어 채널을 쓰는 얇은 CLI
```

창 UI · 퀵 런처 · CLI가 **같은 명령 어휘**를 씁니다 (`src/main/index.js`의 `command()`).
그래서 어느 입구로 들어오든 동작이 갈리지 않습니다.

<br>

## 디자인 — macOS를 그대로

창 자체가 macOS 창입니다. Windows 캡션 버튼을 버리고 **프레임리스 + 트래픽 라이트**로 갔습니다.

- 좌상단 신호등 12pt · 8pt 간격 · `#FF5F57` `#FEBC2E` `#28C840`.
  호버하면 클러스터 전체에 글리프가 뜨고, 창이 포커스를 잃으면 한꺼번에 회색으로 죽습니다
- 사이드바는 acrylic 위 반투명 (Finder/Mail vibrancy) + 11pt 그룹 헤더
- 시트는 타이틀바에서 내려오고, 액션 버튼은 우측 정렬

HIG 수치를 그대로 적용했습니다.

| 요소 | 값 |
|---|---|
| 본문 / 보조 라벨 | 13pt / 11pt |
| 창 제목 · 시트 제목 | 15pt · 17pt semibold |
| 푸시 버튼 | 28pt 높이, 반경 6px |
| 시트 · 그룹 인셋 리스트 · 팝오버 | 12px · 10px · 12px |
| 강조색 | systemBlue `#007AFF` / 다크 `#0A84FF` |
| 상태색 | systemGreen · systemOrange · systemRed |
| 컨트롤 채움 | 라이트 `#FFF`, 다크 `rgba(255,255,255,.11)` — macOS 다크 버튼은 배경보다 **밝습니다** |
| 라벨 · 채움 · 구분선 | `labelColor` 3단계, `quaternaryFill`, `separatorColor` |

세그먼티드 컨트롤 · 스위치 · 그룹 리스트 · 시트 · Spotlight 팔레트 모두 macOS 컴포넌트입니다.

<details>
<summary><b>폰트와 아이콘 — 여기만 그대로 못 가져왔습니다</b></summary>

<br>

Apple의 SF Pro / SF Symbols 라이선스는 사용 범위를 *Apple 플랫폼용 UI 제작*으로 한정합니다.
Windows 빌드에 바이너리를 동봉하면 위반이라 그렇게 하지 않았습니다. 대신:

- **폰트 스택이 `-apple-system → SF Pro`를 먼저 요청합니다.** macOS에서 열면 진짜 SF가 잡히고,
  Windows에서도 사용자가 [Apple 배포처](https://developer.apple.com/kr/design/resources/)에서
  SF Pro를 직접 설치하면 앱이 자동으로 그걸 씁니다 — 재배포가 아니라 로컬 설치본 사용이라 문제없습니다
- 설치돼 있지 않으면 번들된 OFL 대체가 잡힙니다:
  **Inter**(라틴, SF Pro 최근접) + **Pretendard**(한글, Apple SD Gothic Neo 대응 설계)
- 아이콘은 SF Symbols와 같은 드로잉 규칙(24pt 광학 박스, 1.7 스트로크, 라운드 터미널)으로
  직접 그린 인라인 SVG입니다 (`src/renderer/app.js`의 `GLYPHS`)

</details>

<br>

## 라이선스

MIT. 번들된 폰트는 SIL OFL 1.1 (Inter, Pretendard).
