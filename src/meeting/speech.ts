type RecognitionResult = {
  isFinal: boolean;
  [index: number]: { transcript: string };
};

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: {
    resultIndex: number;
    results: ArrayLike<RecognitionResult>;
  }) => void;
  onerror: (event: { error: string }) => void;
  onstart: () => void;
  onspeechstart: () => void;
  onend: () => void;
  start(track: MediaStreamTrack): void;
  abort(): void;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function speechRecognition() {
  const browser = window as SpeechWindow;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export type Listener = {
  ready(): void;
  paused(ms: number): void;
  started(): void;
  discardEcho?(text: string): boolean;
  preview(text: string): void;
  submit(text: string): void;
  fail(message: string): void;
};

function words(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/['’]/g, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

// A speaker echo can begin mid-sentence. Match against any substring of the
// spoken audio, allowing small spelling differences and partial final words.
function resemblesPlayback(phrase: string, playback: string) {
  const compact = (value: string) =>
    value.replace(/\bi am\b/g, "im").replaceAll(" ", "");
  const heard = compact(phrase);
  const spoken = compact(playback);
  if (spoken.includes(heard)) return true;
  if (heard.length < 5) return false;
  const tolerance = Math.floor(heard.length / 4);
  if (heard.length - tolerance > spoken.length) return false;

  // Free leading and trailing playback characters, ordinary edit distance
  // inside the match. Keep just one row for streaming transcription updates.
  const row = new Uint32Array(heard.length + 1);
  for (let i = 0; i < row.length; i++) row[i] = i;
  for (const char of spoken) {
    let diagonal = 0;
    for (let i = 1; i < row.length; i++) {
      const above = row[i];
      row[i] = Math.min(
        above + 1,
        row[i - 1] + 1,
        diagonal + Number(char !== heard[i - 1]),
      );
      diagonal = above;
    }
    if (row[heard.length] <= tolerance) return true;
  }
  return false;
}

export function classifySpeech(transcript: string, playback?: string) {
  if (!/[\p{L}\p{N}]/u.test(transcript)) return "ignore";
  if (playback === undefined) return "speak";
  const tokens = words(transcript).filter(
    (word) => !/^(?:u+h+|u+m+|h+m+|m+h+m+|a+h+)$/.test(word),
  );
  const phrase = tokens.join(" ");
  if (/^(stop|pause|wait|hold on|one second)$/.test(phrase)) return "stop";
  if (
    tokens.length < 2 &&
    !/^(why|how|what|when|where|who|no|repeat)$/.test(phrase)
  )
    return "ignore";
  const spoken = " " + words(playback).join(" ") + " ";
  if (spoken.includes(" " + phrase + " ")) return "ignore";
  return tokens.length >= 2 && resemblesPlayback(phrase, spoken)
    ? "ignore"
    : "speak";
}

export function listenInBrowser(track: MediaStreamTrack, listener: Listener) {
  const Engine = speechRecognition();
  if (!Engine) {
    listener.fail("Speech recognition is unavailable. You can type instead.");
    return;
  }
  let active = true;
  let recognition: Recognition | undefined;
  let restart: number | undefined;
  let pause: number | undefined;
  let finalText = "";
  let interim = "";
  let speaking = false;
  function begin() {
    if (!active) return;
    clearTimeout(pause);
    pause = undefined;
    if (speaking) return;
    speaking = true;
    listener.started();
  }
  function finish() {
    if (!active) return;
    speaking = false;
    const text = finalText;
    finalText = "";
    listener.submit(text);
  }
  function start() {
    if (!active || !Engine) return;
    const session = new Engine();
    recognition = session;
    session.lang = "en-US";
    session.continuous = true;
    session.interimResults = true;
    session.onstart = () => {
      if (active) listener.ready();
    };
    session.onspeechstart = begin;
    session.onresult = ({ resultIndex, results }) => {
      if (!active || recognition !== session) return;
      begin();
      interim = "";
      for (let i = resultIndex; i < results.length; i++) {
        const result = results[i];
        if (result.isFinal)
          finalText = (finalText + " " + result[0].transcript).trim();
        else interim += result[0].transcript;
      }
      listener.preview((finalText + " " + interim).trim());
      if (!interim) {
        const trailing =
          /\b(and|but|so|because|uh|um|the|to|about|or)[.,…]?$/i.test(
            finalText,
          );
        pause = window.setTimeout(finish, trailing ? 2200 : 1500);
      }
    };
    session.onerror = ({ error }) => {
      if (!active || error === "no-speech") return;
      active = false;
      listener.fail(
        error === "not-allowed" || error === "service-not-allowed"
          ? "Microphone access was denied. You can type instead."
          : "Speech recognition stopped. Unmute to retry or type a question.",
      );
    };
    session.onend = () => {
      if (!active || recognition !== session) return;
      recognition = undefined;
      // A recognition session can end mid-question. Keep its last draft
      // while the engine restarts and allow the next session to continue it.
      if (speaking && interim) {
        finalText = (finalText + " " + interim).trim();
        interim = "";
      }
      if (speaking && pause === undefined)
        pause = window.setTimeout(finish, 1500);
      restart = window.setTimeout(start, 200);
    };
    try {
      session.start(track);
    } catch {
      active = false;
      listener.fail("Speech recognition is unavailable. You can type instead.");
    }
  }
  start();
  return () => {
    active = false;
    clearTimeout(pause);
    clearTimeout(restart);
    recognition?.abort();
  };
}
