// node --test test/  — 맥+원격 레지스트리 단위 시험 + 가짜 herdr 로 실제 서버를 띄운 종단 시험.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRegistry, runProcess } from "../machines.mjs";
import { parseAgySteps, parseCodex, parseCursorMessages, parseGrok, pbFields, redact } from "../history.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..");
const list = (agents) => JSON.stringify({ result: { agents } });
const SID = "11111111-2222-3333-4444-555555555555";
const MAC = [
  { pane_id: "w1:p1", name: "mac-a", agent: "claude", agent_status: "working", cwd: "/x/web-app", agent_session: { kind: "id", value: SID } },
  { pane_id: "w1:p2", agent: "codex", agent_status: "idle", cwd: "/x/other" },
];
const HOME = [{ pane_id: "w1:p2", agent: "claude", agent_status: "blocked", cwd: "C:\\project\\myproject" }, { pane_id: "w3:p3", agent: "codex", agent_status: "idle", cwd: "C:\\h" }];
const WIN = [
  { pane_id: "w1:p1", agent: "codex", agent_status: "idle", cwd: "C:\\proj\\engine" },
  { pane_id: "w2:p3", name: "한글창", agent: "claude", agent_status: "blocked", cwd: "C:\\x" },
];

function stubRegistry({ winFails = false, gateOk = true } = {}) {
  const calls = [];
  let t = 0;
  const reg = createRegistry({
    clock: () => t,
    macRun: async (args) => (calls.push(["mac", ...args]), args[1] === "list" ? list(MAC) : "mac-out"),
    winRun: async (args) => {
      calls.push(["win", ...args]);
      if (winFails) throw new Error("remote SSH connection failed");
      return args[1] === "list" ? list(WIN) : "win-out";
    },
    winGate: () => (gateOk ? { ok: true } : { ok: false, reason: "Cloudflare 로그인 만료" }),
  });
  return { reg, calls, advance: (ms) => (t += ms) };
}

test("standup 은 맥+윈도우를 합치고 윈도우에 win: 표시", async () => {
  const { reg } = stubRegistry();
  const r = await reg.listAll();
  assert.equal(r.macCount, 2);
  assert.equal(r.winCount, 2);
  assert.equal(r.winError, null);
  assert.deepEqual(r.agents.map(reg.label), ["mac-a", "w1:p2", "win:w1:p1", "win:한글창"]);
});

test("윈도우 실패 시 맥 결과만 + 실패 사유, 2분간 재시도 안 함", async () => {
  const { reg, calls, advance } = stubRegistry({ winFails: true });
  const r = await reg.listAll();
  assert.equal(r.agents.length, 2);
  assert.match(r.winError, /remote SSH connection failed/);
  await reg.listAll();
  assert.equal(calls.filter((c) => c[0] === "win").length, 1, "실패 캐시 동안 ssh 재시도 없음");
  advance(121_000);
  await reg.listAll();
  assert.equal(calls.filter((c) => c[0] === "win").length, 2);
});

test("Cloudflare 토큰 만료면 ssh 를 아예 시도하지 않음", async () => {
  const { reg, calls } = stubRegistry({ gateOk: false });
  const r = await reg.listAll();
  assert.match(r.winError, /로그인 만료/);
  assert.equal(calls.filter((c) => c[0] === "win").length, 0);
});

test("접두사 없는 대상은 맥에서만, win: 대상은 윈도우에서만 찾음", async () => {
  const { reg, calls } = stubRegistry();
  const m = await reg.resolveTarget("w1:p1");
  assert.equal(m.machine, "mac");
  const w = await reg.resolveTarget("win:w1:p1");
  assert.equal(w.machine, "win");
  assert.equal((await reg.resolveTarget("win:한글창")).pane_id, "w2:p3");
  await assert.rejects(reg.resolveTarget("한글창"), /찾을 수 없습니다/); // 윈도우로 새지 않음
  await reg.runOn(w, ["agent", "read", w.pane_id]);
  assert.deepEqual(calls.at(-1), ["win", "agent", "read", "w1:p1"]);
});

test("win: 대상인데 윈도우 연결 실패면 명확한 오류", async () => {
  const { reg } = stubRegistry({ winFails: true });
  await assert.rejects(reg.resolveTarget("win:w1:p1"), /윈도우 연결 실패/);
});

test("standup 은 윈도우를 시간 한도(ms)까지만 기다리고, 늦은 결과는 다음 standup 에 반영", async () => {
  let release;
  const winCalls = [];
  const reg = createRegistry({
    standupWinBudgetMs: 50,
    macRun: async () => list(MAC),
    winRun: (args) => (winCalls.push(args), new Promise((res) => (release = () => res(list(WIN))))),
    winGate: () => ({ ok: true }),
  });
  const t0 = Date.now();
  const [a, b] = await Promise.all([reg.listAll(), reg.listAll()]);
  assert.ok(Date.now() - t0 < 1000);
  assert.match(a.winError, /응답 지연/);
  assert.equal(a.agents.length, 2);
  assert.equal(b.agents.length, 2);
  assert.equal(winCalls.length, 1, "진행 중인 윈도우 조회를 공유(ssh 1번)");
  release();
  await new Promise((r) => setTimeout(r, 10));
  const c = await reg.listAll();
  assert.equal(c.winCount, 0);
  assert.equal(c.machines[0].cached.length, 2);
  release();
});

test("expired snapshots and access-gated machines do not show cached lists", async () => {
  let now = 0;
  let mode = "success";
  const reg = createRegistry({
    clock: () => now,
    staleMaxAgeMs: 100,
    macRun: async () => list(MAC),
    winGate: () => mode === "off" ? { ok: false, reason: "연동 꺼짐" } : { ok: true },
    winRun: async () => {
      if (mode !== "success") throw new Error("remote SSH connection failed");
      return list(WIN);
    },
  });
  await reg.listAll();
  mode = "off";
  assert.equal((await reg.listAll()).machines[0].cached, null);
  mode = "error";
  assert.equal((await reg.listAll()).machines[0].cached.length, 2);
  now = 101;
  assert.equal((await reg.listAll()).machines[0].cached, null);
});

test("runProcess 시간 초과 시 프로세스 그룹까지 종료", async () => {
  const t0 = Date.now();
  await assert.rejects(runProcess("/bin/sh", ["-c", "sleep 30 & sleep 30"], 300), /시간 초과/);
  assert.ok(Date.now() - t0 < 3000);
});

// ---- 종단: 가짜 herdr + 가짜 토큰으로 실제 server.mjs 를 띄운다 ----
async function withServer({ allowPrompt, notIdle = false, home = true, homeFail = false, homeHang = false, setupHome, config = {} }, fn) {
  const d = mkdtempSync(join(tmpdir(), "hv-e2e-"));
  writeFileSync(join(d, "mac.json"), JSON.stringify(MAC));
  writeFileSync(join(d, "calls.jsonl"), "");
  if (notIdle) writeFileSync(join(d, "not_idle"), "");
  if (home) writeFileSync(join(d, "home.json"), JSON.stringify(HOME));
  if (homeFail) writeFileSync(join(d, "home_fail"), "");
  if (homeHang) writeFileSync(join(d, "home_hang"), "");
  const fakeHome = join(d, "userhome");
  mkdirSync(fakeHome);
  setupHome?.(fakeHome);
  const token = "t".repeat(40);
  const port = 18000 + Math.floor(Math.random() * 1000);
  writeFileSync(
    join(d, "config.json"),
    JSON.stringify({ token, port, allowPrompt, herdrPath: join(HERE, "fake-herdr.mjs"), windowsHome: { enabled: true }, ovis: { enabled: true, url: "http://127.0.0.1:9" }, ...config })
  );
  const proc = spawn(process.execPath, [join(ROOT, "server.mjs")], { env: { ...process.env, HOME: fakeHome, HERDR_VOICE_CONFIG: join(d, "config.json"), FAKE_DIR: d }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((res, rej) => {
    proc.stdout.on("data", (b) => String(b).includes("listening") && res());
    proc.on("exit", (c) => rej(new Error("server exited " + c)));
  });
  let id = 0;
  const request = async (method, params = {}, version = "2025-11-25") => {
    const modern = version === "2026-07-28";
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": version };
    if (modern) {
      headers["Mcp-Method"] = method;
      if (method === "tools/call") headers["Mcp-Name"] = params.name;
      params = { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "voice-e2e", version: "1.0.0" },
      } };
    }
    const r = await fetch(`http://127.0.0.1:${port}/mcp/${token}`, {
      method: "POST", headers, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    const raw = await r.text();
    const data = r.headers.get("content-type").includes("application/json")
      ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l) => l.startsWith("data: ")).slice(6));
    assert.equal(r.status, 200, JSON.stringify(data));
    return data;
  };
  const call = async (name, args = {}, version) => {
    const data = await request("tools/call", { name, arguments: args }, version);
    assert.ok(data.result && !data.result.isError, JSON.stringify(data));
    return data.result.content[0].text;
  };
  const calls = () => readFileSync(join(d, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  try {
    await fn({ call, calls, request, token, fakeHome, dir: d });
  } finally {
    proc.kill();
    rmSync(d, { recursive: true });
  }
}

test("e2e: standup 은 맥+설정한 원격 herdr 만, 설정 안 한 머신은 나오지도 연결하지도 않음", async () => {
  await withServer({ allowPrompt: true }, async ({ call, calls, request }) => {
    const s = await call("standup");
    assert.match(s, /에이전트 4개 \(맥 2 · 윈도우 홈\(home:\) 2\)/);
    assert.match(s, /home:w1:p2 · claude · myproject/);
    assert.doesNotMatch(s, /win:/);
    assert.doesNotMatch(await call("needs_me"), /win:/);
    const tools = (await request("tools/list", {}, "2026-07-28")).result.tools;
    assert.doesNotMatch(JSON.stringify(tools), /win:/);
    assert.match(await call("read_agent", { target: "w1:p1" }), /MAC OUTPUT of w1:p1/);
    assert.equal(calls().filter((c) => c.machine === "win").length, 0, "설정 안 한 머신으로 연결 시도 없음");
    assert.match(await call("read_agent", { target: "home:w3:p3" }), /HOME OUTPUT of w3:p3/);
    assert.match(await call("prompt_agent", { target: "home:w3:p3", text: "홈 지시" }), /home:w3:p3에 지시를 보냈습니다/);
    const homeCalls = calls().filter((c) => c.machine === "home");
    assert.deepEqual(homeCalls.find((c) => c.args[1] === "prompt"), { win: true, machine: "home", args: ["agent", "prompt", "w3:p3", "홈 지시"] });
  });
});

test("e2e: 홈 지시 뒤 글이 입력창에 남으면 엔터만 다시 보내고 글은 한 번만 보낸다", async () => {
  await withServer({ allowPrompt: true }, async ({ call, calls, dir }) => {
    const stuck = "대화\n────────────\n❯ 홈 지시 문장\n────────────\n  ⏵⏵ auto mode on";
    const empty = "대화\n❯ 홈 지시 문장\n● 작업 중\n────────────\n❯ \n────────────\n  ⏵⏵ auto mode on";
    writeFileSync(join(dir, "home_screens.json"), JSON.stringify([stuck, empty]));
    assert.match(await call("prompt_agent", { target: "home:w3:p3", text: "홈 지시 문장" }), /엔터만 1번 다시 보냄/);
    const home = calls().filter((c) => c.machine === "home").map((c) => c.args.slice(0, 2).join(" "));
    assert.equal(home.filter((x) => x === "agent prompt").length, 1);
    assert.equal(home.filter((x) => x === "pane send-keys").length, 1);
    assert.deepEqual(calls().find((c) => c.args[1] === "send-keys").args, ["pane", "send-keys", "w3:p3", "Enter"]);
  });
});

test("e2e: 엔터를 다시 보내도 안 들어가면 2번에서 멈추고 알린다", async () => {
  await withServer({ allowPrompt: true }, async ({ call, calls, dir }) => {
    writeFileSync(join(dir, "home_screens.json"), JSON.stringify(["❯ 홈 지시 문장"]));
    assert.match(await call("prompt_agent", { target: "home:w3:p3", text: "홈 지시 문장" }), /제출되지 않았습니다/);
    const home = calls().filter((c) => c.machine === "home").map((c) => c.args.slice(0, 2).join(" "));
    assert.equal(home.filter((x) => x === "agent prompt").length, 1);
    assert.equal(home.filter((x) => x === "pane send-keys").length, 2);
  });
});

test("e2e: 윈도우 승인 대기(blocked) 에이전트에는 지시 차단", async () => {
  await withServer({ allowPrompt: true }, async ({ call, calls }) => {
    assert.match(await call("prompt_agent", { target: "home:w1:p2", text: "hi" }), /승인 대기 중.*윈도우 홈 PC에서/);
    assert.equal(calls().filter((c) => c.args[1] === "prompt").length, 0);
  });
});

test("e2e: allowPrompt=false 면 윈도우에도 지시 불가(연결도 안 함)", async () => {
  await withServer({ allowPrompt: false }, async ({ call, calls }) => {
    assert.match(await call("prompt_agent", { target: "home:w3:p3", text: "hi" }), /꺼져 있습니다/);
    assert.equal(calls().filter((c) => c.win).length, 0);
  });
});

test("e2e: agent_not_idle 이면 --source visible 로 다시 읽고 맨 위에 표시(맥·윈도우)", async () => {
  await withServer({ allowPrompt: true, notIdle: true }, async ({ call, calls }) => {
    for (const [target, pane, win, tag] of [["w1:p1", "w1:p1", false, "MAC"], ["home:w3:p3", "w3:p3", true, "HOME"]]) {
      const out = await call("read_agent", { target });
      const [first] = out.split("\n");
      assert.equal(first, "작업 중이라 보이는 화면만 읽음");
      assert.match(out, new RegExp(`${tag} VISIBLE of ${pane}`));
      const reads = calls().filter((c) => c.win === win && c.machine === tag.toLowerCase().replace("mac", "mac") && c.args[1] === "read");
      assert.deepEqual(reads.at(-1).args, ["agent", "read", pane, "--source", "visible"]);
    }
  });
});

test("e2e: idle 이면 표시 없이 recent 그대로, 다른 오류는 재시도 안 함", async () => {
  await withServer({ allowPrompt: true }, async ({ call }) => {
    const out = await call("read_agent", { target: "w1:p1" });
    assert.doesNotMatch(out, /보이는 화면만/);
    assert.match(out, /MAC OUTPUT of w1:p1/);
  });
  await withServer({ allowPrompt: true, homeFail: true }, async ({ call, calls }) => {
    assert.match(await call("read_agent", { target: "home:w3:p3" }), /읽기 실패\(home:w3:p3\).*remote SSH connection failed/);
    assert.equal(calls().filter((c) => c.args.includes("visible")).length, 0);
  });
});

test("e2e: 홈 끊김/멈춤 → 맥은 그대로, 홈만 실패 표시, 전체 응답은 머신별 상한 안", async () => {
  await withServer({ allowPrompt: true, homeFail: true }, async ({ call }) => {
    const s = await call("standup");
    assert.match(s, /맥 2 · 윈도우 홈\(home:\) 응답 없음\(.*remote SSH connection failed/);
    assert.match(await call("read_agent", { target: "home:w3:p3" }), /읽기 실패\(home:w3:p3\).*remote SSH connection failed/);
  });
  await withServer({ allowPrompt: true, homeHang: true }, async ({ call }) => {
    const t0 = Date.now();
    const s = await call("standup");
    assert.ok(Date.now() - t0 < 6_000, "홈이 멈춰도 상한(약 4초) 안에 답함");
    assert.match(s, /윈도우 홈\(home:\) 응답 없음\(응답 지연/);
    assert.match(s, /mac-a/);
  });
});

test("e2e: Claude modern discovery and tool calls", async () => {
  await withServer({}, async ({ request, call }) => {
    const version = "2026-07-28";
    const discover = await request("server/discover", {}, version);
    assert.ok(discover.result?.supportedVersions.includes(version), JSON.stringify(discover));
    assert.equal(discover.result._meta["io.modelcontextprotocol/serverInfo"].name, "herdr-voice");
    const tools = await request("tools/list", {}, version);
    assert.equal(tools.result.tools.length, 12);
    assert.match(await call("standup", {}, version), /에이전트 4개/);
    // 2026-12-21: 시크릿 대화에서도 들어가도록 규칙을 도구 결과·도구 이름에 넣었다.
    assert.match(await call("standup", {}, version), /도구 목록부터 찾을 것[\s\S]*남은 항목/);
    assert.match(await call("needs_me", {}, version), /watch_realtime/);
    // 2,048자 뒤를 잘라 읽는 앱이 있다고 알려져 있다. 추가 모듈 줄이 붙을 자리를 남긴다.
    const rules = (await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } })).result.instructions;
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) assert.match(rules, new RegExp(`^${n}\\) `, "m"));
    assert.ok(rules.length <= 1850, `규칙 ${rules.length}자`);
    for (const t of tools.result.tools) assert.ok(t.description.length <= 2000, t.name);
    const names = tools.result.tools.map((t) => t.name);
    assert.ok(names.includes("watch_realtime") && names.includes("wait_needs_me"));
    assert.ok(names.includes("open_items"));
    assert.match(await call("open_items", { action: "add", texts: ["보고서 고치기"], kind: "decision" }, version), /결정 대기 1: 1\) 보고서 고치기/);
    assert.match(await call("open_items", { action: "done", ids: [1] }, version), /항목이 없습니다/);
    assert.match(tools.result.tools.find((t) => t.name === "watch_realtime").description, /^실시간 감시/);
    const screen = await call("read_agent", { target: "w1:p1" }, version);
    assert.match(screen, /MAC OUTPUT of w1:p1[\s\S]*이어 읽기 — .*source=history.*'잘려서 못 봤다'고 말하지 말 것/);
  });
});

test("e2e: 말로 승인 도구는 allowPrompt 를 켰을 때만", async () => {
  for (const allowPrompt of [false, true]) {
    await withServer({ allowPrompt }, async ({ request }) => {
      const names = (await request("tools/list", {}, "2026-07-28")).result.tools.map((t) => t.name);
      assert.equal(names.includes("approval_press"), allowPrompt);
      assert.equal(names.includes("approval_check"), allowPrompt);
      for (const n of ["refresh_check", "refresh_run", "refresh_status", "show_space", "listen_typed"]) assert.equal(names.includes(n), allowPrompt);
    });
  }
});

test("e2e: home stalled with the old 8s config", async (t) => {
  await withServer({ homeHang: true, config: { standupBudgetMs: 8000 } }, async ({ call, calls }) => {
    const start = performance.now();
    const answer = await call("standup", {}, "2026-07-28");
    const elapsed = Math.round(performance.now() - start);
    t.diagnostic(`standup home stalled: ${elapsed}ms`);
    assert.ok(elapsed >= 3800 && elapsed < 4700, `took ${elapsed}ms`);
    assert.match(answer, /맥 2.*홈\(home:\) 응답 없음\(응답 지연/);
    assert.doesNotMatch(answer, /win:/);
    assert.match(answer, /mac-a/);
    assert.equal(calls().filter((c) => c.args[1] === "list").length, 2);
  });
});

test("e2e: read_agent skips lookup for pane IDs and bounds the visible fallback", async (t) => {
  await withServer({ notIdle: true, config: { readBudgetMs: 1100 } }, async ({ call, calls, dir }) => {
    writeFileSync(join(dir, "home_recent_delay"), "400");
    writeFileSync(join(dir, "home_visible_delay"), "1500");
    const start = performance.now();
    const answer = await call("read_agent", { target: "home:w3:p3" }, "2026-07-28");
    const elapsed = Math.round(performance.now() - start);
    t.diagnostic(`read_agent recent + blocked visible fallback: ${elapsed}ms`);
    assert.ok(elapsed >= 1000 && elapsed < 1550, `took ${elapsed}ms`);
    assert.match(answer, /읽기 실패.*응답 지연/);
    assert.deepEqual(calls().map((c) => [c.machine, c.args[1], c.args[4]]), [
      ["home", "read", "recent"], ["home", "read", "visible"],
    ]);
  });
});

test("e2e: timed-out home uses a marked cached result while the Mac is also stalled", async (t) => {
  await withServer({ config: { standupBudgetMs: 600 } }, async ({ call, dir }) => {
    assert.match(await call("standup"), /에이전트 4개/);
    writeFileSync(join(dir, "home_hang"), "");
    writeFileSync(join(dir, "mac_hang"), "");
    const start = performance.now();
    const answer = await call("standup");
    const elapsed = Math.round(performance.now() - start);
    t.diagnostic(`standup two stalled machines and stale cache: ${elapsed}ms`);
    assert.ok(elapsed < 1100, `took ${elapsed}ms`);
    assert.match(answer, /에이전트 0개.*맥 응답 없음.*홈\(home:\) 응답 없음/);
    assert.match(answer, /윈도우 홈 캐시 · 1분 미만 전 기준/);
  });
});

test("e2e: source=history — claude 기록을 읽고 비밀값을 가리며 파일은 그대로", async () => {
  const secret = "sk-ant-api03-" + "Ab1".repeat(10);
  let file;
  const setupHome = (h) => {
    const dir = join(h, ".claude/projects/-x-web-app");
    mkdirSync(dir, { recursive: true });
    file = join(dir, `${SID}.jsonl`);
    const rows = [
      { type: "user", message: { role: "user", content: "첫 질문입니다" } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "첫 답입니다" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "ls -la" } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "결과는 보이면 안 됨" }] } },
      { type: "user", isSidechain: true, message: { role: "user", content: "곁가지" } },
      { type: "user", message: { role: "user", content: `키는 ${secret} 이고 서버 토큰은 ${"t".repeat(40)} 이다` } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "마지막 답 <system-reminder>숨김</system-reminder>" }] } },
    ];
    writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  };
  await withServer({ allowPrompt: true, setupHome }, async ({ call }) => {
    const before = readFileSync(file);
    const mt = statSync(file).mtimeMs;
    const out = await call("read_agent", { target: "mac-a", source: "history", messages: 10 });
    assert.match(out, /\[사용자\] 첫 질문입니다/);
    assert.match(out, /\[에이전트\] 첫 답입니다/);
    assert.match(out, /\[도구\] Bash: ls -la/);
    assert.match(out, /\[에이전트·마지막 답\] 마지막 답$/m);
    assert.doesNotMatch(out, /결과는 보이면|곁가지|숨김/);
    assert.doesNotMatch(out, /sk-ant-api03|tttttttttttttttttttttttt/);
    assert.match(out, /\[가림\]/);
    const two = await call("read_agent", { target: "mac-a", source: "history", messages: 2 });
    assert.doesNotMatch(two, /첫 질문/);
    assert.match(two, /더 앞 대화 \d+개: read_agent source=history skip=2/);
    const older = await call("read_agent", { target: "mac-a", source: "history", messages: 2, skip: 2 });
    assert.doesNotMatch(older, /\[에이전트·마지막 답\]/);
    const last = await call("read_agent", { target: "mac-a", source: "last" });
    assert.match(last, /\[마지막 답 전체 · claude · \d+자\]\n마지막 답$/m);
    const dflt = await call("read_agent", { target: "mac-a" });
    // mac-a 는 작업 중이라 옛 답을 붙이지 않고, 이어 읽기 안내만 준다.
    assert.doesNotMatch(dflt, /\[마지막 답 전체 ·/);
    assert.match(dflt, /마지막 답 전체: source=last/);
    assert.ok(readFileSync(file).equals(before) && statSync(file).mtimeMs === mt, "기록 파일은 바뀌지 않음");
    assert.match(await call("read_agent", { target: "w1:p2", source: "history" }), /기록 파일 없음\(codex/);
    assert.match(await call("read_agent", { target: "home:w3:p3", source: "history" }), /기록 파일 없음\(윈도우 홈 기록 읽기는 아직 지원하지 않음/);
  });
});

test("history 파서: codex·grok·cursor·agy", () => {
  const codex = parseCodex([
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "코덱스 질문" }] } },
    { type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":["ls"]}' } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "코덱스 답" }] } },
  ]);
  assert.deepEqual(codex.map((m) => m.role + ":" + m.text), ["user:코덱스 질문", "tool:shell: ls", "assistant:코덱스 답"]);
  const grok = parseGrok([
    { type: "user", content: [{ type: "text", text: "<user_query>\n그록 질문\n</user_query>" }] },
    { type: "user", synthetic_reason: "task_completed", content: [{ type: "text", text: "자동" }] },
    { type: "assistant", content: "그록 답", tool_calls: [{ name: "read_file", arguments: '{"target_file":"/a/b"}' }] },
  ]);
  assert.deepEqual(grok.map((m) => m.role + ":" + m.text), ["user:그록 질문", "assistant:그록 답", "tool:read_file: /a/b"]);
  const cur = parseCursorMessages([
    { role: "user", content: "<user_info>OS</user_info>\n<user_query>커서 질문</user_query>" },
    { role: "assistant", content: [{ type: "reasoning", text: "" }, { type: "text", text: "커서 답" }, { type: "tool-call", toolName: "Shell", args: "{'command': 'git status'}" }] },
    { role: "tool", content: [] },
  ]);
  assert.deepEqual(cur.map((m) => m.role + ":" + m.text.split(":")[0]), ["user:커서 질문", "assistant:커서 답", "tool:Shell"]);
  // protobuf 손으로 만들기: 필드 f 길이구분 = (f<<3|2), len, bytes
  const vi = (n) => {
    const o = [];
    while (n > 127) o.push((n & 0x7f) | 0x80), (n >>>= 7);
    return [...o, n];
  };
  const ld = (f, b) => Buffer.concat([Buffer.from([...vi((f << 3) | 2), ...vi(b.length)]), b]);
  const user = ld(19, ld(2, Buffer.from("에이지 질문")));
  const bot = ld(20, Buffer.concat([ld(1, Buffer.from("에이지 답")), ld(7, Buffer.concat([ld(2, Buffer.from("run_command")), ld(3, Buffer.from('{"CommandLine":"ls"}'))]))]));
  const agy = parseAgySteps([
    { step_type: 14, payload_hex: user.toString("hex") },
    { step_type: 15, payload_hex: bot.toString("hex") },
    { step_type: 132, payload_hex: "00" },
  ]);
  assert.deepEqual(agy.map((m) => m.role + ":" + m.text), ["user:에이지 질문", "assistant:에이지 답", "tool:run_command: ls"]);
  assert.equal(pbFields(Buffer.from([0xff])).length, 0, "깨진 protobuf 는 조용히 무시");
});

test("redact: 토큰·키처럼 보이는 문자열만 가림", () => {
  const s = redact(
    "ghp_" + "a1".repeat(15) + " password=hunter2hunter2 Bearer abcdefghijklmnop1234 sbp_" + "9f".repeat(15) +
      " uuid 12345678-9abc-4def-8123-456789abcdef commit 1a2b3c4 경로 /Users/x/Projects/web-app 일반문장"
  );
  assert.doesNotMatch(s, /ghp_|hunter2|abcdefghijklmnop1234|sbp_/);
  assert.match(s, /12345678-9abc-4def-8123-456789abcdef/);
  assert.match(s, /1a2b3c4/);
  assert.match(s, /\/Users\/x\/Projects\/web-app 일반문장/);
});

test("e2e: 새 설치 기본값(allowPrompt=true, 선택 기능 없음)은 herdr 만 쓰는 도구만 연다", async () => {
  await withServer({ allowPrompt: true, home: false, config: { windowsHome: { enabled: false }, ovis: { enabled: false } } }, async ({ request, call }) => {
    const names = (await request("tools/list", {}, "2026-07-28")).result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "agent_open", "agent_stop", "close_check", "close_run", "herdr_rename", "listen_typed", "needs_me", "open_items",
      "pane_arrange", "pane_label", "pane_screen", "pane_split", "prompt_agent", "read_agent",
      "refresh_check", "refresh_run", "refresh_status", "show_space", "space_map", "space_open",
      "standup", "tab_open", "wait_needs_me", "watch_realtime",
    ]);
    const s = await call("standup");
    assert.match(s, /에이전트 2개 \(맥 2\)/);
    assert.doesNotMatch(s, /응답 없음/);
  });
});

test("e2e: allowPrompt 를 문자열 \"true\" 로 써도 지시 도구가 켜진다", async () => {
  await withServer({ allowPrompt: "true", config: { windowsHome: { enabled: false } } }, async ({ request }) => {
    const names = (await request("tools/list", {}, "2026-07-28")).result.tools.map((t) => t.name);
    assert.ok(names.includes("space_map") && names.includes("pane_split"));
  });
});
