# herdr-voice-mcp

Claude 앱(claude.ai 웹·데스크톱·모바일, 음성 모드 포함)의 **커스텀 커넥터**로 [herdr](https://herdr.dev) 안의 코딩 에이전트(Claude Code, Codex 등)를 말로 확인하고, 지시하고, 스페이스·탭·칸을 정리하는 원격 MCP 서버입니다.

```
Claude 앱 ──https──> https://<공개 주소>/mcp/<토큰>
                      │  Tailscale Funnel(443) 또는 Cloudflare Tunnel
                      ▼
               127.0.0.1:8791  herdr-voice-mcp (이 저장소, launchd 로 상시 실행)
                      │  herdr CLI
                      ▼
               herdr 안의 에이전트들
```

- 서버는 **macOS** 에서 돕니다(launchd·`~/Library/Logs` 사용). 윈도우 PC 는 서버를 돌리지 않고, 맥 herdr 에 등록한 원격 머신(`herdr --machine`)으로만 다룰 수 있습니다(선택 기능).
- 서버는 127.0.0.1 에만 열립니다. 바깥에서는 https 터널 주소 + 64자 토큰 경로로만 들어옵니다.

설치는 **[docs/INSTALL.md](docs/INSTALL.md)** 를 처음부터 끝까지 따라 하세요. 막히면 **[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)**.

## 빠른 설치 요약 (macOS)

```bash
# 0) 준비물: Node 20 이상, herdr 0.9.5 이상(Herdr TUI), Tailscale 또는 cloudflared
curl -fsSL https://herdr.dev/install.sh | sh          # herdr TUI 설치(~/.local/bin/herdr)
# 1) 받기
git clone https://github.com/truth0530/herdr-voice-mcp.git ~/herdr-voice-mcp
cd ~/herdr-voice-mcp && npm ci
npm test                                               # 시험 전부 통과해야 함(가짜 herdr 사용)
# 2) 설정(토큰은 화면에 찍히지 않음). 처음에는 조회만 켜진다. 지시 보내기·화면 조작은 써 본 뒤 --allow-prompt true 로 켠다
node scripts/setup-config.mjs
# 3) 상시 실행 + 점검
node scripts/install-launchd.mjs
node scripts/check.mjs
# 4) 공개 https 주소(둘 중 하나)
tailscale funnel --bg 8791                             # → https://<기기>.<tailnet>.ts.net
#    또는 Cloudflare 이름 있는 터널(docs/INSTALL.md 5-B)
# 5) 커넥터 주소를 클립보드로
node scripts/show-url.mjs https://<공개 주소>
# 6) claude.ai → 설정 → 커넥터 → 커스텀 커넥터 추가 → 이름 + URL 붙여 넣기(인증 칸은 비움)
```

## 도구

`allowPrompt` 는 지시 보내기와 화면 조작 도구 전체의 스위치입니다. 설정 파일에 JSON 불리언 `true` 로 씁니다(문자열 `"true"` 도 받아 주지만 시작 로그에 경고가 남습니다). 바꾼 뒤에는 서버를 재시작해야 합니다.

### 기본 도구 (herdr 만 있으면 됨)

| 도구 | 하는 일 | 켜지는 조건 |
|---|---|---|
| `standup` | 모든 에이전트 진행 현황을 상태별로 요약 | 항상 |
| `needs_me` | 승인·답변을 기다리는 칸, 끝났고 아직 안 본 칸 | 항상 |
| `wait_needs_me` | 끝나거나 승인 대기가 될 때까지 기다렸다 알림(최대 90초씩, 분 단위로 이어서) | 항상 |
| `watch_realtime` | `wait_needs_me` 와 같음. "실시간 감시"로 바로 찾도록 붙인 이름 | 항상 |
| `read_agent` | 맥 에이전트는 마지막 답 전체 + 화면 끝부분. `source=last`(마지막 답만), `source=history`(대화 기록, `skip` 으로 더 앞), 잘리면 결과 끝에 이어 읽는 법을 적음 | 항상 |
| `open_items` | 남은 일·결정 대기 목록(add/done/list/clear). 목록이 있으면 다른 도구 결과 끝에 붙고, 20분 넘게 쉬었다 오면 이어 할지 묻게 함. 12시간 지나면 자동 정리. `~/.local/state/herdr-voice-mcp/open_items.json` | 항상 (`"openItems": { "enabled": false }` 로 끔) |
| `prompt_agent` | 에이전트에게 지시 보내기 | 항상 등록, `allowPrompt=true` 일 때만 실제로 보냄 |
| `space_map` | 스페이스 안의 탭·칸 구조와 좌표 | `allowPrompt=true` |
| `pane_screen` | 칸 화면 읽기(에이전트 없는 터미널도) | `allowPrompt=true` |
| `show_space` | 맥에 띄운 herdr 화면을 다른 스페이스·탭·칸으로 | `allowPrompt=true` |
| `space_open` / `tab_open` / `pane_split` | 스페이스·탭·칸 만들기(에이전트 같이 띄우기) | `allowPrompt=true` |
| `pane_label` | 칸 이름 붙이기(`좌표 스페이스 도구 설명`) | `allowPrompt=true` |
| `herdr_rename` | 스페이스·탭 이름 바꾸기 | `allowPrompt=true` |
| `pane_arrange` | 칸 확대·크기·자리 바꾸기·옮기기 | `allowPrompt=true` |
| `agent_stop` / `agent_open` | 작업 중인 에이전트 멈추기(Esc) / 빈 칸에 claude·codex·agy 켜기 | `allowPrompt=true` |
| `close_check` → `close_run` | 칸·탭·스페이스 닫기(2단계, 확인번호) | `allowPrompt=true` |
| `refresh_check` → `refresh_run`, `refresh_status` | 옛 버전 Claude Code 칸을 `/restart` 로 새로고침 | `allowPrompt=true` |
| `listen_typed` | 통화 중 채팅: `node voice-chat.mjs` 를 띄운 칸에 친 글을 받기 | `allowPrompt=true` |

## 음성 규칙(시크릿 대화에서도 적용)

Claude 메모리에 기대지 않도록 규칙을 서버 설명(`instructions`)·도구 설명·도구 결과(`standup`·`needs_me` 끝 한 줄)에 함께 넣는다: ① 도구가 없다고 하기 전에 도구 목록부터 찾기(실시간 감시는 `watch_realtime`) ② 잘린 출력은 이어 읽기 ③ 문제·결정 필요 항목을 먼저 말하고 묻기 ④ 남은 항목을 다시 꺼내 말하기(`open_items`) ⑤ 응답이 없으면 되묻지 않고 스스로 확인하기(지시를 두 번 보내지 않음) ⑥ 지난 소식을 새 소식처럼 말하지 않기 ⑦ 지시는 말한 만큼만 전하기 ⑧ 다른 칸 소식은 필요한 것만 전하기. 서버 설명은 2,048자 안으로 둔다(그 뒤를 잘라 읽는 앱이 있다고 알려져 있다).

`allowPrompt=true` 이고 선택 기능이 모두 꺼져 있으면 24개, `allowPrompt=false` 이면 7개가 보입니다.

### 선택 기능 (추가 프로그램 필요, 모두 기본 꺼짐)

| 도구 | 필요한 것 | 켜는 설정 |
|---|---|---|
| `pane_question`, `pane_progress`, `pane_documents`, `usage`, `open_on_phone` | 로컬 [Ovis](https://github.com/devswha/ovis) 서버(`127.0.0.1:7317`, herdr 칸 대화를 읽는 웹 UI) | `"ovis": { "enabled": true }` |
| `approval_check` → `approval_press` | 위 Ovis + `allowPrompt=true` | `ovis.enabled` (끄려면 `approve.enabled: false`) |
| `sleep_status` (`sleep_extend`, `sleep_stop`) | 잠자기 방지 앱 lidguard | `"lidguard": { "enabled": true }` (+ `allowSleepExtend`, `allowSleepStop`) |
| `wifi` | lidguard 의 `--net` 명령 | `lidguard.enabled` + `"allowWifi": true`, `lidguard.path` |
| 추가 모듈의 도구 | 따로 받은 추가 모듈 폴더([docs/EXTENSIONS.md](docs/EXTENSIONS.md)) | `"extensions": ["<폴더>"]` |
| 원격 herdr(`home:` 접두사) | `herdr machine add` 로 등록한 원격 머신 | `"windowsHome": { "enabled": true, "machine": "<머신 이름>" }` |
| 읽기 전용 주소 `/ro/<roToken>` | 없음 | `roToken`(32자 이상, token 과 다름) |

없는 프로그램의 기능은 켜지 마세요. 켜 두면 도구는 보이지만 부를 때마다 실패합니다.

## 설정 파일

위치: `~/.config/herdr-voice-mcp/config.json` (권한 600). 다른 곳에 두려면 환경 변수 `HERDR_VOICE_CONFIG`. 예시는 [config.example.json](config.example.json).

| 키 | 기본값 | 뜻 |
|---|---|---|
| `token` | (필수, 32자 이상) | URL 경로 토큰. `scripts/setup-config.mjs` 가 만듦 |
| `port` | 8791 | 127.0.0.1 에서 받을 포트 |
| `allowPrompt` | false | 지시 보내기·화면 조작 도구 |
| `markPromptAgentNonDestructive` | false | 지시 보내기의 승인 창 줄이기. 위험이 있으니 [아래](#지시를-보낼-때마다-승인-창이-뜰-때)를 먼저 읽을 것 |
| `herdrPath` | `~/.local/bin/herdr` → `/opt/homebrew/bin/herdr` → `/usr/local/bin/herdr` 중 있는 것 | herdr 실행 파일 |
| `projectRoots` | `[사용자 홈]` | `space_open` 이 폴더 이름으로 찾을 기준 폴더들(첫 번째가 기본 작업 폴더). `~` 사용 가능 |
| `refresh` / `notice` / `focus` / `layout` / `typed` `.enabled` | true | 기본 도구 묶음을 하나씩 끄기 |
| `standupBudgetMs`, `readBudgetMs` | 4000 | 응답 시간 한도(음성 커넥터 여유를 위해 4초 상한) |

## 지시를 보낼 때마다 승인 창이 뜰 때

먼저 claude.ai 의 커넥터 → 이 커넥터 → 도구 권한에서 `prompt_agent` 를 "항상 허용"으로 바꿔 봅니다. 그래도 매번 묻고 "한 번만 허용"만 나오면 아래 설정을 쓸 수 있습니다.

지시 보내기 도구(`prompt_agent`)는 "되돌리기 어려운 작업"(MCP `destructiveHint: true`)으로 표시돼 있습니다. 보낸 지시가
파일 삭제나 배포로 이어질 수 있어서입니다. Claude 앱은 이렇게 표시된 도구에 "한 번만 허용"만 보여 주고 매번 물을 수 있습니다.
설정 `markPromptAgentNonDestructive`(기본 `false`)를 켜면 이 도구 하나만 `destructiveHint: false`로 알립니다. 쓰기 도구라는
표시(`readOnlyHint: false`)와 다른 도구의 표시는 바뀌지 않습니다.

**위험을 이해한 사람만 켜세요.** 승인 창이 사라지면 음성이 잘못 알아들은 말이나, 다른 에이전트 화면 속 문장에 속은 지시가
사람이 막을 틈 없이 그대로 실행될 수 있습니다. 파일 삭제, 배포, 메시지 발송도 포함됩니다. Claude에게 문장을 먼저 읽고 확인받으라는
안내는 남지만, 강제로 막아 주지는 못합니다.

```bash
node scripts/setup-config.mjs --mark-prompt-agent-non-destructive true
launchctl kickstart -k gui/$(id -u)/com.local.herdr-voice-mcp
node scripts/check.mjs                 # prompt_agent: destructiveHint=false
```
그 뒤 claude.ai 커넥터에서 도구 목록을 새로고침하고, `prompt_agent` 를 "항상 허용"으로 둔 뒤 새 대화에서 시험합니다. 끄려면 `false` 로 바꾸고 같은 순서를 거칩니다.

**효과는 보장되지 않습니다.** 승인 창을 띄울지는 Claude 앱이 정합니다. 글자 대화에서는 줄었다는 보고가 있지만, 안드로이드 음성
모드에서는 `destructiveHint: false`인 도구도 매번 물었다는 보고가 있습니다(2026년 12월, 앱 1.261205.13).

## 보안

- 커넥터 주소(`…/mcp/<토큰>`)는 비밀번호입니다. 새면 `node scripts/setup-config.mjs --new-token` → 서버 재시작 → 커넥터 다시 등록.
- `allowPrompt=true` 이면 주소를 아는 사람이 에이전트에 지시할 수 있습니다. 개인 계정에만 등록하세요(Team/Enterprise 조직 커넥터로 등록하면 조직 멤버도 씁니다).
- 셸 실행, 임의 키 입력, herdr 설정·플러그인 조작은 일부러 넣지 않았습니다. 닫기·승인·새로고침은 확인번호를 받는 2단계입니다.
- 로그(`~/Library/Logs/herdr-voice-mcp.log`)에는 시각·도구 이름·대상 칸·상태·소요 시간만 남고, 토큰·지시 문장·화면 내용은 남지 않습니다.
- 에이전트 화면·대화 기록 속의 비밀값처럼 보이는 문자열(API 키, 토큰, password= 등)은 `[가림]` 으로 바꿔 돌려줍니다.

## 개발

```bash
npm test            # node:test, 가짜 herdr(test/fake-herdr.mjs)로 실제 server.mjs 를 띄워 종단 시험 포함
npm run check       # 떠 있는 서버를 claude.ai 와 같은 방식으로 점검
```

파일: `server.mjs`(HTTP·도구 등록), `machines.mjs`(herdr 실행·원격 머신), `needs.mjs`, `layout.mjs`, `control.mjs`, `focus.mjs`, `refresh.mjs`, `notice.mjs`, `typed.mjs`·`voice-chat.mjs`, `history.mjs`(대화 기록 읽기·비밀값 가림), 선택 기능 `ovis.mjs`·`approve.mjs`·`checkbox.mjs`·`progress.mjs`·`sleep.mjs`·`wifi.mjs`·`extensions.mjs`·`bridge.mjs`.
