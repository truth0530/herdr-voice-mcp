// 말로 화면 전환: 맥에 띄워 둔 herdr 화면을 스페이스·탭·pane 으로 넘긴다.
// herdr 의 workspace/tab/agent focus 는 붙어 있는 화면을 같이 옮긴다(2026-12-17 격리 세션에서 확인).
import { parseAgents } from "./machines.mjs";

const norm = (s) => String(s ?? "").normalize("NFC").toLowerCase().replace(/[\s\-_·.,]+/g, "");

export function createFocus({ macRun }) {
  const list = async (kind, key) => {
    const raw = await macRun([kind, "list"], 3000);
    return JSON.parse(raw.slice(raw.indexOf("{"))).result[key];
  };
  const menu = (spaces) => spaces.map((w) => `- ${w.label} (${w.workspace_id}, ${w.number}번째)${w.focused ? " ← 지금 화면" : ""}`).join("\n");

  // 스페이스 찾기: id(w2A, 2A), 목록 순번(8, 8번), 이름 일부(web-app, 가계부)
  function findSpaces(q, spaces) {
    const n = norm(q);
    const exact = spaces.filter((w) => norm(w.workspace_id) === n || norm(w.workspace_id) === `w${n}` || norm(w.label) === n);
    if (exact.length) return exact;
    const num = /^(\d+)(번째?)?$/.exec(n);
    if (num) return spaces.filter((w) => w.number === Number(num[1]));
    return spaces.filter((w) => norm(w.label).includes(n));
  }

  async function toPane(paneId) {
    const pane = (await list("pane", "panes")).find((p) => p.pane_id.toLowerCase() === paneId.toLowerCase());
    if (!pane) return `${paneId} pane을 맥에서 찾을 수 없습니다. 옮기지 않았습니다.`;
    const agents = parseAgents(await macRun(["agent", "list"], 3000));
    if (agents.some((a) => a.pane_id === pane.pane_id)) {
      await macRun(["agent", "focus", pane.pane_id], 3000);
      return `화면을 ${pane.label || pane.pane_id} pane으로 옮겼습니다.`;
    }
    await macRun(["tab", "focus", pane.tab_id], 3000);
    return `에이전트가 없는 pane이라 그 pane이 있는 탭(${pane.tab_id})까지 옮겼습니다.`;
  }

  async function focus(target) {
    const wanted = String(target ?? "").trim();
    try {
      if (/^[\w-]+:w[0-9a-z]+:[pt][0-9a-z]+$/i.test(wanted)) return "화면 전환은 맥 herdr 만 됩니다.";
      if (/^w[0-9a-z]+:p[0-9a-z]+$/i.test(wanted)) return await toPane(wanted);
      if (/^w[0-9a-z]+:t[0-9a-z]+$/i.test(wanted)) {
        await macRun(["tab", "focus", wanted], 3000);
        return `화면을 ${wanted} 탭으로 옮겼습니다.`;
      }
      const spaces = await list("workspace", "workspaces");
      if (!wanted) return `스페이스 목록입니다. 옮기지 않았습니다.\n${menu(spaces)}`;
      let found = findSpaces(wanted, spaces);
      // "web-app 4번" = web-app 스페이스의 p4
      const nth = /^(.+?)\s+([0-9a-z]+)\s*번$/i.exec(wanted);
      if (!found.length && nth) {
        const owner = findSpaces(nth[1], spaces);
        if (owner.length === 1) return await toPane(`${owner[0].workspace_id}:p${nth[2].toUpperCase()}`);
      }
      if (!found.length) return `'${wanted}' 스페이스를 찾지 못해 옮기지 않았습니다. 아래에서 골라 다시 부르세요(음성 인식이 이름을 다르게 적었을 수 있다).\n${menu(spaces)}`;
      if (found.length > 1) return `'${wanted}'에 맞는 스페이스가 ${found.length}개라 옮기지 않았습니다. 어느 것인지 사용자에게 물으세요.\n${menu(found)}`;
      await macRun(["workspace", "focus", found[0].workspace_id], 3000);
      return `화면을 '${found[0].label}' 스페이스로 옮겼습니다.`;
    } catch (e) {
      return `옮기지 못했습니다: ${String(e?.message || e).split("\n")[0].slice(0, 200)}`;
    }
  }

  return { focus };
}
