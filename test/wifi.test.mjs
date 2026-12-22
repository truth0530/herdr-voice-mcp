// node --test test/wifi.test.mjs — 가짜 실행기만 쓴다. 실제 Wi-Fi 는 건드리지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wifi } from "../wifi.mjs";

const fake = (answers) => {
  const calls = [];
  return { calls, run: async (_bin, args) => { calls.push(args.slice(1)); return { code: 0, out: "", killed: false, ...answers[args[1]] }; } };
};

test("목록: 번호 목록을 돌려주고 이름은 신뢰 불가로 표시", async () => {
  const f = fake({ result: { out: "아직 전환 기록이 없습니다" }, list: { out: "1. A · 강함 · 저장됨" } });
  const t = await wifi("list", undefined, f);
  assert.match(t, /^1\. A/);
  assert.match(t, /신뢰 불가/);
});

test("연결: 번호를 인자 하나로 넘긴다", async () => {
  const f = fake({ result: { out: "x" }, connect: { out: "4초 뒤 옮깁니다" } });
  assert.match(await wifi("connect", "2", f), /4초 뒤/);
  assert.deepEqual(f.calls.at(-1), ["connect", "2"]);
});

test("옛 앱: connect 를 보내지 않는다", async () => {
  const f = fake({ result: { code: 2, out: "usage: lidguard --net status|auto" } });
  assert.match(await wifi("connect", "2", f), /새 버전/);
  assert.deepEqual(f.calls, [["result"]]);
});

test("연결: 빈 값과 옵션처럼 보이는 값은 거부", async () => {
  for (const bad of [undefined, "", "-x", "a\nb"]) {
    const f = fake({ result: { out: "x" } });
    assert.match(await wifi("connect", bad, f), /번호나 이름/);
    assert.equal(f.calls.length, 1);
  }
});
