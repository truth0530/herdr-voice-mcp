// 맥 herdr + 원격 herdr(herdr --machine <label>, 현재는 윈도우 홈) 에이전트 레지스트리.
// 원격 대상은 "<접두사>:<pane_id 또는 이름>"(예: home:w1:p2) 으로만 지정한다. 접두사 없는 대상은 맥에서만 찾는다(윈도우로 새지 않음).
import { spawn } from "node:child_process";

// herdr 실행. ssh 자식이 남지 않도록 시간 초과 시 프로세스 그룹 전체를 죽인다.
export function runProcess(bin, args, timeout, input) {
  if (timeout <= 0) return Promise.reject(new Error("응답 제한 시간 초과"));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { detached: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      reject(new Error(`시간 초과(${timeout}ms)`));
    }, timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error((err || out || `exit ${code}`).toString().trim().slice(0, 500)));
      // herdr 는 일부 오류를 exit 0 + "Error:" 로 낸다.
      if (/^\s*Error:/.test(out) && !/^\s*\{/.test(out)) return reject(new Error(out.trim().slice(0, 500)));
      resolve(out);
    });
  });
}

export function parseAgents(raw) {
  const s = String(raw);
  const i = s.indexOf("{");
  if (i < 0) throw new Error("herdr 응답이 JSON 이 아님");
  const result = JSON.parse(s.slice(i));
  if (result.error) throw new Error(result.error.message || "herdr 조회 실패");
  if (!Array.isArray(result.result?.agents)) throw new Error("herdr 응답에 에이전트 목록이 없음");
  return result.result.agents;
}

export function withBudget(work, ms, reason) {
  if (ms <= 0) return Promise.reject(new Error(reason));
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(reason)), ms);
  });
  return Promise.race([Promise.resolve().then(work), deadline]).finally(() => clearTimeout(timer));
}

// 각 머신은 실행 중인 목록 조회를 공유한다. 최신 조회가 늦으면 직전 성공 결과를
// 음성 응답에만 잠시 사용하고, 에이전트 지시의 대상 판정에는 사용하지 않는다.
export function createRegistry({
  macRun,
  remotes,
  winRun,
  winGate,
  prefix = "win",
  remoteTimeout = 12_000,
  winTimeout,
  failCacheMs = 120_000,
  standupBudgetMs = 4_000,
  standupWinBudgetMs,
  macBudgetMs = 1_200,
  staleMaxAgeMs = 15 * 60_000,
  clock = Date.now,
}) {
  if (!remotes) remotes = winRun ? [{ prefix, name: "윈도우", run: winRun, gate: winGate }] : [];
  const budget = standupWinBudgetMs ?? standupBudgetMs;
  const mac = { prefix: "mac", name: "맥", run: macRun, budgetMs: macBudgetMs, timeout: 15_000 };
  const R = remotes.map((r) => ({ ...r, tag: `${r.prefix}:`, timeout: r.timeout ?? winTimeout ?? remoteTimeout }));
  const byPrefix = new Map(R.map((r) => [r.prefix, r]));

  const label = (a) => (a.machine && a.machine !== "mac" ? `${a.machine}:` : "") + (a.name || a.pane_id);
  const placeOf = (a) => (a.machine === "mac" ? "Mac" : byPrefix.get(a.machine)?.name || a.machine);

  function checkGate(r) {
    const gate = r.gate?.();
    if (gate && !gate.ok) throw Object.assign(new Error(gate.reason), { code: "MACHINE_GATE" });
  }

  async function listMachine(r) {
    checkGate(r);
    if (r.lastFail && clock() - r.lastFail.at < failCacheMs) throw new Error(r.lastFail.reason);
    r.inFlight ??= Promise.resolve().then(async () => {
      try {
        const agents = parseAgents(await r.run(["agent", "list"], r.timeout)).map((a) => ({ ...a, machine: r.prefix }));
        r.lastSuccess = { at: clock(), agents };
        r.lastFail = null;
        return agents;
      } catch (e) {
        const reason = String(e?.message || e).split("\n")[0].slice(0, 200);
        // 로컬은 바로 다시 회복할 수 있으므로 원격에만 실패 캐시를 적용한다.
        if (r !== mac) r.lastFail = { at: clock(), reason };
        throw new Error(reason);
      } finally {
        r.inFlight = null;
      }
    });
    return r.inFlight;
  }

  async function standupMachine(r) {
    const start = performance.now();
    const ms = Math.min(budget, r.budgetMs ?? budget);
    try {
      const agents = await withBudget(() => listMachine(r), ms, `응답 지연(${ms / 1000}초 초과)`);
      return { prefix: r.prefix, name: r.name, count: agents.length, agents, error: null, elapsedMs: Math.round(performance.now() - start) };
    } catch (e) {
      const age = r.lastSuccess ? clock() - r.lastSuccess.at : Infinity;
      const cached = e.code !== "MACHINE_GATE" && age <= staleMaxAgeMs ? r.lastSuccess.agents : null;
      return { prefix: r.prefix, name: r.name, count: 0, agents: [], error: e.message, cached,
        cacheAgeMs: cached ? age : null, elapsedMs: Math.round(performance.now() - start) };
    }
  }

  async function listAll() {
    const [local, ...machines] = await Promise.all([mac, ...R].map(standupMachine));
    const agents = [local, ...machines].flatMap((m) => m.agents);
    return { agents, local, macCount: local.count, machines, winCount: machines[0]?.count ?? 0, winError: machines[0]?.error ?? null };
  }

  function targetMachine(target) {
    const t = String(target).trim();
    const r = R.find((x) => t.startsWith(x.tag)) || mac;
    return { r, key: r === mac ? t : t.slice(r.tag.length), t };
  }

  async function resolveTarget(target) {
    const { r, key, t } = targetMachine(target);
    let agents;
    try {
      agents = await listMachine(r);
    } catch (e) {
      throw new Error(`${r.name} 연결 실패: ${e.message}`);
    }
    const hit = agents.find((a) => a.pane_id === key || a.name === key);
    if (!hit) throw new Error(`'${t}' 에이전트를 찾을 수 없습니다. standup으로 이름을 먼저 확인하세요.`);
    return hit;
  }

  // agent read는 ID를 직접 받는다. 화면을 읽을 때 목록을 다시 가져오는 SSH 왕복을 생략한다.
  function paneTarget(target) {
    const { r, key } = targetMachine(target);
    return /^w[0-9a-z]+:p[0-9a-z]+$/i.test(key) ? { machine: r.prefix, pane_id: key } : null;
  }

  function runOn(agent, args, t = 15_000) {
    const r = byPrefix.get(agent.machine) || mac;
    checkGate(r);
    return r.run(args, t);
  }

  return { label, placeOf, listAll, resolveTarget, paneTarget, runOn };
}
