import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, parseDialog } from "../checkbox.mjs";
import { createApprove } from "../approve.mjs";

const RULE = "─".repeat(60);
function fake({ checked = [], free = "Type something else", freeChecked = false, action = "Submit", deaf = false } = {}) {
  const labels = ["사과", "배", "감", "귤"];
  const st = { checks: [1, 2, 3, 4].map((n) => checked.includes(n)).concat(freeChecked), cursor: 5, state: "open", keys: [], after: "⏺ User answered" };
  const screen = () => {
    if (st.state !== "open") return st.after;
    const rows = [...labels, free].flatMap((l, i) => [`  ${st.cursor === i ? "❯" : " "} ${i + 1}. [${st.checks[i] ? "✔" : " "}] ${l}`, ...(i < 4 ? [`           ${l} 설명`] : [])]);
    return ["❯ 이전 지시", RULE, "  Ask · 과일", "  │ 무엇을 살까요?", ...rows, `  ${st.cursor === 5 ? "❯" : " "}    ${action}`, "", "  ↑/↓ to navigate · enter to confirm · esc to cancel"].join("\n");
  };
  const key = async (k) => {
    st.keys.push(k);
    if (k === "Up") st.cursor = Math.max(0, st.cursor - 1);
    else if (k === "Down") st.cursor = Math.min(5, st.cursor + 1);
    else if (k === "Enter") { if (st.cursor === 5) st.state = "done"; }
    else if (/^\d$/.test(k) && !deaf) st.checks[k - 1] = !st.checks[k - 1];
  };
  const run = (wanted) => answer({ read: async () => screen(), key, before: parseDialog(screen()), wanted, pause: async () => {} });
  return { st, screen, key, run };
}

test("체크박스 창을 읽는다: 질문, 번호, 체크 상태, Submit", () => {
  const d = parseDialog(fake({ checked: [2] }).screen());
  assert.equal(d.question, "무엇을 살까요?");
  assert.deepEqual(d.options.map((o) => [o.number, o.label, o.checked]), [[1, "사과", false], [2, "배", true], [3, "감", false], [4, "귤", false], [5, "Type something else", false]]);
  assert.equal(d.options[0].detail, "사과 설명");
  assert.deepEqual(d.action, { name: "Submit", cursor: true });
});

test("체크박스 창이 아니면 null", () => {
  assert.equal(parseDialog(`${RULE}\n  Bash command\n  rm x\n  Do you want to proceed?\n  ❯ 1. Yes\n    2. No\n  Esc to cancel`), null);
  assert.equal(parseDialog("그냥 화면\n1. [ ] 가짜"), null);
});

test("Submit 줄이 안 보이게 잘린 창은 믿지 않는다", () => {
  assert.equal(parseDialog(`${RULE}\n  Ask · 과일\n  ❯ 1. [ ] 사과\n  ↑/↓ to navigate · esc to cancel`), null);
});

test("고른 번호만 체크하고 제출한다", async () => {
  const f = fake();
  assert.equal((await f.run([1, 3])).ok, true);
  assert.deepEqual(f.st.checks, [true, false, true, false, false]);
  assert.equal(f.st.state, "done");
  assert.equal(f.st.keys.filter((k) => k === "Enter").length, 1);
});

test("이미 체크된 것은 다시 누르지 않고, 빼는 것은 푼다", async () => {
  const f = fake({ checked: [1, 2] });
  await f.run([1, 4]);
  assert.deepEqual(f.st.keys.filter((k) => /\d/.test(k)), ["2", "4"]);
});

test("숫자 키는 커서를 1번에 둔 뒤에만 누른다", async () => {
  const f = fake();
  await f.run([2]);
  const first = f.st.keys.findIndex((k) => /\d/.test(k));
  assert.deepEqual(f.st.keys.slice(0, first), ["Up", "Up", "Up", "Up", "Up"]);
});

test("직접 써 둔 답이 체크돼 있으면 그대로 두고 함께 제출할 수 있다", async () => {
  const f = fake({ free: "이 기능은 꺼 줘", freeChecked: true });
  assert.equal((await f.run([1, 2, 3, 4, 5])).ok, true);
  assert.deepEqual(f.st.keys.filter((k) => /\d/.test(k)), ["1", "2", "3", "4"]);
});

test("직접 쓴 답의 체크를 바꾸라는 요청, 빈 입력 칸, 없는 번호, 빈 선택은 제출하지 않는다", async () => {
  for (const [opts, wanted] of [[{ free: "메모", freeChecked: true }, [1]], [{}, [5]], [{}, [8]], [{}, []]]) {
    const f = fake(opts);
    assert.equal((await f.run(wanted)).ok, false);
    assert.ok(!f.st.keys.includes("Enter"));
  }
});

test("키가 먹지 않으면 Enter 를 누르지 않는다", async () => {
  const f = fake({ deaf: true });
  const r = await f.run([1]);
  assert.match(r.message, /예상과 다릅니다/);
  assert.ok(!f.st.keys.includes("Enter"));
});

test("마지막 확인 화면을 읽는다", () => {
  const d = parseDialog(`${RULE}\n  Ask  과일 ✔   음료 ✔   Submit\n  과일:  사과\n  음료:  차\n  ❯ 1. Submit answers\n    2. Cancel\n  ↑/↓ to navigate · enter to select · esc to cancel`);
  assert.equal(d.review, true);
  assert.deepEqual(d.answers, ["과일: 사과", "음료: 차"]);
  assert.equal(d.onSubmit, true);
});

function viaApprove(f) {
  const logFile = join(mkdtempSync(join(tmpdir(), "cb-")), "log");
  const a = { pane_id: "w2D:p1", agent: "claude", machine: "mac" };
  const registry = {
    resolveTarget: async () => a,
    runOn: async (_a, args) => (args[1] === "send-keys" ? (await f.key(args[3]), "") : f.screen()),
  };
  return { logFile, approve: createApprove({ url: "http://127.0.0.1:1", registry, logFile, settleMs: 0, keyMs: 0 }) };
}
const codeOf = (s) => /확인번호: (\w+)/.exec(s)[1];

test("approval_check → approval_press(choices): Ovis 없이 체크하고 제출, 기록을 남긴다", async () => {
  const f = fake();
  const { approve, logFile } = viaApprove(f);
  const out = await approve.check("w2D:p1");
  assert.match(out, /여러 개 고르는 질문 \(과일\)/);
  assert.match(out, /3\. \[안 됨\] 감 — 감 설명/);
  assert.doesNotMatch(out, /Type something/);
  assert.equal(f.st.keys.length, 0);
  assert.match(await approve.press({ code: codeOf(out), choices: [1, 3] }), /1·3번 체크하고 제출했습니다/);
  assert.match(readFileSync(logFile, "utf8"), /"choice":"1·3"/);
});

test("approval_press: 물어본 뒤 창의 체크가 바뀌었으면 누르지 않는다", async () => {
  const f = fake();
  const { approve } = viaApprove(f);
  const code = codeOf(await approve.check("w2D:p1"));
  f.st.checks[3] = true;
  assert.match(await approve.press({ code, choices: [1] }), /그사이 창이 바뀌었습니다/);
  assert.equal(f.st.keys.length, 0);
});

test("approval_press: 체크박스 창에 choices 없이 부르면 누르지 않는다", async () => {
  const f = fake();
  const { approve } = viaApprove(f);
  const code = codeOf(await approve.check("w2D:p1"));
  assert.match(await approve.press({ code, choice: 1, label: "사과" }), /choices/);
  assert.equal(f.st.keys.length, 0);
});

test("approval_press: 확인 화면은 Submit answers 로만 누른다", async () => {
  const keys = [];
  let screen = `${RULE}\n  Ask  과일 ✔   음료 ✔   Submit\n  과일:  사과\n  음료:  차\n  ❯ 1. Submit answers\n    2. Cancel\n  ↑/↓ to navigate · enter to select · esc to cancel`;
  const { approve } = viaApprove({ screen: () => screen, key: async (k) => { keys.push(k); screen = "⏺ User answered"; } });
  let out = await approve.check("w2D:p1");
  assert.match(await approve.press({ code: codeOf(out), choice: 2, label: "Cancel" }), /누르지 않았습니다/);
  assert.equal(keys.length, 0);
  out = await approve.check("w2D:p1");
  assert.match(await approve.press({ code: codeOf(out), choice: 1, label: "Submit answers" }), /제출했습니다/);
  assert.deepEqual(keys, ["Enter"]);
});
