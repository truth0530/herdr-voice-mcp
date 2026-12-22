#!/usr/bin/env node
// 시험용 가짜 ssh: remote-api-bridge 처럼 stdin 의 JSON 요청 한 줄에 응답한다.
// FAKE_SSH_MODE: ok(기본) | error(API 오류) | hang(응답 없음) | die(바로 종료)
// stdin 이 응답 전에 닫히면 진짜 브리지처럼 아무 응답 없이 끝난다.
import { appendFileSync } from "node:fs";
const mode = process.env.FAKE_SSH_MODE || "ok";
if (mode === "die") {
  console.error("ssh: connect to host x port 22: Connection refused");
  process.exit(255);
}
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  const nl = buf.indexOf("\n");
  if (nl < 0) return;
  const req = JSON.parse(buf.slice(0, nl));
  if (process.env.FAKE_SSH_LOG) appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify(req) + "\n");
  if (mode === "hang") return;
  if (mode === "error") {
    console.log(JSON.stringify({ id: req.id, error: { code: "agent_not_idle", message: "pane is not idle" } }));
    return;
  }
  let result = { type: "ok" };
  if (req.method === "agent.list") result = { type: "agent_list", agents: [{ pane_id: "w1:p1", agent: "claude", agent_status: "idle" }] };
  if (req.method === "agent.read") result = { type: "agent_read", read: { text: `SCREEN ${req.params.target} ${req.params.source}` } };
  console.log("herdr-noise-line");
  console.log(JSON.stringify({ id: "other", result: {} }));
  console.log(JSON.stringify({ id: req.id, result }));
});
process.stdin.on("end", () => process.exit(0));
