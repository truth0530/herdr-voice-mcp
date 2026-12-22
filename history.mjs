// 에이전트 대화 기록 파일 읽기 (read_agent source=history).
// 원칙: 기록 파일은 읽기만 한다(열기 'r', SQLite 는 mode=ro / immutable=1). 쓰기·잠금 파일 생성 없음.
// 결과는 사람이 읽는 글로 만들고, 비밀값처럼 보이는 문자열은 가린다.
//
// 에이전트별 위치(맥, 2026-11 확인):
//   claude : ~/.claude/projects/<인코딩된 cwd>/<agent_session.value>.jsonl          (JSONL)
//   cursor : ~/.cursor/chats/<해시>/<agent_session.value>/store.db                    (SQLite: meta + blobs, 순서는 root blob)
//   codex  : ~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl                         (JSONL, 프로세스가 열어 둔 파일 또는 resume id)
//   grok   : ~/.grok/sessions/<인코딩된 cwd>/<id>/chat_history.jsonl                    (JSONL, 프로세스가 연 events.jsonl 옆)
//   agy    : ~/.gemini/antigravity-cli/conversations/<대화 id>.db                       (SQLite steps, payload 는 protobuf)
//            대화 id 는 프로세스가 연 brain/<id> 또는 history.jsonl 의 workspace=cwd 마지막 줄.
//
// 윈도우 확장 설계: 경로는 모두 homedir() 기준이라 이 모듈을 윈도우 PC에서 그대로 실행할 수 있다.
//   claude·cursor 는 agent_session id 만으로 찾으므로 윈도우에서도 같다. codex·grok·agy 는 맥에서 lsof 로
//   프로세스가 연 파일을 보는데, 윈도우에서는 findOpenFiles 대신 (cwd 일치 + 최근 수정) 규칙을 넣으면 된다.
//   서버는 원격 머신에 대해 `ssh <host> node history.mjs --json '<pane 정보>'` 를 실행해 같은 글을 받으면 된다(미구현).
import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const TAIL_BYTES = 8 * 1024 * 1024;

// ---- 공통 ----
function run(bin, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const c = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const t = setTimeout(() => c.kill("SIGKILL"), timeout);
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("error", (e) => (clearTimeout(t), reject(e)));
    c.on("close", (code) => (clearTimeout(t), code === 0 ? resolve(out) : reject(new Error(err.trim().slice(0, 200) || `exit ${code}`))));
  });
}

// 파일 끝 maxBytes 만 읽어 완전한 줄만 돌려준다(큰 JSONL 대비).
export function tailLines(file, maxBytes = TAIL_BYTES) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift();
    return lines.filter((l) => l.trim());
  } finally {
    closeSync(fd);
  }
}

function jsonLines(file) {
  const out = [];
  for (const l of tailLines(file)) {
    try {
      out.push(JSON.parse(l));
    } catch {}
  }
  return out;
}

// SQLite 읽기 전용. WAL 파일이 없으면 immutable=1(잠금·shm 생성 없음), 있으면 mode=ro.
export async function sqliteJson(file, sql) {
  const uri = `file:${file}?${existsSync(file + "-wal") ? "mode=ro" : "immutable=1"}`;
  const out = await run("/usr/bin/sqlite3", ["-readonly", "-json", uri, sql], 15000);
  return out.trim() ? JSON.parse(out) : [];
}

// ---- 비밀값 가리기 ----
const SECRET_RES = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, // OpenAI·Anthropic·Stripe 류
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsbp_[A-Za-z0-9]{20,}/g, // Supabase
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
];
const KV_RE = /\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?|\s+)([^\s"',;]{8,})/gi;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function redact(s, extra = []) {
  let t = String(s);
  for (const x of extra) if (x && x.length >= 8) t = t.split(x).join("[가림]");
  for (const re of SECRET_RES) t = t.replace(re, "[가림]");
  t = t.replace(KV_RE, (m, k, sep, v) => (v === "[가림]" ? m : `${k}${sep}[가림]`));
  // 글자·숫자가 섞인 32자 이상 덩어리(키·해시처럼 보이는 것). UUID 는 남긴다.
  t = t.replace(/[A-Za-z0-9+_=-]{32,}/g, (m) => (UUID_RE.test(m) || !/[0-9]/.test(m) || !/[A-Za-z]/.test(m) ? m : "[가림]"));
  return t;
}

// ---- 메시지 정리 ----
const clip = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
const clean = (s) =>
  String(s || "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<\/?user_query>/g, "")
    .trim();

function toolLine(name, input) {
  let brief = "";
  try {
    const o = typeof input === "string" ? JSON.parse(input) : input || {};
    brief = o.command || o.cmd || o.CommandLine || o.description || o.file_path || o.path || o.target_file || o.pattern || o.url || "";
  } catch {
    brief = typeof input === "string" ? input : "";
  }
  if (Array.isArray(brief)) brief = brief.join(" ");
  brief = String(brief).replace(/\s+/g, " ");
  return `${name}${brief ? ": " + clip(brief, 80) : ""}`;
}

// 연속된 도구 호출은 한 줄로 묶는다.
function compact(msgs) {
  const out = [];
  for (const m of msgs) {
    if (!m.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role && (m.role === "tool" || m.role === "assistant")) prev.text += (m.role === "tool" ? " · " : "\n") + m.text;
    else out.push({ ...m });
  }
  return out;
}

// ---- 에이전트별 파서 (파일 → [{role:'user'|'assistant'|'tool', text}]) ----
export function parseClaude(rows) {
  const out = [];
  for (const d of rows) {
    if ((d.type !== "user" && d.type !== "assistant") || d.isSidechain || d.isMeta) continue;
    const c = d.message?.content;
    if (typeof c === "string") {
      out.push({ role: d.type, text: clean(c) });
      continue;
    }
    for (const b of c || []) {
      if (b.type === "text") out.push({ role: d.type, text: clean(b.text) });
      else if (b.type === "tool_use") out.push({ role: "tool", text: toolLine(b.name, b.input) });
    }
  }
  return out;
}

const CODEX_CONTEXT = /^(<environment_context|<user_instructions|<permissions|<turn_aborted|# AGENTS\.md|<INSTRUCTIONS>)/;
export function parseCodex(rows) {
  const out = [];
  for (const d of rows) {
    if (d.type !== "response_item") continue;
    const p = d.payload || {};
    if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      const t = (p.content || []).map((x) => x.text || "").join("\n").trim();
      if (p.role === "user" && CODEX_CONTEXT.test(t)) continue;
      out.push({ role: p.role, text: clean(t) });
    } else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      out.push({ role: "tool", text: toolLine(p.name || p.type, p.arguments ?? p.input ?? p.action) });
    }
  }
  return out;
}

export function parseGrok(rows) {
  const out = [];
  for (const d of rows) {
    if (d.type === "user") {
      if (d.synthetic_reason) continue;
      const t = Array.isArray(d.content) ? d.content.map((x) => x.text || "").join("\n") : String(d.content || "");
      out.push({ role: "user", text: clean(t) });
    } else if (d.type === "assistant") {
      out.push({ role: "assistant", text: clean(typeof d.content === "string" ? d.content : "") });
      for (const tc of d.tool_calls || []) out.push({ role: "tool", text: toolLine(tc.name || tc.function?.name || "tool", tc.arguments ?? tc.function?.arguments) });
    }
  }
  return out;
}

export function parseCursorMessages(objs) {
  const out = [];
  for (const j of objs) {
    if (j.role === "user") {
      const raw = typeof j.content === "string" ? j.content : (j.content || []).map((x) => x.text || "").join("\n");
      const q = /<user_query>([\s\S]*?)<\/user_query>/.exec(raw);
      const t = q ? q[1] : raw.replace(/<user_info>[\s\S]*?<\/user_info>/g, "").replace(/<[a-z_]+>[\s\S]*?<\/[a-z_]+>/g, "");
      out.push({ role: "user", text: clean(t) });
    } else if (j.role === "assistant") {
      for (const b of typeof j.content === "string" ? [{ type: "text", text: j.content }] : j.content || []) {
        if (b.type === "text") out.push({ role: "assistant", text: clean(b.text) });
        else if (b.type === "tool-call") out.push({ role: "tool", text: toolLine(b.toolName, b.args) });
      }
    }
  }
  return out;
}

// protobuf 필드만 꺼내는 최소 디코더(스키마 없이 필드 번호로).
export function pbFields(buf) {
  const out = [];
  let i = 0;
  const varint = () => {
    let r = 0;
    let s = 1;
    for (;;) {
      if (i >= buf.length) throw new Error("eof");
      const b = buf[i++];
      r += (b & 0x7f) * s;
      s *= 128;
      if (b < 0x80) return r;
    }
  };
  try {
    while (i < buf.length) {
      const k = varint();
      const f = Math.floor(k / 8);
      const w = k % 8;
      if (w === 0) out.push({ f, v: varint() });
      else if (w === 2) {
        const l = varint();
        if (i + l > buf.length) break;
        out.push({ f, b: buf.subarray(i, i + l) });
        i += l;
      } else if (w === 1) i += 8;
      else if (w === 5) i += 4;
      else break;
    }
  } catch {}
  return out;
}
const pbGet = (buf, ...path) => {
  let cur = [buf];
  for (const f of path) cur = cur.flatMap((b) => pbFields(b).filter((x) => x.f === f && x.b).map((x) => x.b));
  return cur;
};

// AGY steps: 14 = 사용자 입력(19.2), 15 = 모델 응답(20.1 글, 20.7.2 도구 이름)
export function parseAgySteps(steps) {
  const out = [];
  for (const s of steps) {
    const buf = Buffer.from(s.payload_hex || "", "hex");
    if (s.step_type === 14) {
      const t = pbGet(buf, 19, 2)[0];
      if (t) out.push({ role: "user", text: clean(t.toString("utf8")) });
    } else if (s.step_type === 15) {
      const t = pbGet(buf, 20, 1)[0];
      if (t) out.push({ role: "assistant", text: clean(t.toString("utf8")) });
      for (const tc of pbGet(buf, 20, 7)) {
        const name = pbGet(tc, 2)[0]?.toString("utf8") || "tool";
        const args = pbGet(tc, 3)[0]?.toString("utf8");
        out.push({ role: "tool", text: toolLine(name, args) });
      }
    }
  }
  return out;
}

// ---- 기록 파일 찾기 ----
// pane 의 셸 아래 모든 프로세스가 열어 둔 파일(lsof). 맥 전용.
export async function findOpenFiles(paneId, herdrRun) {
  const info = JSON.parse(await herdrRun(["pane", "process-info", "--pane", paneId], 8000)).result?.process_info || {};
  const roots = [info.shell_pid, ...(info.foreground_processes || []).map((p) => p.pid)].filter(Boolean);
  const ps = await run("/bin/ps", ["-A", "-o", "pid=,ppid="]);
  const kids = new Map();
  for (const line of ps.trim().split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const all = new Set();
  const stack = [...roots];
  while (stack.length) {
    const p = stack.pop();
    if (all.has(p)) continue;
    all.add(p);
    stack.push(...(kids.get(p) || []));
  }
  if (!all.size) return [];
  let out = "";
  try {
    out = await run("/usr/sbin/lsof", ["-n", "-P", "-Fn", "-p", [...all].join(",")], 10000);
  } catch (e) {
    out = String(e.message); // lsof 는 일부 pid 가 사라지면 exit 1 — 받은 만큼 쓴다
  }
  return [...new Set(out.split("\n").filter((l) => l.startsWith("n/")).map((l) => l.slice(1)))];
}

const firstGlob = (dir, pred) => {
  try {
    for (const sub of readdirSync(dir)) {
      const p = pred(join(dir, sub));
      if (p) return p;
    }
  } catch {}
  return null;
};

export async function locate(agent, { home = homedir(), herdrRun } = {}) {
  const kind = agent.agent;
  const sid = agent.agent_session?.value;
  const files = async () => (herdrRun ? findOpenFiles(agent.pane_id, herdrRun).catch(() => []) : []);
  if (kind === "claude") {
    if (!sid) return null;
    return firstGlob(join(home, ".claude/projects"), (d) => (existsSync(join(d, `${sid}.jsonl`)) ? join(d, `${sid}.jsonl`) : null));
  }
  if (kind === "cursor") {
    if (!sid) return null;
    return firstGlob(join(home, ".cursor/chats"), (d) => (existsSync(join(d, sid, "store.db")) ? join(d, sid, "store.db") : null));
  }
  if (kind === "codex") {
    const open = (await files()).filter((f) => /\/\.codex\/sessions\/.*rollout-.*\.jsonl$/.test(f));
    if (open.length) return open.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    return null;
  }
  if (kind === "grok") {
    const open = (await files()).filter((f) => /\/\.grok\/sessions\/[^/]+\/[^/]+\/(events|chat_history)\.jsonl$/.test(f));
    const p = open.map((f) => join(dirname(f), "chat_history.jsonl")).find((f) => existsSync(f));
    return p || null;
  }
  if (kind === "agy") {
    const base = join(home, ".gemini/antigravity-cli");
    const m = (await files()).map((f) => /\/antigravity-cli\/brain\/([0-9a-f-]{36})/.exec(f)).find(Boolean);
    let id = m?.[1];
    if (!id && agent.cwd) {
      const rows = existsSync(join(base, "history.jsonl")) ? jsonLines(join(base, "history.jsonl")) : [];
      id = rows.filter((r) => r.workspace === agent.cwd && r.conversationId).at(-1)?.conversationId;
    }
    const p = id && join(base, "conversations", `${id}.db`);
    return p && existsSync(p) ? p : null;
  }
  return null;
}

async function readMessages(kind, file) {
  if (kind === "claude") return parseClaude(jsonLines(file));
  if (kind === "codex") return parseCodex(jsonLines(file));
  if (kind === "grok") return parseGrok(jsonLines(file));
  if (kind === "agy") {
    const steps = await sqliteJson(file, "select idx, step_type, hex(step_payload) as payload_hex from (select * from steps where step_type in (14,15) order by idx desc limit 400) order by idx");
    return parseAgySteps(steps);
  }
  if (kind === "cursor") {
    const [meta] = await sqliteJson(file, "select value from meta limit 1");
    const m = JSON.parse(Buffer.from(meta.value, "hex").toString("utf8"));
    const [root] = await sqliteJson(file, `select hex(data) as h from blobs where id='${String(m.latestRootBlobId).replace(/[^0-9a-f]/gi, "")}'`);
    // root 는 protobuf: 반복 필드 1 = 메시지 blob id(32바이트) 순서 목록
    const ids = pbFields(Buffer.from(root?.h || "", "hex"))
      .filter((x) => x.f === 1 && x.b?.length === 32)
      .map((x) => x.b.toString("hex"))
      .slice(-300);
    if (!ids.length) return [];
    const rows = await sqliteJson(file, `select id, cast(data as text) as t from blobs where id in (${ids.map((x) => `'${x}'`).join(",")}) and hex(substr(data,1,1))='7B'`);
    const byId = new Map(rows.map((r) => [r.id, r.t]));
    const objs = [];
    for (const id of ids) {
      try {
        if (byId.has(id)) objs.push(JSON.parse(byId.get(id)));
      } catch {}
    }
    return parseCursorMessages(objs);
  }
  return [];
}

const ROLE_KO = { user: "사용자", assistant: "에이전트", tool: "도구" };

// 마지막 답은 자르지 않고 준다(아주 길면 앞·끝을 남기고 가운데만 줄이며 그렇다고 적는다).
export const LAST_MAX = 12000;
const MSG_MAX = 1500;
function fullish(s, n = LAST_MAX) {
  if (s.length <= n) return s;
  const head = Math.floor(n * 0.6);
  return `${s.slice(0, head)}\n…(가운데 ${s.length - n}자 줄임)…\n${s.slice(-(n - head))}`;
}

// 최근 n개 메시지를 사람이 읽는 글로. 반환: {ok, text} — 기록을 못 찾으면 ok=false.
// skip: 끝에서 skip개를 건너뛰고 그 앞 n개(더 앞 대화 이어 읽기). lastOnly: 마지막 답 하나만 전체로.
export async function readHistory(agent, { n = 20, skip = 0, lastOnly = false, home, herdrRun, redactExtra = [], maxChars = 6000 } = {}) {
  const file = await locate(agent, { home, herdrRun });
  if (!file) {
    const why = ["claude", "cursor"].includes(agent.agent) && !agent.agent_session?.value ? ", herdr 세션 id 없음" : ["codex", "grok", "agy"].includes(agent.agent) ? ", 프로세스가 연 기록 파일 없음(대화 시작 전일 수 있음)" : ["claude", "cursor"].includes(agent.agent) ? "" : ", 지원하지 않는 에이전트 종류";
    return { ok: false, text: `기록 파일 없음(${agent.agent}${why})` };
  }
  let msgs;
  try {
    msgs = compact((await readMessages(agent.agent, file)).filter((m) => m.text));
  } catch (e) {
    return { ok: false, text: `기록 파일 읽기 실패(${agent.agent}): ${redact(e.message).slice(0, 200)}` };
  }
  if (!msgs.length) return { ok: false, text: `기록 파일 없음(${agent.agent}, 파일은 있으나 대화 메시지 없음)` };
  const lastIdx = msgs.map((m) => m.role).lastIndexOf("assistant");
  if (lastOnly) {
    if (lastIdx < 0) return { ok: false, text: `기록에 에이전트 답이 아직 없음(${agent.agent})` };
    const body = redact(msgs[lastIdx].text, redactExtra);
    const after = msgs.length - 1 - lastIdx;
    return { ok: true, text: `[마지막 답 전체 · ${agent.agent} · ${body.length}자${after ? ` · 그 뒤 메시지 ${after}개 더 있음` : ""}]\n${fullish(body)}` };
  }
  const k = Math.max(0, Math.min(Number(skip) || 0, msgs.length));
  const endAt = msgs.length - k;
  const startAt = Math.max(0, endAt - n);
  const picked = msgs.slice(startAt, endAt);
  let clipped = 0;
  const blocks = picked.map((m, i) => {
    const t = redact(m.text, redactExtra);
    const isLast = startAt + i === lastIdx;
    const lim = m.role === "tool" ? 400 : MSG_MAX;
    if (isLast) return `[${ROLE_KO[m.role]}·마지막 답] ${fullish(t)}`;
    if (t.length > lim) clipped++;
    return `[${ROLE_KO[m.role]}] ${clip(t, lim)}`;
  });
  // 글자 수 상한: 오래된 것부터 버린다. 마지막 답이 길어도 그것은 남긴다.
  const cap = Math.max(maxChars, (blocks.at(-1)?.length || 0) + 2000);
  let total = 0;
  const kept = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    total += blocks[i].length + 2;
    if (total > cap && kept.length) break;
    kept.unshift(blocks[i]);
  }
  const dropped = picked.length - kept.length;
  const older = startAt + dropped; // 아직 안 보여 준 더 앞 메시지 수
  const head = `[대화 기록 · ${agent.agent} · ${basename(file)} · ${k ? `끝에서 ${k}개 건너뛰고 ` : "최근 "}${kept.length}개${dropped ? `(글자 수 제한으로 ${dropped}개 생략)` : ""}]`;
  const notes = [];
  if (clipped) notes.push(`메시지 ${clipped}개는 ${MSG_MAX}자에서 줄였음(…).`);
  if (older > 0) notes.push(`더 앞 대화 ${older}개: read_agent source=history skip=${k + kept.length} 로 이어 읽기.`);
  const foot = notes.length ? `\n\n(${notes.join(" ")} 잘린 부분이 필요하면 이어 읽고, '잘려서 못 봤다'고 말하지 말 것.)` : "";
  return { ok: true, text: `${head}\n${kept.join("\n\n")}${foot}` };
}

// 원격 실행용 CLI(설계): node history.mjs --json '{"agent":"claude","agent_session":{"value":"…"},"pane_id":"…","cwd":"…"}' [--n 20]
if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1])) && process.argv.includes("--json")) {
  const a = JSON.parse(process.argv[process.argv.indexOf("--json") + 1]);
  const n = process.argv.includes("--n") ? Number(process.argv[process.argv.indexOf("--n") + 1]) : 20;
  readHistory(a, { n }).then((r) => console.log(r.text));
}

// Local subprocess used by read_agent: one process-group deadline also covers
// synchronous history parsing, lsof and SQLite. The input stays off argv.
if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1])) && process.argv[2] === "--stdio") {
  const { agent, n, skip, lastOnly, herdr, redactExtra } = JSON.parse(readFileSync(0, "utf8"));
  const result = await readHistory(agent, { n, skip, lastOnly, redactExtra, herdrRun: (args, timeout) => run(herdr, args, timeout) });
  console.log(JSON.stringify(result));
}
