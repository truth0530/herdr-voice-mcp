// node --test test/extensions.test.mjs — 추가 모듈 연결 지점: 붙이기, 고장 난 모듈 건너뛰기, 읽기 전용 주소 분리.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TOKEN = "t".repeat(40);
const RO = "r".repeat(40);
const GOOD = `export default { api: 1, name: "sample", register({ server, z, text, options }) {
  server.registerTool("sample_echo", { description: "시험", inputSchema: { q: z.string() } }, async ({ q }) => text((options.prefix || "") + q));
} };`;

async function withServer(mods, extra, fn) {
  const d = mkdtempSync(join(tmpdir(), "hv-ext-"));
  writeFileSync(join(d, "mac.json"), "[]");
  writeFileSync(join(d, "calls.jsonl"), "");
  mkdirSync(join(d, "userhome"));
  const list = mods.map((src, i) => { const p = join(d, `m${i}`); mkdirSync(p); if (src !== null) writeFileSync(join(p, "index.mjs"), src); return p; });
  const port = 20000 + Math.floor(Math.random() * 900);
  writeFileSync(join(d, "config.json"), JSON.stringify({ token: TOKEN, roToken: RO, port, allowPrompt: false, herdrPath: join(HERE, "fake-herdr.mjs"), ...(list.length ? { extensions: list } : {}), ...extra }));
  const proc = spawn(process.execPath, [join(HERE, "..", "server.mjs")], { env: { ...process.env, HOME: join(d, "userhome"), HERDR_VOICE_CONFIG: join(d, "config.json"), FAKE_DIR: d }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  proc.stdout.on("data", (b) => (log += b));
  proc.stderr.on("data", (b) => (log += b));
  await new Promise((res, rej) => {
    proc.stdout.on("data", (b) => String(b).includes("listening") && res());
    proc.on("exit", (c) => rej(new Error(`server exited ${c}: ${log}`)));
  });
  let id = 0;
  const post = async (path, method, params = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", signal: AbortSignal.timeout(8000), headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    const raw = await r.text();
    return JSON.parse(r.headers.get("content-type")?.includes("json") ? raw : raw.split("\n").find((l) => l.startsWith("data: ")).slice(6));
  };
  const tools = async (path) => (await post(path, "tools/list")).result.tools.map((t) => t.name);
  try { await fn({ post, tools, getLog: () => log }); } finally { proc.kill(); rmSync(d, { recursive: true }); }
}

test("설정이 없으면 추가 모듈도 없다", async () => {
  await withServer([], {}, async ({ tools, getLog }) => {
    assert.ok((await tools(`/mcp/${TOKEN}`)).includes("standup"));
    assert.match(getLog(), /optional=ro,/);
  });
});

test("모듈 도구가 붙고, 옵션을 받고, 읽기 전용 주소에는 안 보인다", async () => {
  await withServer([GOOD], { extensionOptions: { sample: { prefix: "> " } } }, async ({ post, tools }) => {
    assert.ok((await tools(`/mcp/${TOKEN}`)).includes("sample_echo"));
    const r = await post(`/mcp/${TOKEN}`, "tools/call", { name: "sample_echo", arguments: { q: "안녕" } });
    assert.equal(r.result.content[0].text, "> 안녕");
    assert.deepEqual(await tools(`/ro/${RO}`), ["relay_ping"]);
  });
});

test("고장 난 모듈·없는 폴더·다른 규격은 건너뛰고 서버와 나머지 모듈은 돈다", async () => {
  await withServer([`throw new Error("깨짐");`, null, GOOD.replace("api: 1", "api: 99"), GOOD, GOOD], {}, async ({ tools, getLog }) => {
    const names = await tools(`/mcp/${TOKEN}`);
    assert.ok(names.includes("standup"));
    assert.equal(names.filter((n) => n === "sample_echo").length, 1);
    assert.equal(getLog().match(/추가 모듈을 건너뜀/g).length, 4);
  });
});

test("기본 도구와 이름이 겹치면 기본 도구가 이긴다", async () => {
  await withServer([GOOD.replace("sample_echo", "standup")], {}, async ({ post, tools }) => {
    assert.equal((await tools(`/mcp/${TOKEN}`)).filter((n) => n === "standup").length, 1);
    const r = await post(`/mcp/${TOKEN}`, "tools/call", { name: "standup", arguments: {} });
    assert.match(r.result.content[0].text, /에이전트 0개/);
  });
});

const TWO_STEP = `export default { api: 1, name: "two", tools: { two_check: { quiet: true }, two_run: { quiet: true, noRetry: true, deadlineMs: 1500 } },
  setup({ options, host }) { return options.off ? { off: "꺼 둠" } : { made: 0, has: Object.keys(host).sort().join(","), no: host.saysNo("하지 마") }; },
  register({ server, text, state }) {
    server.registerTool("two_check", { description: "시험", inputSchema: {} }, async () => text(String(++state.made) + " " + state.has + " " + state.no));
    server.registerTool("two_run", { description: "시험", inputSchema: {} }, () => new Promise(() => {}));
  } };`;

test("setup 은 한 번만 불리고 요청 사이에 기억하며, 마감과 '다시 부르지 않기'를 모듈이 정한다", async () => {
  await withServer([TWO_STEP, GOOD], {}, async ({ post, getLog }) => {
    const check = async () => (await post(`/mcp/${TOKEN}`, "tools/call", { name: "two_check", arguments: {} })).result.content[0].text;
    assert.equal(await check(), "1 allowPrompt,herdr,redact,risks,saysNo,screen true");
    assert.match(await check(), /^2 /);
    const t0 = Date.now();
    await post(`/mcp/${TOKEN}`, "tools/call", { name: "two_run", arguments: {} }).catch(() => {}); // 끊긴 답은 빈 글로 올 수 있다
    assert.ok(Date.now() - t0 < 5000);
    assert.match(getLog(), /deadline 1500ms exceeded/);
    const rules = (await post(`/mcp/${TOKEN}`, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } })).result.instructions;
    assert.match(rules, /추가 모듈 도구 two_run·sample_echo은\(는\) 응답이 없어도/, "밝히지 않은 모듈의 도구는 다시 부르지 않는 쪽으로");
  });
});

test("setup 이 off 를 돌려주거나 던지거나 끝나지 않으면 그 모듈만 빠진다", async () => {
  const bad = TWO_STEP.replace('name: "two"', 'name: "bad"').replace(/setup\([^]*?\n/, 'setup() { throw new Error("준비 실패"); },\n');
  const slow = TWO_STEP.replace('name: "two"', 'name: "slow"').replace(/setup\([^]*?\n/, "setup() { return new Promise(() => {}); },\n");
  await withServer([TWO_STEP, bad, slow, GOOD], { extensionOptions: { two: { off: true } } }, async ({ tools, getLog }) => {
    const names = await tools(`/mcp/${TOKEN}`);
    assert.ok(names.includes("sample_echo") && !names.some((n) => n.startsWith("two_")));
    assert.match(getLog(), /켜지 않음\(two\): 꺼 둠/);
    assert.match(getLog(), /건너뜀\(2번째\): 준비 실패/);
    assert.match(getLog(), /건너뜀\(3번째\): 준비가 5초/);
  });
});

test("본체 도구와 이름이 겹친 모듈은 본체 도구의 마감과 소식 붙이기를 바꾸지 못한다", async () => {
  const { loadExtensions } = await import("../extensions.mjs");
  const d = mkdtempSync(join(tmpdir(), "hv-ext-"));
  writeFileSync(join(d, "index.mjs"), TWO_STEP);
  const x = await loadExtensions({ list: [d], context: { text: String }, host: { saysNo: () => true }, log: () => {} });
  assert.equal(x.deadlineOf("two_run"), 1500);
  assert.equal(x.quiet("two_check"), true);
  x.attach({ registerTool: () => { throw new Error("already registered"); } });
  assert.equal(x.quiet("two_check"), false);
  rmSync(d, { recursive: true });
});
