#!/usr/bin/env node
// 윈도우 홈 pane 에 지시를 한 번 보내고 엔터가 실제로 들어갔는지 확인한다.
// 글이 입력창에 그대로 남아 있으면 엔터만 다시 보낸다(최대 2번). 글은 다시 보내지 않는다.
// 사용: herdr-home-prompt <pane_id> "<지시>"    (예: herdr-home-prompt w4:p4 "상태 보고해 줘")
// 설정: ~/.config/herdr-voice-mcp/config.json 의 windowsHome.sshHost (없으면 herdr --machine windows 사용)
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bridgeRun, confirmSubmit } from "../bridge.mjs";
import { parseAgents, runProcess } from "../machines.mjs";

const [pane, msg] = process.argv.slice(2);
if (!pane || !msg || !/^w[0-9a-z]+:p[0-9a-z]+$/i.test(pane)) {
  console.error('사용: herdr-home-prompt <pane_id> "<지시>"');
  process.exit(2);
}
let cfg = {};
try { cfg = JSON.parse(readFileSync(process.env.HERDR_VOICE_CONFIG || join(homedir(), ".config/herdr-voice-mcp/config.json"), "utf8")); } catch {}
const home = cfg.windowsHome || {};
const HERDR = cfg.herdrPath || join(homedir(), ".local/bin/herdr");
const fallback = (args, t) => runProcess(HERDR, ["--machine", home.machine || "windows", ...args], t);
const run = home.sshHost
  ? bridgeRun({
      host: home.sshHost,
      remoteCommand: `${home.remoteHerdr || "herdr"} --session default remote-api-bridge`,
      sshArgs: ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "ControlMaster=auto",
        "-o", `ControlPath=${join(homedir(), ".ssh", "hv-%C")}`, "-o", "ControlPersist=600"],
    }, fallback)
  : fallback;

const t0 = performance.now();
const agent = parseAgents(await run(["agent", "list"], 15000)).find((a) => a.pane_id === pane);
if (!agent) {
  console.error(`${pane}: 원격 PC에 그런 에이전트 pane 이 없음`);
  process.exit(1);
}
if (agent.agent_status === "blocked") {
  console.error(`${pane}: 승인 대기 중이라 보내지 않음`);
  process.exit(1);
}
await run(["agent", "prompt", pane, msg], 15000);
const r = await confirmSubmit({
  msg,
  readScreen: () => run(["agent", "read", pane, "--source", "visible"], 5000),
  sendEnter: () => run(["pane", "send-keys", pane, "Enter"], 5000),
});
const ms = Math.round(performance.now() - t0);
console.log(`${pane}: ${r.state} (엔터 재전송 ${r.enterRetries}번, ${ms}ms)`);
process.exit(r.state === "stuck" ? 3 : 0);
