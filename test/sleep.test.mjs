// node --test test/sleep.test.mjs — 잠자기 방지(lidguard) 파일 연동. 실제 /tmp·/var/run 은 건드리지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extendSleep, formatStatus, readStatus, stopSleep } from "../sleep.mjs";

function setup() {
  const base = mkdtempSync(join(tmpdir(), "sleep-test-"));
  const paths = { rootDir: join(base, "root"), requestDir: join(base, "req"), legacyDir: join(base, "legacy") };
  for (const d of Object.values(paths)) mkdirSync(d);
  return { base, paths };
}
const NOW = 1_800_000_000;
const now = () => NOW * 1000;
const alive = (pid) => pid === 4242 || pid === 777;
function closedUi(dir, until, extra = {}) {
  writeFileSync(join(dir, "lidguard_watchdog.pid"), "4242\n");
  writeFileSync(join(dir, "lidguard_heartbeat"), `${NOW}\n`);
  const kv = { heartbeat: NOW, closed_until: until, closed_unlimited: 0, ac_only: 1, lid: "closed", phase: "lid-closed-awake", gen: 3, ...extra };
  writeFileSync(join(dir, "lidguard_ui"), Object.entries(kv).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
}
function openState(dir, until, extra = {}) {
  const kv = { gui_pid: 777, updated: NOW, open_running: 1, open_until: until, open_unlimited: 0, ac_only: 0, ...extra };
  writeFileSync(join(dir, "lidguard_open_state"), Object.entries(kv).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
}

test("상태: 새 위치 닫힘 모드 남은 시간·전원 조건", () => {
  const { base, paths } = setup();
  closedUi(paths.rootDir, NOW + 29 * 60);
  const st = readStatus({ paths, now, alive });
  const t = formatStatus(st);
  assert.match(t, /뚜껑을 닫아도 켜 두기: 켜짐 · 29분 남음/);
  assert.match(t, /전원 연결 시만/);
  assert.match(t, /뚜껑이 열렸을 때만 켜 두기: 꺼짐/);
  assert.equal(st.version, "new");
  rmSync(base, { recursive: true });
});

test("상태: 1.5.5(/tmp) 세션도 읽고 연장 불가 안내", () => {
  const { base, paths } = setup();
  closedUi(paths.legacyDir, NOW + 90 * 60);
  const t = formatStatus(readStatus({ paths, now, alive }));
  assert.match(t, /1시간 30분 남음/);
  assert.match(t, /1\.5\.5 이하/);
  rmSync(base, { recursive: true });
});

test("상태: 감시 모드가 죽었으면 꺼짐, 열림 모드는 gui_pid 로 판단", () => {
  const { base, paths } = setup();
  closedUi(paths.rootDir, NOW + 600);
  writeFileSync(join(paths.rootDir, "lidguard_watchdog.pid"), "99\n");
  writeFileSync(join(paths.rootDir, "lidguard_heartbeat"), `${NOW - 60}\n`);
  openState(paths.requestDir, NOW + 3600, { gui_pid: 12345 });
  const st = readStatus({ paths, now, alive });
  assert.equal(st.closed, null);
  assert.equal(st.open, null);
  assert.match(formatStatus(st), /꺼져 있습니다/);
  rmSync(base, { recursive: true });
});

test("연장: 요청 파일에 지금+N분을 쓰고, 반영된 값을 보고", async () => {
  const { base, paths } = setup();
  closedUi(paths.rootDir, NOW + 600);
  openState(paths.requestDir, NOW + 300);
  // 감시 모드·앱 흉내: 요청을 읽어 상한을 적용해 상태에 반영
  const t = setInterval(() => {
    for (const [req, apply] of [
      ["lidguard_request_until", (v) => closedUi(paths.rootDir, v)],
      ["lidguard_request_open_until", (v) => openState(paths.requestDir, v)],
    ]) {
      const f = join(paths.requestDir, req);
      if (existsSync(f)) { const v = parseInt(readFileSync(f, "utf8"), 10); unlinkSync(f); apply(v); }
    }
  }, 50);
  const r = await extendSleep(60, { paths, now, alive, waitMs: 2000 });
  clearInterval(t);
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /뚜껑 닫힘 모드 1시간 남음/);
  assert.match(r.text, /뚜껑 열림 모드 1시간 남음/);
  rmSync(base, { recursive: true });
});

test("연장: 범위 밖·꺼짐·무한·1.5.5 는 거절하거나 안내", async () => {
  const { base, paths } = setup();
  assert.equal((await extendSleep(0, { paths, now, alive })).ok, false);
  assert.equal((await extendSleep(361, { paths, now, alive })).ok, false);
  assert.match((await extendSleep(30, { paths, now, alive })).text, /꺼져 있어/);
  closedUi(paths.rootDir, 0, { closed_unlimited: 1 });
  assert.match((await extendSleep(30, { paths, now, alive })).text, /무한이라 그대로/);
  assert.equal(existsSync(join(paths.requestDir, "lidguard_request_until")), false);
  rmSync(join(paths.rootDir, "lidguard_ui"));
  rmSync(join(paths.rootDir, "lidguard_watchdog.pid"));
  rmSync(join(paths.rootDir, "lidguard_heartbeat"));
  closedUi(paths.legacyDir, NOW + 600);
  assert.match((await extendSleep(30, { paths, now, alive })).text, /1\.6\.0으로 업데이트/);
  rmSync(base, { recursive: true });
});

test("연장 요청: 링크로 바꿔친 요청 폴더에는 쓰지 않음", async () => {
  const { base, paths } = setup();
  closedUi(paths.rootDir, NOW + 600);
  const real = join(base, "elsewhere"); mkdirSync(real);
  rmSync(paths.requestDir, { recursive: true });
  symlinkSync(real, paths.requestDir);
  const r = await extendSleep(30, { paths, now, alive, waitMs: 200 });
  assert.equal(r.ok, false);
  assert.equal(existsSync(join(real, "lidguard_request_until")), false);
  rmSync(base, { recursive: true });
});

test("해제: 새 위치는 요청 폴더, 1.5.5 는 /tmp 정지 파일", async () => {
  const { base, paths } = setup();
  closedUi(paths.rootDir, NOW + 600);
  const t = setInterval(() => {
    if (existsSync(join(paths.requestDir, "lidguard_stop"))) rmSync(join(paths.rootDir, "lidguard_watchdog.pid"), { force: true }), rmSync(join(paths.rootDir, "lidguard_heartbeat"), { force: true });
  }, 50);
  const r = await stopSleep({ paths, now, alive, waitMs: 2000 });
  clearInterval(t);
  assert.equal(r.ok, true, r.text);
  closedUi(paths.legacyDir, NOW + 600);
  const t2 = setInterval(() => {
    if (existsSync(join(paths.legacyDir, "lidguard_stop"))) rmSync(join(paths.legacyDir, "lidguard_watchdog.pid"), { force: true }), rmSync(join(paths.legacyDir, "lidguard_heartbeat"), { force: true });
  }, 50);
  const r2 = await stopSleep({ paths, now, alive, waitMs: 2000 });
  clearInterval(t2);
  assert.equal(r2.ok, true, r2.text);
  assert.equal(existsSync(join(paths.legacyDir, "lidguard_stop")), true);
  assert.match((await stopSleep({ paths, now, alive })).text, /이미 꺼져/);
  rmSync(base, { recursive: true });
});
