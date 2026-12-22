#!/usr/bin/env node
// 설정 파일을 만들거나 고친다. 토큰은 무작위로 만들고 화면에 찍지 않는다.
//   node scripts/setup-config.mjs                       처음 만들기(이미 있으면 값은 그대로 두고 빠진 것만 채움)
//   node scripts/setup-config.mjs --allow-prompt true   지시 보내기·화면 조작 도구 켜기 (false 로 끄기)
//   node scripts/setup-config.mjs --mark-prompt-agent-non-destructive true   지시 보내기 승인 창 줄이기(위험, README 먼저)
//   node scripts/setup-config.mjs --port 8791 --herdr /path/to/herdr --project-root ~/Projects
//   node scripts/setup-config.mjs --new-token           토큰만 새로 만들기(주소가 샜을 때). 커넥터를 다시 등록해야 한다.
// 설정 파일 위치: 환경 변수 HERDR_VOICE_CONFIG, 없으면 ~/.config/herdr-voice-mcp/config.json
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const CONFIG_PATH = process.env.HERDR_VOICE_CONFIG || join(homedir(), ".config", "herdr-voice-mcp", "config.json");
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const fail = (m) => { console.error(`오류: ${m}`); process.exit(1); };

const HERDR_CANDIDATES = [join(homedir(), ".local/bin/herdr"), "/opt/homebrew/bin/herdr", "/usr/local/bin/herdr"];
let cfg = { port: 8791, allowPrompt: false, markPromptAgentNonDestructive: false };
let existed = false;
if (existsSync(CONFIG_PATH)) {
  existed = true;
  try { cfg = { ...cfg, ...JSON.parse(readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")) }; }
  catch (e) { fail(`${CONFIG_PATH} 가 올바른 JSON 이 아닙니다(${e.message}). 고치거나 지운 뒤 다시 실행하세요.`); }
}
if (!cfg.herdrPath) cfg.herdrPath = HERDR_CANDIDATES.find((p) => existsSync(p)) || HERDR_CANDIDATES[0];

if (opt("--port") !== undefined) {
  const p = Number(opt("--port"));
  if (!Number.isInteger(p) || p < 1024 || p > 65535) fail("--port 는 1024~65535 사이 정수");
  cfg.port = p;
}
if (opt("--herdr") !== undefined) {
  const h = opt("--herdr");
  if (!existsSync(h)) fail(`herdr 실행 파일이 없습니다: ${h}`);
  cfg.herdrPath = h;
}
if (opt("--allow-prompt") !== undefined) {
  const v = opt("--allow-prompt");
  if (v !== "true" && v !== "false") fail("--allow-prompt 는 true 또는 false");
  cfg.allowPrompt = v === "true"; // JSON 불리언으로 저장(문자열 "true" 아님)
}
if (opt("--mark-prompt-agent-non-destructive") !== undefined) {
  const v = opt("--mark-prompt-agent-non-destructive");
  if (v !== "true" && v !== "false") fail("--mark-prompt-agent-non-destructive 는 true 또는 false");
  cfg.markPromptAgentNonDestructive = v === "true";
}
if (opt("--project-root") !== undefined) cfg.projectRoots = [opt("--project-root")];
if (typeof cfg.allowPrompt === "string") cfg.allowPrompt = cfg.allowPrompt === "true";
if (!/^[A-Za-z0-9_-]{32,}$/.test(String(cfg.token || "")) || args.includes("--new-token")) cfg.token = randomBytes(32).toString("hex");

mkdirSync(dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
chmodSync(CONFIG_PATH, 0o600);
console.log(`설정 파일: ${CONFIG_PATH} (${existed ? "고침" : "새로 만듦"}, 권한 600)`);
console.log(`port=${cfg.port} allowPrompt=${cfg.allowPrompt} markPromptAgentNonDestructive=${cfg.markPromptAgentNonDestructive} herdrPath=${cfg.herdrPath}${existsSync(cfg.herdrPath) ? "" : " (없음! herdr 설치 확인)"} token=(설정됨, 화면에 표시 안 함)`);
if (args.includes("--new-token")) console.log("토큰을 바꿨습니다. 서버를 재시작하고 claude.ai 커넥터 주소를 새로 등록하세요.");
console.log("바꾼 설정은 서버를 재시작해야 반영됩니다: launchctl kickstart -k gui/$(id -u)/com.local.herdr-voice-mcp");
