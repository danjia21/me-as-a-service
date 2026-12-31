import { speechMeter } from "./playback";
import { useEffect, useState } from "react";
import type { AvatarFrame } from "./avatar.worker";

export type Avatar =
  | "connecting"
  | "portrait"
  | { mount: (stage: HTMLElement, audio?: AudioContext) => () => void };

// The lobby and voice room share one renderer. Text chat releases it.
export function useAvatar(disabled: boolean): Avatar {
  const [avatar, setAvatar] = useState<Avatar>("connecting");
  useEffect(() => {
    if (disabled) {
      setAvatar("connecting");
      return;
    }
    let stop: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      stop = prepareAvatar(setAvatar);
    });
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
    };
  }, [disabled]);
  return disabled ? "portrait" : avatar;
}

function prepareAvatar(show: (avatar: Avatar) => void) {
  const canvas = document.createElement("canvas");
  canvas.className = "meeting-avatar";
  canvas.setAttribute("aria-hidden", "true");
  if (!canvas.transferControlToOffscreen || typeof Worker === "undefined") {
    show("portrait");
    return;
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL("./avatar.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    show("portrait");
    return;
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let start = 0,
    frame = 0,
    last = -100,
    stillSize = 0,
    busy = true,
    dirty = true,
    ready = false,
    stopped = false;
  let measure: ReturnType<typeof speechMeter> | undefined;
  function tick(now: number) {
    // A detached canvas needs just one neutral frame, including after leaving.
    const stage = canvas.parentElement;
    const still = !stage || reduced.matches;
    if (!still) frame = requestAnimationFrame(tick);
    // Keep at most one frame in flight, dropping stale poses on slower GPUs.
    if (busy || (!dirty && now - last < 32)) return;
    // Reduced motion can keep the exact preloaded frame when joining.
    const width = still
      ? Math.min(innerWidth, innerHeight)
      : canvas.clientWidth;
    const size = Math.min(
      900,
      Math.max(480, Math.round(width * devicePixelRatio)),
    );
    if (still && stillSize === size) return;
    stillSize = still ? size : 0;
    const state = still ? "ready" : stage.dataset.state;
    let jaw = 0,
      spread = 0;
    if (state === "speaking") {
      const shape = measure?.();
      if (shape) ({ jaw, spread } = shape);
      else {
        // System speech has no Web Audio samples.
        const t = now / 1000;
        jaw = Math.max(
          0,
          Math.min(1, 0.52 + 0.39 * Math.sin(t * 16) + 0.16 * Math.sin(t * 23)),
        );
        spread = jaw * Math.sin(t * 10);
      }
    }
    busy = true;
    dirty = false;
    last = now;
    worker.postMessage({
      now: still ? 0 : now - start,
      still,
      size,
      state,
      greeting: state === "speaking" && stage?.dataset.greeting === "true",
      turn: Number(stage?.dataset.turn ?? 0),
      jaw,
      spread,
    } satisfies AvatarFrame);
  }
  function refresh() {
    if (stopped) return;
    dirty = true;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(tick);
  }
  const observer = new ResizeObserver(refresh);
  function mount(stage: HTMLElement, audio?: AudioContext) {
    measure = audio && speechMeter(audio);
    start = performance.now();
    stage.append(canvas);
    observer.observe(canvas);
    reduced.addEventListener("change", refresh);
    refresh();
    return () => {
      measure = undefined;
      observer.disconnect();
      reduced.removeEventListener("change", refresh);
      canvas.remove();
      refresh();
    };
  }
  function stop() {
    stopped = true;
    canvas.removeEventListener("webglcontextlost", fail);
    cancelAnimationFrame(frame);
    worker.terminate();
  }
  function fail() {
    stop();
    show("portrait");
  }
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    if (data === "lost") return fail();
    busy = false;
    if (data === "loaded") return refresh();
    if (!ready) {
      ready = true;
      show({ mount });
    }
    if (dirty) refresh();
  };
  try {
    const surface = canvas.transferControlToOffscreen();
    worker.postMessage(surface, [surface]);
    canvas.addEventListener("webglcontextlost", fail);
  } catch {
    fail();
  }
  return stop;
}
