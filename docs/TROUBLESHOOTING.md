# 문제 해결

먼저 이 세 가지로 지금 상태를 봅니다(아무것도 바꾸지 않음):

```bash
tail -n 30 ~/Library/Logs/herdr-voice-mcp.log          # 시작 줄의 allowPrompt=…, 요청 줄(시각 #번호 도구 -> 상태)
launchctl print gui/$(id -u)/com.local.herdr-voice-mcp | grep -E 'state|pid|path'
lsof -nP -iTCP:8791 -sTCP:LISTEN                       # 이 PID 가 위 launchctl 의 pid 와 같아야 함
node ~/herdr-voice-mcp/scripts/check.mjs               # 로컬
node ~/herdr-voice-mcp/scripts/check.mjs https://<공개 주소>   # 터널을 거쳐서
```

## "지시를 보낼 수 없다" / "보내기가 꺼져 있다" 류

Claude 는 서버가 돌려준 문구를 자기 말로 바꿔 전하므로, 실제 문구는 로그와 아래 표로 확인합니다.

| 서버가 돌려준 실제 문구 | 원인 | 해결 |
|---|---|---|
| `지시 보내기는 꺼져 있습니다(config allowPrompt=false). 조회만 가능합니다.` | 서버가 읽은 설정에서 `allowPrompt` 가 켜져 있지 않음 | 아래 "allowPrompt 를 켰는데도 꺼져 있다" |
| `<칸>는 승인 대기 중이라 지시를 보낼 수 없습니다. Mac에서 직접 확인하세요.` | 그 에이전트가 승인·질문 창을 띄운 채 기다리는 중(blocked). 그 상태에서는 일부러 보내지 않음 | herdr 에서 그 창에 먼저 답한다(Ovis 연계를 켰다면 `approval_check` → `approval_press`). `needs_me` 로 어떤 창인지 확인 |
| `'<이름>' 에이전트를 찾을 수 없습니다. standup으로 이름을 먼저 확인하세요.` | 대상 이름·좌표가 틀림, 또는 herdr TUI 밖에서 띄운 에이전트 | `standup`/`space_map` 으로 좌표(`w1:p2`) 확인. 에이전트는 herdr 칸 안에서 띄워야 함 |
| `보내기 실패(<칸>): …` | herdr CLI 오류(세션이 꺼짐, 칸이 사라짐 등) | `~/.local/bin/herdr agent list` 가 되는지. 안 되면 herdr TUI 를 다시 띄움 |
| `herdr 응답 지연(…초 초과)` | herdr 가 늦게 답함 | herdr 가 살아 있는지, 맥이 잠자기 직전인지 확인 |
| (도구 자체가 없음) `space_map`, `pane_label`, `herdr_rename`, `pane_split` 등이 목록에 없음 | 이 도구들은 `allowPrompt=true` 일 때만 등록됨 | allowPrompt 를 켜고 재시작 → 커넥터 도구 목록 새로고침 |

### allowPrompt 를 켰는데도 꺼져 있다

차례로 확인합니다.

1. **서버가 읽는 설정 파일이 맞는가.** 기본은 `~/.config/herdr-voice-mcp/config.json` 입니다. plist 에 `HERDR_VOICE_CONFIG` 가 있으면 그 파일입니다(`plutil -p ~/Library/LaunchAgents/com.local.herdr-voice-mcp.plist`). 비슷한 다른 서버(예: `~/.config/voice-to-herdr/config.json`)의 설정을 고친 것은 아닌지도 봅니다.
2. **값의 모양.** `"allowPrompt": true` (따옴표 없음). 문자열 `"true"` 도 이 서버는 받아 주지만 시작 로그에 경고가 남습니다. `True`, `"yes"`, `1` 은 꺼짐으로 읽습니다. JSON 이 깨져 있으면 서버가 시작하지 못하고 로그에 SyntaxError 가 찍힙니다: `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' ~/.config/herdr-voice-mcp/config.json`
3. **재시작했는가, 그리고 시작 로그가 바뀌었는가.** `launchctl kickstart -k gui/$(id -u)/com.local.herdr-voice-mcp` 뒤 `tail -n 3 ~/Library/Logs/herdr-voice-mcp.log` 의 마지막 `listening … (allowPrompt=true, …)` 줄을 확인합니다. 이 줄이 새로 찍히지 않았다면 재시작이 안 된 것입니다.
4. **포트를 다른 프로세스가 잡고 있지 않은가.** 예전에 터미널에서 손으로 띄운 `node server.mjs` 가 남아 있으면 그쪽(옛 설정)이 계속 응답하고, launchd 가 띄운 서버는 `포트 8791 를 이미 다른 프로그램이 쓰고 있습니다.` 를 로그에 남기고 3초마다 다시 죽습니다. `lsof -nP -iTCP:8791 -sTCP:LISTEN` 의 PID 와 `launchctl print … | grep pid` 가 다르면 그 PID 를 끄고(`kill <PID>`) 재시작합니다.
5. **공개 주소가 이 서버를 가리키는가.** `tailscale funnel status` 의 `proxy http://127.0.0.1:<포트>` 또는 Cloudflare `config.yml` 의 `service:` 포트가 설정의 `port`(기본 8791)와 같아야 합니다. 다른 서버(예: 8765)를 가리키면 이 서버 설정을 아무리 고쳐도 소용없습니다. `node scripts/check.mjs https://<공개 주소>` 의 `서버 herdr-voice 0.16.1` 표시로 확인합니다.
6. **claude.ai 가 이 서버를 부르고 있는가.** 음성으로 한 번 시킨 뒤 `grep Claude-User ~/Library/Logs/herdr-voice-mcp.log | tail -3`. 아무 줄도 없으면 요청이 이 서버에 오지 않은 것입니다(커넥터 URL, 터널 확인). `-> 404` 이고 `bad-path /mcp/<64자,토큰불일치>` 면 커넥터 주소의 토큰이 옛 토큰입니다(`show-url.mjs` 로 다시 만들어 커넥터를 다시 등록).

### claude.ai 쪽 원인

- **도구 권한이 차단(Never)** 이면 Claude 가 "그 도구를 쓸 수 없다"고 답합니다. 설정 → 커넥터 → 이 커넥터 → 도구별 권한을 확인합니다.
- **음성 모드의 허용 창.** 음성 모드는 쓰기 도구(`prompt_agent`, `pane_label` 등)를 부를 때마다 허용 창을 띄울 수 있습니다. "항상 허용"으로 해 둬도 다시 묻는 경우가 보고돼 있습니다. 허용을 누르지 않거나 놓치면 보내지 않습니다. 줄이는 설정과 위험은 README 의 "지시를 보낼 때마다 승인 창이 뜰 때"를 봅니다.
- **도구 목록이 옛것.** 설정을 바꿔 도구가 늘었으면 커넥터 상세에서 새로고침하거나, 연결을 끊었다가 다시 연결합니다. 새 채팅에서 시험합니다.
- **커넥터가 대화에서 꺼져 있음.** 채팅 입력창의 도구(+) 메뉴에서 그 커넥터가 켜져 있는지.
- **휴대폰 마이크 권한·음성 모드.** 음성 자체가 안 들어가면 서버 문제가 아닙니다. iPhone 설정 → Claude → 마이크 허용, 앱 최신 버전, 음성 모드 진입 후 말이 글자로 잡히는지 먼저 봅니다.

## 커넥터가 연결되지 않는다

- 주소가 `https://` 이고 **포트가 없어야** 합니다(`:8443` 등 불가). 끝이 `/mcp/<토큰>` 인지.
- Tailscale: Funnel 이 켜져 있는지(`tailscale funnel status` 에 `Funnel on`), 맥이 잠들지 않았는지, tailnet 정책이 Funnel 을 허용하는지(처음 켤 때 뜨는 링크) **[사용자 직접]**.
- Cloudflare: 터널이 떠 있는지(`cloudflared tunnel info herdr-voice`), 호스트 이름에 Cloudflare Access 로그인이 걸려 있지 않은지.
- 502 Bad Gateway: 서버가 꺼졌거나 터널이 다른 포트를 가리킴. 로그에 그 시각 요청 줄이 없으면 터널 구간 문제입니다.

## standup 이 늦거나 "응답 없음"

- `herdr=missing` 이 시작 로그에 있으면 herdr 경로 문제(`setup-config.mjs --herdr <경로>`).
- 원격 herdr 를 켜 두었는데(`windowsHome.enabled=true`) 그 머신이 꺼져 있으면 그 머신만 `응답 없음` 으로 나오고 맥 결과는 그대로 나옵니다. 쓰지 않으면 끄세요.
- 에이전트 상태가 늘 `알 수 없음`/`대기` 면 `herdr integration install claude` (codex 등도) 를 설치합니다.

## 선택 기능이 실패한다

- `pane_question`/`usage`/`approval_check` 등: Ovis 서버(`127.0.0.1:7317`)가 없으면 실패합니다. 없으면 `"ovis": { "enabled": false }`.
- `sleep_status`/`wifi`: lidguard 앱이 없으면 `"lidguard": { "enabled": false }`.
- 추가 모듈: 시작 로그의 `추가 모듈을 건너뜀` 줄에 이유가 나옵니다. 모듈이 실패해도 나머지 도구는 그대로 됩니다.

## 서버 로그 읽는 법

```
2026-01-01T00:00:00.000Z #12 POST tools/call:prompt_agent@w1:p2 pv=2025-11-25 ua=Claude-User -> 200 340ms
```
시각, 요청 번호, 도구와 대상 칸, MCP 프로토콜 버전, 클라이언트, HTTP 상태, 소요 시간. 토큰·지시 문장·화면 내용은 남기지 않습니다.
