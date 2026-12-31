declare class AudioWorkletProcessor {
  port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: typeof AudioWorkletProcessor,
): void;

// Aggregate render frames into 32 ms blocks at 24 kHz.
class Capture extends AudioWorkletProcessor {
  block = new Int16Array(768);
  index = 0;
  process(inputs: Float32Array[][]) {
    const channel = inputs[0]?.[0];
    if (channel)
      for (const sample of channel) {
        this.block[this.index++] = Math.round(
          Math.max(-1, Math.min(1, sample)) * 32767,
        );
        if (this.index === this.block.length) {
          this.port.postMessage(this.block);
          this.index = 0;
        }
      }
    return true;
  }
}
registerProcessor("capture", Capture);
