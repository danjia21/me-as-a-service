import type { Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

// Playwright's built-in video omits audio. Record viewport frames and Web Audio
// on one browser clock, without granting desktop or microphone permissions.
export async function record(page: Page, path: string, denyMic: boolean) {
  await page.evaluate(async (denied) => {
    const canvas = document.createElement("canvas");
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    const paint = canvas.getContext("2d")!;
    const mixer = new AudioContext();
    await mixer.resume();
    const output = mixer.createMediaStreamDestination();
    const microphone = mixer.createMediaStreamDestination();
    let requests = 0;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      requests++;
      if (denied || !constraints?.audio || constraints.video)
        throw new DOMException(
          "Test microphone unavailable",
          "NotAllowedError",
        );
      return microphone.stream;
    };
    // Tap the same scheduled buffer sources as the meeting's speaker. Keep
    // the visitor track separate so the agent doesn't hear its own replies.
    const original = AudioContext.prototype.createBufferSource;
    const taps = new WeakMap<AudioContext, MediaStreamAudioDestinationNode>();
    AudioContext.prototype.createBufferSource = function () {
      const source = original.call(this);
      if (this !== mixer) {
        let tap = taps.get(this);
        if (!tap) {
          tap = this.createMediaStreamDestination();
          taps.set(this, tap);
          mixer.createMediaStreamSource(tap.stream).connect(output);
        }
        source.connect(tap);
      }
      return source;
    };
    const video = canvas.captureStream(12);
    video.addTrack(output.stream.getAudioTracks()[0]);
    const recorder = new MediaRecorder(video, {
      mimeType: "video/webm;codecs=vp8,opus",
      videoBitsPerSecond: 1800000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    let frames = 0;
    let checkFrom = 0;
    const start = mixer.currentTime;
    // Browser screenshots omit the pointer. Show where the visitor clicks.
    let click: { x: number; y: number; time: number } | undefined;
    window.addEventListener("pointerdown", (event) => {
      click = { x: event.clientX, y: event.clientY, time: performance.now() };
    });
    const capture = {
      async frame(base64: string) {
        const img = new Image();
        img.src = "data:image/jpeg;base64," + base64;
        await img.decode();
        paint.drawImage(img, 0, 0);
        if (click) {
          const progress = (performance.now() - click.time) / 550;
          if (progress < 1) {
            paint.beginPath();
            paint.arc(click.x, click.y, 8 + 22 * progress, 0, Math.PI * 2);
            paint.strokeStyle = `rgba(46, 153, 255, ${1 - progress})`;
            paint.lineWidth = 4;
            paint.stroke();
          }
        }
        if (!frames++) recorder.start(1000);
      },
      async speak(wav: string) {
        const source = mixer.createBufferSource();
        source.buffer = await mixer.decodeAudioData(
          Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)).buffer,
        );
        if (source.buffer.duration < 0.2 || source.buffer.duration > 18)
          throw Error("Supply a spoken question between 0.2 and 18 seconds");
        source.connect(microphone);
        source.connect(output);
        source.start();
        await new Promise<void>((resolve) => {
          source.onended = () => resolve();
        });
      },
      mark() {
        checkFrom = mixer.currentTime - start;
      },
      devices() {
        return requests;
      },
      async finish() {
        recorder.stop();
        await stopped;
        const blob = new Blob(chunks, { type: "video/webm" });
        const audio = await mixer.decodeAudioData(await blob.arrayBuffer());
        const samples = audio.getChannelData(0);
        let voiced = 0;
        for (
          let i = Math.ceil(checkFrom * audio.sampleRate);
          i < samples.length;
          i++
        )
          if (Math.abs(samples[i]) > 0.01) voiced++;
        if (frames < 10 || voiced < audio.sampleRate * 0.05)
          throw Error("Missing video frames or audible reply");
        const data = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.readAsDataURL(blob);
        });
        return { data, frames, seconds: audio.duration };
      },
    };
    Reflect.set(window, "capture", capture);
  }, denyMic);
  let done = false;
  async function frames() {
    do {
      const frame = await page.screenshot({ type: "jpeg", quality: 88 });
      await page.evaluate(
        (data) => Reflect.get(window, "capture").frame(data),
        frame.toString("base64"),
      );
      await page.waitForTimeout(85);
    } while (!done);
  }
  const running = frames().catch((error) => ({ error }));
  return async () => {
    done = true;
    const failure = await running;
    if (failure) throw failure.error;
    const { data, frames, seconds } = await page.evaluate(() =>
      Reflect.get(window, "capture").finish(),
    );
    await writeFile(path, Buffer.from(data, "base64"));
    console.log(frames, "frames,", Math.round(seconds), "seconds");
  };
}
