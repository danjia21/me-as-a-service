import {
  isAgentProblem,
  type AgentSession,
  isTurnEvent,
  replyLimit,
  isSessionCreated,
  isSessionId,
  isTurnInput,
  isTurnReply,
  questionLimit,
} from "../contracts/agent-schema.ts";

export class MeetingProblem extends Error {}

export function createAgentClient(baseUrl: string) {
  const sessionsUrl = `${baseUrl.trim().replace(/\/+$/, "")}/sessions`;

  function sessionUrl(sessionId: string): string {
    if (!isSessionId(sessionId))
      throw new Error("The agent session ID is invalid.");
    return `${sessionsUrl}/${sessionId}`;
  }

  async function request(
    url: string,
    init: RequestInit,
    expectedStatus: number,
    delta?: (text: string) => void,
  ): Promise<unknown> {
    const response = await fetch(url, init);
    if (response.status === expectedStatus && response.status === 204) return;

    if (
      response.status === 200 &&
      delta &&
      response.headers.get("content-type")?.split(";")[0] ===
        "application/x-ndjson"
    ) {
      return readStream(response, delta);
    }
    const payload: unknown = await response.json().catch((error: unknown) => {
      if (init.signal?.aborted) throw error;
    });

    if (response.status !== expectedStatus) {
      if (isAgentProblem(payload)) throw new MeetingProblem(payload.message);
      throw new Error(`The agent returned HTTP ${response.status}.`);
    }
    if (delta && isTurnReply(payload)) delta(payload.text);
    return payload;
  }

  return {
    async start(signal: AbortSignal): Promise<AgentSession> {
      const payload = await request(
        sessionsUrl,
        { method: "POST", signal },
        201,
      );
      if (!isSessionCreated(payload))
        throw new Error("The agent returned an invalid session.");
      return payload;
    },

    async turn(
      sessionId: string,
      text: string,
      signal: AbortSignal,
      delta: (text: string) => void,
    ): Promise<{ text: string }> {
      const input = { text };
      if (!isTurnInput(input))
        throw new Error(
          `Enter a message between 1 and ${questionLimit} characters.`,
        );

      const payload = await request(
        `${sessionUrl(sessionId)}/turns`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/x-ndjson, application/json",
          },
          body: JSON.stringify(input),
          signal,
        },
        200,
        delta,
      );
      if (!isTurnReply(payload))
        throw new Error("The agent returned an invalid reply.");
      return payload;
    },

    async end(sessionId: string, signal: AbortSignal): Promise<void> {
      await request(sessionUrl(sessionId), { method: "DELETE", signal }, 204);
    },
  };
}

async function readStream(response: Response, delta: (text: string) => void) {
  if (!response.body) throw new Error("Missing reply stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      buffer += chunk.value ?? "";
      const lines = buffer.split("\n");
      buffer = chunk.done ? "" : lines.pop()!;
      if (buffer.length > 32768) throw new Error("Oversized agent event");
      for (const line of lines) {
        if (!line.trim()) continue;
        const event: unknown = JSON.parse(line);
        if (!isTurnEvent(event)) throw new Error("Invalid agent event");
        if (event.type === "done") return { text };
        text += event.text;
        if (Array.from(text).length > replyLimit)
          throw new Error("Reply too long");
        delta(event.text);
      }
      if (chunk.done) throw new Error("Incomplete reply");
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
