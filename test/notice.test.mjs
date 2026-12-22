// "그사이 끝난 것" 단위 시험: 가짜 herdr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createNotice, excerptOf, nameOf } from "../notice.mjs";

const working = (n) => ({ pane_id: `w1:p${n}`, agent: "claude", agent_status: "working", state_change_seq: 1, cwd: "/x/web-app" });
const done = (n, seq = 2) => ({ pane_id: `w1:p${n}`, agent: "claude", agent_status: "done", state_change_seq: seq, completion_seq: seq, cwd: "/x/web-app" });
const blocked = (n) => ({ pane_id: `w1:p${n}`, agent: "claude", agent_status: "blocked", state_change_seq: 3, cwd: "/x/web-app" });

function rig(agents, opts = {}) {
  const st = { agents, t: 1000 };
  const macRun = async (args) => JSON.stringify(args[0] === "agent"
    ? { result: { agents: st.agents } }
    : { result: { panes: st.agents.map((a) => ({ pane_id: a.pane_id, label: `${a.pane_id} 영상 ${a.pane_id.slice(-1)}번 claude` })) } });
  return [createNotice({ macRun, clock: () => st.t, ...opts }), st];
}

test("이름: 좌표를 뗀 pane 이름 + 주소, 이름이 없으면 폴더", () => {
  assert.equal(nameOf(done(3), "w1:p3 재난 영상 claude"), "재난 영상 claude (w1:p3)");
  assert.equal(nameOf(done(3), ""), "web-app (w1:p3)");
});

test("처음 본 상태는 알리지 않고, 일하다 끝난 것을 한 번만 알림", async () => {
  const [n, st] = rig([done(1), working(2)]);
  assert.equal(await n.take(), null);
  st.agents = [done(1), done(2)];
  const note = await n.take();
  assert.match(note, /답이 옴 1개:\n- 영상 2번 claude \(w1:p2\) · 방금\n/);
  assert.match(note, /답이 왔어요/);
  assert.equal(await n.take(), null);
});

test("한가하던 pane 이 그사이 새 작업을 하나 끝냄(completion_seq 변화)", async () => {
  const [n, st] = rig([done(1, 2)]);
  await n.poll();
  st.agents = [done(1, 9)];
  assert.match(await n.take(), /답이 옴 1개/);
});

test("말하기 전에 다시 일을 시작했으면 알리지 않음", async () => {
  const [n, st] = rig([working(1)]);
  await n.poll();
  st.agents = [done(1)];
  await n.poll();
  st.agents = [working(1)];
  assert.equal(await n.take(), null);
});

test("승인 대기는 따로, 이미 풀렸으면 알리지 않음", async () => {
  const [n, st] = rig([working(1), working(2)]);
  await n.poll();
  st.agents = [blocked(1), blocked(2)];
  await n.poll();
  st.agents = [blocked(1), working(2)];
  assert.match(await n.take(), /승인·답변을 기다림 1개:\n- 영상 1번 claude \(w1:p1\)\n/);
});

test("많으면 세 개만, 지금 묻는 pane 은 뺌", async () => {
  const [n, st] = rig([1, 2, 3, 4, 5].map(working));
  await n.poll();
  st.agents = [1, 2, 3, 4, 5].map((i) => done(i));
  assert.match(await n.take("w1:p5"), /답이 옴 4개:[\s\S]*- 외 1개/);
});

test("새로고침 중인 pane, 닫힌 pane, 2시간 지난 것은 알리지 않음", async () => {
  const [n, st] = rig([working(1), working(2), working(3)], { ignore: (p) => p === "w1:p1" });
  await n.poll();
  st.agents = [done(1), done(2), done(3)];
  await n.poll();
  st.agents = [done(1), done(3)];
  st.t += 3 * 60 * 60_000;
  assert.equal(await n.take(), null);
});

test("얹는 도구, 비우는 도구, 건드리지 않는 도구", async () => {
  const [n, st] = rig([working(1)]);
  await n.poll();
  const tools = {};
  const server = { registerTool: (name, _c, h) => { tools[name] = h; } };
  n.attach(server);
  for (const name of ["usage", "approval_check", "needs_me"]) server.registerTool(name, {}, async () => ({ content: [{ type: "text", text: name }] }));
  st.agents = [done(1)];
  assert.equal((await tools.approval_check({})).content.length, 1);
  const res = await tools.usage({});
  assert.equal(res.content[0].text, "usage");
  assert.match(res.content[1].text, /^\[그사이\]\n답이 옴 1개/);
  assert.equal((await tools.usage({})).content.length, 1);
  st.agents = [done(1, 7)];
  await tools.needs_me({});
  assert.equal((await tools.usage({})).content.length, 1);
});

const turn = (role, ts, text) => ({ role, ts, parts: [{ kind: "text", text }] });
async function after(turns, target) {
  const [n, st] = rig([working(1)], { conversation: async () => (typeof turns === "function" ? turns() : turns) });
  st.t = Date.parse("2026-12-16T15:31:30Z");
  await n.poll();
  st.agents = [done(1)];
  return n.take(target);
}

test("마지막 답과 시각을 함께 알림", async () => {
  const note = await after([turn("user", "2026-12-16T15:29:21Z", "번호 고쳐 줘"), turn("assistant", "2026-12-16T15:29:22Z", "p4에 맡겼고 진행 중입니다.")]);
  assert.match(note, /· 2분 전 · 마지막 답: p4에 맡겼고 진행 중입니다\./);
  assert.match(note, /되묻지 않는다/);
});

test("그 답 뒤에 이미 지시를 보냈으면 알리지 않음", async () => {
  assert.equal(await after([turn("assistant", "2026-12-16T15:28:55Z", "한 명입니다. 고칠까요?"), turn("user", "2026-12-16T15:29:21Z", "고쳐 주세요")]), null);
});

test("Ovis 가 안 되면 이름과 시각만이라도 알림", async () => {
  const note = await after(() => { throw new Error("down"); });
  assert.match(note, /- 영상 1번 claude \(w1:p1\) · 방금\n/);
  assert.doesNotMatch(note, /마지막 답/);
});

test("읽거나 지시하는 pane 을 이름으로 불러도 뺌", async () => {
  assert.equal(await after(null, "w1:p1 영상 1번 claude"), null);
});

test("긴 답은 앞과 끝을 남김", () => {
  const out = excerptOf("결론입니다. " + "가".repeat(600) + " 진행할까요?");
  assert.ok(out.length < 320);
  assert.match(out, /^결론입니다\..* … .*진행할까요\?$/);
});
