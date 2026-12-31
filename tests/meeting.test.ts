import { test as base, expect, type Page } from "@playwright/test";
import { build } from "../server/app.ts";
import { settings } from "../server/limits.ts";
import { greeting, type Provider } from "../server/agent.ts";

// Each mock speech response contains 16-bit mono PCM. A single clip can
// arrive in multiple reads, each scheduled as a separate audio source.
const clipBytes = 4800;

async function controlPlayback(page: Page) {
  const state = await page.evaluateHandle(() => {
    const pending = new Set<AudioBufferSourceNode>();
    const playback = {
      samples: 0,
      stopped: false,
      finish() {
        for (const source of pending) source.dispatchEvent(new Event("ended"));
        pending.clear();
      },
    };
    AudioBufferSourceNode.prototype.start = function () {
      playback.samples += this.buffer!.length;
      pending.add(this);
    };
    AudioBufferSourceNode.prototype.stop = function () {
      if (pending.delete(this)) playback.stopped = true;
      this.dispatchEvent(new Event("ended"));
    };
    return playback;
  });
  return {
    waitForClip: (n: number) =>
      expect
        .poll(() => state.evaluate((p) => p.samples))
        .toBe((n * clipBytes) / 2),
    finishClip: () => state.evaluate((p) => p.finish()),
    stopped: () => state.evaluate((p) => p.stopped),
  };
}

type Options = {
  permission?: PermissionState;
  voice?: boolean;
  proxyHops?: number | false;
  rpm?: number;
  segmentsPerMinute?: number;
  provider?: Partial<Provider>;
};
const test = base.extend<{ open: (options?: Options) => Promise<void> }>({
  open: async ({ page }, use) => {
    let app: ReturnType<typeof build> | undefined;
    try {
      await use(
        async ({
          permission = "prompt",
          voice = false,
          proxyHops = false,
          rpm = 12,
          segmentsPerMinute,
          provider,
        } = {}) => {
          // Chromium's fake media UI otherwise pre-grants every microphone.
          await page.addInitScript((state) => {
            const query = navigator.permissions.query.bind(
              navigator.permissions,
            );
            navigator.permissions.query = async (descriptor) =>
              descriptor.name === "microphone"
                ? ({ state } as PermissionStatus)
                : query(descriptor);
          }, permission);
          const config = {
            ...settings({ USAGE_DB_PATH: ":memory:" }),
            voice,
            proxyHops,
            rpm,
          };
          if (segmentsPerMinute) config.segmentsPerMinute = segmentsPerMinute;
          app = build(config, {
            async answer(messages, _signal, delta) {
              delta("Received ");
              delta(messages.at(-1)!.content);
              return 100;
            },
            live(_signal, _preview, finish) {
              return { append() {}, commit: () => finish("") };
            },
            async speech() {
              return { audio: Buffer.alloc(clipBytes), cost: 100 };
            },
            ...provider,
          });
          config.origin = await app.listen({ host: "127.0.0.1", port: 0 });
          await page.goto(config.origin);
        },
      );
    } finally {
      // Chromium can retain HTTP sockets in the context after closing the page.
      await page.close();
      app?.server.closeAllConnections();
      await app?.close();
    }
  },
});

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const join = async (page: Page) => button(page, "Join meeting").click();
const leave = async (page: Page) => button(page, "Leave meeting").click();
async function ask(page: Page, text: string) {
  const box = page.getByRole("textbox");
  await box.fill(text);
  await box.press("Enter");
}
const say = async (page: Page, text: string) =>
  page.evaluate((t) => Reflect.get(window, "say")(t), text);
const spoken = (page: Page) =>
  page.evaluate(() => Reflect.get(window, "spoken"));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const replies: string[] = [];
    Reflect.set(window, "spoken", replies);
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak(utterance: SpeechSynthesisUtterance) {
          replies.push(utterance.text.trim());
          utterance.dispatchEvent(new Event("start"));
          if (!Reflect.get(window, "hold"))
            queueMicrotask(() => utterance.dispatchEvent(new Event("end")));
        },
        cancel() {
          Reflect.set(window, "cancelled", true);
        },
      },
    });
    Reflect.set(
      window,
      "SpeechRecognition",
      class {
        onstart!: () => void;
        onresult!: (event: object) => void;
        start(track: MediaStreamTrack) {
          Reflect.set(window, "mic", track);
          Reflect.set(window, "say", (transcript: string) =>
            this.onresult({
              resultIndex: 0,
              results: [{ 0: { transcript }, isFinal: true }],
            }),
          );
          this.onstart();
        }
        abort() {
          Reflect.set(window, "late", Reflect.get(window, "say"));
        }
      },
    );
  });
});

test("private files stay hidden and keyboard chat streams silently without devices", async ({
  page,
  open,
}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      Reflect.set(window, "requested", true);
      throw Error();
    };
  });
  await open({ rpm: 2 });
  for (const path of [
    "/examples/alex/knowledge/resume.md",
    "/.env",
    "/server/index.ts",
  ])
    expect(
      (await page.request.get(new URL(path, page.url()).href)).status(),
    ).toBe(404);
  await expect(
    page.getByRole("heading", { name: "Alex Morgan", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Talk to my AI representative by voice or text."),
  ).toBeVisible();
  await button(page, "Chat by text").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox")).toBeFocused();
  await expect(page.getByRole("log")).toContainText(greeting);
  const profile = page.getByRole("link", { name: /LinkedIn/ });
  await expect(profile).toBeInViewport();
  await expect(profile).toHaveAttribute("href", "https://example.org/linkedin");
  await expect(profile).toHaveAttribute("target", "_blank");
  const log = page.getByRole("log");
  for (const text of ["First", "Second"]) {
    await ask(page, text);
    await expect(log).toContainText("Received " + text);
  }
  await expect(log).toContainText("Received First");
  await ask(page, "Third");
  await expect(page.getByRole("alert")).toContainText("Meeting limit reached");
  expect(await spoken(page)).toEqual([]);
  expect(
    await page.evaluate(() => Reflect.get(window, "requested")),
  ).toBeFalsy();
  await leave(page);
  await expect(log).toHaveCount(0);
});

test("hosted voice speaks the reply and mutes with a warning if live transcription fails", async ({
  page,
  open,
}) => {
  const phrases: string[] = [];
  let attempts = 0;
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const sink = context.createMediaStreamDestination();
      Reflect.set(window, "tone", () => {
        const oscillator = context.createOscillator();
        oscillator.connect(sink);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.4);
      });
      return sink.stream;
    };
  });
  await open({
    voice: true,
    provider: {
      live(_signal, _preview, finish) {
        attempts++;
        return {
          append() {
            if (attempts === 2) finish();
          },
          commit: () => finish("Waylight."),
        };
      },
      async speech(input) {
        phrases.push(input);
        return { audio: Buffer.alloc(clipBytes), cost: 100 };
      },
    },
  });
  await join(page);
  const listening = () =>
    expect(page.getByRole("status")).toHaveText("Listening");
  await listening();
  const level = page.locator(".dock meter");
  await expect(level).toBeVisible();
  await page.evaluate(() => Reflect.get(window, "tone")());
  await expect
    .poll(() => level.evaluate((el: HTMLMeterElement) => el.value))
    .toBeGreaterThan(0.5);
  await expect.poll(() => phrases).toContain("Received way light.");
  await expect(
    page.getByText("Received Waylight.", { exact: true }),
  ).toBeVisible();
  await listening();
  await page.evaluate(() => Reflect.get(window, "tone")());
  await expect(page.getByRole("alert")).toContainText(
    "Live transcription stopped",
  );
  await expect(page.getByRole("status")).toHaveText("Microphone off");
  await expect(level).toHaveCount(0);
  await ask(page, "Retry.");
  await expect.poll(() => phrases).toContain("Received Retry.");
});

async function simulatedMic(page: Page) {
  // Drive the worklet port in audio time without a 20-second wall-clock wait.
  await page.addInitScript(() => {
    Reflect.set(
      window,
      "AudioWorkletNode",
      class extends GainNode {
        port = {} as MessagePort;
        constructor(context: AudioContext) {
          super(context, { gain: 0 });
          Reflect.set(window, "blocks", (count: number, level: number) => {
            const data = new Int16Array(768).fill(level);
            for (let i = 0; i < count; i++)
              this.port.onmessage!(new MessageEvent("message", { data }));
          });
        }
      },
    );
  });
  return (seconds: number, level: number) =>
    page.evaluate(
      ([n, x]) => Reflect.get(window, "blocks")(n, x),
      [Math.ceil(seconds / 0.032), level],
    );
}

test("voice can use a different network address only with the meeting cookie", async ({
  page,
  open,
}) => {
  const audio = await simulatedMic(page);
  // The phone changes address after joining, before the first greeting request.
  await page.route("**/agent/v1/sessions", (route) =>
    route.continue({
      headers: { ...route.request().headers(), "x-forwarded-for": "192.0.2.7" },
    }),
  );
  const speech: number[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/voice/speech"))
      speech.push(response.status());
  });
  let streams = 0;
  await open({
    voice: true,
    proxyHops: 1,
    provider: {
      live(_signal, _preview, finish) {
        streams++;
        return { append() {}, commit: () => finish("Can you hear me?") };
      },
    },
  });
  await join(page);
  await expect.poll(() => speech).toEqual([200, 200]);
  await expect(page.getByRole("status")).toHaveText("Listening");
  await audio(0.32, 1000);
  await audio(1.6, 0);
  await expect(page.getByRole("log")).toContainText(
    "Received Can you hear me?",
  );
  await expect(page.getByRole("status")).toHaveText("Listening");
  await expect.poll(() => speech).toEqual([200, 200, 200]);
  await page.context().clearCookies();
  await audio(0.32, 1000);
  await expect(page.getByRole("alert")).toContainText(
    "Live transcription stopped",
  );
  expect(streams).toBe(1);
});

test.describe("phone speaker", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("phone waits for both greeting clips then allows hands-free interruptions", async ({
    page,
    open,
  }) => {
    const audio = await simulatedMic(page);
    await page.addInitScript(() => {
      MediaDevices.prototype.getUserMedia = async () =>
        new AudioContext().createMediaStreamDestination().stream;
    });
    let streams = 0;
    await open({
      voice: true,
      provider: {
        live(_signal, preview, finish) {
          const index = ++streams;
          const text = [
            "Tell me about design.",
            "Received tell me about designs.",
            "Explain the tradeoffs.",
          ][index - 1];
          let first = true;
          return {
            append() {
              if (first) preview(text);
              first = false;
            },
            commit: () => finish(text),
          };
        },
      },
    });
    const playback = await controlPlayback(page);
    const speech = "**/voice/speech";
    const release = await holdRequest(page, speech);
    const requested = page.waitForRequest(speech);
    try {
      await join(page);
      await requested;
      await expect(page.getByRole("log")).toBeEmpty();
    } finally {
      release();
    }
    const status = page.getByRole("status");
    for (const n of [1, 2]) {
      await playback.waitForClip(n);
      await expect(status).toHaveText("Speaking");
      await expect(
        page.getByRole("log").getByText(greeting, { exact: true }),
      ).toHaveCount(1);
      expect(await page.evaluate(() => Reflect.has(window, "blocks"))).toBe(
        false,
      );
      await playback.finishClip();
    }
    await expect(status).toHaveText("Listening");
    expect(streams).toBe(0);
    await audio(0.4, 800);
    await audio(1.6, 0);
    await playback.waitForClip(3);
    await audio(0.5, 1200);
    await audio(1.6, 0);
    await expect.poll(() => streams).toBe(2);
    await expect(status).toHaveText("Speaking");
    await audio(0.4, 800);
    await expect(status).toHaveText("Listening…");
    await audio(1.6, 0);
    await expect(page.getByRole("log")).toContainText(
      "Received Explain the tradeoffs.",
    );
    expect(streams).toBe(3);
  });
});

test("transcription segments have their own limit and resume without unmuting", async ({
  page,
  open,
}) => {
  const audio = await simulatedMic(page);
  await page.addInitScript(() => {
    MediaDevices.prototype.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  let streams = 0;
  await open({
    voice: true,
    rpm: 1,
    segmentsPerMinute: 2,
    provider: {
      live(_signal, _preview, finish) {
        streams++;
        return { append() {}, commit: () => finish("") };
      },
    },
  });
  await join(page);
  const status = page.getByRole("status");
  await expect(status).toHaveText("Listening");
  const segment = async () => {
    await audio(0.32, 800);
    await audio(1.6, 0);
  };
  for (let i = 1; i <= 2; i++) {
    await segment();
    await expect.poll(() => streams).toBe(i);
    await expect(status).toHaveText("Listening");
  }
  await page.clock.install();
  await segment();
  await expect(status).toHaveText("Voice paused");
  await expect(page.getByRole("alert")).toContainText("resumes automatically");
  await expect(button(page, "Mute microphone")).toBeVisible();
  await segment();
  expect(streams).toBe(2);
  await page.clock.fastForward(61000);
  await expect(status).toHaveText("Listening");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await segment();
  await expect(status).toHaveText("Voice paused");
  await button(page, "Mute microphone").click();
  await page.clock.fastForward(61000);
  await expect(status).toHaveText("Microphone off");
});

test("muting releases capture without changing call audio mode or stopping playback", async ({
  page,
  open,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "audioSession", {
      value: { type: "auto" },
    });
    MediaDevices.prototype.getUserMedia = async () => {
      const stream = new AudioContext().createMediaStreamDestination().stream;
      Reflect.set(window, "mic", stream.getAudioTracks()[0]);
      return stream;
    };
  });
  const mode = () =>
    page.evaluate(() => Reflect.get(navigator, "audioSession").type);
  await open({
    voice: true,
    provider: {
      async speech() {
        return { audio: Buffer.alloc(96000), cost: 100 };
      },
    },
  });
  await join(page);
  const status = page.getByRole("status");
  await expect(status).toHaveText("Speaking");
  expect(await mode()).toBe("play-and-record");
  await button(page, "Mute microphone").click();
  await expect(button(page, "Unmute microphone")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "mic").readyState)).toBe(
    "ended",
  );
  expect(await mode()).toBe("play-and-record");
  await expect(status).toHaveText("Speaking");
  await leave(page);
  await expect.poll(mode).toBe("auto");
});

test("a soft follow-up after the greeting survives a pending echo", async ({
  page,
  open,
}) => {
  const audio = await simulatedMic(page);
  let release!: () => void;
  let echo = true;
  await open({
    voice: true,
    provider: {
      async speech(input) {
        const chunk = Buffer.alloc(4800);
        if (input.startsWith("What would"))
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return { audio: chunk, cost: 100 };
      },
      live(_signal, _preview, finish) {
        return {
          append() {},
          commit() {
            finish(echo ? "Hi" : "Projects?");
            echo = false;
          },
        };
      },
    },
  });
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Speaking");
  await page.waitForFunction(() => Reflect.has(window, "blocks"));
  await audio(0.3, 1000);
  await audio(1, 0);
  await expect.poll(() => echo).toBe(false);
  release();
  await expect(page.getByRole("status")).toHaveText("Listening");
  await audio(0.4, 280);
  await audio(1.6, 0);
  await expect(page.getByRole("log")).toContainText("Received Projects?");
});

test("live words appear before a pause and only the corrected transcript is sent", async ({
  page,
  open,
}) => {
  const audio = await simulatedMic(page);
  await open({
    voice: true,
    provider: {
      live(_signal, preview, finish) {
        let continued = false;
        return {
          append(pcm) {
            if (pcm.includes(0x11)) preview("Tell");
            if (pcm.includes(0x22)) {
              continued = true;
              preview("me");
            }
          },
          commit() {
            finish(continued ? "me more." : "Tell");
          },
        };
      },
    },
  });
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Listening");
  const log = page.getByRole("log");
  await audio(0.4, 0x1111);
  await expect(log.getByText("Tell", { exact: true })).toBeVisible();
  await audio(1.5, 0);
  await audio(0.4, 0x2222);
  await expect(log.getByText("Tell me", { exact: true })).toBeVisible();
  await expect(log).not.toContainText("Received");
  await audio(1.2, 0);
  await expect(log.getByText("Tell me more.", { exact: true })).toBeVisible();
  await expect(log).not.toContainText("Received");
  await audio(0.4, 0);
  await expect(log).toContainText("Received Tell me more.");
  await expect(log.locator(".outgoing")).toHaveCount(1);
});

test("speech during a live segment handoff stays in the same question", async ({
  page,
  open,
}) => {
  const audio = await simulatedMic(page);
  let release: (() => void) | undefined;
  await open({
    voice: true,
    provider: {
      live(_signal, preview, finish) {
        let continued = false;
        return {
          append(pcm) {
            if (!continued && pcm.includes(0x22)) {
              continued = true;
              preview("second part");
            }
          },
          commit() {
            if (continued) finish("second part.");
            else release = () => finish("First part");
          },
        };
      },
    },
  });
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Listening");
  await audio(20, 0x1111);
  await expect.poll(() => !!release).toBe(true);
  await audio(1, 0x2222);
  release!();
  const log = page.getByRole("log");
  await expect(log).toContainText("First part second part");
  await expect(log).not.toContainText("Received");
  await audio(1.6, 0);
  await expect(log).toContainText("Received First part second part.");
});

test("browser speech keeps both sides of a thinking pause", async ({
  page,
  open,
}) => {
  await open();
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Listening");
  await page.clock.install();
  await say(page, "Tell me");
  await page.clock.fastForward(1000);
  await expect(page.getByRole("log")).toContainText("Tell me");
  await say(page, "more.");
  await page.clock.fastForward(1600);
  await expect(page.getByRole("log")).toContainText("Received Tell me more.");
});

test("landing page shows live input on request until muted", async ({
  page,
  open,
}) => {
  await open();
  const meter = page.getByRole("meter", { name: "Microphone level" });
  await expect(meter).toHaveCount(0);
  await button(page, "Enable mic").click();
  await expect(meter).toBeVisible();
  await expect
    .poll(() => meter.evaluate((el: HTMLMeterElement) => el.value))
    .toBeGreaterThan(0);
  await button(page, "Mute microphone").click();
  await expect(meter).toHaveCount(0);
});

test("previous permission starts a live preview and text chat releases it", async ({
  page,
  open,
}) => {
  await page.addInitScript(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await capture(options);
      Reflect.set(window, "previewTrack", stream.getAudioTracks()[0]);
      return stream;
    };
  });
  await open({ permission: "granted" });
  const meter = button(page, "Mute microphone").locator("meter");
  await expect(meter).toBeVisible();
  await expect
    .poll(() => meter.evaluate((el: HTMLMeterElement) => el.value))
    .toBeGreaterThan(0);
  await button(page, "Chat by text").click();
  await expect(page.getByRole("textbox")).toBeVisible();
  expect(
    await page.evaluate(() => Reflect.get(window, "previewTrack").readyState),
  ).toBe("ended");
});

test("blocked microphone warns before joining without asking again", async ({
  page,
  open,
}) => {
  await open({ permission: "denied" });
  await expect(page.getByRole("alert")).toContainText("denied");
  await expect(button(page, "Unmute microphone")).toBeVisible();
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Microphone off");
  await expect(page.getByRole("alert")).toContainText("denied");
});

test("pending microphone request can be cancelled before joining", async ({
  page,
  open,
}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
  });
  await open();
  await button(page, "Enable mic").click();
  await button(page, "Cancel microphone request").click();
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Microphone off");
});

test("mic stays muted on join and reply audio can resume after a silent welcome", async ({
  page,
  open,
}) => {
  const release = await holdRequest(page, avatarWorker);
  await open();
  await button(page, "Device settings").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Test microphone" }).click();
  await expect(dialog.getByRole("meter")).toBeVisible();
  await dialog
    .getByRole("button", { name: "Mute microphone", exact: true })
    .click();
  await page.keyboard.press("Escape");
  try {
    await join(page);
    await button(page, "Reply audio").click();
    await expect(page.getByRole("log")).toBeEmpty();
  } finally {
    release();
  }
  await expect(page.getByRole("log")).toContainText(greeting);
  expect(await spoken(page)).toEqual([]);
  await button(page, "Reply audio").click();
  await expect(page.getByRole("status")).toHaveText("Microphone off");
  await button(page, "Unmute microphone").click();
  for (const q of ["Waylight.", "Two."]) {
    await expect(page.getByRole("status")).toHaveText("Listening");
    await say(page, q);
    await expect(
      page.getByText("Received " + q, { exact: true }),
    ).toBeVisible();
  }
  await expect
    .poll(async () => (await spoken(page)).slice(-2))
    .toEqual(["Received way light.", "Received Two."]);
});

test("denied microphone permits typing with spoken replies", async ({
  page,
  open,
}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await open();
  await join(page);
  await expect(page.getByRole("alert")).toContainText("denied");
  await ask(page, "Hello.");
  await expect.poll(() => spoken(page)).toContain("Received Hello.");
});

test("noise and echo are ignored, speech interrupts playback and mute stops capture", async ({
  page,
  open,
}) => {
  await open();
  await join(page);
  const status = page.getByRole("status");
  await expect(status).toHaveText("Listening");
  await page.evaluate(() => Reflect.set(window, "hold", true));
  await say(page, "Tell me more.");
  await expect(status).toHaveText("Speaking");
  await page.clock.install();
  for (const fragment of ["...", "um", "tell me more"]) {
    await say(page, fragment);
    await page.clock.fastForward(1600);
    await expect(status).toHaveText("Speaking");
    expect(
      await page.evaluate(() => Reflect.get(window, "cancelled")),
    ).toBeFalsy();
  }
  await say(page, "Why?");
  await page.clock.fastForward(600);
  await expect(page.getByText("Received Why?", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "cancelled"))).toBe(
    true,
  );
  await button(page, "Mute microphone").click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "mic").readyState))
    .toBe("ended");
});

test("leaving aborts pending work, stops camera and mic and ignores late speech", async ({
  page,
  open,
}) => {
  let pending: AbortSignal | undefined;
  await open({
    provider: {
      async answer(_, signal) {
        pending = signal;
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve()),
        );
        throw Error("cancelled");
      },
    },
  });
  await button(page, "Turn on camera").click();
  await expect(page.locator("video")).toBeVisible();
  await page
    .locator("video")
    .evaluate((el) =>
      Reflect.set(
        window,
        "camera",
        ((el as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0],
      ),
    );
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Listening");
  await say(page, "Hello.");
  await expect.poll(() => pending).toBeDefined();
  const ended = page.waitForResponse((r) => r.request().method() === "DELETE");
  await leave(page);
  expect((await ended).status()).toBe(204);
  await expect.poll(() => pending?.aborted).toBe(true);
  expect(
    await page.evaluate(() =>
      ["mic", "camera"].map((k) => Reflect.get(window, k).readyState),
    ),
  ).toEqual(["ended", "ended"]);
  await join(page);
  await expect(page.getByRole("status")).toHaveText("Listening");
  await page.evaluate(() => Reflect.get(window, "late")("Obsolete"));
  await expect(page.getByText("Obsolete")).toHaveCount(0);
});

test("a stalled reply times out and the visitor can retry", async ({
  page,
  open,
}) => {
  await page.route("**/meeting-config.json", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: { ...(await response.json()), requestTimeoutMs: 750 },
    });
  });
  let stalled: AbortSignal | undefined;
  await open({
    provider: {
      async answer(_, signal, delta) {
        if (!stalled) {
          stalled = signal;
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve()),
          );
          throw Error("cancelled");
        }
        delta("Received Retry");
        return 100;
      },
    },
  });
  await button(page, "Chat by text").click();
  await ask(page, "Hello");
  await expect(page.getByRole("alert")).toContainText("took too long");
  await expect.poll(() => stalled?.aborted).toBe(true);
  await ask(page, "Retry");
  await expect(page.getByRole("log")).toContainText("Received Retry");
});

test("desktop and mobile lobby and meeting controls fit", async ({
  page,
  open,
}) => {
  await open();
  await expect(button(page, "Join meeting")).toHaveAccessibleDescription(
    /audio|mic/i,
  );
  await expect(button(page, "Chat by text")).toHaveAccessibleDescription(
    /text/i,
  );
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(button(page, "Join meeting")).toBeInViewport();
    await expect(button(page, "Chat by text")).toBeInViewport();
    const profile = page.getByRole("link", { name: /LinkedIn/ });
    const github = page.getByRole("link", { name: /GitHub/ });
    await expect(github).toHaveAttribute(
      "href",
      "https://github.com/danjia21/me-as-a-service",
    );
    await expect(github).toHaveAttribute("target", "_blank");
    await expect(github).toBeInViewport({ ratio: 1 });
    await expect(profile).toBeInViewport();
    await join(page);
    await expect(github).toBeInViewport({ ratio: 1 });
    await expect(profile).toBeInViewport();
    await expect(button(page, "Leave meeting")).toBeInViewport();
    await expect(button(page, "Mute microphone")).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await leave(page);
  }
});

test("meeting chat keeps mixed turns, respects reading position and stacks on mobile", async ({
  page,
  open,
}) => {
  await open();
  await join(page);
  const log = page.getByRole("log");
  const stage = page.getByRole("region", { name: "Meeting participants" });
  await expect(page.getByRole("status")).toHaveText("Listening");
  await ask(page, "A longer example. ".repeat(45));
  await expect(log).toContainText("Received A longer");
  await expect(page.getByRole("status")).toHaveText("Listening");
  await log.evaluate((el) => (el.scrollTop = 0));
  await expect(button(page, "Latest")).toBeVisible();
  await say(page, "Next question.");
  await expect(log).toContainText("Received Next question.");
  expect(await log.evaluate((el) => el.scrollTop)).toBe(0);
  await button(page, "Latest").click();
  await expect(
    page.getByText("Received Next question.", { exact: true }),
  ).toBeInViewport();
  const width = (await log.boundingBox())!.width;
  await button(page, "Expand chat").click();
  expect((await log.boundingBox())!.width).toBeGreaterThan(width);
  await button(page, "Restore chat").click();
  await expect(
    page.getByText("Received Next question.", { exact: true }),
  ).toBeInViewport();
  await log.evaluate((el) => (el.scrollTop = 0));
  await expect(button(page, "Latest")).toBeVisible();
  await button(page, "Close chat").click();
  await expect(log).toBeHidden();
  await expect(stage).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Meeting chat").click();
  await expect(log).toContainText("Received A longer");
  await expect(
    page.getByText("Received Next question.", { exact: true }),
  ).toBeInViewport();
  const rect = (await stage.boundingBox())!;
  expect((await log.boundingBox())!.y).toBeGreaterThan(rect.y + rect.height);
  await expect(page.getByRole("textbox")).toBeInViewport();
  await expect(button(page, "Leave meeting")).toBeInViewport();
});

test("mobile chat renders compact web links and rejects unsafe URLs", async ({
  page,
  open,
}) => {
  const paper = "https://example.org/research/guide/";
  const code = "https://github.com/example/accessible-transit-guide";
  await page.setViewportSize({ width: 390, height: 844 });
  await open({
    voice: true,
    provider: {
      async answer(_messages, _signal, delta) {
        delta("See [the paper](" + paper + ") and https://github.");
        delta(
          "com/example/accessible-transit-guide. [Unsafe](javascript:alert(1))",
        );
        return 100;
      },
    },
  });
  await button(page, "Chat by text").click();
  await ask(page, "What about (" + paper + ")?");
  const log = page.getByRole("log");
  await expect(log.getByRole("link", { name: "example.org" })).toHaveAttribute(
    "href",
    paper,
  );
  await expect(log.getByRole("link", { name: "the paper" })).toHaveAttribute(
    "href",
    paper,
  );
  const github = log.getByRole("link", { name: "github.com" });
  await expect(github).toHaveAttribute("href", code);
  await expect(log.getByRole("link", { name: "Unsafe" })).toHaveCount(0);
  await expect(github).toHaveAttribute("target", "_blank");
  await expect(github).toHaveAttribute("rel", "noopener noreferrer");
  await expect(log).toContainText("See the paper and github.com.");
  expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});

test("hosted voice prepares one sentence ahead without overlapping playback", async ({
  page,
  open,
}) => {
  const phrases: string[] = [];
  await open({
    voice: true,
    permission: "granted",
    provider: {
      async speech(input) {
        phrases.push(input);
        return { audio: Buffer.alloc(clipBytes), cost: 100 };
      },
    },
  });
  phrases.length = 0; // Exclude the greeting synthesized at startup.
  await page.route("**/agent/v1/sessions", async (route) => {
    const response = await route.fetch();
    const { sessionId } = await response.json();
    await route.fulfill({ response, json: { sessionId } });
  });
  await button(page, "Mute microphone").click();
  await join(page);
  const playback = await controlPlayback(page);
  await ask(page, "First. Second. Third.");
  await expect.poll(() => phrases.length).toBe(2);
  await playback.waitForClip(1);
  await playback.finishClip();
  await playback.waitForClip(2);
  await expect.poll(() => phrases.length).toBe(3);
  await leave(page);
  expect(await playback.stopped()).toBe(true);
});

const avatarWorker = "**/avatar.worker*.js";

test("the avatar animates unless the visitor prefers reduced motion", async ({
  page,
  open,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open();
  await page.evaluate(() => Reflect.set(window, "hold", true));
  await join(page);
  const avatar = page.locator("canvas.meeting-avatar");
  await expect(avatar).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Speaking");

  // Compare frames within this visit, independent of the artwork and theme.
  const frame = () =>
    avatar.evaluate((element) => {
      const sample = document.createElement("canvas");
      sample.width = sample.height = 64;
      sample
        .getContext("2d")!
        .drawImage(element as HTMLCanvasElement, 0, 0, 64, 64);
      return sample.toDataURL();
    });
  const still = await frame();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(async () => (await frame()) !== still).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(async () => (await frame()) === still).toBe(true);
  await button(page, "Reply audio").click();
  await expect(page.getByRole("status")).not.toHaveText("Speaking");
  expect(await frame()).toBe(still);
});

test("the lobby preloads the avatar and rejoining skips connection", async ({
  page,
  open,
}) => {
  let downloads = 0;
  await page.context().route(avatarWorker, async (route) => {
    downloads++;
    await route.continue();
  });
  await open();
  await expect.poll(() => downloads).toBe(1);
  await expect(page.locator(".portrait img")).toBeVisible();
  expect(await spoken(page)).toEqual([]);
  await join(page);
  const avatar = page.locator("canvas.meeting-avatar");
  await expect(avatar).toBeVisible();
  await expect(page.getByRole("log")).toContainText(greeting);
  await leave(page);
  await expect(avatar).toHaveCount(0);
  await join(page);
  await expect(button(page, "Leave meeting")).toBeVisible();
  expect(await avatar.isVisible()).toBe(true);
  expect(downloads).toBe(1);
});

async function holdRequest(page: Page, pattern: string) {
  let resume!: () => void;
  const waiting = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.context().route(pattern, async (route) => {
    await waiting;
    await route.continue();
  });
  return resume;
}

test("the lobby portrait gives way to connecting until the avatar is painted", async ({
  page,
  open,
}) => {
  const resume = await holdRequest(page, avatarWorker);
  await open();
  await join(page);
  try {
    await expect(page.getByRole("status")).toHaveText("Connecting…");
    await expect(page.getByText("DJ", { exact: true })).toHaveCount(0);
    await expect(page.locator(".meeting-avatar")).toBeHidden();
    // Hold the worker past the normal greeting delay.
    await page.waitForTimeout(650);
    expect(await spoken(page)).toEqual([]);
    await expect(page.getByRole("log")).toBeEmpty();
  } finally {
    resume();
  }
  await expect(page.locator(".meeting-avatar")).toBeVisible();
  await expect(page.getByText("Connecting…", { exact: true })).toHaveCount(0);
  await expect.poll(() => spoken(page)).not.toEqual([]);
  await expect(page.getByRole("log")).toContainText(greeting);
});

test("a failed avatar worker falls back to the lobby portrait and still greets", async ({
  page,
  open,
}) => {
  await page.context().route(avatarWorker, (route) => route.abort());
  await open();
  const profile = await page.locator(".portrait img").getAttribute("src");
  await join(page);
  await expect(page.locator(".agent-video img")).toHaveAttribute(
    "src",
    profile!,
  );
  await expect(page.locator(".meeting-avatar")).toBeHidden();
  await expect.poll(() => spoken(page)).not.toEqual([]);
});

test("a question during connection replaces the pending welcome", async ({
  page,
  open,
}) => {
  const resume = await holdRequest(page, avatarWorker);
  await open();
  await join(page);
  const log = page.getByRole("log");
  try {
    await ask(page, "Projects?");
    await expect(log).toContainText("Received Projects?");
  } finally {
    resume();
  }
  await expect(page.locator(".meeting-avatar")).toBeVisible();
  await page.waitForTimeout(650);
  await expect(log).not.toContainText(greeting);
  expect(await spoken(page)).toEqual(["Received Projects?"]);
});
