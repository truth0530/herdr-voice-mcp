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
