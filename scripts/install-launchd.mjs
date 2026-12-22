#!/usr/bin/env node
// macOS: 로그인할 때 서버가 저절로 뜨고, 죽으면 다시 뜨도록 LaunchAgent 를 설치한다.
//   node scripts/install-launchd.mjs --dry-run   만들 plist 만 보여 주기
//   node scripts/install-launchd.mjs             설치하고 시작(이미 있으면 멈추고 알림)
//   node scripts/install-launchd.mjs --force     있던 plist 를 .bak-<시각> 으로 남기고 바꿔 설치
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") { console.error("이 스크립트는 macOS 전용입니다."); process.exit(1); }
const LABEL = "com.local.herdr-voice-mcp";
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const LOG = join(homedir(), "Library", "Logs", "herdr-voice-mcp.log");
const CONFIG_PATH = process.env.HERDR_VOICE_CONFIG || join(homedir(), ".config", "herdr-voice-mcp", "config.json");
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const force = args.includes("--force");
const uid = process.getuid();

if (!existsSync(CONFIG_PATH)) { console.error(`설정 파일이 없습니다(${CONFIG_PATH}). 먼저 node scripts/setup-config.mjs`); process.exit(1); }
const cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
const port = cfg.port || 8791;
const node = process.execPath;
const dirs = [join(homedir(), ".local/bin"), dirname(node), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const PATH = [...new Set(dirs)].join(":");
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
let plist = readFileSync(join(REPO, "templates", `${LABEL}.plist`), "utf8")
  .replace(/<!--[\s\S]*?-->\n/, "")
  .replaceAll("__NODE__", xml(node)).replaceAll("__REPO__", xml(REPO)).replaceAll("__LOG__", xml(LOG)).replaceAll("__PATH__", xml(PATH));
if (process.env.HERDR_VOICE_CONFIG) {
  plist = plist.replace("<key>PATH</key>", `<key>HERDR_VOICE_CONFIG</key>\n\t\t<string>${xml(CONFIG_PATH)}</string>\n\t\t<key>PATH</key>`);
}
if (dry) { console.log(plist); process.exit(0); }

// 포트를 이미 누가 쓰는지(예전에 손으로 띄운 node 등)
const lsof = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
const listeners = (lsof.stdout || "").trim().split("\n").slice(1).filter(Boolean);
const loaded = spawnSync("launchctl", ["print", `gui/${uid}/${LABEL}`], { encoding: "utf8" });
const jobPid = /\bpid = (\d+)/.exec(loaded.stdout || "")?.[1];
const strangers = listeners.filter((l) => l.split(/\s+/)[1] !== jobPid);
if (strangers.length) {
  console.error(`포트 ${port} 를 다른 프로그램이 쓰고 있어 설치하지 않았습니다:\n${strangers.join("\n")}`);
  console.error("예전에 손으로 띄운 서버라면 그 PID 를 끄거나, setup-config.mjs --port 로 다른 포트를 고르세요.");
  process.exit(1);
}
let bak = "";
if (existsSync(PLIST)) {
  if (!force) { console.error(`${PLIST} 가 이미 있습니다. 바꾸려면 --force (원래 파일은 .bak 으로 남김).`); process.exit(1); }
  bak = `${PLIST}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  copyFileSync(PLIST, bak);
  console.log(`원래 plist 보관: ${bak}`);
}
mkdirSync(dirname(PLIST), { recursive: true });
mkdirSync(dirname(LOG), { recursive: true });
writeFileSync(PLIST, plist);
execFileSync("plutil", ["-lint", PLIST], { stdio: "inherit" });
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (loaded.status === 0) {
  spawnSync("launchctl", ["bootout", `gui/${uid}/${LABEL}`], { stdio: "inherit" });
  // bootout 은 서버가 다 꺼지기 전에 돌아온다. 완전히 내려간 뒤 올려야 bootstrap 이 실패하지 않는다.
  for (let i = 0; i < 40 && spawnSync("launchctl", ["print", `gui/${uid}/${LABEL}`]).status === 0; i++) sleep(250);
}
let up = false;
for (let i = 0; i < 5 && !up; i++) {
  if (i) sleep(1000);
  up = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, PLIST], { stdio: "inherit" }).status === 0;
}
if (!up) {
  console.error(`서버를 올리지 못했습니다. ${bak ? `되돌리기: cp "${bak}" "${PLIST}" && ` : "다시 시도: "}launchctl bootstrap gui/${uid} "${PLIST}"`);
  process.exit(1);
}
console.log(`설치했습니다: ${PLIST}`);
console.log(`로그: tail -n 20 ${LOG}   (시작 줄의 allowPrompt=… 값을 확인)`);
console.log(`재시작: launchctl kickstart -k gui/${uid}/${LABEL}`);
console.log("점검: node scripts/check.mjs");
