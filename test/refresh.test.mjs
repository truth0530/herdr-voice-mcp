// pane 새로고침 단위 시험: 가짜 herdr·버전·프로세스. 실제 pane 에는 닿지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRefresh, inputBox, older, readLine } from "../refresh.mjs";

const RULE = "─".repeat(60);
const box = (input, below = "  ⏸ manual mode on") => `⏺ 이전 답\n\n${RULE}\n❯ ${input}\n${RULE}\n${below}`;
const dim = (s) => `\x1b[0m\x1b[2m${s}\x1b[0m`;

test("흐린 글은 쓰다 만 글이 아니다", () => {
  assert.equal(inputBox(box("")).typed, "");
  assert.equal(inputBox(box(dim("3-A만 영구 삭제하고 나머지는 보류해"))).typed, "");
  assert.equal(inputBox(box("배포해")).typed, "배포해");
  assert.equal(inputBox(box(`/restart${dim(" 추천")}`)).typed, "/restart");
  assert.equal(inputBox(box(`\n  둘째 줄에만 쓴 글`)).typed, "둘째 줄에만 쓴 글");
  assert.equal(readLine("\x1b[38;2;255;2;2m색 글자").solid, "색 글자");
  assert.equal(inputBox("Do you want to proceed?\n❯ 1. Yes"), null);
});

test("버전 비교", () => {
  assert.ok(older("2.1.99", "2.1.348"));
  assert.ok(!older("2.1.348", "2.1.348"));
  assert.ok(!older("2.2.0", "2.1.348"));
});

const SID = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const agent = (n, over = {}) => ({ pane_id: `w1:p${n}`, agent: "claude", agent_status: "idle", focused: false, terminal_id: `t${n}`,
  agent_session: { agent: "claude", kind: "id", value: SID(n) }, ...over });

async function rig(agents, run, opts = {}) {
  const st = { agents, labels: {}, screens: {}, versions: {}, detached: {}, keys: [], typed: {}, userText: false, typeLands: true, afterEnter: null };
  agents.forEach((a) => { st.versions[a.pane_id] = "2.1.347"; st.screens[a.pane_id] = box(""); });
  const pid = (p) => Number(p.split(":p")[1]);
  const herdr = async (args) => {
    const [kind, verb, target, extra] = args;
    const out = (result) => JSON.stringify({ result });
    if (kind === "agent" && verb === "list") return out({ agents: st.agents });
    if (kind === "agent" && verb === "get") return out({ agent: st.agents.find((a) => a.pane_id === target) });
    if (kind === "agent" && verb === "read") return st.screens[target];
    if (verb === "list") return out({ panes: st.agents.map((a) => ({ pane_id: a.pane_id, label: st.labels[a.pane_id], scroll: { offset_from_bottom: 0 } })) });
    if (verb === "process-info") return out({ process_info: { foreground_process_group_id: pid(args[3]) } });
    if (verb === "send-text") {
      st.keys.push(`${target} text ${extra}`);
      if (st.typeLands) st.screens[target] = box(extra);
      return "";
    }
    if (verb === "send-keys") {
      st.keys.push(`${target} key ${extra}`);
      st.screens[target] = box("");
      (st.afterEnter ?? ((p) => { st.versions[p] = "2.1.348"; }))(target);
      return "";
    }
    throw new Error(args.join(" "));
  };
  const dir = await mkdtemp(join(tmpdir(), "refresh-test-"));
  let released = 0;
  const r = createRefresh({ herdr, installedVersion: async () => "2.1.348", logFile: join(dir, "log"),
    versionOf: async (p) => st.versions[`w1:p${p}`], detached: async (p) => st.detached[`w1:p${p}`] || 0,
    transcript: async () => ({}), userTextSince: async () => st.userText, lock: async () => () => { released++; },
    sleep: async () => {}, polls: 4, ...opts });
  const go = async () => {
    const code = /확인번호: (\w+)/.exec(await r.check())[1];
    const started = await r.run(code);
    await r.settled();
    return started;
  };
  try { await run(r, st, go, () => released); } finally { await rm(dir, { recursive: true }); }
}

test("미리보기: 옛 버전 + 한가함만 대상, 나머지는 이유와 함께 건너뜀", () => {
  const agents = [agent(1), agent(2, { agent_status: "working" }), agent(3), agent(4, { focused: true }), agent(5),
    agent(6), agent(7), agent(8, { agent_session: null }), agent(9, { agent_status: "blocked" })];
  return rig(agents, async (r, st) => {
    st.screens["w1:p3"] = box("쓰다 만 글");
    st.screens["w1:p5"] = box("", "  2 shells · ↓ to manage");
    st.detached["w1:p6"] = 1;
    st.labels["w1:p7"] = "w1:p7 지휘 담당";
    const out = await r.check();
    assert.match(out, /바로 재시작할 수 있는 pane 1개/);
    for (const re of [/작업 중 1개: w1:p2/, /쓰다 만 글이 있음 1개: w1:p3/, /보고 있는 pane 1개: w1:p4/, /백그라운드 작업이 있음 1개: w1:p5/,
      /따로 도는 프로세스가 있음 1개: w1:p6/, /지휘·보호 pane 1개: w1:p7/, /대화 번호를 모름 1개: w1:p8/, /승인·답변 대기 1개: w1:p9/]) assert.match(out, re);
    assert.deepEqual(st.keys, []);
  });
});

test("최신 pane 은 대상이 아니고, 최신인데 업데이트 실패면 따로 알림", () => rig([agent(1), agent(2)], async (r, st) => {
  st.versions["w1:p1"] = st.versions["w1:p2"] = "2.1.348";
  st.screens["w1:p2"] = box("", "  ✘ Auto-update failed · Try claude doctor");
  const out = await r.check();
  assert.match(out, /재시작할 수 있는 pane 0개/);
  assert.match(out, /최신 버전인데 '업데이트 실패'가 떠 있음\(재시작으로 안 고쳐짐\) 1개: w1:p2/);
  assert.doesNotMatch(out, /확인번호/);
}));

test("실행: /restart 를 치고, 확인한 뒤 Enter, 같은 대화·새 버전이면 성공", () => rig([agent(1), agent(2)], async (r, st, go, released) => {
  await go();
  assert.deepEqual(st.keys, ["w1:p1 text /restart", "w1:p1 key Enter", "w1:p2 text /restart", "w1:p2 key Enter"]);
  assert.match(r.status(), /새 버전으로 돌아옴 2개/);
  assert.equal(released(), 1);
}));

test("입력창에 /restart 가 안 보이면 Enter 를 누르지 않음", () => rig([agent(1)], async (r, st, go) => {
  st.screens["w1:p1"] = box(dim("3-A만 영구 삭제하고 나머지는 보류해"));
  st.typeLands = false;
  await go();
  assert.deepEqual(st.keys, ["w1:p1 text /restart"]);
  assert.match(r.status(), /Enter를 누르지 않음/);
}));

test("다른 글이 대화에 들어가면 전체 중지", () => rig([agent(1), agent(2)], async (r, st, go) => {
  st.afterEnter = () => { st.userText = true; };
  await go();
  assert.equal(st.keys.length, 2);
  assert.match(r.status(), /다른 글이 대화에 들어감/);
}));

test("설정 경고 창이면 누르지 않고 전체 중지", () => rig([agent(1), agent(2)], async (r, st, go) => {
  st.afterEnter = (p) => { st.screens[p] = "Settings Warning\n❯ 1. Continue"; };
  await go();
  assert.equal(st.keys.length, 2);
  assert.match(r.status(), /설정 경고 창/);
}));

test("연속 2개 실패하면 세 번째는 건드리지 않음", () => rig([agent(1), agent(2), agent(3)], async (r, st, go) => {
  st.afterEnter = () => {};
  await go();
  assert.ok(!st.keys.some((k) => k.startsWith("w1:p3")));
  assert.match(r.status(), /연속 2개 실패해서 멈춤/);
}));

test("거절 문구는 이유를 그대로 전함", () => rig([agent(1)], async (r, st, go) => {
  st.afterEnter = (p) => { st.screens[p] = "  ⎿  Can't restart while background tasks are running\n" + box(""); };
  await go();
  assert.match(r.status(), /거절함: .*Can't restart while background tasks/);
}));

test("미리보기 뒤에 작업을 시작한 pane 은 보내기 직전에 건너뜀", () => rig([agent(1)], async (r, st) => {
  const code = /확인번호: (\w+)/.exec(await r.check())[1];
  st.agents[0].agent_status = "working";
  await r.run(code);
  await r.settled();
  assert.deepEqual(st.keys, []);
  assert.match(r.status(), /건너뜀 w1:p1: 작업 중/);
}));

test("확인번호 없이는 시작하지 않고, 잠겨 있어도 시작하지 않음", async () => {
  await rig([agent(1)], async (r, st) => {
    assert.match(await r.run("nope"), /시작하지 않았습니다/);
    assert.deepEqual(st.keys, []);
  });
  await rig([agent(1)], async (r, st, go) => {
    assert.match(await go(), /다른 새로고침 도구가/);
    assert.deepEqual(st.keys, []);
  }, { lock: async () => null });
});
