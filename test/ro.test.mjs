// node --test test/ro.test.mjs — 읽기 전용 전용 주소(/ro/<roToken>)가 두 도구만 열고, 기존 주소와 서로 섞이지 않는지.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..");
const TOKEN = "t".repeat(40);
const RO = "r".repeat(40);

async function withRo(config, fn) {
  const d = mkdtempSync(join(tmpdir(), "hv-ro-"));
  writeFileSync(join(d, "mac.json"), "[]");
  writeFileSync(join(d, "calls.jsonl"), "");
  const home = join(d, "userhome");
  mkdirSync(home);
  const port = 19000 + Math.floor(Math.random() * 900);
  writeFileSync(join(d, "config.json"), JSON.stringify({ token: TOKEN, port, allowPrompt: false, herdrPath: join(HERE, "fake-herdr.mjs"), lidguard: { enabled: true }, allowWifi: true, ...config }));
  const proc = spawn(process.execPath, [join(ROOT, "server.mjs")], { env: { ...process.env, HOME: home, HERDR_VOICE_CONFIG: join(d, "config.json"), FAKE_DIR: d }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  proc.stdout.on("data", (b) => (log += b));
  proc.stderr.on("data", (b) => (log += b));
  await new Promise((res, rej) => {
    proc.stdout.on("data", (b) => String(b).includes("listening") && res());
    proc.on("exit", (c) => rej(new Error("server exited " + c)));
  });
  let id = 0;
  const post = async (path, method, params = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    const raw = await r.text();
    let data = null;
    try { data = JSON.parse(r.headers.get("content-type")?.includes("json") ? raw : raw.split("\n").find((l) => l.startsWith("data: ")).slice(6)); } catch {}
    return { status: r.status, data };
  };
  try { await fn({ post, getLog: () => log }); } finally { proc.kill(); rmSync(d, { recursive: true }); }
}

test("ro 주소: 도구는 relay_ping 과 sleep_status 둘뿐", async () => {
  await withRo({ roToken: RO }, async ({ post }) => {
    const r = await post(`/ro/${RO}`, "tools/list");
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.result.tools.map((t) => t.name).sort(), ["relay_ping", "sleep_status"]);
    const ping = await post(`/ro/${RO}`, "tools/call", { name: "relay_ping", arguments: {} });
    assert.match(ping.data.result.content[0].text, /읽기 전용/);
    const st = await post(`/ro/${RO}`, "tools/call", { name: "sleep_status", arguments: {} });
    assert.ok(st.data.result.content[0].text.length > 0);
  });
});

test("ro 주소: 쓰기·전송·승인·와이파이 도구는 호출해도 거절", async () => {
  await withRo({ roToken: RO }, async ({ post }) => {
    for (const name of ["standup", "prompt_agent", "approval_press", "sleep_stop", "sleep_extend", "wifi", "close_run", "agent_open"]) {
      const r = await post(`/ro/${RO}`, "tools/call", { name, arguments: {} });
      const failed = r.data?.error || r.data?.result?.isError;
      assert.ok(failed, `${name} 이(가) ro 주소에서 열려 있음: ${JSON.stringify(r.data).slice(0, 120)}`);
    }
  });
});

test("두 주소는 서로의 토큰을 받지 않는다", async () => {
  await withRo({ roToken: RO }, async ({ post }) => {
    assert.equal((await post(`/mcp/${RO}`, "tools/list")).status, 404);
    assert.equal((await post(`/ro/${TOKEN}`, "tools/list")).status, 404);
    assert.equal((await post(`/ro/${"x".repeat(40)}`, "tools/list")).status, 404);
  });
});

test("기존 /mcp/ 주소는 그대로 전체 도구를 연다", async () => {
  await withRo({ roToken: RO }, async ({ post }) => {
    const r = await post(`/mcp/${TOKEN}`, "tools/list");
    assert.equal(r.status, 200);
    const names = r.data.result.tools.map((t) => t.name);
    for (const n of ["standup", "sleep_status", "wifi"]) assert.ok(names.includes(n), n);
    assert.ok(names.length > 5);
  });
});

test("roToken 이 없거나 짧거나 token 과 같으면 /ro/ 는 꺼져 있다", async () => {
  for (const roToken of [undefined, "short", TOKEN]) {
    await withRo({ roToken }, async ({ post }) => {
      assert.equal((await post(`/ro/${roToken || RO}`, "tools/list")).status, 404);
      assert.equal((await post(`/mcp/${TOKEN}`, "tools/list")).status, 200);
    });
  }
});

test("로그에 두 토큰 값이 남지 않는다", async () => {
  await withRo({ roToken: RO }, async ({ post, getLog }) => {
    await post(`/ro/${RO}`, "tools/list");
    await post(`/ro/${"x".repeat(40)}`, "tools/list");
    await post(`/mcp/${TOKEN}`, "tools/list");
    await new Promise((r) => setTimeout(r, 200));
    const log = getLog();
    assert.ok(!log.includes(RO), "ro 토큰이 로그에 있음");
    assert.ok(!log.includes(TOKEN), "token 이 로그에 있음");
    assert.match(log, /ro:tools\/list/);
  });
});
