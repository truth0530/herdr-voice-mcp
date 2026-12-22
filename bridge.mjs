// 윈도우 홈 herdr 직통 경로 + 지시 제출 확인.
//
// 왜: `herdr --machine windows <명령>` 은 호출마다 SSH 로 PowerShell -EncodedCommand 스크립트를 두 번 띄운다
// (상태 ping 1번 + 실제 요청 1번). 그 스크립트에 "& herdr.exe … --check" 와 "Start-Process herdr.exe" 가 함께 있으면
// 윈도우 Defender(AMSI) 검사가 실행 전에 약 2초를 잡아먹는다(2026-12-11 실측, 죽은 코드로 감싸도 같음).
// 그래서 한 번 호출이 3.7~4.7초가 되어 커넥터 4초 한도를 넘었다.
// 여기서는 PowerShell 없이 `ssh <host> herdr --session default remote-api-bridge` 에 JSON 요청 한 줄을 직접 보낸다
// (SSH 다중화로 약 0.3초). 지원하지 않는 명령이나 직통 실패 시 원래 경로(herdr --machine)로 넘긴다.
import { spawn } from "node:child_process";

// CLI 인자 → herdr API 요청. 모르는 모양이면 null(원래 경로 사용).
export function argsToRequest(args) {
  const [group, cmd, target, ...rest] = args;
  const opt = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (group === "agent" && cmd === "list" && args.length === 2) return { method: "agent.list", params: {}, out: "json" };
  if (group === "agent" && cmd === "read" && target) {
    const params = { target, source: opt("--source") || "recent", format: "text", strip_ansi: true };
    const lines = opt("--lines");
    if (lines) params.lines = Number(lines);
    return { method: "agent.read", params, out: "text" };
  }
  if (group === "agent" && cmd === "prompt" && target && rest.length === 1) {
    return { method: "agent.prompt", params: { target, text: rest[0] }, out: "json" };
  }
  if (group === "pane" && cmd === "send-keys" && target && rest.length) {
    return { method: "pane.send_keys", params: { pane_id: target, keys: rest }, out: "json" };
  }
  return null;
}

let seq = 0;

// ssh 로 remote-api-bridge 에 요청 한 줄을 보내고 같은 id 의 응답 한 줄을 받는다.
// 브리지는 stdin 이 닫히면 응답 전에 끝나므로 응답을 받은 뒤에 stdin 을 닫는다.
export function bridgeRequest({ ssh = "/usr/bin/ssh", sshArgs, host, remoteCommand }, req, timeout) {
  if (timeout <= 0) return Promise.reject(new Error("응답 제한 시간 초과"));
  const id = `hv:${process.pid}:${++seq}`;
  return new Promise((resolve, reject) => {
    const child = spawn(ssh, [...sshArgs, host, remoteCommand], { detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    let err = "";
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch {}
      // 응답을 받았으면 남은 브리지 종료는 기다리지 않는다.
      setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 1500).unref();
      fn(v);
    };
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
      finish(reject, new Error(`시간 초과(${timeout}ms)`));
    }, timeout);
    child.stdin.on("error", () => {});
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== id) continue;
        if (msg.error) {
          const e = new Error(`${msg.error.code || "error"}: ${msg.error.message || ""}`.slice(0, 500));
          e.code = "HERDR_API";
          return finish(reject, e);
        }
        return finish(resolve, msg);
      }
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish(reject, e));
    child.on("close", (code) => finish(reject, new Error((err.trim() || `bridge exit ${code} (응답 없음)`).slice(0, 300))));
    child.stdin.write(JSON.stringify({ id, method: req.method, params: req.params }) + "\n");
  });
}

export function formatResult(req, msg) {
  if (req.out === "text") return String(msg.result?.read?.text ?? "");
  return JSON.stringify({ id: msg.id, result: msg.result }) + "\n";
}

// 직통 실행기. fallback(args, timeout) 은 원래 경로(herdr --machine).
// herdr 가 돌려준 API 오류(agent_not_idle 등)는 그대로 올리고, 전송 실패만 원래 경로로 다시 시도한다.
export function bridgeRun(conf, fallback, { now = () => performance.now(), onFallback } = {}) {
  return async (args, timeout) => {
    const req = argsToRequest(args);
    if (!req) return fallback(args, timeout);
    const start = now();
    try {
      return formatResult(req, await bridgeRequest(conf, req, Math.min(timeout, conf.timeoutMs ?? timeout)));
    } catch (e) {
      if (e.code === "HERDR_API") throw e;
      // 지시(prompt)는 전달 여부가 모호하면 다시 보내지 않는다(같은 글 중복 입력 금지).
      if (req.method === "agent.prompt" && /시간 초과/.test(e.message)) throw e;
      onFallback?.(req.method, e);
      const left = Math.floor(timeout - (now() - start));
      return fallback(args, left);
    }
  };
}

// --- 지시 제출 확인 ---------------------------------------------------------------

const squash = (s) => String(s).replace(/\s+/g, "");
const PROMPT_RE = /^\s*[❯›]/; // Claude ❯, Codex ›
const RULE_RE = /^\s*[─━]{8,}/;

// 화면 맨 아래 입력창에 보낸 글이 아직 남아 있으면 true, 비었으면 false, 입력창을 못 찾으면 null.
export function pendingInput(screen, msg) {
  const lines = String(screen).replace(/\r/g, "").split("\n");
  let i = -1;
  for (let k = lines.length - 1; k >= 0; k--) if (PROMPT_RE.test(lines[k])) { i = k; break; }
  if (i < 0) return null;
  const region = [];
  for (let k = i; k < lines.length && k < i + 30; k++) {
    if (k > i && RULE_RE.test(lines[k])) break;
    region.push(k === i ? lines[k].replace(PROMPT_RE, "") : lines[k]);
  }
  const box = squash(region.join(""));
  if (!box) return false;
  if (/\[Pastedtext/i.test(box)) return true;
  const m = squash(msg);
  const n = Math.min(24, m.length);
  return box.includes(m.slice(0, n)) || box.includes(m.slice(-n));
}

// 지시를 보낸 뒤 엔터가 실제로 들어갔는지 확인한다. 글이 입력창에 그대로 있으면 엔터만 다시 보낸다.
// 글은 절대 다시 보내지 않는다. 결과: { state: "submitted"|"unknown"|"stuck", enterRetries }
export async function confirmSubmit({ readScreen, sendEnter, msg, tries = 2, waitMs = 900, sleep }) {
  sleep ??= (ms) => new Promise((r) => setTimeout(r, ms));
  let enterRetries = 0;
  for (;;) {
    await sleep(waitMs);
    let pending;
    try {
      pending = pendingInput(await readScreen(), msg);
    } catch {
      return { state: "unknown", enterRetries };
    }
    if (pending === false) return { state: "submitted", enterRetries };
    if (pending === null) return { state: "unknown", enterRetries };
    if (enterRetries >= tries) return { state: "stuck", enterRetries };
    await sendEnter();
    enterRetries++;
  }
}
