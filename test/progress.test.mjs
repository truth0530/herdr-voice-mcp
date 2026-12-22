// "어디까지 했어?" / "문서 뭐 있어?" 단위 시험: 가짜 Ovis HTTP 서버 + 임시 폴더.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ago, createProgress, lastOf, recentOutputs } from "../progress.mjs";

const NOW = Date.parse("2026-12-16T15:00:00Z");
const turn = (role, ts, ...parts) => ({ role, ts, parts });
const say = (text) => ({ kind: "text", text });
const TURNS = [
  turn("user", "2026-12-16T14:00:00Z", say("사진 정리해 줘")),
  turn("assistant", "2026-12-16T14:10:00Z", { kind: "tool", summary: "옛 도구" }, say("120장 중 80장 했습니다")),
  turn("assistant", "2026-12-16T14:30:00Z", { kind: "tool", summary: "남은 40장 옮기는 중" }),
  turn("user", "2026-12-16T14:40:00Z", { kind: "notice", text: "Successfully updated" }),
];

async function rig(answers, run, agent = {}) {
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const body = answers[/pane\/(\w+)/.exec(req.url)[1]];
    res.writeHead(body === undefined ? 500 : 200, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const a = { pane_id: "w1:p1", agent: "claude", agent_status: "working", machine: "mac", cwd: "/x/photos", ...agent };
  const p = createProgress({
    url: `http://127.0.0.1:${s.address().port}`, now: () => NOW, outputs: async () => [{ path: "out/보고서.pdf", modified: "2026-12-16T13:00:00Z" }],
    registry: { resolveTarget: async (t) => { if (t !== "w1:p1") throw new Error(`'${t}' 에이전트를 찾을 수 없습니다.`); return a; } },
  });
  try { await run(p, seen); } finally { s.close(); }
}

test("시각 말하기", () => {
  assert.equal(ago("2026-12-16T14:59:40Z", NOW), "방금");
  assert.equal(ago("2026-12-16T14:20:00Z", NOW), "40분 전");
  assert.equal(ago("2026-12-16T10:00:00Z", NOW), "5시간 전");
  assert.equal(ago("2026-12-07T10:00:00Z", NOW), "9일 전");
});

test("마지막 지시·답·하던 일, 알림 줄은 지시가 아님", () => {
  const r = lastOf(TURNS);
  assert.equal(r.asked.text, "사진 정리해 줘");
  assert.equal(r.said.text, "120장 중 80장 했습니다");
  assert.equal(r.tool, "남은 40장 옮기는 중");
});

test("할 일 목록이 있으면 개수·하는 중·남은 것", () => rig({
  plan: { plan: { steps: [
    { label: "목록 만들기", status: "completed" }, { label: "옮기기", active: "옮기는 중", status: "in_progress" }, { label: "보고서", status: "pending" },
  ] } },
  conversation: { turns: TURNS },
}, async (p, seen) => {
  const out = await p.progress("w1:p1");
  for (const re of [/지금 작업 중/, /할 일 3개 중 1개 완료/, /하는 중: 옮기는 중/, /남음: 보고서/, /받은 지시 \(1시간 전\): 사진 정리해 줘/, /방금 하던 일: 남은 40장/]) assert.match(out, re);
  assert.ok(seen.every((x) => x.startsWith("GET ")));
}));

test("목록이 없으면 그렇다고 말하고 마지막 대화로 답함", () => rig({ plan: { plan: null }, conversation: { turns: TURNS } }, async (p) => {
  const out = await p.progress("w1:p1");
  assert.match(out, /할 일 목록을 따로 만들어 두지 않았습니다/);
  assert.match(out, /120장 중 80장/);
}, { agent_status: "idle" }));

test("Ovis 가 없으면 그렇다고 말함", () => rig({}, async (p) => {
  assert.match(await p.progress("w1:p1"), /Ovis 가 응답하지 않아/);
}));

test("문서 목록: 게시 페이지·결과물·md", () => rig({
  docs: { root: "/x/photos", documents: [{ path: "docs/정리.md", modified: "2026-12-16T14:30:00Z" }] },
  artifacts: { artifacts: [{ title: "사진 보고", url: "https://claude.ai/a/1", at: null }] },
}, async (p) => {
  const out = await p.documents("w1:p1");
  for (const re of [/폴더: photos/, /사진 보고 https:\/\/claude\.ai\/a\/1/, /out\/보고서\.pdf \(2시간 전\)/, /docs\/정리\.md \(30분 전\)/]) assert.match(out, re);
}));

test("윈도우 pane, 주소 없음, 없는 pane", () => rig({}, async (p) => {
  assert.match(await p.progress("win:w1:p1"), /맥 pane만/);
  assert.match(await p.documents(""), /pane 주소/);
  assert.match(await p.documents("w9:p9"), /찾을 수 없습니다/);
}));

test("결과물 찾기: 최근 문서 종류만, 숨김·의존성 폴더와 오래된 것은 뺌", async () => {
  const root = await mkdtemp(join(tmpdir(), "progress-test-"));
  try {
    for (const d of ["out", ".git", "node_modules"]) await mkdir(join(root, d));
    for (const f of ["out/새.pdf", "표.xlsx", "옛.pdf", "코드.js", ".git/x.pdf", "node_modules/y.pdf"]) await writeFile(join(root, f), "x");
    const old = new Date(Date.now() - 30 * 86400_000);
    await utimes(join(root, "옛.pdf"), old, old);
    const found = (await recentOutputs(root, Date.now())).map((f) => f.path.normalize("NFC")).sort();
    assert.deepEqual(found, ["out/새.pdf", "표.xlsx"].sort());
    assert.deepEqual(await recentOutputs("/", Date.now()), []);
  } finally {
    await rm(root, { recursive: true });
  }
});
