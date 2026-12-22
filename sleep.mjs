// 잠자기 방지(lidguard) 조회·연장·해제. 앱과는 파일로만 주고받는다.
// - 1.6.0+: 감시 모드 상태는 /var/run/lidguard(root 전용, 읽기만), 요청과 열림 상태는
//   ~/Library/Application Support/lidguard(사용자 소유). 요청은 임시 파일 + rename 으로 쓴다.
// - 1.5.5 이하: 모든 파일이 /tmp. 조회와 해제만 되고 연장은 앱 업데이트가 필요하다.
// 관리자 권한·sudo 는 쓰지 않는다.
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MAX_MINUTES = 360; // 앱 감시 모드의 상한(6시간)과 같다.

export function defaultPaths(home = homedir()) {
  return {
    rootDir: "/var/run/lidguard",
    requestDir: join(home, "Library/Application Support/lidguard"),
    legacyDir: "/tmp",
  };
}

function readKV(path) {
  try {
    const out = {};
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  } catch {
    return null;
  }
}

function readInt(path) {
  try {
    const n = parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // root 감시 모드는 살아 있어도 EPERM
  }
}

// 감시 모드(뚜껑 닫혀도 켜 두기) 하나를 읽는다. dir 은 새 위치 또는 /tmp.
function readClosed(dir, nowSec, alive) {
  const ui = readKV(join(dir, "lidguard_ui"));
  const pid = readInt(join(dir, "lidguard_watchdog.pid"));
  const hb = readInt(join(dir, "lidguard_heartbeat"));
  const running = (pid != null && alive(pid)) || (hb != null && nowSec - hb < 8);
  if (!running || !ui) return null;
  const until = parseInt(ui.closed_until || "0", 10) || 0;
  return {
    unlimited: ui.closed_unlimited === "1",
    until: until > 0 ? until : null,
    acOnly: ui.ac_only === "1",
    lid: ui.lid || "unknown",
    phase: ui.phase || "",
  };
}

export function readStatus({ paths = defaultPaths(), now = Date.now, alive = pidAlive } = {}) {
  const nowSec = Math.floor(now() / 1000);
  const closedNew = readClosed(paths.rootDir, nowSec, alive);
  const closedLegacy = closedNew ? null : readClosed(paths.legacyDir, nowSec, alive);
  const closed = closedNew || closedLegacy;
  const os = readKV(join(paths.requestDir, "lidguard_open_state"));
  const guiPid = os ? parseInt(os.gui_pid || "0", 10) : 0;
  let open = null;
  if (os && os.open_running === "1" && alive(guiPid)) {
    const until = parseInt(os.open_until || "0", 10) || 0;
    open = { unlimited: os.open_unlimited === "1", until: until > 0 ? until : null, acOnly: os.ac_only === "1" };
  }
  const version = closedLegacy ? "legacy" : existsSync(paths.requestDir) || closedNew ? "new" : "unknown";
  return { nowSec, closed, open, version, legacyClosed: !!closedLegacy };
}

const fmtLeft = (sec) => {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return m ? `${h}시간 ${m}분` : `${h}시간`;
  if (m > 0) return `${m}분`;
  return `${s}초`;
};

const clock = (sec) =>
  new Date(sec * 1000).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });

function line(name, m, nowSec) {
  if (!m) return `${name}: 꺼짐`;
  const left = m.unlimited ? "무한(해제할 때까지)" : m.until ? `${fmtLeft(m.until - nowSec)} 남음(${clock(m.until)}까지)` : "남은 시간 알 수 없음";
  return `${name}: 켜짐 · ${left}${m.acOnly ? " · 전원 연결 시만" : ""}`;
}

export function formatStatus(st) {
  const lines = [line("뚜껑을 닫아도 켜 두기", st.closed, st.nowSec), line("뚜껑이 열렸을 때만 켜 두기", st.open, st.nowSec)];
  if (st.closed) lines.push(`뚜껑 ${st.closed.lid === "closed" ? "닫힘" : st.closed.lid === "open" ? "열림" : "상태 알 수 없음"}`);
  if (st.legacyClosed) lines.push("(앱이 1.5.5 이하라 연장은 안 되고 조회·해제만 됩니다. 1.6.0으로 업데이트하면 연장도 됩니다.)");
  if (!st.closed && !st.open) lines.push("지금 잠자기 방지는 꺼져 있습니다.");
  return lines.join("\n");
}

// 사용자 소유 요청 폴더에 원자적으로 쓴다. 링크이거나 남의 폴더면 쓰지 않는다.
function writeRequest(dir, name, content) {
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("요청 폴더가 올바르지 않음");
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error("요청 폴더 소유자가 다름");
  const tmp = join(dir, `.${name}.${process.pid}.${Date.now()}`);
  writeFileSync(tmp, content, { mode: 0o600, flag: "wx" });
  renameSync(tmp, join(dir, name));
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// 남은 시간을 minutes 분으로 맞춘다(늘리기·줄이기). 켜져 있는 시간 제한 모드에 모두 적용.
export async function extendSleep(minutes, { paths = defaultPaths(), now = Date.now, alive = pidAlive, waitMs = 5000 } = {}) {
  const m = Math.round(Number(minutes));
  if (!Number.isFinite(m) || m < 1 || m > MAX_MINUTES) return { ok: false, text: `1분에서 ${MAX_MINUTES}분(6시간) 사이로 말해 주세요.` };
  const st = readStatus({ paths, now, alive });
  if (!st.closed && !st.open) return { ok: false, text: "잠자기 방지가 꺼져 있어 연장할 수 없습니다. 처음 켜는 것은 앱에서 직접 해야 합니다(관리자 암호)." };
  if (st.legacyClosed) return { ok: false, text: "앱이 1.5.5 이하라 켜진 상태에서 연장할 수 없습니다. 앱을 1.6.0으로 업데이트해야 합니다." };
  const target = Math.floor(now() / 1000) + m * 60;
  const notes = [];
  const wantClosed = st.closed && !st.closed.unlimited && st.closed.until;
  const wantOpen = st.open && !st.open.unlimited && st.open.until;
  if (st.closed?.unlimited) notes.push("뚜껑 닫힘 모드는 무한이라 그대로 둡니다.");
  if (st.open?.unlimited) notes.push("뚜껑 열림 모드는 무한이라 그대로 둡니다.");
  if (!wantClosed && !wantOpen) return { ok: false, text: notes.join(" ") || "연장할 시간 제한 모드가 없습니다." };
  try {
    if (wantClosed) writeRequest(paths.requestDir, "lidguard_request_until", `${target}\n`);
    if (wantOpen) writeRequest(paths.requestDir, "lidguard_request_open_until", `${target}\n`);
  } catch (e) {
    return { ok: false, text: `연장 요청을 쓰지 못했습니다: ${e.message}` };
  }
  // 앱·감시 모드가 실제로 반영한 값(상한·하한으로 바뀌었을 수 있음)을 읽어 보고한다.
  const deadline = Date.now() + waitMs;
  let after = st;
  for (;;) {
    await sleepMs(250);
    after = readStatus({ paths, now, alive });
    const closedDone = !wantClosed || (after.closed?.until && after.closed.until !== st.closed.until);
    const openDone = !wantOpen || (after.open?.until && after.open.until !== st.open.until);
    if ((closedDone && openDone) || Date.now() > deadline) break;
  }
  const parts = [];
  if (wantClosed) parts.push(after.closed?.until && after.closed.until !== st.closed.until ? `뚜껑 닫힘 모드 ${fmtLeft(after.closed.until - after.nowSec)} 남음(${clock(after.closed.until)}까지)` : "뚜껑 닫힘 모드는 아직 반영되지 않음(앱 확인 필요)");
  if (wantOpen) parts.push(after.open?.until && after.open.until !== st.open.until ? `뚜껑 열림 모드 ${fmtLeft(after.open.until - after.nowSec)} 남음(${clock(after.open.until)}까지)` : "뚜껑 열림 모드는 아직 반영되지 않음(앱이 켜져 있는지 확인)");
  return { ok: true, text: [parts.join(" · "), ...notes].filter(Boolean).join(" ") };
}

export async function stopSleep({ paths = defaultPaths(), now = Date.now, alive = pidAlive, waitMs = 6000 } = {}) {
  const st = readStatus({ paths, now, alive });
  if (!st.closed && !st.open) return { ok: true, text: "잠자기 방지는 이미 꺼져 있습니다." };
  try {
    if (st.legacyClosed) {
      const legacyStop = join(paths.legacyDir, "lidguard_stop");
      let isLink = false;
      try { isLink = lstatSync(legacyStop).isSymbolicLink(); } catch {}
      if (isLink) throw new Error("정지 파일이 링크라 쓰지 않음");
      writeFileSync(legacyStop, "1\n");
    }
    else writeRequest(paths.requestDir, "lidguard_stop", "1\n");
  } catch (e) {
    return { ok: false, text: `해제 요청을 쓰지 못했습니다: ${e.message}` };
  }
  const deadline = Date.now() + waitMs;
  let after = st;
  while (Date.now() < deadline) {
    await sleepMs(300);
    after = readStatus({ paths, now, alive });
    if (!after.closed && !after.open) return { ok: true, text: "잠자기 방지를 해제했습니다. 평소처럼 잠자기로 돌아갑니다." };
  }
  return { ok: false, text: `해제 요청은 보냈지만 아직 켜져 있습니다. 앱에서 확인해 주세요.\n${formatStatus(after)}` };
}
