import { createAvatar } from "@renderer";
export type AvatarFrame = {
  now: number;
  still: boolean;
  size: number;
  state?: string;
  turn: number;
  jaw: number;
  spread: number;
  greeting: boolean;
};

let renderer: Awaited<ReturnType<typeof createAvatar>>;
let first = true;
self.onmessage = async ({
  data,
}: MessageEvent<OffscreenCanvas | AvatarFrame>) => {
  try {
    if (data instanceof OffscreenCanvas) {
      renderer = await createAvatar(data);
      self.postMessage("loaded");
      return;
    }
    renderer.render(data);
    // Let the browser composite the first OffscreenCanvas frame before
    // revealing the avatar, including when reduced motion draws only once.
    if (first && typeof requestAnimationFrame === "function") {
      first = false;
      requestAnimationFrame(() => self.postMessage("painted"));
    } else self.postMessage("painted");
  } catch {
    self.postMessage("lost");
  }
};
