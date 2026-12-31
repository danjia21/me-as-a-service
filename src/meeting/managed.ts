import { liveRecording } from "./live";
import worklet from "./pcm-worklet.ts?worker&url";
import type { Listener } from "./speech";

export function listenManaged(
  track: MediaStreamTrack,
  listener: Listener,
  id: string,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let context: AudioContext | undefined;
  let cooldown: number | undefined;
  function close() {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(cooldown);
    void context?.close();
  }
  function fail() {
    if (signal.aborted) return;
    close();
    listener.fail(
      "Live transcription stopped. Unmute to retry or type your question.",
    );
  }

  // Capture 32 ms frames continuously, even while the preceding segment
  // is being finalized. Only silence ends a question.
  const silenceFrames = 50;
  // Give the provider 640 ms to finalize before the 1.6 s submit point.
  const finalizeFrames = 30;
  let speaking = false;
  let quiet = 0;
  let committed = "";
  let stream: ReturnType<typeof liveRecording> | undefined;
  let frames = 0;
  let finalizing = false;
  const buffered: Int16Array[] = [];
  let bufferedSpeech = false;
  let noise = 80;
  let softFrames = 0;

  function pause(ms: number) {
    // Drop the incomplete question. Never replay speech from a paused mic.
    stream = undefined;
    finalizing = speaking = bufferedSpeech = false;
    buffered.length = quiet = softFrames = 0;
    committed = "";
    listener.paused(ms);
    cooldown = window.setTimeout(() => {
      cooldown = undefined;
      listener.ready();
    }, ms);
  }

  function update() {
    if (finalizing || signal.aborted || !speaking) return;
    if (!stream && bufferedSpeech) {
      if (listener.discardEcho?.(committed)) {
        committed = "";
        listener.started();
      }
      try {
        stream = liveRecording(
          id,
          signal,
          (text) => listener.preview((committed + " " + text).trim()),
          fail,
          pause,
        );
      } catch {
        fail();
        return;
      }
      frames = buffered.length;
      for (const data of buffered) stream.append(data);
      buffered.length = 0;
      bufferedSpeech = false;
    }
    if (stream) {
      // Prefer a gap between words as we approach the 20-second limit.
      if (
        quiet >= finalizeFrames ||
        frames >= 625 ||
        (frames >= 438 && quiet >= 7)
      ) {
        finalizing = true;
        void stream.finish().then((text) => {
          if (signal.aborted || cooldown !== undefined || text === undefined)
            return;
          committed = (committed + " " + text).trim();
          listener.preview(committed);
          finalizing = false;
          update();
        });
        stream = undefined;
      }
    } else if (quiet >= silenceFrames) {
      speaking = false;
      listener.submit(committed);
      committed = "";
    }
  }

  function receive({ data }: MessageEvent<Int16Array>) {
    if (signal.aborted || cooldown !== undefined) return;
    // A soft onset can be attenuated by device echo cancellation. Require
    // three consecutive frames above the background before accepting it.
    const rms = Math.sqrt(
      data.reduce((sum, x) => sum + x * x, 0) / data.length,
    );
    const soft = rms > Math.min(450, Math.max(160, noise * 3));
    softFrames = soft ? softFrames + 1 : 0;
    // A single startup click must not cancel the greeting or spend a slot.
    const loud = softFrames >= 3 || (speaking && rms > 450);
    if (!loud && !soft) noise += (rms - noise) * 0.05;
    if (loud && !speaking) {
      speaking = true;
      listener.started();
    }
    quiet = loud ? 0 : quiet + 1;
    if (stream) {
      stream.append(data);
      frames++;
    } else {
      buffered.push(data);
      if (loud) bufferedSpeech = true;
      if (!bufferedSpeech && buffered.length > 12) buffered.shift();
    }
    update();
  }
  async function start() {
    context = new AudioContext({ sampleRate: 24000 });
    await context.resume();
    await context.audioWorklet.addModule(worklet);
    if (signal.aborted) return;
    const node = new AudioWorkletNode(context, "capture");
    node.port.onmessage = receive;
    node.onprocessorerror = fail;
    context.createMediaStreamSource(new MediaStream([track])).connect(node);
    node.connect(context.destination);
    listener.ready();
  }
  void start().catch(fail);
  return close;
}
