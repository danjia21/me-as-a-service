// Each socket streams one segment and returns one final transcript.
export function liveRecording(
  id: string,
  signal: AbortSignal,
  preview: (text: string) => void,
  fail: () => void,
  pause: (ms: number) => void,
) {
  const url = new URL("/voice/live", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, id);
  const pending: Int16Array[] = [];
  let resolve!: (text?: string) => void;
  const result = new Promise<string | undefined>((done) => {
    resolve = done;
  });
  let closed = false;
  let committed = false;
  let timer = window.setTimeout(cancel, 10000);
  function cancel() {
    end();
  }
  function end(text?: string) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    socket.close();
    if (text === undefined && !signal.aborted) fail();
    resolve(text);
  }
  signal.addEventListener("abort", cancel, { once: true });
  socket.onclose = socket.onerror = cancel;
  socket.onopen = () => {
    if (closed) return;
    if (!committed) clearTimeout(timer);
    for (const data of pending.splice(0)) socket.send(data);
    if (committed) socket.send("commit");
  };
  socket.onmessage = ({ data }) => {
    if (closed) return;
    const { draft, final, retryAfterMs } = JSON.parse(data);
    if (Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0) {
      pause(retryAfterMs);
      end("");
      return;
    }
    if (typeof final === "string" && committed) end(final);
    else if (typeof draft === "string") {
      preview(draft);
    }
  };
  return {
    append(data: Int16Array) {
      if (closed) return;
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
      else pending.push(data);
    },
    finish() {
      committed = true;
      clearTimeout(timer);
      timer = window.setTimeout(cancel, 4000);
      if (socket.readyState === WebSocket.OPEN) socket.send("commit");
      return result;
    },
  };
}
