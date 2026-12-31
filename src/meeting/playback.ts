import {
  speechFragments,
  speechSpeed,
  spokenText,
} from "../../contracts/speech.ts";
function speakLocally(text: string, signal: AbortSignal, started: () => void) {
  return new Promise<void>((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = speechSpeed;
    utterance.lang = "en-US";
    const cancel = () => {
      window.speechSynthesis.cancel();
      resolve();
    };
    signal.addEventListener("abort", cancel, { once: true });
    utterance.onstart = () => {
      if (!signal.aborted) started();
    };
    utterance.onend = () => {
      signal.removeEventListener("abort", cancel);
      resolve();
    };
    utterance.onerror = () => {
      signal.removeEventListener("abort", cancel);
      reject(new Error("Speech unavailable"));
    };
    window.speechSynthesis.speak(utterance);
  });
}

// Keep the call's output mode stable when muting releases the microphone.
export function setCallAudioMode() {
  const session = (navigator as Navigator & { audioSession?: { type: string } })
    .audioSession;
  if (!session) return;
  const previous = session.type;
  try {
    session.type = "play-and-record";
  } catch {
    return;
  }
  return () => {
    if (session.type === "play-and-record") session.type = previous;
  };
}

type RoutableContext = AudioContext & { setSinkId?(id: string): Promise<void> };
export const canSelectOutput =
  typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype;

export async function routeAudio(context: RoutableContext, speaker: string) {
  if (context.setSinkId) await context.setSinkId(speaker);
  else if (speaker) throw new Error("Speaker selection unavailable");
  await context.resume();
}

const meters = new WeakMap<AudioContext, AnalyserNode>();
function output(context: AudioContext) {
  let meter = meters.get(context);
  if (!meter) {
    meter = context.createAnalyser();
    meter.fftSize = 1024;
    meter.smoothingTimeConstant = 0;
    meter.connect(context.destination);
    meters.set(context, meter);
  }
  return meter;
}

// Follow the upcoming syllable without delaying playback. Read across chunk
// boundaries, using only samples already scheduled on the audio clock.
const scheduled = new WeakMap<
  AudioContext,
  Map<AudioBufferSourceNode, number>
>();
function upcomingJaw(context: AudioContext) {
  const sources = scheduled.get(context);
  if (!sources) return;
  // Center a short sample around the next frame to preserve brief closures.
  const now = context.currentTime + 0.018;
  const until = now + 0.036;
  let power = 0,
    count = 0,
    filtered = 0;
  for (const [source, start] of sources) {
    if (start >= until) break;
    const buffer = source.buffer!;
    const rate = buffer.sampleRate;
    const first = Math.max(0, Math.round((now - start) * rate));
    const end = Math.min(buffer.length, Math.round((until - start) * rate));
    if (end <= first) continue;
    const samples = buffer.getChannelData(0);
    for (let i = first; i < end; i++) {
      // Favor vowels over short bursts of high-frequency consonant noise.
      filtered += 0.32 * (samples[i] - filtered);
      power += filtered * filtered;
    }
    count += end - first;
  }
  if (!count) return;
  const rms = Math.sqrt(power / count);
  return Math.min(1, Math.max(0, (rms - 0.006) * 4.5) ** 0.65);
}

// The lips still follow the finer spectral changes in the current sound.
export function speechMeter(context: AudioContext) {
  const meter = output(context);
  const bins = new Float32Array(meter.frequencyBinCount);
  const hz = context.sampleRate / meter.fftSize;
  return () => {
    if (unavailable.has(context)) return;
    meter.getFloatFrequencyData(bins);
    let low = 0,
      mid = 0,
      high = 0,
      hiss = 0;
    for (let i = 1; i < bins.length && i * hz < 9000; i++) {
      const power = 10 ** (bins[i] / 10);
      if (i * hz < 350) low += power;
      else if (i * hz < 1200) mid += power;
      else if (i * hz < 3200) high += power;
      else hiss += power;
    }
    // Approximate vowel shape from spectral balance. Strong upper harmonics
    // spread the lips, while bass-heavy vowels round them. Keep S sounds narrow.
    const voiced = low + mid + high;
    const level = Math.sqrt(voiced + hiss);
    const energy = Math.min(1, Math.max(0, (level - 0.0015) * 12) ** 0.65);
    const current =
      energy * (0.18 + (0.82 * voiced) / (voiced + 3 * hiss + 1e-8));
    const spread = Math.max(
      -1,
      Math.min(1, Math.log10((high + 1e-8) / (mid + 0.15 * low + 1e-8)) + 0.85),
    );
    const ahead = upcomingJaw(context) ?? current;
    return { jaw: 0.65 * ahead + 0.35 * current, spread: spread * energy };
  };
}

const unavailable = new WeakSet<AudioContext>();

function requestSpeech(text: string, signal: AbortSignal, sessionId: string) {
  return fetch("/voice/speech", {
    method: "POST",
    body: text,
    headers: { "X-Meeting-Id": sessionId },
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
}

async function playAudio(
  response: Response,
  context: AudioContext,
  signal: AbortSignal,
  started: () => void,
  received: () => void,
) {
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get("content-type")?.startsWith("audio/pcm")
  )
    throw new Error("Speech unavailable");
  const reader = response.body.getReader();
  const sources = new Map<AudioBufferSourceNode, number>();
  scheduled.set(context, sources);
  function stop() {
    for (const source of sources.keys()) source.stop();
    if (scheduled.get(context) === sources) scheduled.delete(context);
  }
  signal.addEventListener("abort", stop, { once: true });
  let previous: number | undefined;
  let nextTime = 0;
  let last: Promise<void> | undefined;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      const bytes =
        previous === undefined ? value : new Uint8Array([previous, ...value]);
      previous = bytes.length % 2 ? bytes[bytes.length - 1] : undefined;
      const samples = Math.floor(bytes.length / 2);
      if (!samples) continue;
      const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      );
      const buffer = context.createBuffer(1, samples, 24000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < samples; i++)
        channel[i] = view.getInt16(i * 2, true) / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output(context));
      last = new Promise<void>((resolve) => {
        source.onended = () => {
          sources.delete(source);
          resolve();
        };
      });
      const first = nextTime === 0;
      nextTime = Math.max(nextTime, context.currentTime + 0.02);
      source.start(nextTime);
      sources.set(source, nextTime);
      if (first) started();
      nextTime += buffer.duration;
    }
    if (!last || previous !== undefined) throw new Error("Incomplete speech");
    received();
    await last;
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
  }
}

export function voiceQueue(
  context: AudioContext | undefined,
  playing: (text: string) => void,
  failed: () => void,
  onFallback: () => void,
  sessionId: string,
  pronunciations: Record<string, string>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let tail = Promise.resolve();
  let playback = Promise.resolve();

  function fail() {
    if (signal.aborted) return;
    controller.abort();
    failed();
  }

  function enqueue(text: string) {
    if (!text.trim()) return;
    // Fetch one sentence ahead. The server accepts one request at a time,
    // so wait for the last bytes while scheduled audio keeps playing.
    tail = tail
      .then(async () => {
        if (signal.aborted) return;
        const response =
          context && !unavailable.has(context)
            ? await requestSpeech(text, signal, sessionId)
            : undefined;
        await playback;
        if (signal.aborted) return;
        const started = () => playing(text);
        if (context && response) {
          if (response.ok || !("speechSynthesis" in window)) {
            await new Promise<void>((received) => {
              playback = playAudio(response, context, signal, started, received)
                .catch(fail)
                .finally(received);
            });
            return;
          }
          unavailable.add(context);
          onFallback();
        }
        playback = speakLocally(
          spokenText(text, pronunciations),
          signal,
          started,
        ).catch(fail);
      })
      .catch(fail);
  }
  const fragments = speechFragments(enqueue);
  return {
    add: fragments.add,
    finish() {
      fragments.finish();
      return tail.then(() => playback);
    },
    stop() {
      controller.abort();
    },
  };
}
