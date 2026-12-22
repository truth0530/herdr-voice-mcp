// node --test test/hints.test.mjs — markPromptAgentNonDestructive 는 prompt_agent 의 destructiveHint 하나만 바꾼다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TOKEN = "t".repeat(40);

async function hints(extra) {
  const d = mkdtempSync(join(tmpdir(), "hv-hint-"));
  writeFileSync(join(d, "mac.json"), "[]");
  writeFileSync(join(d, "calls.jsonl"), "");
  mkdirSync(join(d, "userhome"));
  const port = 22000 + Math.floor(Math.random() * 900);
  // 되돌리기 어려운 도구가 모두 보이도록 선택 기능까지 켠다.
  writeFileSync(join(d, "config.json"), JSON.stringify({ token: TOKEN, port, allowPrompt: true, herdrPath: join(HERE, "fake-herdr.mjs"), ovis: { enabled: true, url: "http://127.0.0.1:9" }, ...extra }));
  const proc = spawn(process.execPath, [join(HERE, "..", "server.mjs")], { env: { ...process.env, HOME: join(d, "userhome"), HERDR_VOICE_CONFIG: join(d, "config.json"), FAKE_DIR: d }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  proc.stderr.on("data", (b) => (log += b));
  try {
    await new Promise((res, rej) => {
      proc.stdout.on("data", (b) => { log += b; if (log.includes("listening")) res(); });
      proc.on("exit", (c) => rej(new Error(`server exited ${c}: ${log}`)));
    });
    const r = await fetch(`http://127.0.0.1:${port}/mcp/${TOKEN}`, { method: "POST", signal: AbortSignal.timeout(8000), headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    const raw = await r.text();
    const data = JSON.parse(r.headers.get("content-type")?.includes("json") ? raw : raw.split("\n").find((l) => l.startsWith("data: ")).slice(6));
    return Object.fromEntries(data.result.tools.map((t) => [t.name, t.annotations ?? null]));
  } finally { proc.kill(); rmSync(d, { recursive: true }); }
}

test("기본은 되돌리기 어려운 작업으로 알리고, true 일 때만 prompt_agent 하나가 바뀐다", async () => {
  const [base, on, str] = await Promise.all([hints({}), hints({ markPromptAgentNonDestructive: true }), hints({ markPromptAgentNonDestructive: "true" })]);
  assert.deepEqual(base.prompt_agent, { readOnlyHint: false, destructiveHint: true });
  assert.deepEqual(on, { ...base, prompt_agent: { readOnlyHint: false, destructiveHint: false } });
  assert.deepEqual(str, base);
  for (const n of ["close_run", "approval_press"]) assert.equal(on[n].destructiveHint, true, n);
});
