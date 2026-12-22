// 말로 pane 새로고침: 설치된 버전보다 옛 버전으로 떠 있는 맥 Claude Code pane 을 /restart 로 하나씩 다시 띄운다.
// 미리보기(check: 목록 + 확인번호) → 사용자 "응" → 실행(run: 백그라운드, 하나씩) → 결과(status).
// 원칙: 확실하지 않으면 건너뛴다. Enter 는 입력창에 '/restart' 만 있는 것을 화면으로 확인한 뒤에만 누른다
// (입력창에는 흐린 추천 문구가 떠 있을 수 있고, 빈 Enter 는 그것을 지시로 보낼 수 있다).
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const READY = new Set(["idle", "done"]);
const VERSION_PATH_RE = /versions\/(?:bundles\/)?(\d+\.\d+\.\d+)/;
const PROTECTED_RE = /\b(command|coordination)\b|지휘|커맨드|총괄/i;
const RULE_RE = /^\s*[─━]{3,}/;
const BACKGROUND_RE = /\b[1-9]\d*\s+(shells?|background|monitors?)\b/i;
const UPDATE_FAILED_RE = /Auto-update failed/;
const REFUSED_RE = /(can.?t|cannot|unable to|not available|failed to).{0,40}restart|restart.{0,40}(unavailable|not available|failed)/i;

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

export const older = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

// ANSI 화면 한 줄 → { plain: 보이는 글자 전부, solid: 흐리지 않은 글자만 }
export function readLine(raw) {
  let dim = false, plain = "", solid = "";
  const re = /\x1b\[([0-9;:?]*)([A-Za-z])|\x1b\][^\x07]*\x07|([^\x1b]+)/g;
  for (let m; (m = re.exec(raw)); ) {
    if (m[3] !== undefined) {
      plain += m[3];
      if (!dim) solid += m[3];
    } else if (m[2] === "m") {
      const codes = (m[1] || "0").split(/[;:]/).map(Number);
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c === 38 || c === 48 || c === 58) i += codes[i + 1] === 2 ? 4 : 2; // 색 인자 속의 2 는 흐림이 아니다
        else if (c === 2) dim = true;
        else if (c === 0 || c === 22) dim = false;
      }
    }
  }
  return { plain, solid };
}

// 화면에서 Claude 입력창을 찾는다. { typed: 흐리지 않은 글, below: 창 아래 줄들 } 또는 null.
export function inputBox(ansi) {
  const lines = String(ansi).split(/\r?\n/).map(readLine);
  let at = -1;
  for (let i = lines.length - 1; i > 0 && at < 0; i--)
    if (/^\s*❯/.test(lines[i].plain) && RULE_RE.test(lines[i - 1].plain)) at = i;
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && !RULE_RE.test(lines[end].plain)) end++;
  if (end >= lines.length) return null;
  const typed = lines.slice(at, end).map((l, i) => (i ? l.solid : l.solid.replace(/^\s*❯/, ""))).join(" ").replace(/\s+/g, " ").trim();
  return { typed, below: lines.slice(end + 1).map((l) => l.plain), above: lines.slice(Math.max(0, at - 5), at - 1).map((l) => l.plain) };
}

const exec = (bin, args) => new Promise((resolve, reject) => {
  execFile(bin, args, { timeout: 5000, maxBuffer: 8 << 20 }, (e, out) => (e && !out ? reject(e) : resolve(String(out))));
});

async function runningVersionOf(pid) {
  return VERSION_PATH_RE.exec(await exec("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]))?.[1] ?? null;
}

// 포그라운드 프로세스의 자손 중 다른 프로세스 그룹 = 따로 도는 작업
async function detachedUnder(group) {
  const kids = new Map();
  for (const line of (await exec("/bin/ps", ["-ax", "-o", "pid=,ppid=,pgid="])).split("\n")) {
    const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number);
    if (pid) (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push({ pid, pgid });
  }
  let n = 0;
  const todo = [group], seen = new Set(todo);
  while (todo.length) for (const c of kids.get(todo.pop()) ?? []) {
    if (seen.has(c.pid)) continue;
    seen.add(c.pid);
    todo.push(c.pid);
    if (c.pgid !== group) n++;
  }
  return n;
}

async function transcriptOf(sid) {
  if (!/^[0-9a-f-]{36}$/i.test(sid)) return null;
  const root = join(homedir(), ".claude", "projects");
  for (const d of await readdir(root)) {
    const path = join(root, d, `${sid}.jsonl`);
    try { return { path, size: (await stat(path)).size }; } catch {}
  }
  return null;
}

// /restart 뒤에 대화에 '사용자 글'이 새로 생겼는가
async function newUserText(mark) {
  if (!mark) return false;
  const f = await open(mark.path, "r");
  try {
    const size = (await f.stat()).size;
    const buf = Buffer.alloc(Math.max(0, size - mark.size));
    await f.read(buf, 0, buf.length, mark.size);
    return buf.toString("utf8").split("\n").some((line) => {
      try {
        const o = JSON.parse(line);
        if (o.type !== "user" || o.isMeta) return false;
        const c = o.message?.content;
        const t = typeof c === "string" ? c : (c || []).filter((b) => b.type === "text").map((b) => b.text).join("");
        return !!t.trim() && !/^<(command-name|local-command)/.test(t.trim());
      } catch { return false; }
    });
  } finally {
    await f.close();
  }
}

// 예전 도구(pane_refresh.py)와 같은 잠금 파일. 잡으면 해제 함수, 이미 잡혀 있으면 null.
function takeLock() {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/lockf", ["-t", "0", "-k", join(homedir(), ".claude", ".herdr-claude-pane-refresh.lock"), "/bin/sh", "-c", "echo ok; exec cat"], { stdio: ["pipe", "pipe", "ignore"] });
    child.stdout.once("data", () => resolve(() => child.stdin.end()));
    child.once("exit", () => resolve(null));
    child.once("error", () => resolve(null));
  });
}

export function createRefresh({
  herdr, // (args, timeoutMs) => stdout
  installedVersion = async () => VERSION_PATH_RE.exec(await realpath(join(homedir(), ".local", "bin", "claude")))?.[1] ?? null,
  versionOf = runningVersionOf,
  detached = detachedUnder,
  transcript = transcriptOf,
  userTextSince = newUserText,
  lock = takeLock,
  exclude = [],
  logFile = join(homedir(), "Library", "Logs", "herdr-voice-refresh.log"),
  sleep = sleepMs,
  now = Date.now,
  typeWaitMs = 700,
  pollMs = 2000,
  polls = 25,
}) {
  const json = async (args) => JSON.parse(await herdr(args, 5000)).result;
  const screen = (pane) => herdr(["agent", "read", pane, "--source", "visible", "--format", "ansi"], 5000);
  const leader = async (pane) => (await json(["pane", "process-info", "--pane", pane])).process_info.foreground_process_group_id;
  const sidOf = (a) => (a.agent_session?.agent === "claude" && a.agent_session.kind === "id" ? a.agent_session.value : null);
  let ticket = null, job = null;
  const touched = new Map(); // pane → 마지막으로 /restart 를 친 시각

  // 한 pane 판정. state: current(대상 아님) | ready(재시작 가능) | skip(이유 있음)
  async function inspect(a, meta, installed) {
    const base = { pane: a.pane_id, terminal: a.terminal_id, sid: sidOf(a) };
    const skip = (why) => ({ ...base, state: "skip", why });
    try {
      const pid = await leader(a.pane_id);
      const running = await versionOf(pid);
      if (!running) return skip("버전을 읽지 못함");
      if (!older(running, installed)) {
        const box = inputBox(await screen(a.pane_id));
        return box && [...box.above, ...box.below].some((l) => UPDATE_FAILED_RE.test(l))
          ? skip("최신 버전인데 '업데이트 실패'가 떠 있음(재시작으로 안 고쳐짐)")
          : { ...base, state: "current" };
      }
      base.running = running;
      if (a.agent_status === "working") return skip("작업 중");
      if (!READY.has(a.agent_status)) return skip(a.agent_status === "blocked" ? "승인·답변 대기" : "상태를 모름");
      if (a.focused) return skip("지금 보고 있는 pane");
      if (exclude.includes(a.pane_id) || PROTECTED_RE.test(meta?.label || "")) return skip("지휘·보호 pane");
      if (!base.sid || !base.terminal) return skip("대화 번호를 모름");
      if (meta?.scroll && meta.scroll.offset_from_bottom !== 0) return skip("화면이 위로 스크롤돼 있음");
      const box = inputBox(await screen(a.pane_id));
      if (!box) return skip("입력창을 확인하지 못함");
      if (box.typed) return skip("쓰다 만 글이 있음");
      if (box.below.some((l) => BACKGROUND_RE.test(l))) return skip("백그라운드 작업이 있음");
      if (await detached(pid)) return skip("따로 도는 프로세스가 있음");
      return { ...base, state: "ready" };
    } catch {
      return skip("확인 중 오류");
    }
  }

  async function scan() {
    const installed = await installedVersion();
    if (!installed) throw new Error("설치된 Claude Code 버전을 읽지 못했습니다.");
    const [agents, panes] = [(await json(["agent", "list"])).agents, (await json(["pane", "list"])).panes];
    const meta = new Map(panes.map((p) => [p.pane_id, p]));
    const claude = agents.filter((a) => a.agent === "claude");
    const rows = [];
    for (let i = 0; i < claude.length; i += 8)
      rows.push(...(await Promise.all(claude.slice(i, i + 8).map((a) => inspect(a, meta.get(a.pane_id), installed)))));
    const sids = new Map();
    for (const a of claude) if (sidOf(a)) sids.set(sidOf(a), (sids.get(sidOf(a)) || 0) + 1);
    for (const r of rows) if (r.state === "ready" && sids.get(r.sid) > 1) Object.assign(r, { state: "skip", why: "같은 대화가 두 pane에 있음" });
    return { installed, rows, total: claude.length, codex: agents.filter((a) => a.agent === "codex").length };
  }

  async function check() {
    if (job?.running) return `이미 새로고침 중입니다.\n${status()}`;
    let s;
    try { s = await scan(); } catch (e) { return `확인하지 못했습니다: ${String(e.message).slice(0, 200)}`; }
    const ready = s.rows.filter((r) => r.state === "ready");
    const why = new Map();
    for (const r of s.rows) if (r.state === "skip") why.set(r.why, [...(why.get(r.why) || []), r.pane]);
    const lines = [`맥 Claude pane ${s.total}개, 최신 버전 ${s.installed}. 옛 버전이고 지금 바로 재시작할 수 있는 pane ${ready.length}개.`];
    if (ready.length) lines.push(`대상: ${ready.map((r) => r.pane).join(", ")}`);
    for (const [reason, list] of why) lines.push(`건너뜀 · ${reason} ${list.length}개: ${list.join(", ")}`);
    if (s.codex) lines.push(`Codex pane ${s.codex}개는 아직 자동 새로고침 대상이 아닙니다.`);
    if (ready.length) {
      ticket = { code: randomBytes(3).toString("hex"), expires: now() + 10 * 60_000, installed: s.installed, targets: ready };
      lines.push(`확인번호: ${ticket.code} (10분)`, `다음 할 일: "${ready.length}개 재시작할 수 있어요. 할까요?"처럼 개수와 건너뛰는 이유만 짧게 말하고 멈춘다. 사용자가 다음 말에서 "응"이라고 한 뒤에만 refresh_run 을 부른다. 확인번호와 pane 주소는 읽지 않는다.`);
    } else ticket = null;
    return lines.join("\n");
  }

  // 한 pane 재시작. { ok, note, halt } — halt 면 남은 pane 도 멈춘다.
  async function one(t, installed) {
    const meta = (await json(["pane", "list"])).panes.find((p) => p.pane_id === t.pane);
    const a = (await json(["agent", "list"])).agents.find((x) => x.pane_id === t.pane);
    if (!a || a.agent !== "claude") return { skipped: true, note: "pane이 없어짐" };
    const r = await inspect(a, meta, installed);
    if (r.state !== "ready") return { skipped: true, note: r.state === "current" ? "이미 최신" : r.why };
    if (r.sid !== t.sid || r.terminal !== t.terminal) return { skipped: true, note: "그사이 다른 대화로 바뀜" };
    const mark = await transcript(t.sid);
    if (!mark) return { skipped: true, note: "대화 기록을 찾지 못함" };

    touched.set(t.pane, now());
    await herdr(["pane", "send-text", t.pane, "/restart"], 5000);
    await sleep(typeWaitMs);
    const box = inputBox(await screen(t.pane));
    if (box?.typed !== "/restart") return { ok: false, note: "입력창에 /restart 만 있는지 확인되지 않아 Enter를 누르지 않음(글자가 남아 있을 수 있음)" };
    await herdr(["pane", "send-keys", t.pane, "Enter"], 5000);

    for (let i = 0; i < polls; i++) {
      await sleep(pollMs);
      if (await userTextSince(mark)) return { ok: false, halt: true, note: "/restart 말고 다른 글이 대화에 들어감. 전체를 멈춤. 이 pane을 확인할 것" };
      let cur, running = null, text = "";
      try {
        cur = (await json(["agent", "get", t.pane])).agent;
        running = await versionOf(await leader(t.pane));
        text = String(await screen(t.pane)).split(/\r?\n/).map((l) => readLine(l).plain).join("\n");
      } catch { continue; }
      if (cur.terminal_id !== t.terminal) return { ok: false, halt: true, note: "재시작 중 pane이 바뀜. 전체를 멈춤" };
      if (/Settings Warning/.test(text)) return { ok: false, halt: true, note: "설정 경고 창이 떠서 멈춤. 아무것도 누르지 않음" };
      if (running === installed && READY.has(cur.agent_status) && sidOf(cur) === t.sid) return { ok: true, note: `${t.running} → ${installed}` };
      const refused = i >= 2 && running === t.running && text.split("\n").slice(-15).find((l) => REFUSED_RE.test(l));
      if (refused) return { ok: false, note: `Claude Code가 거절함: ${refused.trim().slice(0, 160)}` };
    }
    return { ok: false, note: "보냈지만 같은 대화가 새 버전으로 돌아온 것을 확인하지 못함(다시 보내지 않음)" };
  }

  async function work(release, targets, installed) {
    let streak = 0;
    try {
      for (const t of targets) {
        if (job.stop) { job.ended = "요청으로 멈춤"; break; }
        let res;
        try { res = await one(t, installed); } catch (e) { res = { ok: false, note: `오류: ${String(e.message).slice(0, 160)}` }; }
        job.results.push({ pane: t.pane, ...res });
        await appendFile(logFile, JSON.stringify({ at: new Date(now()).toISOString(), pane: t.pane, ...res }) + "\n").catch(() => {});
        if (res.halt) { job.ended = res.note; break; }
        if (res.skipped) continue;
        streak = res.ok ? 0 : streak + 1;
        if (streak >= 2) { job.ended = "연속 2개 실패해서 멈춤"; break; }
      }
    } finally {
      job.running = false;
      release();
    }
  }

  async function run(code) {
    if (job?.running) return `이미 새로고침 중입니다.\n${status()}`;
    const t = ticket;
    if (!t || t.code !== String(code || "").trim() || t.expires < now()) return "시작하지 않았습니다. 확인번호가 없거나 지났습니다. refresh_check 부터 다시 하세요.";
    ticket = null;
    const release = await lock();
    if (!release) return "시작하지 않았습니다. 다른 새로고침 도구가 지금 돌고 있습니다.";
    job = { running: true, stop: false, total: t.targets.length, results: [], ended: null };
    job.done = work(release, t.targets, t.installed);
    return `${t.targets.length}개를 하나씩 재시작하기 시작했습니다. 하나에 10~20초 걸립니다. 사용자가 "다 됐어?" 하면 refresh_status 로 확인하세요.`;
  }

  function status({ stop = false } = {}) {
    if (!job) return "이 중계에서 돌린 새로고침이 없습니다.";
    if (stop && job.running) job.stop = true;
    const ok = job.results.filter((r) => r.ok);
    const bad = job.results.filter((r) => !r.ok && !r.skipped);
    const skipped = job.results.filter((r) => r.skipped);
    const lines = [job.running
      ? `${job.stop ? "멈추는 중" : "진행 중"}: ${job.total}개 중 ${job.results.length}개 처리.`
      : `끝났습니다: ${job.total}개 중 ${job.results.length}개 처리.${job.ended ? ` ${job.ended}.` : ""}`];
    lines.push(`새 버전으로 돌아옴 ${ok.length}개${bad.length ? `, 확인 필요 ${bad.length}개` : ""}${skipped.length ? `, 그사이 건너뜀 ${skipped.length}개` : ""}.`);
    for (const r of bad) lines.push(`확인 필요 ${r.pane}: ${r.note}`);
    for (const r of skipped) lines.push(`건너뜀 ${r.pane}: ${r.note}`);
    return lines.join("\n");
  }

  const touching = (pane) => now() - (touched.get(pane) ?? -Infinity) < 90_000;
  return { check, run, status, scan, touching, settled: () => job?.done };
}
