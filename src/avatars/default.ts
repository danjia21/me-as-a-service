import {
  AmbientLight,
  DirectionalLight,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from "three";
import { robot } from "./robot";

import type { AvatarFrame } from "../meeting/avatar.worker";
export async function createAvatar(canvas: OffscreenCanvas) {
  canvas.addEventListener("webglcontextlost", () => self.postMessage("lost"));
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new OrthographicCamera(-300, 300, 300, -300, 1, 1200);
  camera.position.z = 600;
  const rig = robot();
  const key = new DirectionalLight(0xfff6ee, 1.63);
  key.position.set(-3, 5, 4);
  const rim = new DirectionalLight(0xc5eaff, 2.85);
  rim.position.set(3, 4, -3);
  scene.add(
    rig.body,
    key,
    rim,
    new HemisphereLight(0xfffaff, 0xdec0ac, 1.42),
    new AmbientLight(0xffffff, 0.62),
  );

  let think = 0,
    focus = 0,
    turn = 0,
    thinkingSince = 0,
    lastGesture = 0,
    strength = 0,
    gesture = 0,
    glance = 0,
    spread = 0,
    elapsed = 0,
    attention = 0,
    jaw = 0,
    smile = 0,
    last = 0,
    blinkAt = 2400;
  return {
    render({
      now,
      still,
      size,
      state,
      turn: currentTurn,
      jaw: opening,
      spread: width,
      greeting,
    }: AvatarFrame) {
      if (canvas.width !== size || canvas.height !== size)
        renderer.setSize(size, size, false);
      // A slow frame must not skip the start of a gesture, including idle sway.
      const dt = Math.min(50, Math.max(0, now - last));
      last = now;
      elapsed = still ? 0 : elapsed + dt;
      if (still) blinkAt = 2400;
      const ease = (ms: number) => (still ? 1 : 1 - Math.exp(-dt / ms));
      if (still) lastGesture = 0;
      if (currentTurn !== turn) {
        turn = currentTurn;
        thinkingSince = now;
        // Skip the first and adjacent turns. For sustained thinking pauses
        // this gives roughly 75% neutral, 20% curious and 5% expressive.
        const roll = turn > lastGesture + 1 ? Math.random() : 1;
        strength = roll < 1 / 15 ? 1 : roll < 1 / 3 ? 0.55 : 0;
      }
      const pause = now - thinkingSince;
      const target =
        state === "thinking" && pause > 1000 && pause < 2200 ? strength : 0;
      if (target) lastGesture = turn;
      // The eyes lead the turn and find the camera again before the head settles.
      glance += (target - glance) * ease(85);
      gesture += (glance - gesture) * ease(target ? 220 : 155);
      if (gesture < 0.001) gesture = 0;
      // Keep the slow drift into thought. Ease out in two stages so the
      // head and eyes accelerate from rest instead of snapping on frame one.
      if (state === "thinking") {
        think += (1 - think) * ease(320);
        focus = think;
      } else {
        focus *= 1 - ease(95);
        think += (focus - think) * ease(180);
      }
      const engaged =
        state === "listening" || (state === "speaking" && !greeting);
      attention += (Number(engaged) - attention) * ease(180);
      if (Math.abs(Number(engaged) - attention) < 0.001)
        attention = Number(engaged);
      if (glance < 0.001) glance = 0;
      smile += (Number(greeting) - smile) * ease(180);
      // Give quiet syllables more room while retaining headroom for emphasis.
      // Ignore tiny fluctuations but always settle fully during pauses.
      const targetJaw = opening * (1 + 0.26 * (1 - opening));
      if (targetJaw < 0.05 || Math.abs(targetJaw - jaw) > 0.04)
        jaw += (targetJaw - jaw) * ease(targetJaw > jaw ? 55 : 75);
      spread += (width - spread) * ease(62);
      if (Math.abs(spread) < 0.001) spread = 0;
      if (jaw < 0.001) jaw = 0;
      if (smile < 0.001) smile = 0;
      if (think < 0.001) think = 0;
      if (think > 0.999) think = 1;
      const blink = Math.max(0, 1 - Math.abs(elapsed - blinkAt) / 118);
      if (elapsed > blinkAt + 118)
        blinkAt = elapsed + 2700 + Math.random() * 2400;
      rig.pose({
        t: elapsed / 1000,
        blink: still ? 0 : blink,
        think,
        attention,
        jaw,
        smile,
        spread,
        gesture,
        glance,
      });
      renderer.render(scene, camera);
    },
  };
}
