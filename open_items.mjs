// open_items: "남은 일·결정 대기" 목록. 음성 Claude 가 여러 일을 받았을 때 적어 두고, 하나 처리할 때마다 지운다.
// 커넥터는 어느 대화에서 온 호출인지 모르므로(시크릿 대화 포함) 목록은 하나이고,
// - 마지막 호출 뒤 gapMs 가 지나 처음 오는 호출을 '새 대화'로 보고, 남은 목록이 있으면 이어 할지 먼저 묻게 한다.
// - maxAgeMs(12시간)가 지난 항목은 자동으로 정리한다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const OPEN_ITEMS_FILE = join(homedir(), ".local", "state", "herdr-voice-mcp", "open_items.json");
export const MAX_ITEMS = 30;
const KIND_KO = { todo: "남은 일", decision: "결정 대기" };
// 목록을 붙이지 않는 도구: 복창·확인번호가 오가는 단계와, 말없이 반복해 부르는 대기 도구.
export const NO_FOOTER = new Set(["open_items", "approval_check", "approval_press", "refresh_check", "refresh_run", "close_check", "close_run", "listen_typed", "wait_needs_me", "watch_realtime"]);

export function createOpenItems({ file = OPEN_ITEMS_FILE, clock = Date.now, gapMs = 20 * 60_000, maxAgeMs = 12 * 60 * 60_000 } = {}) {
  let lastCall = 0; // 서버가 다시 뜬 뒤 첫 호출도 '새 대화'로 본다

  function load() {
    try {
      const d = JSON.parse(readFileSync(file, "utf8"));
      return { next: Number(d.next) || 1, items: Array.isArray(d.items) ? d.items : [] };
    } catch {
      return { next: 1, items: [] };
    }
  }
  function save(d) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 });
    renameSync(tmp, file);
  }
  function fresh() {
    const d = load();
    const now = clock();
    const kept = d.items.filter((i) => now - (Number(i.at) || 0) <= maxAgeMs);
    if (kept.length !== d.items.length) save({ ...d, items: kept });
    return { ...d, items: kept };
  }
  const line = (i) => `${i.id}) ${i.text}`;
  function summary(items) {
    const parts = [];
    for (const k of ["decision", "todo"]) {
      const g = items.filter((i) => i.kind === k);
      if (g.length) parts.push(`${KIND_KO[k]} ${g.length}: ${g.map(line).join(" · ")}`);
    }
    return parts.join(" / ");
  }

  function run({ action = "list", texts = [], kind = "todo", ids = [] } = {}) {
    const d = fresh();
    if (action === "add") {
      const add = texts.map((t) => String(t).replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean);
      if (!add.length) return "추가할 내용(texts)이 없습니다.";
      if (d.items.length + add.length > MAX_ITEMS) return `목록은 ${MAX_ITEMS}개까지입니다(지금 ${d.items.length}개). 끝난 항목을 done 으로 지운 뒤 추가하세요.`;
      for (const text of add) d.items.push({ id: d.next++, text, kind: kind === "decision" ? "decision" : "todo", at: clock() });
      save(d);
    } else if (action === "done") {
      const want = new Set(ids.map(Number));
      const gone = d.items.filter((i) => want.has(i.id));
      if (!gone.length) return `번호 ${ids.join(", ") || "(없음)"}인 항목이 없습니다. ${d.items.length ? `지금 목록 — ${summary(d.items)}` : "목록이 비어 있습니다."}`;
      d.items = d.items.filter((i) => !want.has(i.id));
      save(d);
    } else if (action === "clear") {
      d.items = [];
      save(d);
      return "목록을 비웠습니다.";
    }
    if (!d.items.length) return "남은 일·결정 대기 항목이 없습니다.";
    return `남은 일·결정 대기 ${d.items.length}개 — ${summary(d.items)}\n(결정 대기를 먼저 말하고 하나씩 결정을 받을 것. 끝난 항목은 open_items action=done ids=[번호].)`;
  }

  // 다른 도구 결과 끝에 붙일 글. 호출마다 '마지막 호출 시각'을 갱신한다.
  function footer(name, quiet = () => false) {
    const now = clock();
    const isNew = !lastCall || now - lastCall > gapMs;
    lastCall = now;
    if (NO_FOOTER.has(name) || quiet(name)) return null;
    let items;
    try {
      items = fresh().items;
    } catch {
      return null;
    }
    if (!items.length) return null;
    if (isNew) return `[지난 대화에서 남은 목록 ${items.length}개] ${summary(items)}\n(새 대화로 보인다. 이 결과를 말한 뒤 사용자에게 "지난 목록이 남아 있는데 이어 할까요?"라고 먼저 물을 것. 이어 하지 않겠다고 하면 open_items action=clear.)`;
    return `(남은 목록 — ${summary(items)}. 지금 일을 처리한 뒤 사용자가 묻지 않아도 남은 항목과 결정 대기를 다시 꺼내 말할 것.)`;
  }

  function attach(server, { quiet } = {}) {
    const register = server.registerTool.bind(server);
    server.registerTool = (name, config, handler) => register(name, config, async (...x) => {
      const res = await handler(...x);
      const note = footer(name, quiet);
      return note && Array.isArray(res?.content) ? { ...res, content: [...res.content, { type: "text", text: note }] } : res;
    });
  }

  return { run, footer, attach, load: fresh };
}
