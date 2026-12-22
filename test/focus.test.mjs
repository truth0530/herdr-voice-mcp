// 말로 화면 전환 단위 시험: 가짜 herdr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFocus } from "../focus.mjs";

const spaces = [
  { workspace_id: "w1A", label: "커맨드 스페이스", number: 1, focused: true },
  { workspace_id: "w2A", label: "2A web-app", number: 8 },
  { workspace_id: "w2D", label: "2D shop-rails", number: 9 },
  { workspace_id: "w2E", label: "2E shop-link", number: 11 },
  { workspace_id: "w2B", label: "2B 가계부", number: 16 },
];
function rig() {
  const moved = [];
  const macRun = async (args) => {
    if (args[1] === "focus") { moved.push(args.join(" ")); return "{}"; }
    const result = args[0] === "workspace" ? { workspaces: spaces }
      : args[0] === "agent" ? { agents: [{ pane_id: "w2A:p4", agent: "claude" }] }
      : { panes: [{ pane_id: "w2A:p4", tab_id: "w2A:t2", label: "w2A:p4 web-app claude" }, { pane_id: "w2A:p9", tab_id: "w2A:t1" }] };
    return JSON.stringify({ result });
  };
  return [createFocus({ macRun }).focus, moved];
}

for (const [said, cmd] of [
  ["web-app", "workspace focus w2A"], ["WEB APP", "workspace focus w2A"], ["가계부", "workspace focus w2B"], ["w2B", "workspace focus w2B"],
  ["2a", "workspace focus w2A"], ["16번", "workspace focus w2B"], ["커맨드", "workspace focus w1A"],
  ["w2A:p4", "agent focus w2A:p4"], ["web-app 4번", "agent focus w2A:p4"], ["w2A:p9", "tab focus w2A:t1"], ["w2A:t2", "tab focus w2A:t2"],
]) {
  test(`"${said}" → ${cmd}`, async () => {
    const [focus, moved] = rig();
    assert.match(await focus(said), /옮겼습니다/);
    assert.deepEqual(moved, [cmd]);
  });
}

for (const [said, re] of [
  ["shop", /2개라 옮기지 않았습니다/], ["없는이름", /찾지 못해 옮기지 않았습니다[\s\S]*가계부/], ["", /스페이스 목록입니다. 옮기지 않았습니다[\s\S]*지금 화면/],
  ["w2A:p77", /찾을 수 없습니다. 옮기지 않았습니다/], ["win:w1:p1", /맥 herdr 만/], ["99번", /옮기지 않았습니다/],
]) {
  test(`"${said}" 는 옮기지 않음`, async () => {
    const [focus, moved] = rig();
    assert.match(await focus(said), re);
    assert.deepEqual(moved, []);
  });
}
