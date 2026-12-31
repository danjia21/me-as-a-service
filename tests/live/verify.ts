import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { settings } from "../../server/limits.ts";
import { profile } from "../../server/agent.ts";
import { readFileSync } from "node:fs";
import { converse } from "./conversation.ts";

const questions: string[] = JSON.parse(
  readFileSync(resolve(profile.root, "conversation.json"), "utf8"),
);
if (process.argv[2] !== "conversation") {
  execFileSync("pnpm", ["build"], { stdio: "inherit" });
  await import("./walkthrough.ts");
}

// Allow the whole script in one local session, keeping the configured budgets.
const conversation = await converse(questions, {
  ...settings(process.env),
  turns: questions.length,
  rpm: questions.length,
});
const output = resolve("output/verification");
await mkdir(output, { recursive: true });
const file = resolve(output, "text-conversation.json");
await writeFile(file, JSON.stringify(conversation, null, 2) + "\n");
console.log(file);
