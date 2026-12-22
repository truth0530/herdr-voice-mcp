import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLayout, findSpaces, spaceName } from "../layout.mjs";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "layout-test-"));
  for (const d of ["budget", "web-app", "web-app_public", "photo"]) mkdirSync(join(root, d));
  const st = {
    spaces: [{ workspace_id: "w2A", label: "2A web-app" }, { workspace_id: "w2B", label: "2B 가계부" }],
    panes: [
      { pane_id: "w2A:p1", workspace_id: "w2A", tab_id: "w2A:t1", terminal_id: "t1", cwd: "/x/web-app", label: "w2A:p1 web-app codex" },
      { pane_id: "w2A:p2", workspace_id: "w2A", tab_id: "w2A:t2", terminal_id: "t2", cwd: "/x/web-app", label: "" },
      { pane_id: "w2B:p1", workspace_id: "w2B", tab_id: "w2B:t1", terminal_id: "t3", cwd: "/x/b", label: "아무 이름" },
    ],
    tabs: [
      { tab_id: "w2A:t1", workspace_id: "w2A", label: "2A 개발" },
      { tab_id: "w2A:t2", workspace_id: "w2A", label: "2A 배포" },
      { tab_id: "w2B:t1", workspace_id: "w2B", label: "2B 가계부" },
    ],
    agents: [{ pane_id: "w2A:p1", agent: "codex", agent_status: "idle", agent_session: { value: "sess-1" } }],
    busy: {},
    calls: [],
  };
  const out = (result) => JSON.stringify({ result });
  const macRun = async (args) => {
    st.calls.push(args);
    const [a, b] = args;
    if (a === "workspace" && b === "list") return out({ workspaces: st.spaces });
    if (a === "pane" && b === "list") return out({ panes: st.panes });
    if (a === "agent" && b === "list") return out({ agents: st.agents });
    if (a === "pane" && b === "process-info") return out({ process_info: { shell_pid: 1, foreground_process_group_id: st.busy[args[3]] ? 2 : 1, foreground_processes: [{ name: st.busy[args[3]] || "zsh" }] } });
    if (a === "tab" && b === "list") return out({ tabs: st.tabs });
    if (a === "tab" && b === "create") {
      st.tabs.push({ tab_id: "w2A:t9", workspace_id: args[3], label: args[args.indexOf("--label") + 1] });
      st.panes.push({ pane_id: "w2A:p8", workspace_id: args[3], tab_id: "w2A:t9", terminal_id: "t8", cwd: args[5], label: "" });
      return out({ tab: { tab_id: "w2A:t9" } });
    }
    if (a === "workspace" && b === "create") {
      st.spaces.push({ workspace_id: "w9Z", label: args[3] });
      st.panes.push({ pane_id: "w9Z:p1", workspace_id: "w9Z", terminal_id: "t9", cwd: args[5], label: "" });
      return out({ workspace: { workspace_id: "w9Z" } });
    }
    if (a === "pane" && b === "split") {
      st.panes.push({ pane_id: "w2A:p9", workspace_id: "w2A", terminal_id: "t10", cwd: "/x/web-app", label: "" });
      return out({ pane: { pane_id: "w2A:p9" } });
    }
    if (a === "pane" && b === "run") {
      st.agents.push({ pane_id: args[2], agent: args[3], agent_status: st.startStatus || "idle" });
      return "";
    }
    return "";
  };
  let t = 1_000_000;
  const logFile = join(root, "layout.log");
  const l = createLayout({ macRun, roots: [root], logFile, now: () => t, pollMs: 5, startWaitMs: 200 });
  const did = (...head) => st.calls.filter((c) => head.every((x, i) => c[i] === x));
  return { l, st, root, logFile, did, later: (ms) => (t += ms) };
}
const codeOf = (s) => /확인번호: (\w+)/.exec(s)[1];

test("스페이스 이름: 번호 접두사를 떼고 찾는다", () => {
  const s = [{ workspace_id: "w2A", label: "2A web-app" }, { workspace_id: "w2B", label: "2B 가계부" }];
  assert.equal(spaceName(s[0]), "web-app");
  assert.equal(findSpaces("2a", s)[0].workspace_id, "w2A");
  assert.equal(findSpaces("가계부", s)[0].workspace_id, "w2B");
  assert.equal(findSpaces("없는것", s).length, 0);
});

test("스페이스 열기: 번호+이름으로 만들고 첫 칸에 좌표 이름을 붙인다", async () => {
  const { l, did, root } = setup();
  assert.match(await l.openSpace({ name: "사진 정리", folder: "photo" }), /'사진 정리' 스페이스를 열었습니다 \(w9Z:p1, 폴더 photo\)/);
  assert.deepEqual(did("workspace", "create")[0], ["workspace", "create", "--label", "사진 정리", "--cwd", join(root, "photo"), "--no-focus"]);
  assert.deepEqual(did("workspace", "rename")[0], ["workspace", "rename", "w9Z", "9Z 사진 정리"]);
  assert.deepEqual(did("pane", "rename")[0], ["pane", "rename", "w9Z:p1", "w9Z:p1 사진 정리"]);
  assert.equal(did("pane", "run").length, 0);
});

test("스페이스 열기: 같은 이름이 있거나 폴더를 못 찾으면 만들지 않는다", async () => {
  const { l, did } = setup();
  assert.match(await l.openSpace({ name: "가계부" }), /이미 있습니다/);
  assert.match(await l.openSpace({ name: "새것", folder: "세상에없는폴더" }), /찾지 못해 열지 않았습니다/);
  assert.match(await l.openSpace({ name: "새것", folder: "web" }), /폴더가 2개라 열지 않았습니다/);
  assert.match(await l.openSpace({ name: "  " }), /이름을 말해/);
  assert.equal(did("workspace", "create").length, 0);
});

test("쪼개기: 에이전트까지 띄운다", async () => {
  const { l, did } = setup();
  assert.match(await l.split({ target: "w2A:p1", direction: "down", agent: "claude" }), /아래으?로? ?.*새 칸은 w2A:p9 입니다. claude도 떴습니다/);
  assert.deepEqual(did("pane", "split")[0], ["pane", "split", "w2A:p1", "--direction", "down", "--cwd", "/x/web-app", "--no-focus"]);
  assert.deepEqual(did("pane", "rename")[0], ["pane", "rename", "w2A:p9", "w2A:p9 web-app claude"]);
  assert.deepEqual(did("pane", "run"), [["pane", "run", "w2A:p9", "claude"]]);
});

test("쪼개기: 정해진 에이전트 이름만 명령으로 보낸다", async () => {
  const { l, st } = setup();
  assert.match(await l.split({ target: "w2A:p1", agent: "rm -rf ~" }), /띄울 수 있는 것은/);
  assert.equal(st.calls.length, 0);
});

test("쪼개기: 시작 질문 창에 멈추면 알린다", async () => {
  const { l, st } = setup();
  st.startStatus = "blocked";
  assert.match(await l.split({ target: "web-app", agent: "codex" }), /시작 질문 창/);
});

test("좌표 이름: 없는 칸에만 붙이고, 설명을 주면 새로 붙인다", async () => {
  const { l, did } = setup();
  const out = await l.label({ target: "web-app" });
  assert.match(out, /- w2A:p2 web-app/);
  assert.match(out, /그대로 둔 칸: w2A:p1/);
  assert.equal(did("pane", "rename").length, 1);
  assert.match(await l.label({ target: "w2A:p1", note: "UX 진단" }), /w2A:p1 web-app codex UX 진단/);
});

test("닫기: 확인만으로는 아무것도 닫지 않고, 안에 있는 것을 말해 준다", async () => {
  const { l, st, did } = setup();
  st.agents[0].agent_status = "working";
  const out = await l.closeCheck("web-app");
  assert.match(out, /칸 2개가 모두 닫힙니다/);
  assert.match(out, /codex, 작업 중/);
  assert.match(out, /주의: 1개는/);
  assert.equal(did("workspace", "close").length + did("pane", "close").length, 0);
});

test("닫기: 확인 직후 같은 차례에는 닫지 않는다", async () => {
  const { l, did, later } = setup();
  const code = codeOf(await l.closeCheck("w2A:p2"));
  assert.match(await l.closeRun(code), /close_check 직후/);
  assert.equal(did("pane", "close").length, 0);
  later(4000);
  assert.match(await l.closeRun(code), /w2A:p2 칸를? ?.*닫았습니다/);
  assert.deepEqual(did("pane", "close"), [["pane", "close", "w2A:p2"]]);
});

test("닫기: 확인번호는 한 번만, 5분 안에만", async () => {
  const { l, did, later } = setup();
  assert.match(await l.closeRun("abcdef"), /확인번호가 없거나/);
  let code = codeOf(await l.closeCheck("w2A:p2"));
  later(6 * 60_000);
  assert.match(await l.closeRun(code), /확인번호가 없거나 지났/);
  code = codeOf(await l.closeCheck("w2A:p2"));
  later(4000);
  await l.closeRun(code);
  assert.match(await l.closeRun(code), /확인번호가 없거나/);
  assert.equal(did("pane", "close").length, 1);
});

test("닫기: 물어본 뒤 작업이 시작됐으면 닫지 않는다", async () => {
  const { l, st, did, later } = setup();
  const code = codeOf(await l.closeCheck("w2A:p1"));
  later(4000);
  st.agents[0].agent_status = "working";
  assert.match(await l.closeRun(code), /상태가 바뀌었습니다/);
  assert.equal(did("pane", "close").length, 0);
});

test("닫기: 물어본 뒤 스페이스에 칸이 늘었으면 닫지 않는다", async () => {
  const { l, st, did, later } = setup();
  const code = codeOf(await l.closeCheck("web-app"));
  later(4000);
  st.panes.push({ pane_id: "w2A:p3", workspace_id: "w2A", terminal_id: "t4", cwd: "/x", label: "" });
  assert.match(await l.closeRun(code), /상태가 바뀌었습니다/);
  assert.equal(did("workspace", "close").length, 0);
});

test("닫기: 에이전트 없이 돌고 있는 프로그램도 말해 준다", async () => {
  const { l, st } = setup();
  st.busy["w2A:p2"] = "node";
  assert.match(await l.closeCheck("w2A:p2"), /node 실행 중[\s\S]*주의/);
});

test("닫기: 마지막 칸이면 스페이스도 닫힌다고 말한다", async () => {
  const { l } = setup();
  assert.match(await l.closeCheck("w2B:p1"), /마지막 칸이라 스페이스도 같이 닫힙니다/);
});

test("닫기: 닫기 전에 대화 번호를 기록한다", async () => {
  const { l, logFile, later } = setup();
  const code = codeOf(await l.closeCheck("web-app"));
  later(4000);
  assert.match(await l.closeRun(code), /대화 1개는 번호를 기록/);
  assert.match(readFileSync(logFile, "utf8"), /"session":"sess-1"/);
});

test("닫기: 이름이 애매하거나 비었거나 윈도우면 확인번호를 주지 않는다", async () => {
  const { l } = setup();
  for (const t of ["", "없는 스페이스", "home:w4:p4", "win:w1B"]) assert.doesNotMatch(await l.closeCheck(t), /확인번호:/);
});

test("탭 추가: 스페이스 번호를 붙인 이름으로 만들고 첫 칸에 좌표 이름", async () => {
  const { l, did } = setup();
  assert.match(await l.openTab({ target: "web-app", name: "정산", agent: "codex" }), /'정산' 탭을 만들었습니다 \(w2A:t9, 첫 칸 w2A:p8\). codex도 떴습니다/);
  assert.deepEqual(did("tab", "create")[0], ["tab", "create", "--workspace", "w2A", "--cwd", "/x/web-app", "--no-focus", "--label", "2A 정산"]);
  assert.deepEqual(did("pane", "rename")[0], ["pane", "rename", "w2A:p8", "w2A:p8 web-app codex"]);
});

test("탭 추가: 스페이스를 못 찾으면 만들지 않는다", async () => {
  const { l, did } = setup();
  assert.match(await l.openTab({ target: "없는곳" }), /찾지 못해 탭을 만들지 않았습니다/);
  assert.equal(did("tab", "create").length, 0);
});

test("탭 닫기: 이름으로 찾아 그 탭만 닫는다", async () => {
  const { l, did, later } = setup();
  const out = await l.closeCheck("web-app", "배포");
  assert.match(out, /'2A 배포' 탭\(w2A:t2\)을 닫으면 칸 1개가 닫힙니다/);
  assert.doesNotMatch(out, /w2A:p1/);
  later(4000);
  assert.match(await l.closeRun(codeOf(out)), /'2A 배포' 탭을 닫았습니다/);
  assert.deepEqual(did("tab", "close"), [["tab", "close", "w2A:t2"]]);
  assert.equal(did("workspace", "close").length, 0);
});

test("탭 닫기: 순번과 탭 id 로도 찾는다", async () => {
  const { l } = setup();
  assert.match(await l.closeCheck("web-app", "2번째"), /w2A:t2/);
  assert.match(await l.closeCheck("w2A:t1"), /w2A:t1/);
});

test("탭 닫기: 못 찾거나 애매하면 스페이스로 넘어가지 않고 되묻는다", async () => {
  const { l } = setup();
  for (const tab of ["없는 탭", "2C", "9"]) {
    const out = await l.closeCheck("web-app", tab);
    assert.match(out, /어느 탭인지 사용자에게 물으세요/);
    assert.doesNotMatch(out, /확인번호:/);
  }
});

test("탭 닫기: 마지막 탭이면 스페이스도 닫힌다고 말한다", async () => {
  const { l } = setup();
  assert.match(await l.closeCheck("가계부", "1"), /마지막 탭이라 스페이스도 같이 닫힙니다/);
});

test("탭 닫기: 물어본 뒤 탭에 칸이 늘었으면 닫지 않는다", async () => {
  const { l, st, did, later } = setup();
  const code = codeOf(await l.closeCheck("web-app", "배포"));
  later(4000);
  st.panes.push({ pane_id: "w2A:p7", workspace_id: "w2A", tab_id: "w2A:t2", terminal_id: "t7", cwd: "/x", label: "" });
  assert.match(await l.closeRun(code), /상태가 바뀌었습니다/);
  assert.equal(did("tab", "close").length, 0);
});

test("이름 바꾸기: 두 번째 이름이 첫 이름을 대신한다", async () => {
  const { l, st, did } = setup();
  await l.label({ target: "w2A:p1", note: "정산" });
  st.panes[0].label = "w2A:p1 web-app codex 정산";
  await l.label({ target: "w2A:p1", note: "배포" });
  assert.deepEqual(did("pane", "rename").at(-1), ["pane", "rename", "w2A:p1", "w2A:p1 web-app codex 배포"]);
});
