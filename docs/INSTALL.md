# 설치 안내 (macOS, 처음부터 끝까지)

이 문서는 사람이 따라 해도 되고, 그 맥의 AI 에이전트(Claude Code 등)에게 "이 문서대로 설치해 줘"라고 맡겨도 되게 썼습니다. **[사용자 직접]** 표시는 브라우저 로그인·권한 허용처럼 사람이 눌러야 하는 단계입니다.

에이전트에게 맡길 때의 규칙:
- 이미 있는 설정(다른 서버, Tailscale Funnel/Serve, Cloudflare 터널, LaunchAgent, 설정 파일)을 바꾸거나 지우기 전에 보여 주고 묻는다.
- 토큰과 커넥터 주소 전체를 화면·채팅·문서에 쓰지 않는다(`show-url.mjs` 는 클립보드로만 보낸다).
- `tailscale funnel reset` 은 다른 서비스까지 끄므로 쓰지 않는다.
- 지시 보내기(`allowPrompt`)는 끈 채로 설치하고, 위험(주소가 새면 남이 에이전트에 지시할 수 있음)을 설명한 뒤 동의를 받아 켠다.
- **[사용자 직접]** 단계는 무엇을 누를지 하나씩 안내하고 답을 기다린다.
- 끝나지 않는 명령(`node server.mjs`, `cloudflared tunnel run` 등)은 백그라운드로 돌린다.

## 0. 현재 상태 확인

```bash
sw_vers -productVersion
node -v                                   # v20 이상이어야 함
command -v herdr || ls ~/.local/bin/herdr
~/.local/bin/herdr --version              # 0.9.5 이상
launchctl print gui/$(id -u)/com.local.herdr-voice-mcp 2>/dev/null | head -5   # 이미 설치돼 있는지
lsof -nP -iTCP:8791 -sTCP:LISTEN          # 8791 을 누가 쓰는지
command -v tailscale cloudflared
```

간단판 voice-to-herdr 를 이미 쓰고 있으면 아래 1~4 를 그대로 하고, 5 대신 [간단판에서 바꾸기](#간단판voice-to-herdr에서-바꾸기) 로 갑니다.

`com.local.herdr-voice-mcp` 가 이미 있고 폴더가 0.15.0 이면 [예전 전체판 폴더에서 바꾸기](#예전-전체판-폴더에서-바꾸기) 만 하면 됩니다.

그 밖에 이미 `com.local.herdr-voice-mcp` 가 있거나 Claude 앱에 같은 용도의 커넥터가 있으면, 새로 설치하기 전에 [TROUBLESHOOTING.md](TROUBLESHOOTING.md) 를 먼저 보세요.

## 1. 준비물

### 1-1. Node.js 20 이상
없으면 `brew install node` 또는 nvm. launchd 에는 `node` 의 **전체 경로**가 들어가므로, nvm 이면 그 버전 폴더가 지워지지 않게 하세요.

### 1-2. herdr (TUI)
```bash
curl -fsSL https://herdr.dev/install.sh | sh     # ~/.local/bin/herdr
~/.local/bin/herdr                               # 한 번 실행해 세션을 띄운다(이후 이 터미널 창은 그대로 둔다)
```
- 이 서버가 쓰는 것은 터미널 프로그램 **herdr**(TUI, `herdr` 명령) 입니다. 이름이 비슷한 데스크톱 앱 Herdr(`hc`, herdr-core)와는 별개이고, 서로 에이전트를 공유하지 않습니다. 에이전트는 반드시 herdr TUI 안의 칸에서 띄워야 보입니다.
- 에이전트 상태(작업 중·승인 대기·완료)를 정확히 받으려면 통합 훅을 설치합니다:
  ```bash
  ~/.local/bin/herdr integration install claude
  ~/.local/bin/herdr integration install codex     # 쓰는 경우
  ~/.local/bin/herdr integration status
  ```
- 확인: 다른 터미널에서 `~/.local/bin/herdr agent list` 가 `{"id":"cli:agent:list","result":{"agents":[…]}}` 모양 JSON 을 돌려줘야 합니다.

### 1-3. 공개 https 주소를 만들 도구 (둘 중 하나)
- **Tailscale Funnel** (도메인 불필요): Tailscale 앱 설치·로그인 **[사용자 직접]**.
- **Cloudflare Tunnel** (내 도메인이 Cloudflare 에 있어야 함): `brew install cloudflared`.

claude.ai 커넥터는 **포트 없는 https(443) 주소만** 연결됩니다. `https://…:8443` 같은 주소, http 주소는 안 됩니다.

## 2. 받기와 시험

```bash
git clone https://github.com/truth0530/herdr-voice-mcp.git ~/herdr-voice-mcp
cd ~/herdr-voice-mcp
npm ci
npm test          # 모두 pass 여야 함. 가짜 herdr 로 돌기 때문에 실제 칸에는 아무것도 보내지 않는다
```

## 3. 설정 파일

```bash
node scripts/setup-config.mjs
# herdr 가 다른 곳에 있으면: --herdr "$(command -v herdr)"
# 폴더 이름으로 스페이스를 열 기준 폴더가 따로 있으면: --project-root ~/Projects
```
- `~/.config/herdr-voice-mcp/config.json` 이 권한 600 으로 생기고, 64자 무작위 토큰이 들어갑니다(화면에 안 찍힘).
- 처음에는 조회만 켜집니다(도구 7개). 음성으로 지시 보내기와 화면 조작(칸·스페이스 이름 바꾸기, 칸 쪼개기 등)까지 쓰려면 7번 검증을 마친 뒤 `node scripts/setup-config.mjs --allow-prompt true` → 서버 재시작 → claude.ai 커넥터 도구 목록 새로고침(도구 24개). 켜면 커넥터 주소를 아는 사람이 에이전트에 지시할 수 있습니다.
- 직접 고칠 때는 `"allowPrompt": true` 처럼 **따옴표 없이** 씁니다. 다른 키는 [config.example.json](../config.example.json) 과 README 의 표 참고. 선택 기능(Ovis, lidguard, 원격 herdr)은 그 프로그램이 있을 때만 켭니다.

## 4. 상시 실행 (LaunchAgent)

```bash
node scripts/install-launchd.mjs --dry-run     # 만들 plist 확인
node scripts/install-launchd.mjs               # ~/Library/LaunchAgents/com.local.herdr-voice-mcp.plist 설치·시작
tail -n 5 ~/Library/Logs/herdr-voice-mcp.log
```
시작 줄이 이렇게 보여야 합니다:
```
… herdr-voice-mcp listening on 127.0.0.1:8791 (allowPrompt=false, markPromptAgentNonDestructive=false, home=off, optional=none, herdr=ok, keepAlive=120000ms)
```
- 지시 보내기를 켰는데도 `allowPrompt=false` 로 보이면 설정 파일 값이나 경로를 다시 확인하고 재시작합니다.
- `herdr=missing` 이면 `setup-config.mjs --herdr <경로>`.

자주 쓰는 명령:
```bash
launchctl kickstart -k gui/$(id -u)/com.local.herdr-voice-mcp    # 재시작(설정을 바꾼 뒤 꼭)
launchctl print gui/$(id -u)/com.local.herdr-voice-mcp | grep -E 'state|pid'
launchctl bootout gui/$(id -u)/com.local.herdr-voice-mcp         # 끄기(다시 켜기: launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.local.herdr-voice-mcp.plist)
lsof -nP -iTCP:8791 -sTCP:LISTEN                                 # 포트를 잡은 PID 가 launchctl print 의 pid 와 같아야 함
```

로컬 점검(아무것도 바꾸지 않음):
```bash
node scripts/check.mjs
```
`구형 initialize`, `구형 tools/list`, `신형 server/discover`, `신형 standup` 이 모두 `OK` 여야 합니다. `구형 space_map` 은 지시 보내기를 켠 뒤에만 나옵니다.

## 5. 공개 https 주소

### 5-A. Tailscale Funnel
```bash
tailscale funnel status                 # 이미 443 을 쓰는 서비스가 있는지 먼저 확인
tailscale funnel --bg 8791              # 처음이면 Funnel 허용 링크가 뜬다 → 브라우저에서 허용 [사용자 직접]
tailscale funnel status                 # https://<기기>.<tailnet>.ts.net (Funnel on) → proxy http://127.0.0.1:8791
```
- 443 을 이미 다른 서비스(예: 다른 음성 서버)가 쓰고 있으면 한 기기의 443 에는 하나만 둘 수 있습니다. 어느 것을 쓸지 정한 뒤 바꾸세요. 끄기: `tailscale funnel --https=443 off`.
- 공개 주소 = `https://<기기>.<tailnet>.ts.net` (포트 없음).

### 5-B. Cloudflare 이름 있는 터널
```bash
cloudflared tunnel login                                  # 브라우저에서 도메인 선택 [사용자 직접]
cloudflared tunnel create herdr-voice                     # ~/.cloudflared/<터널 UUID>.json 생성
cloudflared tunnel route dns herdr-voice voice.<내 도메인>
mkdir -p ~/.config/herdr-voice-tunnel
```
`~/.config/herdr-voice-tunnel/config.yml`:
```yaml
tunnel: <터널 UUID>
credentials-file: /Users/<사용자>/.cloudflared/<터널 UUID>.json
ingress:
  - hostname: voice.<내 도메인>
    service: http://127.0.0.1:8791
  - service: http_status:404
```
상시 실행은 [templates/com.local.herdr-voice-tunnel.plist](../templates/com.local.herdr-voice-tunnel.plist) 의 자리 표시를 채워 `~/Library/LaunchAgents/` 에 두고:
```bash
plutil -lint ~/Library/LaunchAgents/com.local.herdr-voice-tunnel.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.local.herdr-voice-tunnel.plist
```
- 그 호스트 이름 앞에 Cloudflare Access(로그인 관문)를 두지 마세요. claude.ai 는 그 로그인을 통과하지 못합니다. 보호는 URL 토큰이 맡습니다.
- 시험만 할 때는 `cloudflared tunnel --url http://127.0.0.1:8791` (임시 `*.trycloudflare.com` 주소, 실행할 때마다 바뀜).
- Cloudflare 는 응답 없는 요청을 약 100초에 끊습니다. 이 서버의 긴 기다리기 도구는 한 번에 90초 이하로 맞춰져 있습니다.

### 5-C. 바깥에서 점검
```bash
node scripts/check.mjs https://<공개 주소>
```
로컬 점검과 같은 결과여야 합니다. 여기서만 실패하면 터널이 다른 포트(다른 서버)를 가리키고 있는 것입니다.

## 6. claude.ai 커넥터 등록

```bash
node scripts/show-url.mjs https://<공개 주소>    # https://<공개 주소>/mcp/<토큰> 을 클립보드로 복사(화면엔 가림)
```
**[사용자 직접]** claude.ai(웹 또는 데스크톱 앱):
1. 설정 → 커넥터(Connectors) → **커스텀 커넥터 추가**(Add custom connector).
2. 이름: 예) `herdr`. URL: 클립보드 내용 붙여 넣기. 고급 설정(OAuth Client ID/Secret)은 **비워 둡니다**(인증 없음, 토큰이 주소에 들어 있음).
3. 추가 후 커넥터 상세에서 도구 목록이 보이는지 확인합니다. 설정을 바꿔 도구가 늘었으면 도구 목록을 새로고침(또는 커넥터 연결 해제 후 다시 연결)합니다.
4. 도구 권한: 조회 도구는 "항상 허용", 지시·조작 도구는 원하는 대로. "차단(Never)"으로 둔 도구는 Claude 가 부를 수 없습니다.
- 무료 계정은 커스텀 커넥터 1개까지입니다. Team/Enterprise 는 조직 관리자가 커스텀 커넥터를 허용해야 할 수 있습니다.
- 같은 서버를 가리키는 커넥터를 두 개 이상 두지 마세요(어느 쪽이 불리는지 헷갈립니다).

## 7. 검증 — 글자 대화 먼저, 그다음 음성

1. 새 채팅에서 도구(+) 메뉴로 그 커넥터가 켜져 있는지 확인.
2. 글자로: "herdr 진행 상황 알려 줘" → `standup` 결과가 나와야 함.
   여기까지가 조회입니다. 3~5 는 지시 보내기를 켠 뒤에 합니다.
3. "스페이스 구조 보여 줘" → `space_map`.
4. 시험용 칸 하나를 정해 "w1:p2 칸 이름에 테스트 붙여 줘" → `pane_label` (herdr 에서 칸 이름이 바뀌는지 눈으로 확인, 그다음 원래대로).
5. 시험용 에이전트에 "w1:p2 에 '안녕이라고만 답해' 보내 줘" → Claude 가 문장을 복창하면 확인 → `prompt_agent`.
6. 같은 것을 모바일 앱 음성 모드에서. 음성 모드는 쓰기 도구마다 허용 창을 띄울 수 있습니다(설정을 "항상 허용"으로 해도 다시 묻는 경우가 있음). 허용을 누르면 됩니다.
7. 서버 로그에서 claude.ai 호출이 왔는지: `grep Claude-User ~/Library/Logs/herdr-voice-mcp.log | tail -5`.

## 8. (선택) 통화 중 채팅

herdr 칸 하나에서 `node ~/herdr-voice-mcp/voice-chat.mjs` 를 띄워 두고, 음성 Claude 에게 "채팅 모드 켜"라고 하면 그 칸에 친 줄을 `listen_typed` 로 받아 대답합니다.

## 9. (선택) 원격 herdr (윈도우 PC 등)

맥에서 `herdr machine add <ssh 대상> --label windows` 로 등록하고 `herdr --machine windows agent list` 가 되면, 설정에
```json
"windowsHome": { "enabled": true, "machine": "windows", "prefix": "home", "name": "윈도우 PC" }
```
을 넣고 재시작합니다. 원격 에이전트는 `home:w1:p2` 처럼 부릅니다. 화면 조작 도구(space_map 등)는 맥 herdr 만 다룹니다.

## 예전 전체판 폴더에서 바꾸기

2026-12-22 이전에 받은 herdr-voice-mcp 폴더(0.15.0)는 저장소 기록이 달라 `git pull` 로 올릴 수 없습니다. 새 폴더에 받아 서비스만 옮깁니다. 설정 파일(`~/.config/herdr-voice-mcp/config.json`), 토큰, 포트, 공개 주소를 그대로 쓰므로 커넥터는 다시 등록하지 않습니다.

1. 지금 상태를 적어 둡니다: `plutil -p ~/Library/LaunchAgents/com.local.herdr-voice-mcp.plist` 의 서버 폴더. 그 폴더에서 `git status --short` 를 보고, 직접 고친 파일이 있으면 사용자에게 보여 줍니다.
2. 새 폴더에 받아 시험합니다. 예전 폴더와 서버는 그대로 둡니다.
   ```bash
   git clone https://github.com/truth0530/herdr-voice-mcp.git ~/herdr-voice-mcp-new
   cd ~/herdr-voice-mcp-new && npm ci && npm test
   ```
3. 시험용 설정과 다른 포트로 띄워 봅니다. 원래 설정과 토큰은 쓰지 않습니다.
   ```bash
   export HERDR_VOICE_CONFIG=~/.config/herdr-voice-mcp/test.json
   node scripts/setup-config.mjs --port 8799
   node server.mjs &            # 띄운 PID 를 적어 둔다
   node scripts/check.mjs       # 모두 OK 여야 함
   kill <적어 둔 PID>; unset HERDR_VOICE_CONFIG
   ```
4. 사용자에게 바꿔도 되는지 묻고, `node scripts/install-launchd.mjs --dry-run` 으로 새 폴더를 가리키는지 본 뒤 `node scripts/install-launchd.mjs --force`. 원래 plist 는 `.bak-<시각>` 으로 남습니다.
5. `node scripts/check.mjs` 와 `node scripts/check.mjs https://<공개 주소>` 가 모두 `OK` 이고 `서버 herdr-voice` 뒤의 버전이 0.16.1 이상인지 봅니다. claude.ai 커넥터의 도구 목록을 새로고침하고 새 대화에서 "herdr 진행 상황 알려 줘"를 해 봅니다.
6. 잘 되는 것을 사용자가 확인하면, 동의를 받아 예전 폴더와 `~/.config/herdr-voice-mcp/test.json` 을 지웁니다. `config.json` 은 지우지 않습니다.

되돌리기(4~5 가 실패하면):
```bash
P=~/Library/LaunchAgents/com.local.herdr-voice-mcp.plist
ls -t "$P".bak-* | head -1          # 방금 남긴 원래 plist
cp "<위 파일>" "$P"
launchctl bootout gui/$(id -u)/com.local.herdr-voice-mcp; sleep 3
launchctl bootstrap gui/$(id -u) "$P"
```

## 간단판(voice-to-herdr)에서 바꾸기

맥에서만 됩니다. 이 서버는 macOS 전용이라 윈도우에서는 간단판을 계속 씁니다. 두 서버는 폴더·설정 파일·포트(간단판 8765, 이 서버 8791)·서비스 이름이 달라 나란히 떠 있을 수 있습니다. 공개 주소(443)만 하나를 씁니다.

1. 간단판은 켜 둔 채 위 1~4 를 끝내고 `node scripts/check.mjs` 가 모두 `OK` 인지 봅니다.
2. `tailscale funnel status` 로 지금 443 이 가리키는 곳(예: `proxy http://127.0.0.1:8765`)을 사용자에게 보여 주고 바꿔도 되는지 묻습니다. 되돌릴 때 쓰도록 그 포트를 적어 둡니다.
3. 동의하면 `tailscale funnel --bg 8791`. 다시 `tailscale funnel status` 와 `node scripts/check.mjs https://<공개 주소>` 로 이 서버가 답하는지 확인합니다. 이때부터 간단판 커넥터는 응답하지 않습니다.
4. **[사용자 직접]** 토큰이 다르므로 커넥터를 다시 등록합니다: claude.ai 에서 간단판 커넥터를 지우고, 6번대로 새 주소를 넣습니다(무료 계정은 커넥터가 1개뿐이라 먼저 지워야 합니다).
5. 새 대화에서 "herdr 진행 상황 알려 줘"가 되면 간단판 서비스를 끕니다: `ls ~/Library/LaunchAgents | grep voice-to-herdr` 로 이름을 확인해 보여 주고, 동의를 받아 `launchctl bootout gui/$(id -u)/<서비스 이름>`. plist 를 그대로 두면 다음 로그인 때 다시 뜨므로 `~/Library/LaunchAgents` 밖으로 옮깁니다. 저장소 폴더와 설정은 며칠 써 본 뒤 지웁니다.

되돌리기: `tailscale funnel --bg <적어 둔 포트>` → 간단판 서비스 다시 켜기 → 간단판 `show-url.mjs` 로 커넥터를 다시 등록.

## 지우기

```bash
launchctl bootout gui/$(id -u)/com.local.herdr-voice-mcp
rm ~/Library/LaunchAgents/com.local.herdr-voice-mcp.plist        # 확인 후
tailscale funnel --https=443 off                                 # Funnel 을 이 서버에만 썼다면
```
claude.ai 커넥터도 설정에서 제거합니다. 설정 파일 `~/.config/herdr-voice-mcp/config.json` 은 토큰이 들어 있으니 필요 없으면 지웁니다.
