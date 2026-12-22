// 음성 승인 단위 시험: 가짜 Ovis HTTP 서버 + 가짜 화면.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { choicesOf, createApprove, dialogOf, risksOf } from "../approve.mjs";

const RULE = "─".repeat(60);
const screenFor = (cmd) => `배너\n❯ 사용자 지시\n⏺ 작업 중\n${RULE}\n Bash command\n${"╌".repeat(60)}\n ${cmd}\n${"╌".repeat(60)}\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow\n   3. No\n esc to cancel`;
const opts = (...l) => l.map((label) => ({ label }));
const CARD = { id: "a1", kind: "menu", fallback: true, question: "Do you want to proceed?",
  options: opts("Yes", "Yes, and always allow access to /tmp", "Yes, and switch to auto mode", "No", "Enter", "Esc") };
const A = { pane_id: "w1:p1", agent: "claude", agent_status: "blocked", machine: "mac" };

async function rig(run, { agents = [A] } = {}) {
  const st = { card: structuredClone(CARD), screen: screenFor("rm probe.txt"), posts: [], status: 200, t: 1_000_000 };
  const s = http.createServer(async (req, res) => {
    if (req.method === "POST") {
      let raw = ""; for await (const c of req) raw += c;
      st.posts.push(JSON.parse(raw));
      if (st.status === 200) st.screen = "❯";
      return res.writeHead(st.status, { "content-type": "application/json" }).end("{}");
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ prompt: st.card }));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const dir = await mkdtemp(join(tmpdir(), "approve-test-"));
  const ap = createApprove({
    url: `http://127.0.0.1:${s.address().port}`, settleMs: 0, logFile: join(dir, "log"), now: () => st.t,
    registry: {
      resolveTarget: async (t) => agents.find((x) => x.pane_id === t) ?? (() => { throw new Error("없음"); })(),
      listAll: async () => ({ local: { agents, error: null } }),
      runOn: async () => st.screen,
    },
  });
  const code = async () => /확인번호: (\w+)/.exec(await ap.check("w1:p1"))[1];
  try { await run(ap, st, code, join(dir, "log")); } finally { s.close(); await rm(dir, { recursive: true }); }
}

test("창 추출: 구분선 아래만, 구분선 없거나 질문 없으면 null", () => {
  assert.deepEqual(dialogOf(screenFor("rm x"), "Do you want to proceed?").content, ["Bash command", "rm x"]);
  assert.equal(dialogOf("Bash command\nrm x\nDo you want to proceed?", "Do you want to proceed?"), null);
  assert.equal(dialogOf(screenFor("rm x"), "다른 질문"), null);
});

test("선택지: 승인 창은 Yes/No 만, 원래 순번 유지", () => {
  assert.deepEqual(choicesOf(CARD).allowed, [{ index: 0, label: "Yes", number: 1 }, { index: 3, label: "No", number: 2 }]);
  const plan = choicesOf({ kind: "plan", options: opts("Yes, and auto-accept edits", "Yes, manually approve edits", "No, keep planning") });
  assert.deepEqual(plan.allowed, []);
  const q = choicesOf({ kind: "menu", options: opts("김밥", "라면", "Type something else", "Enter", "Esc") });
  assert.deepEqual(q.allowed.map((o) => o.label), ["김밥", "라면"]);
});

test("종류: 삭제·push·배포·발송", () => {
  assert.deepEqual(risksOf("rm -rf build"), ["삭제"]);
  assert.deepEqual(risksOf("git push origin main"), ["push"]);
  assert.deepEqual(risksOf("bin/deploy"), ["배포"]);
  assert.deepEqual(risksOf("kakao send hi"), ["발송"]);
  assert.deepEqual(risksOf("npm test"), []);
});

test("check 는 누르지 않고 종류·명령·확인번호를 준다", () => rig(async (ap, st) => {
  const out = await ap.check("");
  assert.match(out, /삭제 승인/);
  assert.match(out, /rm probe\.txt/);
  assert.match(out, /1\. Yes\n {2}2\. No/);
  assert.doesNotMatch(out, /always|auto mode|배너/);
  assert.equal(st.posts.length, 0);
}));

test("응 → 원래 순번으로 한 번 누르고 기록", () => rig(async (ap, st, code, log) => {
  const c = await code();
  assert.match(await ap.press({ code: c, choice: 2, label: "No" }), /'No' 눌렀습니다/);
  assert.deepEqual(st.posts, [{ pane_id: "w1:p1", prompt_id: "a1", option_index: 3 }]);
  assert.match(await readFile(log, "utf8"), /"choice":"No"/);
  assert.match(await ap.press({ code: c, choice: 2, label: "No" }), /확인번호가 없거나/);
  assert.equal(st.posts.length, 1);
}));

test("Ovis id 만 바뀐 같은 창은 새 id 로 누름", () => rig(async (ap, st, code) => {
  const c = await code();
  st.card.id = "z9";
  await ap.press({ code: c, choice: 1, label: "Yes" });
  assert.deepEqual(st.posts, [{ pane_id: "w1:p1", prompt_id: "z9", option_index: 0 }]);
}));

test("창 위쪽(스피너 등)만 바뀌면 같은 창", () => rig(async (ap, st, code) => {
  const c = await code();
  st.screen = st.screen.replace("⏺ 작업 중", "✻ 12s");
  await ap.press({ code: c, choice: 1, label: "Yes" });
  assert.equal(st.posts.length, 1);
}));

test("그사이 명령이 바뀌면 안 누르고 새 창을 읽어 줌", () => rig(async (ap, st, code) => {
  const c = await code();
  st.screen = screenFor("bin/deploy");
  const out = await ap.press({ code: c, choice: 1, label: "Yes" });
  assert.match(out, /그사이 창이 바뀌었습니다/);
  assert.match(out, /배포 승인/);
  assert.equal(st.posts.length, 0);
}));

test("창이 사라졌으면 안 누름", () => rig(async (ap, st, code) => {
  const c = await code();
  st.card = null;
  assert.match(await ap.press({ code: c, choice: 1, label: "Yes" }), /누르지 않았습니다/);
  assert.equal(st.posts.length, 0);
}));

test("내용을 못 읽는 창은 확인번호를 주지 않음", () => rig(async (ap, st) => {
  st.screen = "Do you want to proceed?\n1. Yes";
  const out = await ap.check("w1:p1");
  assert.match(out, /내용을 읽지 못했습니다/);
  assert.doesNotMatch(out, /확인번호/);
}));

test("번호와 문구가 안 맞거나 막은 선택지면 안 누름", () => rig(async (ap, st, code) => {
  assert.match(await ap.press({ code: await code(), choice: 2, label: "Yes, and always allow access to /tmp" }), /누르지 않았습니다/);
  assert.match(await ap.press({ code: await code(), choice: 1, label: "No" }), /누르지 않았습니다/);
  assert.match(await ap.press({ code: await code(), choice: 3, label: "Yes, and switch to auto mode" }), /누르지 않았습니다/);
  assert.equal(st.posts.length, 0);
}));

test("확인번호는 10분 뒤 무효", () => rig(async (ap, st, code) => {
  const c = await code();
  st.t += 11 * 60_000;
  assert.match(await ap.press({ code: c, choice: 1, label: "Yes" }), /확인번호가 없거나 지났습니다/);
  assert.equal(st.posts.length, 0);
}));

test("Ovis 409 는 안 눌림으로 보고", () => rig(async (ap, st, code) => {
  st.status = 409;
  assert.match(await ap.press({ code: await code(), choice: 1, label: "Yes" }), /누르는 순간 창이 바뀌었습니다/);
}));

test("윈도우 pane 거부, 기다리는 pane 이 여럿이면 하나씩", async () => {
  await rig(async (ap) => assert.match(await ap.check("win:w1:p1"), /맥 pane만/));
  await rig(async (ap) => assert.match(await ap.check(""), /2개입니다/), { agents: [A, { ...A, pane_id: "w1:p2" }] });
});
