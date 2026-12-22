#!/usr/bin/env node
// 서버 자체 점검: claude.ai 가 부르는 것과 같은 두 방식(구형 2025-11-25, 신형 2026-07-28 헤더)으로
// initialize → tools/list → standup 을 불러 본다. 읽기 도구만 부르며 아무것도 바꾸지 않는다. 토큰은 찍지 않는다.
//   node scripts/check.mjs                        로컬 서버(127.0.0.1:<설정 port>)
//   node scripts/check.mjs https://<공개 주소>     터널을 거쳐서(공개 주소가 이 서버로 오는지 확인)
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CONFIG_PATH = process.env.HERDR_VOICE_CONFIG || join(homedir(), ".config", "herdr-voice-mcp", "config.json");
const cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
const base = (process.argv[2] || `http://127.0.0.1:${cfg.port || 8791}`).replace(/\/+$/, "");
const url = `${base}/mcp/${cfg.token}`;
const hide = (s) => String(s).split(String(cfg.token)).join("<토큰>");
let id = 0;
let failed = false;

async function req(method, params, version) {
  const modern = version === "2026-07-28";
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": version };
  if (modern) {
    headers["Mcp-Method"] = method;
    if (method === "tools/call") headers["Mcp-Name"] = params.name;
    params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "check", version: "1" } } };
  }
  const r = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(15000) });
  const raw = await r.text();
  let data;
  try { data = (r.headers.get("content-type") || "").includes("json") ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l) => l.startsWith("data: ")).slice(6)); }
  catch { data = { raw: raw.slice(0, 200) }; }
  return { status: r.status, data };
}
const show = (label, r, body) => {
  const ok = r.status === 200 && !r.data.error;
  if (!ok) failed = true;
  console.log(`${ok ? "OK  " : "실패"} ${label}: HTTP ${r.status} ${hide(body ?? JSON.stringify(r.data).slice(0, 300))}`);
};

try {
  console.log(`대상: ${hide(url)}`);
  const init = await req("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "check", version: "1" } }, "2025-11-25");
  show("구형 initialize", init, init.data.result ? `서버 ${init.data.result.serverInfo?.name} ${init.data.result.serverInfo?.version}` : undefined);
  const lt = await req("tools/list", {}, "2025-11-25");
  const names = (lt.data.result?.tools || []).map((t) => t.name);
  show("구형 tools/list", lt, lt.data.result ? `${names.length}개: ${names.join(", ")}` : undefined);
  const pa = (lt.data.result?.tools || []).find((t) => t.name === "prompt_agent");
  console.log(`     prompt_agent: destructiveHint=${pa?.annotations?.destructiveHint}`);
  const disc = await req("server/discover", {}, "2026-07-28");
  show("신형 server/discover", disc, disc.data.result ? `지원 버전 ${disc.data.result.supportedVersions?.join(", ")}` : undefined);
  const call = await req("tools/call", { name: "standup", arguments: {} }, "2026-07-28");
  show("신형 standup", call, call.data.result?.content?.[0]?.text?.split("\n")[0]);
  if (names.includes("space_map")) {
    const map = await req("tools/call", { name: "space_map", arguments: {} }, "2025-11-25");
    show("구형 space_map", map, map.data.result?.content?.[0]?.text?.split("\n")[0]);
  } else console.log("참고: space_map·pane_split 등 화면 조작 도구가 없습니다. 설정 allowPrompt 가 true 인지 확인하세요.");
} catch (e) {
  failed = true;
  console.log(`실패: ${hide(e.message)} — 서버가 떠 있는지(launchctl print gui/$(id -u)/com.local.herdr-voice-mcp), 포트가 맞는지 확인하세요.`);
}
process.exit(failed ? 1 : 0);
