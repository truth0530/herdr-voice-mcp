// 추가 모듈 연결 지점. 설정 extensions 에 적힌 폴더(또는 .mjs 파일)만 시작할 때 불러온다. 기본은 없음.
// 모듈은 { api, name, tools?, setup?({ options, host }), register({ server, z, text, options, state }) } 를 default 로 내보낸다. 자세한 규격: docs/EXTENSIONS.md
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const EXTENSION_API = 1;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ts = () => new Date().toISOString();

function entry(p) {
  const full = String(p).replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(full)) throw new Error("전체 경로로 적어야 합니다");
  return statSync(full).isDirectory() ? join(full, "index.mjs") : full;
}

// 이미 있는 도구 이름과 겹치면 registerTool 이 던진다. 시작할 때 빈 서버에 한 번 등록해 봐서 모듈 자체 오류를 먼저 거른다.
function probe(mod, context, options) {
  const names = [];
  mod.register({ ...context, options, server: { registerTool: (name) => { names.push(name); } } });
  if (!names.length) throw new Error("등록한 도구가 없습니다");
  return names;
}

const within = (p, ms) => {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`준비가 ${ms / 1000}초 안에 끝나지 않았습니다`)), ms); })]).finally(() => clearTimeout(t));
};
const DEADLINE_MAX_MS = 300_000;
const deadline = (v) => (Number.isFinite(v) && v >= 1000 ? Math.min(v, DEADLINE_MAX_MS) : undefined);

export async function loadExtensions({ list, options = {}, context, host = {}, setupMs = 5000, log = console.error } = {}) {
  const loaded = [], meta = new Map(); // meta: 도구 이름 → { by, deadlineMs, quiet, noRetry }
  const why = (e) => String(e?.message || e).split("\n")[0].slice(0, 200);
  for (const [i, p] of (Array.isArray(list) ? list : []).entries()) {
    try {
      const mod = (await import(pathToFileURL(entry(p)).href)).default;
      if (mod?.api !== EXTENSION_API) throw new Error(`연결 규격이 다릅니다(본체 ${EXTENSION_API}, 모듈 ${mod?.api ?? "없음"})`);
      if (!NAME_RE.test(String(mod.name)) || typeof mod.register !== "function") throw new Error("name 또는 register 가 없습니다");
      if (loaded.some((m) => m.mod.name === mod.name)) throw new Error("같은 이름의 모듈이 이미 있습니다");
      const opts = options?.[mod.name] ?? {};
      // setup 은 시작할 때 한 번만. 돌려준 값은 요청마다 불리는 register 에 state 로 간다.
      const state = mod.setup ? await within(Promise.resolve(mod.setup({ options: opts, host })), setupMs) : undefined;
      if (state?.off) { log(`${ts()} 추가 모듈을 켜지 않음(${mod.name}): ${String(state.off).slice(0, 200)}`); continue; }
      const ctx = { ...context, state };
      for (const name of probe(mod, ctx, opts)) {
        if (meta.has(name)) continue;
        const t = mod.tools?.[name];
        // 아무것도 밝히지 않은 모듈의 도구는 다시 불러도 되는지 알 수 없으니 자동으로 다시 부르지 않게 한다.
        meta.set(name, { by: mod.name, deadlineMs: deadline(t?.deadlineMs), quiet: t?.quiet === true, noRetry: mod.tools ? t?.noRetry === true : true });
      }
      loaded.push({ mod, opts, ctx });
    } catch (e) {
      log(`${ts()} 추가 모듈을 건너뜀(${i + 1}번째): ${why(e)}`);
    }
  }
  const warned = new Set();
  return {
    names: loaded.map((m) => m.mod.name),
    noRetry: [...meta].filter(([, m]) => m.noRetry).map(([name]) => name),
    quiet: (name) => meta.get(name)?.quiet === true,
    deadlineOf: (name) => meta.get(name)?.deadlineMs,
    attach(server) {
      for (const { mod, opts, ctx } of loaded) {
        // 이름이 겹쳐 등록되지 못한 도구의 설정이 본체 도구에 먹지 않게 한다.
        const own = { registerTool: (name, ...rest) => {
          try { return server.registerTool(name, ...rest); } catch (e) { if (meta.get(name)?.by === mod.name) meta.delete(name); throw e; }
        } };
        try {
          mod.register({ ...ctx, options: opts, server: own });
        } catch (e) {
          if (!warned.has(mod.name)) log(`${ts()} 추가 모듈 도구 등록 실패(${mod.name}): ${why(e)}`);
          warned.add(mod.name);
        }
      }
    },
  };
}
