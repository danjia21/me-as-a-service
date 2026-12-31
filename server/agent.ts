import { loadProfile } from "./profile.ts";
import { join } from "node:path";
import { liveTranscriber } from "./live.ts";
import { synthesize, type Voice } from "./voice.ts";
import { readFileSync, readdirSync } from "node:fs";
import OpenAI from "openai";
import { replyLimit } from "../contracts/agent-schema.ts";

export const profile = loadProfile();
const notes = join(profile.root, "knowledge");
const files = readdirSync(notes, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".md"))
  .sort();
export const instructions = [
  readFileSync(join(profile.root, "instructions.md"), "utf8"),
  ...files.map((path) => readFileSync(notes + "/" + path, "utf8")),
].join("\n\n---\n\n");
if (!files.length || Buffer.byteLength(instructions) > 160000)
  throw Error("Check agent knowledge size");
export const model = "gpt-6-luna";
export type Message = { role: "user" | "assistant"; content: string };
export const greeting = profile.greeting;
export const maxOutput = 512;

// Microdollars. Reserve using a conservative byte bound plus message framing.
export function reserveText(history: Message[]) {
  const bytes =
    Buffer.byteLength(instructions) +
    Buffer.byteLength(JSON.stringify(history)) +
    4096;
  return Math.ceil(bytes * 0.1 + maxOutput * 0.5);
}

export function provider(apiKey: string) {
  const client = new OpenAI({
    apiKey,
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    timeout: 30000,
  });
  return {
    live: liveTranscriber(client),
    async answer(
      history: Message[],
      signal: AbortSignal,
      delta: (text: string) => void,
    ) {
      const start = Date.now();
      const stream = await client.chat.completions.create(
        {
          model,
          messages: [{ role: "system", content: instructions }, ...history],
          reasoning_effort: "none",
          max_completion_tokens: maxOutput,
          store: false,
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal },
      );
      let size = 0,
        finished = false;
      let cost: number | undefined;
      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (choice?.finish_reason === "stop") finished = true;
        const text = choice?.delta.content;
        if (text) {
          if (!size) console.info({ firstTokenMs: Date.now() - start });
          size += Array.from(text).length;
          if (size > replyLimit) throw Error("Oversized answer");
          delta(text);
        }
        if (chunk.usage) {
          const {
            prompt_tokens: input,
            completion_tokens: output,
            prompt_tokens_details,
          } = chunk.usage;
          const cached = prompt_tokens_details?.cached_tokens ?? 0;
          cost = Math.ceil(
            (input - cached) * 0.1 + cached * 0.01 + output * 0.5,
          );
          console.info({ input, cached, output, microUSD: cost });
        }
      }
      if (!finished || !size) throw Error("Incomplete answer");
      return cost;
    },
    speech: (
      input: string,
      signal: AbortSignal,
      voice: Voice,
      onAudio?: (chunk: Buffer) => void,
    ) => synthesize(client, input, signal, voice, onAudio),
  };
}
export type Provider = ReturnType<typeof provider>;
