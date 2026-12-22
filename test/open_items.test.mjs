// open_items: 남은 일·결정 대기 목록 (파일은 임시 폴더, 시계는 가짜).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenItems, MAX_ITEMS } from "../open_items.mjs";

function setup(opts = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "oi-")), "state", "open_items.json");
  let now = 1_000_000;
  const oi = createOpenItems({ file, clock: () => now, ...opts });
  return { oi, file, tick: (ms) => (now += ms) };
}

test("add·list·done·clear 와 결정 대기 먼저", () => {
  const { oi, file } = setup();
  assert.match(oi.run({ action: "list" }), /항목이 없습니다/);
  oi.run({ action: "add", texts: ["보고서 고치기", "  배포  확인 "] });
  const out = oi.run({ action: "add", texts: ["로고 색 정하기"], kind: "decision" });
  assert.match(out, /3개 — 결정 대기 1: 3\) 로고 색 정하기 \/ 남은 일 2: 1\) 보고서 고치기 · 2\) 배포 확인/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(oi.run({ action: "done", ids: [1] }), /2개 — 결정 대기 1: 3\).* \/ 남은 일 1: 2\) 배포 확인/);
  assert.match(oi.run({ action: "done", ids: [9] }), /번호 9인 항목이 없습니다/);
  assert.match(oi.run({ action: "add", texts: ["  "] }), /추가할 내용/);
  assert.match(oi.run({ action: "clear" }), /비웠습니다/);
  assert.match(oi.run({}), /항목이 없습니다/);
});

test("개수 상한과 12시간 자동 정리", () => {
  const { oi, tick } = setup();
  oi.run({ action: "add", texts: Array.from({ length: MAX_ITEMS }, (_, i) => `일 ${i + 1}`) });
  assert.match(oi.run({ action: "add", texts: ["하나 더"] }), /30개까지/);
  tick(12 * 60 * 60_000 + 1);
  assert.match(oi.run({ action: "list" }), /항목이 없습니다/);
});

test("footer: 새 대화면 이어 할지 묻게, 이어지는 대화면 남은 목록만, 대기·복창 도구엔 안 붙임", () => {
  const { oi, tick } = setup();
  assert.equal(oi.footer("standup"), null); // 목록이 없으면 아무것도 안 붙임
  oi.run({ action: "add", texts: ["보고서 고치기"] });
  tick(30 * 60_000);
  assert.match(oi.footer("read_agent"), /^\[지난 대화에서 남은 목록 1개\][\s\S]*지난 목록이 남아 있는데 이어 할까요\?/);
  tick(60_000);
  assert.match(oi.footer("standup"), /^\(남은 목록 — 남은 일 1: 1\) 보고서 고치기\. .*다시 꺼내 말할 것/);
  assert.equal(oi.footer("approval_press"), null);
  assert.equal(oi.footer("watch_realtime"), null);
  tick(21 * 60_000);
  assert.equal(oi.footer("wait_needs_me"), null); // 붙이지 않는 도구도 '새 대화' 시각은 갱신
  assert.match(oi.footer("needs_me"), /^\(남은 목록/);
});

test("attach: 결과 끝에 붙이고 open_items 자신에는 안 붙임", async () => {
  const { oi } = setup();
  oi.run({ action: "add", texts: ["보고서 고치기"] });
  const tools = {};
  const server = { registerTool: (name, _c, h) => (tools[name] = h) };
  oi.attach(server);
  server.registerTool("standup", {}, async () => ({ content: [{ type: "text", text: "현황" }] }));
  server.registerTool("open_items", {}, async () => ({ content: [{ type: "text", text: "목록" }] }));
  const r = await tools.standup({});
  assert.equal(r.content.length, 2);
  assert.match(r.content[1].text, /지난 대화에서 남은 목록/);
  assert.equal((await tools.open_items({})).content.length, 1);
});
