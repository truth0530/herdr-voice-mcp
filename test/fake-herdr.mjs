#!/usr/bin/env node
// 테스트용 가짜 herdr. FAKE_DIR 의 mac.json / win.json(단위 시험용 원격) / home.json(원격 windows) 을 agent list 로 돌려주고,
// 모든 argv 를 calls.jsonl 에 기록한다. 머신별 플래그: win_fail·win_hang(단위 시험용 원격), home_fail·home_hang(홈).
// home.json 이 없으면 홈은 연결 실패로 답한다.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.FAKE_DIR;
let args = process.argv.slice(2);
const machine = args[0] === "--machine" ? args[1] : null;
if (machine) args = args.slice(2);
const key = machine === "windows" ? "home" : machine ? "win" : "mac";
const win = key !== "mac";
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ win, machine: key, args }) + "\n");
const fail = () => console.log('Error: Custom { kind: ConnectionAborted, error: "remote SSH connection failed: Connection closed by UNKNOWN port 65535" }');
const source = args[args.indexOf("--source") + 1];
const stage = args[1] === "read" ? source : args[1];
const delayFile = join(dir, `${key}_${stage}_delay`);
if (existsSync(delayFile)) {
  await new Promise((resolve) => setTimeout(resolve, Number(readFileSync(delayFile, "utf8"))));
}
if (existsSync(join(dir, `${key}_hang`))) {
  // End abandoned fakes even if the test server exits before its subprocess timer.
  setInterval(() => { if (!existsSync(dir)) process.exit(0); }, 100);
}
else if (win && (existsSync(join(dir, `${key}_fail`)) || !existsSync(join(dir, `${key}.json`)))) fail();
else if (args[0] === "agent" && args[1] === "list") {
  const agents = JSON.parse(readFileSync(join(dir, `${key}.json`), "utf8"));
  console.log(JSON.stringify({ id: "cli:agent:list", result: { agents } }));
} else if (args[0] === "pane" && args[1] === "list") {
  const f = join(dir, "panes.json");
  console.log(JSON.stringify({ result: { panes: existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [] } }));
} else if (args[0] === "pane" && args[1] === "process-info") {
  console.log(JSON.stringify({ result: { process_info: { shell_pid: 2147483000, foreground_processes: [] } } }));
} else if (args[0] === "agent" && args[1] === "read") {
  // not_idle 파일이 있으면 recent 읽기를 herdr 처럼 agent_not_idle 로 거절(맥: exit 1 + stderr, 원격: exit 0 + "Error:" 줄).
  const tag = key === "mac" ? "MAC" : key === "home" ? "HOME" : "WIN";
  if (existsSync(join(dir, "not_idle")) && source === "recent") {
    const m = `agent_not_idle: pane ${args[2]} is not idle: its alternate-screen history can only be captured by scrolling while idle. Wait and retry, or use --source visible`;
    if (win) console.log(`Error: ${m}`);
    else {
      console.error(`Error: ${m}`);
      process.exitCode = 1;
    }
  } else if (source === "visible" && existsSync(join(dir, `${key}_screens.json`))) {
    // 화면 목록을 하나씩 꺼내 준다(마지막 것은 계속 유지). 지시 제출 확인 시험용.
    const f = join(dir, `${key}_screens.json`);
    const screens = JSON.parse(readFileSync(f, "utf8"));
    console.log(screens.length > 1 ? screens.shift() : screens[0]);
    writeFileSync(f, JSON.stringify(screens));
  } else console.log(`${tag} ${source === "visible" ? "VISIBLE" : "OUTPUT"} of ${args[2]} 한글`);
} else if (args[0] === "pane" && args[1] === "send-keys") {
  console.log(JSON.stringify({ result: { type: "ok" } }));
} else if (args[0] === "agent" && args[1] === "prompt") {
  console.log(JSON.stringify({ result: { type: "agent_prompted" } }));
}
