import { test } from "node:test";
import assert from "node:assert/strict";
import { createControl } from "../control.mjs";

function setup() {
  const st = {
    spaces: [{ workspace_id: "w2A", label: "2A web-app" }, { workspace_id: "w2B", label: "2B 가계부" }],
    tabs: [
      { tab_id: "w2A:t1", workspace_id: "w2A", label: "2A 개발" },
      { tab_id: "w2A:t2", workspace_id: "w2A", label: "2A 배포" },
    ],
    panes: [
      { pane_id: "w2A:p1", workspace_id: "w2A", tab_id: "w2A:t1", label: "w2A:p1 web-app codex" },
      { pane_id: "w2A:p2", workspace_id: "w2A", tab_id: "w2A:t2", label: "" },
    ],
    agents: [{ pane_id: "w2A:p1", agent: "codex", agent_status: "working" }],
    busy: {}, calls: [], width: 60, side: "left", screen: "hello\n\nTOKEN=abc\n",
  };
  const out = (result) => JSON.stringify({ result });
  const macRun = async (args) => {
    st.calls.push(args);
    const [a, b] = args;
    if (a === "workspace" && b === "list") return out({ workspaces: st.spaces });
    if (a === "tab" && b === "list") return out({ tabs: st.tabs });
    if (a === "pane" && b === "list") return out({ panes: st.panes });
    if (a === "agent" && b === "list") return out({ agents: st.agents });
    if (a === "pane" && b === "process-info") return out({ process_info: { shell_pid: 1, foreground_process_group_id: st.busy[args[3]] ? 2 : 1, foreground_processes: [{ name: st.busy[args[3]] || "zsh" }] } });
    if (a === "pane" && b === "read") return st.screen;
    if (a === "agent" && b === "send-keys") { if (!st.stubborn) st.agents[0].agent_status = "idle"; return ""; }
    if (a === "pane" && b === "run") { st.agents.push({ pane_id: args[2], agent: args[3], agent_status: "idle" }); return ""; }
    if (a === "pane" && b === "layout") return out({ layout: { panes: [{ pane_id: args[3], rect: { width: st.width, height: 40 } }] } });
    if (a === "pane" && b === "resize") {
      const d = { right: 12, left: -12 }[args[5]];
      if (d) st.width += st.side === "left" ? d : -d;
      return "";
    }
    if (a === "pane" && b === "move") {
      const moved = args.includes("--new-workspace") ? { pane_id: "w9Z:p1", workspace_id: "w9Z" } : { pane_id: args[2], workspace_id: "w2A" };
      return out({ move_result: { changed: true, pane: moved } });
    }
    return "";
  };
  const c = createControl({ macRun, redactText: (s) => s.replace(/TOKEN=\S+/, "TOKEN=***"), pollMs: 5, waitMs: 100, startWaitMs: 200 });
  const did = (...head) => st.calls.filter((x) => head.every((v, i) => x[i] === v));
  return { c, st, did };
}

test("구조: 탭별로 칸을 빈 칸까지 보여 준다", async () => {
  const { c } = setup();
  const out = await c.map("web-app");
  assert.match(out, /1번째 탭 '2A 개발'[\s\S]*w2A:p1 'w2A:p1 web-app codex' · codex, 작업 중/);
  assert.match(out, /2번째 탭 '2A 배포'[\s\S]*w2A:p2 · 에이전트 없음/);
  assert.match(await c.map(""), /스페이스 2개/);
  assert.match(await c.map("없는곳"), /찾지 못했습니다/);
});

test("화면 읽기: 가리고, 신뢰 불가 표시를 붙인다", async () => {
  const { c } = setup();
  const out = await c.screen("w2A:p2");
  assert.match(out, /신뢰 불가/);
  assert.match(out, /TOKEN=\*\*\*/);
  assert.match(await c.screen("home:w4:p4"), /맥 herdr 만/);
});

test("멈춤: 작업 중일 때만 esc 한 번", async () => {
  const { c, did } = setup();
  assert.match(await c.stop("w2A:p1"), /멈췄습니다/);
  assert.deepEqual(did("agent", "send-keys"), [["agent", "send-keys", "w2A:p1", "esc"]]);
  assert.match(await c.stop("w2A:p1"), /작업 중이 아닙니다/);
  assert.equal(did("agent", "send-keys").length, 1);
});

test("멈춤: 승인 창이나 빈 칸에는 아무것도 보내지 않는다", async () => {
  const { c, st, did } = setup();
  st.agents[0].agent_status = "blocked";
  assert.match(await c.stop("w2A:p1"), /approval_check/);
  assert.match(await c.stop("w2A:p2"), /에이전트가 없습니다/);
  assert.equal(did("agent", "send-keys").length + did("pane", "send-keys").length, 0);
});

test("멈춤: 안 멈추면 다시 누르지 않고 알린다", async () => {
  const { c, st, did } = setup();
  st.stubborn = true;
  assert.match(await c.stop("w2A:p1"), /아직 작업 중/);
  assert.equal(did("agent", "send-keys").length, 1);
});

test("켜기: 빈 셸이면 입력줄을 지우고 고정 명령만 보낸다", async () => {
  const { c, st, did } = setup();
  assert.match(await c.start("w2A:p2", "claude"), /claude를 켰습니다/);
  const i = st.calls.findIndex((x) => x[1] === "send-keys");
  assert.deepEqual(st.calls[i], ["pane", "send-keys", "w2A:p2", "ctrl+c"]);
  assert.deepEqual(did("pane", "run"), [["pane", "run", "w2A:p2", "claude"]]);
});

test("켜기: 에이전트가 있거나, 프로그램이 돌거나, 모르는 이름이면 아무것도 보내지 않는다", async () => {
  const { c, st, did } = setup();
  assert.match(await c.start("w2A:p1", "claude"), /이미 codex/);
  assert.match(await c.start("w2A:p2", "rm -rf ~"), /띄울 수 있는 것은/);
  st.busy["w2A:p2"] = "vim";
  assert.match(await c.start("w2A:p2", "codex"), /vim이\(가\) 실행 중이라 켜지 않았습니다/);
  assert.equal(did("pane", "run").length + did("pane", "send-keys").length, 0);
});

test("이름 바꾸기: 스페이스와 탭 모두 번호 접두사를 지킨다", async () => {
  const { c, did } = setup();
  assert.match(await c.rename({ target: "web-app", name: "운영관리" }), /'2A 운영관리'로 바꿨습니다/);
  assert.deepEqual(did("workspace", "rename")[0], ["workspace", "rename", "w2A", "2A 운영관리"]);
  assert.match(await c.rename({ target: "web-app", tab: "배포", name: "운영" }), /탭 이름을 '2A 배포'에서 '2A 운영'/);
  assert.deepEqual(did("tab", "rename")[0], ["tab", "rename", "w2A:t2", "2A 운영"]);
  assert.match(await c.rename({ target: "web-app", tab: "없는 탭", name: "x" }), /하나로 정하지 못해/);
  assert.equal(did("tab", "rename").length, 1);
});

test("확대와 원래대로", async () => {
  const { c, did } = setup();
  await c.arrange({ action: "zoom", target: "w2A:p1" });
  await c.arrange({ action: "unzoom", target: "w2A:p1" });
  assert.deepEqual(did("pane", "zoom"), [["pane", "zoom", "w2A:p1", "--on"], ["pane", "zoom", "w2A:p1", "--off"]]);
});

for (const side of ["left", "right"]) {
  test(`크기: ${side === "left" ? "왼쪽" : "오른쪽"} 칸에서도 넓히면 넓어지고 좁히면 좁아진다`, async () => {
    const { c, st } = setup();
    st.side = side;
    assert.match(await c.arrange({ action: "wider", target: "w2A:p1" }), /넓혔습니다/);
    assert.equal(st.width, 72);
    assert.match(await c.arrange({ action: "narrower", target: "w2A:p1" }), /좁혔습니다/);
    assert.equal(st.width, 60);
  });
}

test("크기: 맞닿은 칸이 없으면 그렇다고 말한다", async () => {
  const { c } = setup();
  assert.match(await c.arrange({ action: "taller", target: "w2A:p1" }), /맞닿은 칸이 없거나/);
});

test("자리 바꾸기", async () => {
  const { c, did } = setup();
  assert.match(await c.arrange({ action: "swap", target: "w2A:p1", to: "w2A:p2" }), /자리를 바꿨습니다/);
  assert.deepEqual(did("pane", "swap")[0], ["pane", "swap", "--source-pane", "w2A:p1", "--target-pane", "w2A:p2"]);
  assert.match(await c.arrange({ action: "swap", target: "w2A:p1" }), /어느 칸과/);
});

test("옮기기: 새 탭, 있는 탭, 새 스페이스(좌표 바뀜)", async () => {
  const { c, did } = setup();
  assert.match(await c.arrange({ action: "move", target: "w2A:p1", to: "새 탭" }), /새 탭으로 옮겼습니다/);
  assert.match(await c.arrange({ action: "move", target: "w2A:p1", to: "배포" }), /'2A 배포' 탭으로 옮겼습니다/);
  assert.match(await c.arrange({ action: "move", target: "w2A:p1", to: "새 스페이스" }), /새 좌표는 w9Z:p1/);
  assert.equal(did("pane", "rename")[0][2], "w9Z:p1");
});

test("옮기기: 탭을 못 정하면 옮기지 않는다", async () => {
  const { c, did } = setup();
  assert.match(await c.arrange({ action: "move", target: "w2A:p1", to: "없는 탭" }), /옮기지 않았습니다/);
  assert.equal(did("pane", "move").length, 0);
});
