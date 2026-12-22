// 통화 중 채팅 단위 시험: 임시 파일.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTyped } from "../typed.mjs";

async function rig(run) {
  const dir = await mkdtemp(join(tmpdir(), "typed-test-"));
  const file = join(dir, "typed.jsonl");
  const type = (text, at = Date.now()) => appendFile(file, JSON.stringify({ at, text }) + "\n");
  try { await run(createTyped({ file, pollMs: 20 }), type, file); } finally { await rm(dir, { recursive: true }); }
}

test("기다리는 중에 치면 1초 안에 돌아옴", () => rig(async (t, type) => {
  const t0 = Date.now();
  const waiting = t.listen({ seconds: 5 });
  setTimeout(() => type("4번한테 배포 말라 해"), 120);
  assert.match(await waiting, /> 4번한테 배포 말라 해/);
  assert.ok(Date.now() - t0 < 1000);
}));

test("부르기 직전에 쳐 둔 글도 받고, 한 번 받은 글은 다시 안 옴", () => rig(async (t, type) => {
  await type("첫 줄");
  await type("둘째 줄");
  assert.match(await t.listen({ seconds: 1 }), /> 첫 줄\n> 둘째 줄/);
  assert.match(await t.listen({ seconds: 0.1 }), /아직 친 글이 없습니다/);
}));

test("오래전에 친 글은 들려주지 않음", () => rig(async (t, type) => {
  await type("어제 친 글", Date.now() - 3600_000);
  assert.match(await t.listen({ seconds: 0.1 }), /아직 친 글이 없습니다/);
}));

test("덜 써진 줄은 기다림", () => rig(async (t, _type, file) => {
  const line = JSON.stringify({ at: Date.now(), text: "반쪽" });
  await appendFile(file, line.slice(0, 10));
  assert.match(await t.listen({ seconds: 0.1 }), /아직 친 글이 없습니다/);
  await appendFile(file, line.slice(10) + "\n");
  assert.match(await t.listen({ seconds: 1 }), /> 반쪽/);
}));

test("끊긴 호출은 글을 가져가지 않음", () => rig(async (t, type) => {
  await type("아직 내 것");
  const ac = new AbortController();
  ac.abort();
  assert.match(await t.listen({ seconds: 1, signal: ac.signal }), /취소/);
  assert.match(await t.listen({ seconds: 1 }), /> 아직 내 것/);
}));

test("친 '응'은 승인 확인이 아니라고 알림", () => rig(async (t, type) => {
  await type("응");
  assert.match(await t.listen({ seconds: 1 }), /approval_press 나 refresh_run 의 확인으로 치지 않는다/);
}));
