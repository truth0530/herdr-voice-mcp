#!/usr/bin/env node
// claude.ai 커넥터에 넣을 주소(https://<공개 주소>/mcp/<토큰>)를 만들어 클립보드로 보낸다.
// 화면에는 토큰을 가린 모양만 찍는다. 이 주소는 비밀번호처럼 다룰 것.
//   node scripts/show-url.mjs https://<공개 주소>            클립보드로 복사(맥 pbcopy)
//   node scripts/show-url.mjs https://<공개 주소> --print    전체 주소를 화면에 찍기(남이 보지 않을 때만)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CONFIG_PATH = process.env.HERDR_VOICE_CONFIG || join(homedir(), ".config", "herdr-voice-mcp", "config.json");
const base = String(process.argv[2] || "").replace(/\/mcp(\/.*)?$/, "").replace(/\/+$/, "");
if (!/^https:\/\/[^/:]+$/.test(base)) {
  console.error("사용: node scripts/show-url.mjs https://<공개 주소>   (포트·경로 없이. 예: https://my-mac.tailnet-name.ts.net)");
  console.error("claude.ai 커넥터는 포트가 붙은 주소(:8443 등)나 http 주소에 연결하지 못합니다.");
  process.exit(1);
}
const { token } = JSON.parse(readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
if (!token || String(token).length < 32) { console.error(`토큰이 없습니다. 먼저 node scripts/setup-config.mjs 를 실행하세요.`); process.exit(1); }
const url = `${base}/mcp/${token}`;
if (process.argv.includes("--print")) {
  console.log(url);
} else {
  const r = spawnSync("pbcopy", [], { input: url });
  if (r.status !== 0) { console.error("클립보드 복사 실패. --print 로 다시 실행하세요."); process.exit(1); }
  console.log(`클립보드에 복사했습니다: ${base}/mcp/<토큰 ${String(token).length}자>`);
  console.log("claude.ai → 설정 → 커넥터 → 커스텀 커넥터 추가 → URL 칸에 붙여 넣으세요.");
}
