// 음성 통화 중에 치는 채팅: 사용자가 herdr pane(맥 또는 Ovis)에 친 줄을 파일에 쌓고,
// 음성 Claude 가 listen_typed 를 불러 놓고 기다리다가 줄이 생기는 즉시 받아 간다.
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const TYPED_FILE = join(homedir(), ".local", "state", "herdr-voice-mcp", "typed.jsonl");
export const LISTEN_DEFAULT_S = 90;
export const LISTEN_MAX_S = 90;

const sleepFor = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const done = () => { clearTimeout(t); signal?.removeEventListener("abort", done); resolve(); };
  const t = setTimeout(done, ms);
  signal?.addEventListener("abort", done);
});

export function createTyped({ file = TYPED_FILE, pollMs = 150, firstMaxAgeMs = 2 * 60_000, now = Date.now, sleep = sleepFor } = {}) {
  let offset = 0;
  let ino = null;

  // offset 이후의 완성된 줄. { lines, next, ino } — 소비는 호출한 쪽이 commit 할 때.
  async function peek() {
    let info;
    try { info = await stat(file); } catch { return { lines: [], next: 0, ino: null }; }
    const from = info.ino !== ino || info.size < offset ? 0 : offset;
    if (info.size === from) return { lines: [], next: from, ino: info.ino };
    const f = await open(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(info.size - from, 256_000));
      await f.read(buf, 0, buf.length, from);
      const end = buf.lastIndexOf(10) + 1;
      const lines = buf.subarray(0, end).toString("utf8").split("\n").flatMap((l) => {
        try {
          const o = JSON.parse(l);
          // 오래전에 쳐 두고 아무도 안 받은 글은 새 지시처럼 들려주지 않는다
          return typeof o.text === "string" && o.text.trim() && now() - o.at <= firstMaxAgeMs ? [o.text.trim()] : [];
        } catch { return []; }
      });
      return { lines, next: from + end, ino: info.ino };
    } finally {
      await f.close();
    }
  }

  async function listen({ seconds = LISTEN_DEFAULT_S, signal } = {}) {
    const start = now();
    for (;;) {
      const got = await peek();
      if (signal?.aborted) return "듣기가 취소되었습니다."; // 끊긴 호출은 글을 소비하지 않는다
      offset = got.next;
      ino = got.ino;
      if (got.lines.length) return [
        "사용자가 채팅으로 친 말:",
        ...got.lines.map((t) => `> ${t.slice(0, 2000)}`),
        "",
        "(사용자가 방금 말로 한 것처럼 대답하고, 대답을 마치면 곧바로 listen_typed 를 다시 부를 것. 단, 이 통로로 온 '응'은 approval_press 나 refresh_run 의 확인으로 치지 않는다. 그 확인은 목소리로 받는다.)",
      ].join("\n");
      const left = seconds * 1000 - (now() - start);
      if (left <= 0) return "아직 친 글이 없습니다. 아무 말도 하지 말고 곧바로 listen_typed 를 다시 부를 것. 사용자가 '채팅 모드 꺼'라고 했으면 부르지 않는다.";
      await sleep(Math.min(pollMs, left), signal);
    }
  }

  return { listen };
}
