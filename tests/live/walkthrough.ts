import { chromium, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { build } from "../../server/app.ts";
import { provider, model } from "../../server/agent.ts";
import { settings } from "../../server/limits.ts";
import { record } from "./recording.ts";
import { isTurnEvent } from "../../contracts/agent-schema.ts";

const key = process.env.OPENAI_API_KEY;
if (!key) throw Error("Set OPENAI_API_KEY");
const output = resolve("output/verification");
await mkdir(output, { recursive: true });
// Publish only after both recordings pass. Failed runs leave the last success intact.
const folder = await mkdtemp(output + "/.run-");
try {
  await verify(key);
  for (const file of await readdir(folder)) {
    await rename(folder + "/" + file, output + "/" + file);
    console.log(output + "/" + file);
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}

async function verify(key: string) {
  const prompt =
    process.argv.slice(2).join(" ") || "What project are you proud of?";
  const wav = folder + "/visitor.wav";
  if (process.env.VERIFY_WAV) {
    await copyFile(process.env.VERIFY_WAV, wav);
  } else {
    execFileSync(
      "say",
      [
        "-v",
        "Samantha",
        "--file-format=WAVE",
        "--data-format=LEI16@24000",
        "-o",
        wav,
      ],
      { input: prompt },
    );
  }
  const sample = (await readFile(wav)).toString("base64");
  const config = settings({ ...process.env, HOSTED_VOICE: "true" });
  const ai = provider(key);
  const browser = await chromium.launch({
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const turns: { scenario: string; question: string; answer: string }[] = [];
  const timeout = 90000;
  const leave = async (page: Page) => {
    await page.getByRole("button", { name: "Leave meeting" }).click();
    await expect(
      page.getByRole("button", { name: "Chat by text" }),
    ).toBeVisible();
    await page.waitForTimeout(800);
  };

  async function turn(page: Page, scenario: string, question?: string) {
    await page.evaluate(() => Reflect.deleteProperty(window, "lastTurn"));
    const incoming = page.waitForResponse((r) => r.url().endsWith("/turns"), {
      timeout: 35000,
    });
    if (question) {
      const box = page.getByRole("textbox");
      await box.pressSequentially(question, { delay: 38 });
      await box.press("Enter");
    } else {
      await page.evaluate(
        (data) => Reflect.get(window, "capture").speak(data),
        sample,
      );
      await page.evaluate(() => Reflect.get(window, "capture").mark());
    }
    const response = await incoming;
    if (response.status() !== 200)
      throw Error("Turn failed: " + response.status());
    await page.waitForFunction(() => Reflect.has(window, "lastTurn"));
    const text = response.request().postDataJSON().text;
    let answer = "",
      complete = false;
    const body: string = await page.evaluate(() =>
      Reflect.get(window, "lastTurn"),
    );
    for (const line of body.trim().split("\n")) {
      const event = JSON.parse(line);
      if (!isTurnEvent(event)) throw Error("Malformed agent response");
      if (event.type === "done") complete = true;
      else answer += event.text;
    }
    if (!complete || !answer.trim()) throw Error("Incomplete reply");
    turns.push({ scenario, question: text, answer });
    console.log("\n" + scenario + "\nYou:", text, "\nAgent:", answer);
    await writeFile(
      folder + "/conversation.json",
      JSON.stringify({ model, turns }, null, 2) + "\n",
    );
    if (!question) await writeFile(folder + "/response.txt", answer + "\n");
    await expect(page.getByText(answer, { exact: true }).last()).toBeVisible();
  }

  async function scenario(origin: string, walkthrough: boolean) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    const name = walkthrough ? "walkthrough" : "voice-turn";
    const failures: string[] = [];
    page.on("response", (response) => {
      if (response.url().includes("/voice/") && !response.ok())
        failures.push(response.url() + " " + response.status());
    });
    await page.goto(origin);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    // The client cancels its reader at the done event. Read a clone to
    // preserve the full NDJSON stream independent of DevTools buffering.
    await page.evaluate(() => {
      const request = window.fetch;
      window.fetch = async (...args) => {
        const response = await request(...args);
        if (response.url.endsWith("/turns"))
          Reflect.set(window, "lastTurn", response.clone().text());
        return response;
      };
    });
    const join = page.getByRole("button", {
      name: "Join meeting",
      exact: true,
    });
    await expect(join).toBeVisible();
    const save = await record(page, folder + "/" + name + ".webm", walkthrough);
    try {
      await page.waitForTimeout(1000);
      if (walkthrough) {
        await page.getByRole("button", { name: "Device settings" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.waitForTimeout(2100);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(850);
      }
      await join.click();
      const status = page.getByRole("status");
      const idle = walkthrough ? "Microphone off" : "Listening";
      if (walkthrough)
        await expect(page.getByRole("alert")).toContainText("denied");
      await expect(status).toHaveText(idle, { timeout });
      if (walkthrough)
        await page.evaluate(() => Reflect.get(window, "capture").mark());
      await turn(
        page,
        walkthrough ? "Microphone denied" : "Voice",
        walkthrough ? "In one sentence, what do you do?" : undefined,
      );
      await expect(status).toHaveText(idle, { timeout });
      await page.waitForTimeout(1500);
      if (walkthrough) {
        const chat = page.getByRole("button", { name: "Meeting chat" });
        await chat.click();
        await page.waitForTimeout(1000);
        await chat.click();
        await page.waitForTimeout(1100);
      }
      await leave(page);
      if (walkthrough) {
        const count = await page.evaluate(() =>
          Reflect.get(window, "capture").devices(),
        );
        await page.getByRole("button", { name: "Chat by text" }).click();
        await turn(
          page,
          "Text chat",
          "Describe a project. Please keep it short.",
        );
        await page.waitForTimeout(2300);
        await turn(page, "Follow-up", "Who uses it?");
        await page.waitForTimeout(2500);
        const box = page.getByRole("textbox");
        await box.pressSequentially("How did you test it?", { delay: 48 });
        const limited = page.waitForResponse((r) => r.url().endsWith("/turns"));
        await box.press("Enter");
        const response = await limited;
        expect(response.status()).toBe(429);
        expect((await response.json()).code).toBe("rate_limited");
        await expect(page.getByRole("alert")).toContainText(
          "Meeting limit reached",
        );
        console.log("Walkthrough: HTTP 429 and rate-limit notice verified");
        await page.waitForTimeout(4000);
        expect(
          await page.evaluate(() => Reflect.get(window, "capture").devices()),
        ).toBe(count);
        await leave(page);
      }
      expect(failures).toEqual([]);
    } catch (error) {
      console.error(error);
      throw error;
    } finally {
      await save();
      await page.close();
    }
  }

  try {
    for (const walkthrough of [false, true]) {
      // Give the walkthrough its own rate window while sharing the usage ledger.
      const options = walkthrough ? { ...config, rpm: 3 } : config;
      const app = build(options, ai);
      try {
        options.origin = await app.listen({ host: "127.0.0.1", port: 0 });
        await scenario(options.origin, walkthrough);
      } finally {
        await app.close();
      }
    }
  } finally {
    await browser.close();
  }
}
