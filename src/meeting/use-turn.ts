import { listenManaged } from "./managed";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentSession } from "../../contracts/agent-schema";
import { isTurnInput, questionLimit } from "../../contracts/agent-schema";
import { MeetingProblem, type createAgentClient } from "../agent-client";
import { classifySpeech, listenInBrowser } from "./speech";
import { voiceQueue } from "./playback";

type Phase = "ready" | "listening" | "thinking" | "speaking";
type ActiveTurn = {
  request: AbortController;
  spoken: string;
  greeting?: string;
  output?: ReturnType<typeof voiceQueue>;
};

export function useTurn(
  agent: ReturnType<typeof createAgentClient>,
  session: AgentSession,
  timeout: number,
  stream: MediaStream | undefined,
  audio: AudioContext | undefined,
  onFailure: (message: string) => void,
  silent: boolean,
  connecting: boolean,
  pronunciations: Record<string, string>,
) {
  const [phase, setPhase] = useState<Phase>("ready");
  const [history, setHistory] = useState<
    { question: string; answer: string }[]
  >(() =>
    silent && session.greeting
      ? [{ question: "", answer: session.greeting }]
      : [],
  );
  const showGreeting = useCallback(() => {
    const greeting = session.greeting;
    if (!greeting) return;
    // Playback reports each sentence. Show the complete message only once,
    // and never insert a late greeting after the visitor has gone first.
    setHistory((previous) =>
      previous.length ? previous : [{ question: "", answer: greeting }],
    );
  }, [session.greeting]);
  const [preview, setPreview] = useState("");
  const [message, setMessage] = useState("");
  const [sound, setSound] = useState(
    !silent && (!!audio || "speechSynthesis" in window),
  );
  const [welcoming, setWelcoming] = useState(!!session.greeting && sound);
  // Only phones need capture paused to avoid transcribing the greeting.
  // Desktop visitors can still interrupt during the opening delay.
  const pauseCapture =
    welcoming && !!audio && matchMedia("(pointer: coarse)").matches;
  const [pauseMs, setPauseMs] = useState(0);
  const [connected, setConnected] = useState(false);
  const soundOn = useRef(sound);
  const active = useRef<ActiveTurn | undefined>(undefined);

  const recentPlayback = useRef<{ spoken: string; until: number } | undefined>(
    undefined,
  );
  const welcomeTimer = useRef<number | undefined>(undefined);
  const welcomeCancelled = useRef(false);
  const cancelWelcome = useCallback(() => {
    clearTimeout(welcomeTimer.current);
    welcomeCancelled.current = true;
  }, []);
  const interrupt = useCallback(() => {
    cancelWelcome();
    const turn = active.current;
    active.current = undefined;
    turn?.request.abort();
    turn?.output?.stop();
  }, [cancelWelcome]);

  const respond = useCallback(
    async (question: string, greeting?: string) => {
      interrupt();
      setMessage("");
      setPreview("");
      if (!greeting) {
        setWelcoming(false);
        setHistory((previous) => [...previous, { question, answer: "" }]);
      }
      const turn: ActiveTurn = {
        request: new AbortController(),
        spoken: "",
        greeting,
      };
      active.current = turn;
      if (soundOn.current) {
        turn.output = voiceQueue(
          audio,
          (text) => {
            if (greeting && !turn.spoken) showGreeting();
            turn.spoken = greeting || turn.spoken + " " + text;
            setPhase("speaking");
          },
          () => {
            setMessage(
              "Audio playback failed. You can read the reply in chat.",
            );
            setSound(false);
            soundOn.current = false;
          },
          () =>
            setMessage(
              "Hosted voice unavailable. Replies will use the browser’s system speaker.",
            ),
          session.sessionId,
          pronunciations,
        );
      }
      const deadline = AbortSignal.timeout(timeout);
      try {
        if (greeting) turn.output?.add(greeting);
        else {
          setPhase("thinking");
          await agent.turn(
            session.sessionId,
            question,
            AbortSignal.any([turn.request.signal, deadline]),
            (part) => {
              if (active.current !== turn) return;
              setHistory((previous) => [
                ...previous.slice(0, -1),
                { question, answer: previous.at(-1)!.answer + part },
              ]);
              turn.output?.add(part);
            },
          );
        }
        if (active.current === turn) await turn.output?.finish();
      } catch (error) {
        if (active.current !== turn) return;
        turn.output?.stop();
        setMessage(
          deadline.aborted
            ? "The reply took too long. You can try your question again."
            : error instanceof MeetingProblem
              ? error.message
              : "The reply was interrupted. Try again or rejoin the meeting.",
        );
      } finally {
        if (active.current === turn) {
          if (greeting) setWelcoming(false);
          // Room reflections can trigger speech detection just after output ends.
          if (turn.spoken)
            recentPlayback.current = {
              spoken: turn.spoken,
              until: performance.now() + 350,
            };
          active.current = undefined;
          setPhase("ready");
        }
      }
    },
    [
      agent,
      session.sessionId,
      timeout,
      audio,
      interrupt,
      showGreeting,
      pronunciations,
    ],
  );

  const submit = useCallback(
    (raw: string) => {
      const question = raw.trim();
      if (!question) {
        setPhase((current) => (current === "listening" ? "ready" : current));
        return false;
      }
      if (!isTurnInput({ text: question })) {
        setMessage(
          "Use up to " + questionLimit.toLocaleString() + " characters.",
        );
        setPhase("ready");
        return false;
      }
      void respond(question);
      return true;
    },
    [respond],
  );

  useEffect(() => {
    welcomeCancelled.current = false;
    window.addEventListener("pagehide", interrupt);
    return () => {
      window.removeEventListener("pagehide", interrupt);
      interrupt();
    };
  }, [interrupt]);

  useEffect(() => {
    if (connecting || silent || !session.greeting) return;
    // Muted, unavailable or failed playback still gets a readable welcome.
    if (!sound) {
      showGreeting();
      return;
    }
    // Voice or text input during connection supersedes the greeting.
    if (welcomeCancelled.current) return;
    welcomeTimer.current = window.setTimeout(() => {
      void respond("", session.greeting);
    }, 550);
    return () => clearTimeout(welcomeTimer.current);
  }, [connecting, silent, session.greeting, sound, showGreeting, respond]);

  useEffect(() => {
    setConnected(false);
    setPauseMs(0);
    setPhase((current) => (current === "listening" ? "ready" : current));
    if (!stream || pauseCapture) return;
    const listen = audio ? listenManaged : listenInBrowser;
    // Recognition may finish after playback ends. Keep the same filter for that utterance.
    let overlapping: ActiveTurn | undefined;
    let tail: string | undefined;
    function intent(text: string) {
      if (active.current && active.current !== overlapping) return "ignore";
      if (
        !overlapping &&
        tail &&
        classifySpeech(text, tail) === "ignore" &&
        text.trim().split(/\s+/).length > 1
      )
        return "ignore";
      return classifySpeech(text, overlapping?.spoken);
    }
    return listen(
      stream.getAudioTracks()[0],
      {
        ready() {
          setConnected(true);
          setPauseMs(0);
        },
        paused(ms) {
          setPreview("");
          setPhase((current) => (current === "listening" ? "ready" : current));
          setPauseMs(ms);
          overlapping = undefined;
        },
        started() {
          cancelWelcome();
          setWelcoming(false);
          overlapping = active.current;
          const recent = recentPlayback.current;
          tail =
            recent && performance.now() < recent.until
              ? recent.spoken
              : undefined;
          if (!overlapping) {
            setPreview("");
            setPhase("listening");
          }
        },
        // An ignored playback segment must not filter a fresh follow-up
        // while the silence timer for that segment is still running.
        discardEcho(text) {
          return !!overlapping && !active.current && intent(text) === "ignore";
        },
        preview(question) {
          const action = intent(question);
          if (action === "ignore") return;
          // Short greeting drafts often mishear the name. Wait for more
          // context or a final transcript, but honor stop commands at once.
          if (
            overlapping?.greeting &&
            action === "speak" &&
            question.trim().split(/\s+/).length < 3
          )
            return;
          interrupt();
          setMessage("");
          setPhase("listening");
          setPreview(question);
        },
        submit(text) {
          setPreview("");
          const action = intent(text);
          if (action === "speak") submit(text);
          else if (action === "stop") {
            interrupt();
            setPhase("ready");
            setHistory((previous) => [
              ...previous,
              { question: text, answer: "" },
            ]);
          } else {
            setPhase((current) =>
              current === "listening" ? "ready" : current,
            );
          }
          overlapping = undefined;
        },
        fail: onFailure,
      },
      session.sessionId,
    );
  }, [
    stream,
    audio,
    onFailure,
    submit,
    cancelWelcome,
    interrupt,
    session.sessionId,
    pauseCapture,
  ]);

  function toggleSound() {
    soundOn.current = !soundOn.current;
    setSound(soundOn.current);
    if (!soundOn.current) {
      cancelWelcome();
      setWelcoming(false);
      active.current?.output?.stop();
      setPhase((current) => (current === "speaking" ? "ready" : current));
    }
  }
  return {
    phase,
    history,
    preview: phase === "listening" ? preview : "",
    message,
    sound,
    connected,
    pauseMs,
    welcoming,
    submit,
    toggleSound,
  };
}
