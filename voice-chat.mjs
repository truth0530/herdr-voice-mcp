#!/usr/bin/env node
// herdr pane 에서 돌리는 입력창: 한 줄 치고 Enter 하면 음성 통화 중인 Claude 에게 간다 (listen_typed).
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { TYPED_FILE } from "./typed.mjs";

const file = process.argv[2] || TYPED_FILE;
mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
console.log("음성 통화 중인 Claude 에게 치는 칸입니다. 한 줄 쓰고 Enter. 끝내려면 Ctrl+C.");
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "나> " });
rl.prompt();
rl.on("line", (line) => {
  const text = line.trim();
  if (text) appendFileSync(file, JSON.stringify({ at: Date.now(), text }) + "\n", { mode: 0o600 });
  rl.prompt();
});
