// 추가 모듈 연결 지점. 설정 extensions 에 적힌 폴더(또는 .mjs 파일)만 시작할 때 불러온다. 기본은 없음.
// 모듈은 { api, name, register({ server, z, text, options }) } 를 default 로 내보낸다. 자세한 규격: docs/EXTENSIONS.md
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

export async function loadExtensions({ list, options = {}, context, log = console.error } = {}) {
  const loaded = [];
  for (const [i, p] of (Array.isArray(list) ? list : []).entries()) {
    try {
      const mod = (await import(pathToFileURL(entry(p)).href)).default;
      if (mod?.api !== EXTENSION_API) throw new Error(`연결 규격이 다릅니다(본체 ${EXTENSION_API}, 모듈 ${mod?.api ?? "없음"})`);
      if (!NAME_RE.test(String(mod.name)) || typeof mod.register !== "function") throw new Error("name 또는 register 가 없습니다");
      if (loaded.some((m) => m.mod.name === mod.name)) throw new Error("같은 이름의 모듈이 이미 있습니다");
      const opts = options?.[mod.name] ?? {};
      loaded.push({ mod, opts, tools: probe(mod, context, opts) });
    } catch (e) {
      log(`${ts()} 추가 모듈을 건너뜀(${i + 1}번째): ${String(e?.message || e).split("\n")[0].slice(0, 200)}`);
    }
  }
  const warned = new Set();
  return {
    names: loaded.map((m) => m.mod.name),
    attach(server) {
      for (const { mod, opts } of loaded) {
        try {
          mod.register({ ...context, options: opts, server });
        } catch (e) {
          if (!warned.has(mod.name)) log(`${ts()} 추가 모듈 도구 등록 실패(${mod.name}): ${String(e?.message || e).split("\n")[0].slice(0, 200)}`);
          warned.add(mod.name);
        }
      }
    },
  };
}
