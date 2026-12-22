// needs_me / wait_needs_me 단위 시험 + 가짜 herdr 로 실제 서버를 띄운 종단 시험.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNeeds, eventFor, excerptOf } from "../needs.mjs";

const ag = (id, status, state, completion) => ({ pane_id: id, agent: "claude", agent_status: status, cwd: "/x/proj", state_change_seq: state, completion_seq: completion, machine: "mac" });
const snap = (a) => ({ status: a.agent_status, state: a.state_change_seq, completion: a.completion_seq });

test("eventFor: 승인 대기, 완료, 변화 없음", () => {
  const w = ag("p", "working", 5, 3);
  assert.equal(eventFor(snap(w), ag("p", "blocked", 6, 3)), "blocked");
  assert.equal(eventFor(snap(w), ag("p", "done", 6, 6)), "finished");
  assert.equal(eventFor(snap(w), ag("p", "idle", 6, 6)), "finished");
  assert.equal(eventFor(snap(w), w), null);
  assert.equal(eventFor(snap(ag("p", "blocked", 6, 3)), ag("p", "blocked", 6, 3)), null);
  assert.equal(eventFor(snap(ag("p", "blocked", 6, 3)), ag("p", "blocked", 9, 3)), "blocked", "두 번째 승인 요청");
  assert.equal(eventFor(snap(ag("p", "done", 6, 6)), ag("p", "idle", 7, 6)), null, "완료를 본 것은 새 완료가 아님");
  assert.equal(eventFor(snap(ag("p", "idle", 6, 6)), ag("p", "done", 9, 9)), "finished", "폴링 사이에 시작하고 끝남");
  assert.equal(eventFor(undefined, ag("p", "blocked", 1, 0)), "blocked");
  assert.equal(eventFor(undefined, ag("p", "idle", 1, 1)), null);
  assert.equal(eventFor({ status: "working" }, { agent_status: "idle" }), "finished", "seq 없는 herdr");
});

test("excerptOf: 테두리와 빈 줄을 버리고 끝부분만", () => {
  assert.equal(excerptOf("\n\n────────\n│ Do you want to proceed? │\n ❯ 1. Yes\n╰────╯\n"), "Do you want to proceed?\n❯ 1. Yes");
});

function harness(frames, { listAll } = {}) {
  let t = 0, i = 0;
  const reads = [];
  const needs = createNeeds({
    clock: () => t,
    sleep: async (ms) => { t += ms; },
    macRun: async (args) => {
      if (args[0] === "pane") return JSON.stringify({ result: { panes: [{ pane_id: "w1:p1", label: "w1:p1 lidguard claude" }] } });
      const f = frames[Math.min(i++, frames.length - 1)];
      if (f instanceof Error) throw f;
      return JSON.stringify({ result: { agents: f } });
    },
    registry: {
      listAll: listAll || (async () => { const agents = frames[Math.min(i++, frames.length - 1)]; return { agents, local: { agents, error: null }, machines: [] }; }),
      runOn: async (a, args) => (reads.push(args), `Do you want to run rm?\n1. Yes`),
    },
  });
  return { needs, reads, elapsed: () => t, advance: (ms) => (t += ms) };
}

test("wait: 작업 중이던 pane이 끝나면 그 즉시 이름과 함께 답", async () => {
  const w = [ag("w1:p1", "working", 5, 3)];
  const h = harness([w, w, w, [ag("w1:p1", "done", 6, 6)]]);
  const out = await h.needs.waitNeedsMe({ seconds: 120 });
  assert.match(out, /방금 끝남 1개/);
  assert.match(out, /w1:p1 lidguard claude/);
  assert.equal(h.elapsed(), 6000);
});

test("wait: 이미 막혀 있던 pane을 본 뒤에는 그것 때문에 깨지 않음", async () => {
  const b = [ag("w1:p1", "blocked", 5, 3)];
  const h = harness([b]);
  assert.match(await h.needs.needsMe(), /승인·답변 대기 1개[\s\S]*Do you want to run rm/);
  assert.match(await h.needs.waitNeedsMe({ seconds: 10 }), /10초 동안 새로/);
});

test("wait: needs_me 와 wait 사이에 끝난 일도 잡음, 오래된 기준선은 버림", async () => {
  const before = [ag("w1:p1", "working", 5, 3)], after = [ag("w1:p1", "done", 6, 6)];
  const h = harness([before, after]);
  await h.needs.needsMe();
  assert.match(await h.needs.waitNeedsMe({ seconds: 10 }), /방금 끝남/);
  assert.equal(h.elapsed(), 0);
  const old = harness([before, after]);
  await old.needs.needsMe();
  old.advance(11 * 60_000);
  assert.match(await old.needs.waitNeedsMe({ seconds: 10 }), /10초 동안 새로/);
});

test("wait target: 다른 pane의 완료는 무시, 없는 pane·원격 pane은 바로 답", async () => {
  const a = [ag("w1:p1", "working", 5, 3), ag("w1:p2", "working", 5, 3)];
  const h = harness([a, [a[0], ag("w1:p2", "done", 6, 6)]]);
  assert.match(await h.needs.waitNeedsMe({ seconds: 10, target: "w1:p1" }), /아직 작업 중/);
  assert.match(await h.needs.waitNeedsMe({ seconds: 10, target: "w9:p9" }), /찾을 수 없습니다/);
  assert.match(await h.needs.waitNeedsMe({ seconds: 10, target: "home:w1:p1" }), /맥 pane만/);
  const idle = harness([[ag("w1:p1", "idle", 5, 5)]]);
  assert.match(await idle.needs.waitNeedsMe({ seconds: 10, target: "w1:p1" }), /작업 중이 아닙니다/);
  assert.equal(idle.elapsed(), 0);
});

test("wait: herdr 가 계속 실패하면 멈춤, 취소되면 멈춤", async () => {
  const e = new Error("x");
  const h = harness([[ag("w1:p1", "working", 5, 3)], e]);
  assert.match(await h.needs.waitNeedsMe({ seconds: 120 }), /응답이 끊겼습니다/);
  const ac = new AbortController();
  ac.abort();
  const c = harness([[ag("w1:p1", "working", 5, 3)]]);
  await c.needs.waitNeedsMe({ seconds: 120, signal: ac.signal });
  assert.equal(c.elapsed(), 0);
});

test("needs_me: 응답 없는 머신을 말하고 원격 pane은 접두사 주소", async () => {
  const remote = { ...ag("w4:p4", "blocked", 1, 0), machine: "home" };
  const h = harness([], { listAll: async () => ({ agents: [remote], local: { agents: [], error: null }, machines: [{ name: "윈도우 홈", error: "timeout" }] }) });
  const out = await h.needs.needsMe();
  assert.match(out, /home:w4:p4/);
  assert.match(out, /확인 못 한 머신: 윈도우 홈/);
});

test("종단: 실제 서버에서 두 도구 호출, 기다리는 중 상태가 바뀌면 답", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-needs-"));
  const here = fileURLToPath(new URL(".", import.meta.url));
  const put = (agents) => { writeFileSync(join(dir, "mac.tmp"), JSON.stringify(agents)); renameSync(join(dir, "mac.tmp"), join(dir, "mac.json")); };
  put([ag("w1:p1", "working", 5, 3)]);
  writeFileSync(join(dir, "panes.json"), JSON.stringify([{ pane_id: "w1:p1", label: "w1:p1 lidguard claude" }]));
  const token = "t".repeat(48);
  const port = 20000 + Math.floor(Math.random() * 20000);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ token, port, herdrPath: join(here, "fake-herdr.mjs"), windows: { enabled: false }, windowsHome: { enabled: false } }));
  const child = spawn(process.execPath, [join(here, "..", "server.mjs")], { env: { ...process.env, HERDR_VOICE_CONFIG: join(dir, "config.json"), FAKE_DIR: dir }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (d) => String(d).includes("listening") && resolve());
      child.once("exit", (c) => reject(new Error(`server exit ${c}`)));
    });
    const call = async (name, args, signal) => {
      const r = await fetch(`http://127.0.0.1:${port}/mcp/${token}`, { method: "POST", signal,
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      const raw = await r.text();
      const json = raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data: {")).slice(6);
      return JSON.parse(json).result.content[0].text;
    };
    assert.match(await call("needs_me", {}), /기다리는 pane[이은] 없습니다[\s\S]*작업 중 1개/);
    const pending = call("wait_needs_me", { seconds: 30 });
    await new Promise((r) => setTimeout(r, 2500));
    put([ag("w1:p1", "blocked", 6, 3)]);
    const out = await pending;
    assert.match(out, /승인·답변 대기 1개/);
    assert.match(out, /w1:p1 lidguard claude/);
    assert.match(out, /MAC VISIBLE of w1:p1/);
    // 클라이언트가 끊으면 폴링도 멈춘다.
    const ac = new AbortController();
    const aborted = call("wait_needs_me", { seconds: 30 }, ac.signal).catch(() => "aborted");
    await new Promise((r) => setTimeout(r, 1500));
    ac.abort();
    assert.equal(await aborted, "aborted");
    await new Promise((r) => setTimeout(r, 800));
    const lists = () => readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter((l) => l.includes('"list"')).length;
    const n = lists();
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal(lists(), n);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

const W = [ag("w1:p1", "working", 5, 3)], D = [ag("w1:p1", "done", 6, 6)];
const many = (n, f) => Array(n).fill(f);
const idOf = (out) => (out.match(/"wait_id":"([0-9a-f]+)"/) || [])[1];

test("긴 기다리기: 일이 없으면 80초 뒤 wait_id, 세 번째 호출에서 끝나면 즉시 답", async () => {
  const h = harness([...many(41, W), ...many(41, W), ...many(6, W), D]);
  const one = await h.needs.waitNeedsMe({ minutes: 30 });
  assert.match(one, /계속 기다리는 중\(남은 약 29분\)/);
  assert.equal(h.elapsed(), 80_000);
  const id = idOf(one);
  assert.ok(id);
  assert.equal(idOf(await h.needs.waitNeedsMe({ wait_id: id })), id);
  assert.match(await h.needs.waitNeedsMe({ wait_id: id }), /방금 끝남 1개/);
  assert.ok(h.elapsed() < 180_000);
  assert.match(await h.needs.waitNeedsMe({ wait_id: id }), /이어갈 수 없습니다/);
});

test("긴 기다리기: 호출 사이에 끝난 일은 다른 호출이 기준선을 옮겨도 잡음", async () => {
  const h = harness([...many(41, W), D]);
  const id = idOf(await h.needs.waitNeedsMe({ minutes: 30 }));
  await h.needs.needsMe();
  assert.match(await h.needs.waitNeedsMe({ wait_id: id }), /방금 끝남 1개/);
  assert.equal(h.elapsed(), 80_000);
});

test("긴 기다리기: 정한 시간이 지나면 더 기다릴지 묻고 번호는 폐기", async () => {
  const h = harness([W]);
  let out = await h.needs.waitNeedsMe({ minutes: 30 });
  const id = idOf(out);
  let calls = 1;
  while (/계속 기다리는 중/.test(out)) { out = await h.needs.waitNeedsMe({ wait_id: id }); assert.ok(++calls < 40); }
  assert.match(out, /30분 동안 새로 끝나거나.*더 기다릴지/);
  assert.equal(h.elapsed(), 30 * 60_000);
  assert.equal(calls, 23);
  assert.match(await h.needs.waitNeedsMe({ wait_id: id }), /이어갈 수 없습니다/);
});

test("긴 기다리기: 1분은 이어 걸기 없이 60초에 끝남", async () => {
  const h = harness([W]);
  assert.match(await h.needs.waitNeedsMe({ minutes: 1 }), /1분 동안/);
  assert.equal(h.elapsed(), 60_000);
});

test("긴 기다리기: 모르는 번호는 기다리지 않음", async () => {
  const h = harness([W]);
  assert.match(await h.needs.waitNeedsMe({ wait_id: "deadbeef" }), /이어갈 수 없습니다.*사용자에게/);
  assert.equal(h.elapsed(), 0);
});

test("긴 기다리기: 기다리던 pane이 닫히면 끝남", async () => {
  const h = harness([...many(42, W), []]);
  const out = await h.needs.waitNeedsMe({ minutes: 10, target: "w1:p1" });
  assert.match(await h.needs.waitNeedsMe({ wait_id: idOf(out) }), /w1:p1 pane이 닫혔습니다/);
});

test("긴 기다리기: 두 개가 동시에 있어도 서로 대상과 시간을 안 섞음", async () => {
  const two = (a, b) => [ag("w1:p1", a, a === "done" ? 6 : 5, a === "done" ? 6 : 3), ag("w2:p1", b, b === "done" ? 6 : 5, b === "done" ? 6 : 3)];
  const ww = two("working", "working");
  const h = harness([...many(82, ww), two("working", "done"), two("working", "done")]);
  const a = idOf(await h.needs.waitNeedsMe({ minutes: 30, target: "w1:p1" }));
  const b = idOf(await h.needs.waitNeedsMe({ minutes: 10, target: "w2:p1" }));
  assert.notEqual(a, b);
  assert.match(await h.needs.waitNeedsMe({ wait_id: b }), /방금 끝남 1개[\s\S]*w2:p1/);
  assert.equal(idOf(await h.needs.waitNeedsMe({ wait_id: a })), a);
});
