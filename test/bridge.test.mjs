// node --test test/bridge.test.mjs — 윈도우 홈 직통 경로와 지시 제출 확인.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { argsToRequest, bridgeRun, confirmSubmit, pendingInput } from "../bridge.mjs";
import { parseAgents } from "../machines.mjs";

const FAKE = fileURLToPath(new URL("./fake-ssh.mjs", import.meta.url));
const conf = { ssh: FAKE, sshArgs: [], host: "h", remoteCommand: "herdr --session default remote-api-bridge" };

function withMode(mode, fn) {
  const d = mkdtempSync(join(tmpdir(), "hv-bridge-"));
  const old = { ...process.env };
  process.env.FAKE_SSH_MODE = mode;
  process.env.FAKE_SSH_LOG = join(d, "log.jsonl");
  const log = () => { try { return readFileSync(join(d, "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  return Promise.resolve(fn(log)).finally(() => {
    process.env = old;
    rmSync(d, { recursive: true });
  });
}

test("argsToRequest: 커넥터가 쓰는 명령만 API 요청으로 바꾼다", () => {
  assert.deepEqual(argsToRequest(["agent", "list"]), { method: "agent.list", params: {}, out: "json" });
  assert.deepEqual(argsToRequest(["agent", "read", "w1:p1", "--source", "recent", "--lines", "40"]).params,
    { target: "w1:p1", source: "recent", format: "text", strip_ansi: true, lines: 40 });
  assert.deepEqual(argsToRequest(["agent", "prompt", "w1:p1", `따옴표 " & %PATH% ^ |`]).params, { target: "w1:p1", text: `따옴표 " & %PATH% ^ |` });
  assert.deepEqual(argsToRequest(["pane", "send-keys", "w1:p1", "Enter"]).params, { pane_id: "w1:p1", keys: ["Enter"] });
  assert.equal(argsToRequest(["pane", "list"]), null);
});

test("bridgeRun: 같은 id 응답만 받아 CLI 와 같은 모양으로 돌려준다", () =>
  withMode("ok", async () => {
    const run = bridgeRun(conf, () => { throw new Error("fallback 쓰면 안 됨"); });
    assert.equal(parseAgents(await run(["agent", "list"], 3000))[0].pane_id, "w1:p1");
    assert.equal(await run(["agent", "read", "w2:p3", "--source", "visible"], 3000), "SCREEN w2:p3 visible");
  }));

test("bridgeRun: herdr API 오류는 그대로 올리고 원래 경로로 넘기지 않는다", () =>
  withMode("error", async () => {
    let fell = 0;
    const run = bridgeRun(conf, async () => { fell++; return ""; });
    await assert.rejects(run(["agent", "read", "w1:p1"], 3000), /agent_not_idle/);
    assert.equal(fell, 0);
  }));

test("bridgeRun: 직통이 죽으면 원래 경로(herdr --machine)로 넘긴다", () =>
  withMode("die", async () => {
    const seen = [];
    const run = bridgeRun(conf, async (args) => { seen.push(args); return "FALLBACK"; });
    assert.equal(await run(["agent", "list"], 3000), "FALLBACK");
    assert.equal(await run(["pane", "list"], 3000), "FALLBACK");
    assert.equal(seen.length, 2);
  }));

test("bridgeRun: 지시가 시간 초과면 다시 보내지 않는다(중복 입력 금지)", () =>
  withMode("hang", async (log) => {
    let fell = 0;
    const run = bridgeRun({ ...conf, timeoutMs: 400 }, async () => { fell++; return ""; });
    await assert.rejects(run(["agent", "prompt", "w1:p1", "한 번만"], 3000), /시간 초과/);
    assert.equal(fell, 0);
    assert.equal(log().filter((r) => r.method === "agent.prompt").length, 1);
  }));

test("pendingInput: 입력창에 남은 글만 '대기'로 본다", () => {
  const msg = "집 PC 작업 상태를 확인해 줘";
  assert.equal(pendingInput("기록\n───────────\n❯ 집 PC 작업 상태를 확인해 줘\n───────────\n  ⏵⏵ auto", msg), true);
  // 기록에 같은 글이 있어도 맨 아래 입력창이 비었으면 제출된 것
  assert.equal(pendingInput("❯ 집 PC 작업 상태를 확인해 줘\n● 작업 중\n───────────\n❯ \n───────────\n  ⏵⏵ auto", msg), false);
  // 줄바꿈으로 감긴 긴 글
  const long = "가".repeat(30) + " 그리고 " + "나".repeat(30);
  assert.equal(pendingInput(`❯ ${"가".repeat(30)} 그리\n  고 ${"나".repeat(30)}\n───────────`, long), true);
  assert.equal(pendingInput("› [Pasted text #1 +12 lines]\n\n  GPT · C:\\x", "여러 줄\n지시"), true);
  assert.equal(pendingInput("› Ask Codex to do anything\n\n  GPT · C:\\x", msg), false);
  assert.equal(pendingInput("PS C:\\> ", msg), null);
});

test("confirmSubmit: 남아 있으면 엔터만 다시, 최대 2번", async () => {
  const sleep = async () => {};
  let screens = ["❯ 보낸 글", "❯ "];
  let enters = 0;
  let r = await confirmSubmit({ msg: "보낸 글", sleep, readScreen: async () => screens.shift() ?? "❯ ", sendEnter: async () => enters++ });
  assert.deepEqual(r, { state: "submitted", enterRetries: 1 });
  assert.equal(enters, 1);
  enters = 0;
  r = await confirmSubmit({ msg: "보낸 글", sleep, readScreen: async () => "❯ 보낸 글", sendEnter: async () => enters++ });
  assert.deepEqual(r, { state: "stuck", enterRetries: 2 });
  assert.equal(enters, 2);
  r = await confirmSubmit({ msg: "보낸 글", sleep, readScreen: async () => { throw new Error("x"); }, sendEnter: async () => assert.fail() });
  assert.equal(r.state, "unknown");
});
