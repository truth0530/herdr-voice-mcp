// Ovis 연계 단위 시험: 가짜 Ovis HTTP 서버.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createOvis, formatPrompt, formatUsage, kst } from "../ovis.mjs";
import { createNeeds } from "../needs.mjs";

const PROMPT = { id: "x", agent: "claude", kind: "approval", title: "Bash", question: "배포해도 될까요?", body: "bin/deploy", multi_select: false,
  options: [{ label: "배포" }, { label: "테스트 먼저", description: "npm test" }, { label: "취소" }] };

async function fake(handler, run) {
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const body = handler(req.url);
    res.writeHead(body === undefined ? 500 : 200, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  try { await run(`http://127.0.0.1:${s.address().port}`, seen); } finally { s.close(); }
}
const registry = (agents) => ({
  resolveTarget: async (t) => { const a = agents.find((x) => x.pane_id === t); if (!a) throw new Error(`'${t}' 에이전트를 찾을 수 없습니다.`); return a; },
  listAll: async () => ({ local: { agents, error: null }, agents, machines: [] }),
  runOn: async () => "screen text here",
});
const A = { pane_id: "w1:p1", agent: "claude", agent_status: "blocked", machine: "mac" };

test("kst: UTC 를 한국 시각으로", () => {
  assert.equal(kst("2026-12-19T20:00:00.000Z"), "12월 20일(일) 오전 5시");
  assert.equal(kst("2026-12-22T00:19:46.000Z"), "12월 22일(화) 오전 9시 19분");
  assert.equal(kst(null), null);
});

test("사용량: 남은 비율과 초기화 시각, 만료 표시, 계정은 내보내지 않음", () => {
  const out = formatUsage({ providers: [
    { id: "claude", plan: "max", account: "someone@example.com", problem: null, windows: [{ kind: "week", used_percent: 57, resets_at: "2026-12-19T20:00:00Z" }] },
    { id: "cursor", plan: null, problem: null, windows: [{ kind: "month", scope: "Cursor models", used_percent: 46.1, resets_at: null }] },
    { id: "opencode", plan: null, problem: "expired", windows: [] },
  ] });
  assert.match(out, /Claude max: 주간 43% 남음 \(12월 20일\(일\) 오전 5시 초기화\)/);
  assert.match(out, /Cursor: 월간 Cursor models 54% 남음/);
  assert.match(out, /OpenCode: 로그인 만료/);
  assert.doesNotMatch(out, /example\.com/);
});

test("질문 카드: 종류·질문·내용·번호 선택지, null 은 버림", () => {
  assert.equal(formatPrompt(PROMPT), "승인 요청: 배포해도 될까요?\n내용: bin/deploy\n선택지:\n  1. 배포\n  2. 테스트 먼저 — npm test\n  3. 취소");
  assert.equal(formatPrompt(null), null);
  // 2026-12-16 실기: Claude Code 2.1.348 의 AskUserQuestion 은 fallback 카드로 온다
  assert.equal(formatPrompt({ kind: "menu", fallback: true, question: "점심 뭐 먹을까요?", body: "Claude Code v2 배너", options: [{ label: "김밥" }, { label: "라면" }, { label: "Enter" }, { label: "Esc" }] }),
    "선택 창(화면에서 추정): 점심 뭐 먹을까요?\n선택지:\n  1. 김밥\n  2. 라면");
});

test("Ovis 에는 GET 두 경로만 나간다", async () => {
  await fake((u) => (u === "/api/usage" ? { providers: [] } : { prompt: PROMPT }), async (url, seen) => {
    const o = createOvis({ url, registry: registry([A]), linkBase: "http://mac.example:7317" });
    await o.usage();
    assert.match(await o.paneQuestion(), /\[w1:p1 · claude\]\n승인 요청: 배포해도 될까요/);
    assert.match(await o.paneQuestion("w1:p1"), /2\. 테스트 먼저/);
    await o.phoneLink("w1:p1");
    assert.deepEqual(seen, ["GET /api/usage", "GET /api/pane/prompt?pane_id=w1%3Ap1", "GET /api/pane/prompt?pane_id=w1%3Ap1"]);
  });
});

test("Ovis 가 죽었거나 오류면 말로 알림", async () => {
  await fake(() => undefined, async (url) => {
    const o = createOvis({ url, registry: registry([A]) });
    assert.match(await o.usage(), /응답하지 않아/);
    assert.match(await o.paneQuestion("w1:p1"), /찾지 못했습니다/);
  });
});

test("기다리는 pane 없음, 없는 pane, 원격 pane", async () => {
  const o = createOvis({ url: "http://127.0.0.1:1", registry: registry([{ ...A, agent_status: "idle" }]) });
  assert.match(await o.paneQuestion(), /기다리는 맥 pane이 없습니다/);
  assert.match(await o.paneQuestion("w9:p9"), /찾을 수 없습니다/);
  assert.match(await o.paneQuestion("home:w1:p1"), /맥 pane만/);
  assert.match(await o.phoneLink("home:w1:p1"), /맥 pane만/);
});

test("폰 링크: pane 채팅 화면 주소, Tailscale 이름을 못 찾으면 안내", async () => {
  const o = createOvis({ registry: registry([A]), hostName: async () => "mac.tail.ts.net" });
  assert.match(await o.phoneLink("w1:p1"), /http:\/\/mac\.tail\.ts\.net:7317\/\?pane=w1%3Ap1&view=chat/);
  const none = createOvis({ registry: registry([A]), hostName: async () => null });
  assert.match(await none.phoneLink("w1:p1"), /링크를 만들 수 없습니다/);
  assert.match(await none.phoneLink(""), /어느 pane/);
});

test("needs_me: 막힌 맥 pane은 질문 카드로, 카드가 없으면 화면 끝부분으로", async () => {
  const reg = registry([A]);
  const mk = (promptText) => createNeeds({ registry: reg, promptText, macRun: async () => JSON.stringify({ result: { panes: [] } }) });
  assert.match(await mk(async () => "승인 요청: 배포해도 될까요?\n선택지:\n  1. 배포").needsMe(), /\| 승인 요청: 배포해도 될까요\?\n    \| 선택지:/);
  assert.match(await mk(async () => null).needsMe(), /\| screen text here/);
});

test("사용량: 읽은 시각을 붙이고, 오래전에 확인한 값은 옛 값이라고 알린다", () => {
  const now = Date.parse("2026-12-17T01:30:00Z");
  const p = (id, checked_at) => ({ id, checked_at, windows: [{ kind: "week", used_percent: 60 }] });
  const out = formatUsage({ providers: [
    p("claude", "2026-12-16T15:44:00Z"), p("codex", "2026-12-17T01:29:30Z"), p("grok", "2026-12-17T01:00:00Z"),
  ] }, now);
  assert.match(out, /^12월 17일.*오전 10시 30분에 읽은 값\./);
  assert.match(out, /Claude: 주간 40% 남음 \[주의: 9시간 전에 확인한 옛 값/);
  assert.match(out, /Codex: 주간 40% 남음\n/);
  assert.match(out, /Grok: 주간 40% 남음 \[주의: 30분 전에/);
  assert.match(out, /usage 를 다시 부를 것/);
});

test("사용량: Ovis 가 3초보다 조금 늦어도 기다린다", async () => {
  const { createServer } = await import("node:http");
  const s = createServer((req, res) => setTimeout(() => res.end(JSON.stringify({ providers: [{ id: "claude", windows: [{ kind: "week", used_percent: 61 }] }] })), 400));
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  try {
    const o = createOvis({ url: `http://127.0.0.1:${s.address().port}`, timeoutMs: 100 });
    assert.match(await o.usage(), /39% 남음/);
  } finally {
    s.close();
  }
});
