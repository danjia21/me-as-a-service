import { loadProfile } from "../server/profile.ts";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../server/app.ts";
import { Budget, settings, windowLimit } from "../server/limits.ts";
import { greeting, reserveText, type Provider } from "../server/agent.ts";
import { speechFragments, spokenText } from "../contracts/speech.ts";

const config = settings({ USAGE_DB_PATH: ":memory:", HOSTED_VOICE: "true" });
const headers = { origin: config.origin };
const base = "/agent/v1/sessions";
const fake: Provider = {
  async answer(messages, _signal, delta) {
    delta("Turn ");
    delta(String(messages.length));
    return 500;
  },
  async speech(input) {
    return { audio: Buffer.from(input), cost: 100 };
  },
  live() {
    throw Error("Unexpected live connection");
  },
};
type App = ReturnType<typeof build>;
async function start(app: App) {
  const response = await app.inject({ method: "POST", url: base, headers });
  assert.equal(response.statusCode, 201, response.body);
  return response.json().sessionId as string;
}
function ask(app: App, id: string, text: string, accept = "application/json") {
  return app.inject({
    method: "POST",
    url: base + "/" + id + "/turns",
    headers: { ...headers, accept },
    payload: { text },
  });
}
test("legacy chat links redirect to the meeting without forwarding chat data", async (t) => {
  const app = build(
    {
      ...config,
      proxyHops: 1,
      legacyHost: "chat.example.org",
      origin: "https://meet.example.org",
    },
    fake,
    false,
  );
  t.after(() => app.close());
  const host = "chat.example.org";
  for (const method of ["GET", "HEAD"] as const) {
    const response = await app.inject({
      method,
      url: "/chat/123?token=private",
      headers: { host },
    });
    assert.equal(response.statusCode, 308);
    assert.equal(response.headers.location, "https://meet.example.org/");
  }
  const post = await app.inject({
    method: "POST",
    url: base,
    headers: { host, ...headers },
  });
  assert.equal(post.statusCode, 405);
  assert.equal(post.headers.location, undefined);
  const health = await app.inject({
    url: "/health",
    headers: { host: "meet.example.org" },
  });
  assert.equal(health.statusCode, 200);
});
test("streaming and JSON share history only within a meeting", async (t) => {
  const app = build(config, fake, false);
  t.after(() => app.close());
  const id = await start(app);
  const reply = await ask(app, id, "Hello", "application/x-ndjson");
  assert.match(reply.headers["content-type"]!, /ndjson/);
  assert.deepEqual(
    reply.body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [
      { type: "delta", text: "Turn " },
      { type: "delta", text: "1" },
      { type: "done" },
    ],
  );
  assert.equal((await ask(app, id, "Again")).json().text, "Turn 3");
  assert.equal(
    (await ask(app, await start(app), "Hello")).json().text,
    "Turn 1",
  );
  assert.equal((await ask(app, id, " ")).statusCode, 400);
  assert.equal(
    (await app.inject({ method: "DELETE", url: base + "/" + id, headers }))
      .statusCode,
    204,
  );
  assert.equal((await ask(app, id, "Hi")).statusCode, 404);
});
test("rejects foreign origin, spoofed forwarding, excess joins and turns", async (t) => {
  const app = build({ ...config, joins: 1, rpm: 1 }, fake, false);
  t.after(() => app.close());
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: base,
        headers: { origin: "https://other.invalid" },
      })
    ).statusCode,
    403,
  );
  const id = await start(app);
  const result = await app.inject({
    method: "POST",
    url: base,
    headers: { ...headers, "x-forwarded-for": "192.0.2.1" },
  });
  assert.equal(result.statusCode, 429);
  assert.ok(result.headers["retry-after"]);
  assert.equal((await ask(app, id, "a")).statusCode, 200);
  assert.equal((await ask(app, id, "b")).statusCode, 429);
  const allow = windowLimit(1, 1000);
  assert.ok(allow("ip", 0) && !allow("ip", 999));
  assert.equal(allow.retryAfterMs("ip", 999), 1);
  assert.ok(allow("ip", 1000));
});
test("in-flight turns exclude overlap and deletion cancels upstream", async (t) => {
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const app = build(
    config,
    {
      ...fake,
      async answer(_, signal) {
        ready();
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("abort"))),
        );
      },
    },
    false,
  );
  t.after(() => app.close());
  const id = await start(app);
  const first = ask(app, id, "hello").then((r) => r.statusCode);
  await started;
  assert.equal((await ask(app, id, "hello")).statusCode, 429);
  await app.inject({ method: "DELETE", url: base + "/" + id, headers });
  assert.equal(await first, 502);
});
test("budget holds survive restarts and reconcile without storing messages", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "meeting-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const opts = {
    ...config,
    path: join(dir, "test.db"),
    month: 100,
    day: 120,
    session: 80,
  };
  const first = new Budget(opts);
  const session = { spent: 0 };
  const settle = first.reserve(session, 70)!;
  assert.equal(first.reserve(session, 11), undefined);
  assert.equal(first.reserve({ spent: 0 }, 31), undefined);
  settle(20);
  assert.equal(session.spent, 20);
  assert.ok(first.reserve(session, 60));
  first.db.close();
  const second = new Budget(opts);
  assert.equal(second.reserve({ spent: 0 }, 21), undefined);
  second.db.close();
});
test("failed requests keep the reservation and block further charges", async (t) => {
  let requests = 0;
  const app = build(
    {
      ...config,
      voice: false,
      day: reserveText([{ role: "user", content: "Hello" }]),
    },
    {
      ...fake,
      async answer() {
        requests++;
        throw Error();
      },
    },
    false,
  );
  t.after(() => app.close());
  const id = await start(app);
  assert.equal((await ask(app, id, "Hello")).statusCode, 502);
  assert.equal((await ask(app, id, "Hello")).statusCode, 503);
  assert.equal(requests, 1);
});
test("pronunciations match whole names regardless of case", () => {
  assert.equal(
    spokenText("Waylight’s WAYLIGHT, waylights.", { Waylight: "way light" }),
    "way light’s way light, waylights.",
  );
});

test("degree names stay with their fields across streaming chunks", () => {
  const phrases: string[] = [];
  const speech = speechFragments((text) => phrases.push(spokenText(text)));
  speech.add("Dr.-Ing. in computer science. M.");
  speech.add("Sc. in engineering. B.S. or B.Sc. in aerospace.");
  speech.finish();
  assert.deepEqual(phrases, [
    "Doctor of Engineering in computer science.",
    "Master of Science in engineering.",
    "Bachelor of Science or Bachelor of Science in aerospace.",
  ]);
});

test("voice settings default to Ash and reject unsupported names", () => {
  assert.equal(config.voiceName, "ash");
  assert.equal(settings({ VOICE_NAME: " Cedar " }).voiceName, "cedar");
  assert.throws(() => settings({ VOICE_NAME: "unknown" }), /VOICE_NAME/);
});

test("startup reuses the greeting across restarts for the same voice only", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "meeting-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "usage.sqlite");
  const calls: string[] = [];
  for (const voiceName of ["ash", "ash", "cedar"] as const) {
    const app = build(
      { ...config, path, voiceName },
      {
        ...fake,
        async speech(input, signal, voice) {
          calls.push(voice);
          return fake.speech(input, signal, voice);
        },
      },
      false,
    );
    await app.ready();
    await app.close();
  }
  assert.deepEqual(calls, ["ash", "ash", "cedar", "cedar"]);
});

test("voice only consumes generated text once", async (t) => {
  let selected;
  let calls = 0;
  const app = build(
    { ...config, voiceName: "cedar" },
    {
      ...fake,
      async speech(input, signal, voice) {
        calls++;
        selected = voice;
        return fake.speech(input, signal, voice);
      },
    },
    false,
  );
  t.after(() => app.close());
  const id = await start(app);
  const speak = (payload: string, key = id) =>
    app.inject({
      method: "POST",
      url: "/voice/speech",
      headers: {
        ...headers,
        "x-meeting-id": key,
        "content-type": "text/plain",
      },
      payload,
    });
  assert.equal((await speak("anything")).statusCode, 400);
  assert.equal((await speak(greeting, "bad")).statusCode, 404);
  const first = greeting.split(". ")[0] + ".";
  assert.equal((await speak("Hi")).statusCode, 400);
  assert.equal((await speak(first)).body, first);
  assert.equal(selected, "cedar");
  assert.equal((await speak(first, await start(app))).body, first);
  assert.equal(calls, 2);
  assert.equal((await speak(first)).statusCode, 400);
  assert.equal((await speak(greeting)).statusCode, 400);
});

test("speech reads link labels and keeps streamed domains intact", () => {
  const phrases: string[] = [];
  const fragments = speechFragments((part) => phrases.push(spokenText(part)));
  fragments.add("Read [the paper](https://example.");
  fragments.add("org/article). See https://github.");
  fragments.add("com/org/repo.");
  fragments.finish();
  assert.deepEqual(phrases, ["Read the paper.", "See github.com."]);
});

test("changed IP requires the right meeting cookie and leaving expires it", async (t) => {
  const origin = "https://meeting.example";
  const app = build({ ...config, origin }, fake, false);
  t.after(() => app.close());
  async function create() {
    const response = await app.inject({
      method: "POST",
      url: base,
      headers: { origin },
    });
    assert.equal(response.statusCode, 201);
    const cookie = String(response.headers["set-cookie"]);
    assert.match(cookie, /HttpOnly; SameSite=Strict; Secure; Max-Age=1200/);
    return { id: response.json().sessionId, cookie: cookie.split(";")[0] };
  }
  const first = await create();
  const second = await create();
  const leave = (cookie: string) =>
    app.inject({
      method: "DELETE",
      url: base + "/" + first.id,
      remoteAddress: "192.0.2.9",
      headers: { origin, cookie },
    });
  assert.equal((await leave("")).statusCode, 404);
  assert.equal((await leave(second.cookie)).statusCode, 404);
  const response = await leave(second.cookie + "; " + first.cookie);
  assert.equal(response.statusCode, 204);
  assert.match(String(response.headers["set-cookie"]), /Max-Age=0/);
  assert.equal((await leave(first.cookie)).statusCode, 404);
});

test("meeting config exposes only public fields", async (t) => {
  const app = build(config, fake, false);
  t.after(() => app.close());
  const response = await app.inject({ url: "/meeting-config.json" });
  assert.deepEqual(Object.keys(response.json()).sort(), [
    "agentBaseUrl",
    "links",
    "participantName",
    "participantRole",
    "pronunciations",
    "requestTimeoutMs",
    "speech",
    "staticPortrait",
  ]);
});
test("profile assets are confined to the profile and HTTPS links are required", (t) => {
  const root = mkdtempSync(join(tmpdir(), "profile-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "profile.yaml");
  const common = "name: Example\nrole: Tester\ngreeting: Welcome\n";
  writeFileSync(
    file,
    common + "links: [{label: Site, url: 'javascript:alert(1)'}]",
  );
  assert.throws(() => loadProfile(root), /Invalid profile link/);
  writeFileSync(file, common + "avatar: {type: portrait, portrait: photo.png}");
  symlinkSync(
    new URL("../public/hills.jpg", import.meta.url),
    join(root, "photo.png"),
  );
  assert.throws(() => loadProfile(root), /Invalid profile asset/);
  writeFileSync(join(root, "portrait.png"), "placeholder");
  mkdirSync(join(root, "avatar"));
  writeFileSync(
    join(root, "avatar/index.js"),
    "export function createAvatar(){}",
  );
  writeFileSync(
    file,
    common +
      "avatar: {type: custom, portrait: portrait.png, entry: avatar/index.js}",
  );
  const custom = loadProfile(root);
  assert.equal(custom.renderer, join(custom.root, "avatar/index.js"));
  assert.equal(custom.meeting.staticPortrait, false);
  writeFileSync(
    file,
    common + "avatar: {type: portrait, portrait: portrait.png}",
  );
  assert.equal(loadProfile(root).meeting.staticPortrait, true);
});
