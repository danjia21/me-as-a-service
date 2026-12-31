import { OpenAIRealtimeWebSocket } from "openai/realtime/websocket";
import type OpenAI from "openai";

export type LiveTranscriber = (
  signal: AbortSignal,
  preview: (text: string) => void,
  finish: (text?: string) => void,
) => { append(pcm: Buffer): void; commit(): void };

export function liveTranscriber(client: OpenAI): LiveTranscriber {
  return (signal, preview, finish) => {
    const connection = new OpenAIRealtimeWebSocket(
      { intent: "transcription" },
      client,
    );
    const pending: Buffer[] = [];
    let ready = false;
    let committed = false;
    let draft = "";
    function append(pcm: Buffer) {
      if (!ready) return void pending.push(pcm);
      connection.send({
        type: "input_audio_buffer.append",
        audio: pcm.toString("base64"),
      });
    }
    function commit() {
      committed = true;
      if (ready) connection.send({ type: "input_audio_buffer.commit" });
    }
    const fail = () => finish();
    connection.on("error", fail);
    connection.socket.addEventListener("close", fail);
    signal.addEventListener("abort", () => connection.close(), { once: true });
    connection.on("session.created", () => {
      if (signal.aborted) return;
      connection.send({
        type: "session.update",
        session: {
          type: "transcription",
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24000 },
              transcription: { model: "gpt-live-transcribe", delay: "low" },
              turn_detection: null,
            },
          },
        },
      });
    });
    connection.on("session.updated", () => {
      if (signal.aborted || ready) return;
      ready = true;
      for (const pcm of pending.splice(0)) append(pcm);
      if (committed) commit();
    });
    connection.on(
      "conversation.item.input_audio_transcription.delta",
      ({ delta }) => {
        if (delta && !signal.aborted) preview((draft += delta));
      },
    );
    connection.on(
      "conversation.item.input_audio_transcription.completed",
      ({ transcript }) => finish(transcript),
    );
    connection.on("conversation.item.input_audio_transcription.failed", fail);
    return { append, commit };
  };
}
