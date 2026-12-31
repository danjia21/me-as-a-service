import websocket from "@fastify/websocket";
import {
  speechFragments,
  speechSpeed,
  spokenText,
} from "../contracts/speech.ts";
import Fastify, { type FastifyRequest, type FastifyReply } from "fastify";
import staticFiles from "@fastify/static";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { isTurnInput } from "../contracts/agent-schema.ts";
import {
  profile,
  greeting,
  reserveText,
  type Message,
  type Provider,
} from "./agent.ts";
import { Budget, windowLimit, type Config } from "./limits.ts";

type Session = {
  meetingCookie?: string;
  ip: string;
  expires: number;
  last: number;
  spent: number;
  turns: number;
  history: Message[];
  pendingSpeech: string[];
  turn?: AbortController;
  speech?: AbortController;
  live?: AbortController;
};
function problem(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  return reply.code(status).send({ code, message });
}
function limited(reply: FastifyReply, seconds = 60) {
  console.info({ limit: seconds });
  reply.header("Retry-After", seconds);
  return problem(
    reply,
    429,
    "rate_limited",
    "Meeting limit reached. Please try again later.",
  );
}
function exhausted(reply: FastifyReply) {
  return problem(
    reply,
    503,
    "budget",
    "The meeting budget has been reached. Please try again later.",
  );
}
function closeSession(s: Session) {
  s.live?.abort();
  s.turn?.abort();
  s.speech?.abort();
}
function controller(reply: FastifyReply, s: Session) {
  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(),
    Math.min(30000, s.expires - Date.now()),
  );
  reply.raw.once("close", () => {
    clearTimeout(timer);
    ac.abort();
  });
  return ac;
}

export function build(config: Config, ai: Provider, serveFiles = true) {
  const app = Fastify({
    trustProxy: config.proxyHops
      ? (_address, index) => index < Number(config.proxyHops)
      : false,
    bodyLimit: 16384,
    requestTimeout: 15000,
    connectionTimeout: 40000,
  });
  const budget = new Budget(config);
  const welcome: string[] = [];
  const fragments = speechFragments((text) => welcome.push(text));
  fragments.add(greeting);
  fragments.finish();
  const sessions = new Map<string, Session>();
  const join = windowLimit(config.joins, 3600000);
  const turn = windowLimit(config.rpm, 60000);
  const synthesis = windowLimit(40, 60000);
  const request = windowLimit(150, 60000);
  function prune() {
    const now = Date.now();
    for (const [key, s] of sessions)
      if (s.expires <= now || now - s.last >= config.idle) {
        closeSession(s);
        sessions.delete(key);
      }
  }
  const timer = setInterval(prune, 10000).unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    sessions.forEach(closeSession);
    budget.db.close();
  });
  app.setErrorHandler((err, req, reply) => {
    const status =
      err instanceof Error && "statusCode" in err
        ? Number(err.statusCode)
        : 500;
    if (status >= 400 && status < 500)
      return problem(reply, status, "invalid_input", "Invalid request.");
    console.error({ error: "server_error", route: req.routeOptions.url });
    return problem(reply, 500, "server_error", "Meeting unavailable.");
  });
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Frame-Options", "DENY")
      .header("Referrer-Policy", "no-referrer");
    // Old chat links may contain private conversation IDs or query parameters.
    if (req.hostname.toLowerCase() === config.legacyHost) {
      if (req.method === "GET" || req.method === "HEAD")
        return reply.redirect(config.origin + "/", 308);
      return reply.code(405).header("Allow", "GET, HEAD").send();
    }
    if (req.method === "GET" || req.method === "HEAD") return;
    reply.header("Cache-Control", "no-store");
    if (!request(req.ip)) return limited(reply);
    if (req.headers.origin !== config.origin)
      return problem(reply, 403, "origin", "Invalid origin.");
    prune();
  });
  app.get("/health", async () => ({ ok: true }));
  app.get("/meeting-config.json", async () => ({
    ...profile.meeting,
    agentBaseUrl: "/agent/v1",
    requestTimeoutMs: 35000,
    speech: config.voice ? "managed" : "browser",
  }));
  if (serveFiles) app.register(staticFiles, { root: resolve("dist") });
  const base = "/agent/v1/sessions";
  const meetingCookieFlags =
    "Path=/; HttpOnly; SameSite=Strict" +
    (config.origin.startsWith("https:") ? "; Secure" : "");
  function matchesMeeting(s: Session, req: FastifyRequest) {
    if (s.ip === req.ip) return true;
    return (
      !!s.meetingCookie &&
      !!req.headers.cookie?.split(/;\s*/).includes(s.meetingCookie)
    );
  }
  app.post(base, async (req, reply) => {
    if (
      sessions.size >= config.maxSessions ||
      [...sessions.values()].filter((s) => s.ip === req.ip).length >=
        config.perIP ||
      !join(req.ip)
    )
      return limited(reply, 3600);
    const sessionId = randomUUID(),
      now = Date.now();
    // Mobile browsers can change addresses between requests, even on Wi-Fi.
    // Bind the extra proof to a single meeting so tabs cannot overwrite it.
    const meetingCookie = config.voice
      ? "meeting-" + sessionId + "=" + randomUUID()
      : undefined;
    if (meetingCookie)
      reply.header(
        "Set-Cookie",
        meetingCookie +
          "; " +
          meetingCookieFlags +
          "; Max-Age=" +
          Math.ceil(config.lifetime / 1000),
      );
    sessions.set(sessionId, {
      meetingCookie,
      ip: req.ip,
      expires: now + config.lifetime,
      last: now,
      spent: 0,
      turns: 0,
      history: [],
      pendingSpeech: [...welcome],
    });
    return reply.code(201).send({ sessionId, greeting });
  });
  const missing = (reply: FastifyReply) =>
    problem(
      reply,
      404,
      "expired",
      "Meeting expired. Leave and rejoin to continue.",
    );
  app.delete<{ Params: { id: string } }>(base + "/:id", async (req, reply) => {
    const s = sessions.get(req.params.id);
    if (!s || !matchesMeeting(s, req)) return missing(reply);
    closeSession(s);
    sessions.delete(req.params.id);
    if (s.meetingCookie)
      reply.header(
        "Set-Cookie",
        "meeting-" + req.params.id + "=; " + meetingCookieFlags + "; Max-Age=0",
      );
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>(
    base + "/:id/turns",
    async (req, reply) => {
      const s = sessions.get(req.params.id);
      if (!s || !matchesMeeting(s, req)) return missing(reply);
      if (!isTurnInput(req.body))
        return problem(reply, 400, "invalid_input", "Invalid question.");
      if (s.turn) return limited(reply, 1);
      if (s.turns >= config.turns)
        return problem(
          reply,
          429,
          "turn_limit",
          "This meeting is complete. Leave and rejoin to continue.",
        );
      if (!turn(s.ip)) return limited(reply);
      const messages: Message[] = [
        ...s.history,
        { role: "user", content: req.body.text },
      ];
      const settle = budget.reserve(s, reserveText(messages));
      if (!settle) return exhausted(reply);
      s.turns++;
      s.last = Date.now();
      s.speech?.abort();
      s.pendingSpeech = [];
      const fragments = speechFragments((part) => s.pendingSpeech.push(part));
      const ac = (s.turn = controller(reply, s));
      const stream = req.headers.accept?.includes("application/x-ndjson");
      let answer = "";
      try {
        const cost = await ai.answer(messages, ac.signal, (text) => {
          ac.signal.throwIfAborted();
          answer += text;
          if (stream && config.voice) fragments.add(text);
          if (stream) {
            if (!reply.sent) {
              reply.hijack();
              reply.raw.writeHead(200, {
                "content-type": "application/x-ndjson",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
              });
            }
            reply.raw.write(JSON.stringify({ type: "delta", text }) + "\n");
          }
        });
        ac.signal.throwIfAborted();
        if (cost !== undefined) settle(cost);
        if (!stream && config.voice) fragments.add(answer);
        fragments.finish();
        s.history = [...messages, { role: "assistant", content: answer }];
        while (Buffer.byteLength(JSON.stringify(s.history)) > 10000)
          s.history.splice(0, 2);
        if (stream) reply.raw.end('{"type":"done"}\n');
        else return reply.send({ text: answer });
      } catch (error) {
        console.warn({
          provider: "chat",
          status: (error as { status?: number }).status,
          aborted: ac.signal.aborted,
        });
        if (reply.sent) reply.raw.end();
        else
          return problem(
            reply,
            502,
            "provider",
            "The reply was interrupted. Try again.",
          );
      } finally {
        s.turn = undefined;
      }
    },
  );
  if (config.voice) {
    const starts = windowLimit(config.segmentsPerMinute, 60000);
    app.register(websocket, { options: { maxPayload: 1536 } });
    app.register(async (routes) => {
      routes.get(
        "/voice/live",
        {
          websocket: true,
          async preValidation(req, reply) {
            prune();
            if (req.headers.origin !== config.origin || !req.ws)
              return problem(reply, 403, "origin", "Invalid origin.");
            if (!request(req.ip)) return limited(reply);
          },
        },
        (socket, req) => {
          const s = sessions.get(socket.protocol);
          if (
            !s ||
            !matchesMeeting(s, req) ||
            s.live ||
            s.turns >= config.turns
          )
            return socket.close();
          if (!starts(s.ip)) {
            // Some mobile clients receive only 1005 instead of our close code.
            socket.send(
              JSON.stringify({ retryAfterMs: starts.retryAfterMs(s.ip) }),
            );
            return socket.close();
          }
          if (!budget.reserve(s, 6000)) return socket.close();
          // Reserve 20 seconds at $0.017/minute, rounded up. One segment per socket.
          const ac = (s.live = new AbortController());
          const timer = setTimeout(
            () => ac.abort(),
            Math.min(30000, s.expires - Date.now()),
          );
          ac.signal.onabort = () => {
            clearTimeout(timer);
            s.live = undefined;
            socket.close();
          };
          socket.on("close", () => ac.abort());
          socket.on("error", () => ac.abort());
          let frames = 0;
          let committed = false;
          const stream = ai.live(
            ac.signal,
            (text) => {
              if (!ac.signal.aborted)
                socket.send(JSON.stringify({ draft: text }));
            },
            (text) => {
              if (ac.signal.aborted) return;
              if (committed && text !== undefined)
                socket.send(JSON.stringify({ final: text }));
              ac.abort();
            },
          );
          socket.on("message", (data, binary) => {
            if (ac.signal.aborted || committed) return;
            if (
              binary &&
              Buffer.isBuffer(data) &&
              data.length === 1536 &&
              frames < 625
            ) {
              frames++;
              stream.append(data);
            } else if (!binary && data.toString() === "commit" && frames >= 4) {
              committed = true;
              stream.commit();
            } else ac.abort();
          });
        },
      );
    });
    // Share only the fixed greeting. Joins during startup reuse pending synthesis.
    const shutdown = new AbortController();
    app.addHook("onClose", async () => shutdown.abort());
    const db = budget.db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS greeting(voice TEXT, phrase TEXT, pcm BLOB NOT NULL, PRIMARY KEY(voice, phrase))",
    );
    const lookup = db.prepare(
      "SELECT pcm FROM greeting WHERE voice=? AND phrase=?",
    );
    const save = db.prepare("INSERT OR REPLACE INTO greeting VALUES(?,?,?)");
    const clips = new Map<string, Promise<Buffer | undefined>>();
    // Reserve 1,024 audio tokens plus room for text and protocol overhead.
    const speechReserve = 26000;
    function prepare(text: string, account: { spent: number }) {
      const existing = clips.get(text);
      if (existing) return existing;
      const phrase = spokenText(text, profile.meeting.pronunciations);
      const voice = config.voiceName;
      const voiceKey = `${voice}@${speechSpeed}`;
      const cached = lookup.get(voiceKey, phrase)?.pcm;
      if (cached instanceof Uint8Array) {
        const ready = Promise.resolve(Buffer.from(cached));
        clips.set(text, ready);
        return ready;
      }
      const settle = budget.reserve(account, speechReserve);
      if (!settle) return;
      const signal = AbortSignal.any([
        shutdown.signal,
        AbortSignal.timeout(30000),
      ]);
      const pending = ai
        .speech(phrase, signal, voice)
        .then(({ audio, cost }) => {
          signal.throwIfAborted();
          if (cost !== undefined) settle(cost);
          save.run(voiceKey, phrase, audio);
          return audio;
        })
        .catch(() => {
          clips.delete(text);
          if (!shutdown.signal.aborted)
            console.warn("Welcome audio unavailable");
          return undefined;
        });
      clips.set(text, pending);
      return pending;
    }
    app.addHook("onReady", async () => {
      const startup = { spent: 0 };
      for (const text of welcome) void prepare(text, startup);
    });
    app.post("/voice/speech", async (req, reply) => {
      const s = sessions.get(String(req.headers["x-meeting-id"]));
      if (!s || !matchesMeeting(s, req)) return missing(reply);
      const text = req.body;

      if (
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 600 ||
        s.pendingSpeech[0] !== text ||
        s.speech
      )
        return problem(reply, 400, "speech", "Speech unavailable.");
      if (!synthesis(s.ip)) return limited(reply);
      if (s.turns === 0) {
        const clip = prepare(text, s);
        if (!clip) return exhausted(reply);
        s.pendingSpeech.shift();
        const audio = await clip;
        if (!audio) return problem(reply, 502, "speech", "Speech unavailable.");
        return reply.type("audio/pcm").send(audio);
      }
      const settle = budget.reserve(s, speechReserve);
      if (!settle) return exhausted(reply);
      s.pendingSpeech.shift();
      const ac = (s.speech = controller(reply, s));
      try {
        const { audio, cost } = await ai.speech(
          spokenText(text, profile.meeting.pronunciations),
          ac.signal,
          config.voiceName,
          (chunk) => {
            if (ac.signal.aborted) return;
            if (!reply.sent) {
              reply.hijack();
              reply.raw.writeHead(200, {
                "content-type": "audio/pcm",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
              });
            }
            reply.raw.write(chunk);
          },
        );
        if (cost !== undefined) settle(cost);
        if (reply.sent) reply.raw.end();
        else return reply.type("audio/pcm").send(audio);
      } catch {
        if (reply.sent) reply.raw.destroy();
        else return problem(reply, 502, "speech", "Speech unavailable.");
      } finally {
        s.speech = undefined;
      }
    });
  }
  return app;
}
