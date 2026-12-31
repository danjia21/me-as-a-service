import {
  ArrowRight,
  AudioLines,
  ArrowDown,
  Maximize2,
  Minimize2,
  MessageSquare,
  ChevronDown,
  ExternalLink,
  Keyboard,
  LoaderCircle,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  Settings2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  useLayoutEffect,
  useState,
  useRef,
  useEffect,
  useCallback,
  type ReactNode,
} from "react";
import { messageParts } from "../../contracts/links";
import type { AgentSession } from "../../contracts/agent-schema";
import { MeetingProblem, createAgentClient } from "../agent-client";
import { useAvatar, type Avatar } from "./avatar";
import portrait from "@portrait";
import type { MeetingConfig } from "./config";
import { useDevices, type Devices } from "./devices";
import { canSelectOutput, routeAudio, setCallAudioMode } from "./playback";
import { speechRecognition } from "./speech";
import { useTurn } from "./use-turn";

type Meeting = { silent: boolean; session: AgentSession; audio?: AudioContext };

function ChatMessage({ text }: { text: string }) {
  return (
    <span>
      {messageParts(text).map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          <a
            key={index}
            href={part.href}
            title={part.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {part.label}
            <ExternalLink size={13} aria-hidden="true" />
          </a>
        ),
      )}
    </span>
  );
}

const repository = {
  label: "GitHub",
  url: "https://github.com/danjia21/me-as-a-service",
};

export function RoomHeader({
  links = [],
  settings,
  joined = false,
}: {
  links?: MeetingConfig["links"];
  settings?: () => void;
  joined?: boolean;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10000);
    return () => clearInterval(timer);
  }, []);
  return (
    <header>
      <div className="brand">
        <AudioLines strokeWidth={2.6} size={32} />
        Me-as-a-Service
      </div>
      <div className="tools">
        {[...links, repository].map(({ label, url }) => (
          <a
            key={url}
            className="profile-link"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label + " (opens in a new tab)"}
          >
            {label} <ExternalLink size={15} aria-hidden="true" />
          </a>
        ))}
        {joined ? (
          <span className="live">
            <i />
            In meeting
          </span>
        ) : (
          <time>
            {now.toLocaleTimeString("en-US", {
              hour: "numeric",
              minute: "2-digit",
            })}{" "}
            <span>·</span>{" "}
            {now.toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
            })}
          </time>
        )}
        {settings && (
          <Control label="Device settings" click={settings}>
            <Settings2 />
          </Control>
        )}
      </div>
    </header>
  );
}

function Control({
  label,
  click,
  children,
  pressed,
  className = "",
}: {
  label: string;
  click: () => void;
  children: ReactNode;
  pressed?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={"control " + className}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={click}
    >
      {children}
    </button>
  );
}

function SelfView({
  devices,
  children,
}: {
  devices: Devices;
  children?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const { camera, mic } = devices;
  useEffect(() => {
    const el = video.current;
    if (!el || !camera.stream) return;
    el.srcObject = camera.stream;
    return () => {
      el.srcObject = null;
    };
  }, [camera.stream]);
  return (
    <div className="self">
      {camera.stream ? (
        <video
          muted
          playsInline
          autoPlay
          ref={video}
          aria-label="Local camera preview"
        />
      ) : (
        <div className="camera-off">
          <VideoOff size={28} />
          <span>{camera.pending ? "Starting camera…" : "Camera is off"}</span>
        </div>
      )}
      <span className="self-tag">You</span>
      {children ?? (
        <span className="mic-indicator">
          {mic.stream ? <Mic /> : <MicOff />}
        </span>
      )}
    </div>
  );
}

function DevicePicker({
  devices,
  kind,
  hosted,
}: {
  devices: Devices;
  kind: MediaDeviceKind;
  hosted: boolean;
}) {
  const { mic, camera, speaker, setSpeaker, list } = devices;
  const [label, Icon, value, select] =
    kind === "audioinput"
      ? (["Microphone", Mic, mic.id, mic.select] as const)
      : kind === "videoinput"
        ? (["Camera", Video, camera.id, camera.select] as const)
        : (["Speaker", Volume2, speaker, setSpeaker] as const);
  const supported = kind !== "audiooutput" || (hosted && canSelectOutput);
  const options = list.filter((item) => item.kind === kind);
  return (
    <label className="picker">
      <Icon size={17} />
      <span>
        {options.find((d) => d.deviceId === value)?.label ||
          (supported ? label : "System speaker")}
      </span>
      {supported && <ChevronDown size={15} />}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => select(event.target.value)}
        disabled={!supported}
      >
        <option value="">Default {label.toLowerCase()}</option>
        {options.map((item, index) => (
          <option key={item.deviceId} value={item.deviceId}>
            {item.label || label + " " + (index + 1)}
          </option>
        ))}
      </select>
    </label>
  );
}

function Pickers({ devices, hosted }: { devices: Devices; hosted: boolean }) {
  return (
    <div className="pickers">
      {(["audioinput", "audiooutput", "videoinput"] as const).map((kind) => (
        <DevicePicker
          key={kind}
          kind={kind}
          devices={devices}
          hosted={hosted}
        />
      ))}
    </div>
  );
}

function MicLevel({
  stream,
  audio,
}: {
  stream: MediaStream;
  audio?: AudioContext;
}) {
  const meter = useRef<HTMLMeterElement>(null);
  useEffect(() => {
    const context = audio ?? new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    const source = context.createMediaStreamSource(stream);
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const power =
        samples.reduce((sum, value) => sum + value * value, 0) / samples.length;
      if (meter.current)
        meter.current.value = Math.min(1, Math.sqrt(Math.sqrt(power) * 8));
    }, 80);
    return () => {
      clearInterval(timer);
      source.disconnect();
      if (!audio) void context.close();
    };
  }, [stream, audio]);
  return <meter ref={meter} aria-label="Microphone level" min={0} max={1} />;
}

function MicControl({
  mic,
  toggle,
  audio,
  initial = false,
}: {
  mic: Devices["mic"];
  toggle: () => void;
  audio?: AudioContext;
  initial?: boolean;
}) {
  if (mic.pending)
    return (
      <Control label="Cancel microphone request" click={toggle}>
        <LoaderCircle className="mic-spinner" />
      </Control>
    );
  if (mic.stream)
    return (
      <Control label="Mute microphone" click={toggle}>
        <Mic />
        <MicLevel stream={mic.stream} audio={audio} />
      </Control>
    );
  if (initial)
    return (
      <Control label="Enable mic" click={toggle} className="enable-mic">
        <MicOff /> Enable mic
      </Control>
    );
  return (
    <Control label="Unmute microphone" click={toggle} className="off">
      <MicOff />
    </Control>
  );
}

function DeviceDialog({
  devices,
  hosted,
  close,
  checkMic,
}: {
  devices: Devices;
  hosted: boolean;
  checkMic?: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  async function testSpeaker() {
    const tone = new AudioContext();
    try {
      await routeAudio(tone, devices.speaker);
      const oscillator = tone.createOscillator();
      const gain = tone.createGain();
      gain.gain.value = 0.075;
      oscillator.connect(gain).connect(tone.destination);
      oscillator.onended = () => void tone.close();
      oscillator.start();
      oscillator.stop(tone.currentTime + 0.4);
      setMessage("Test sound played.");
    } catch {
      void tone.close();
      setMessage("Couldn’t play the test sound.");
    }
  }
  return (
    <dialog ref={ref} aria-label="Device settings" onClose={close}>
      <div className="dialog-heading">
        <h2>Device settings</h2>
        <Control label="Close settings" click={() => ref.current?.close()}>
          <X />
        </Control>
      </div>
      <Pickers devices={devices} hosted={hosted} />
      {devices.mic.stream && <MicLevel stream={devices.mic.stream} />}
      {devices.mic.error && <p role="alert">{devices.mic.error}</p>}
      <p>
        {hosted
          ? "OpenAI processes voice audio. Browser speech uses the system speaker if hosted speech is unavailable."
          : "Your browser handles speech and may send audio to its recognition service. Voice playback uses the system speaker."}{" "}
        Camera video stays on this device.
      </p>
      {checkMic && (
        <button className="test" onClick={checkMic}>
          <Mic size={16} />
          {devices.mic.stream || devices.mic.pending
            ? "Mute microphone"
            : "Test microphone"}
        </button>
      )}
      <button className="test" onClick={() => void testSpeaker()}>
        <Volume2 size={16} />
        Test speaker
      </button>
      <span role="status">{message}</span>
    </dialog>
  );
}

function AgentPortrait({ config }: { config: MeetingConfig }) {
  return (
    <img
      src={portrait}
      className={config.staticPortrait ? undefined : "avatar-profile"}
      alt=""
    />
  );
}
function Room({
  config,
  avatar,
  meeting,
  devices,
  agent,
  leave,
  toggleMic,
  toggleCamera,
  problem,
  voiceFailed,
}: {
  config: MeetingConfig;
  avatar: Avatar;
  meeting: Meeting;
  devices: Devices;
  agent: ReturnType<typeof createAgentClient>;
  leave: () => void;
  toggleMic: () => void;
  toggleCamera: () => void;
  problem: string;
  voiceFailed: (error: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [question, setQuestion] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { mic, camera } = devices;
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (stage.current && typeof avatar === "object")
      return avatar.mount(stage.current, meeting.audio);
  }, [avatar, meeting.audio]);
  // Count slow starts from joining, regardless of time spent in the lobby.
  // A late first frame can still take over from the static portrait.
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (avatar !== "connecting") return;
    const timeout = window.setTimeout(() => setTimedOut(true), 4000);
    return () => clearTimeout(timeout);
  }, [avatar]);
  const connecting = avatar === "connecting" && !timedOut;
  const turn = useTurn(
    agent,
    meeting.session,
    config.requestTimeoutMs,
    mic.stream,
    meeting.audio,
    voiceFailed,
    meeting.silent,
    connecting,
    config.pronunciations,
  );
  useEffect(() => {
    if (meeting.silent) input.current?.focus();
    else heading.current?.focus();
  }, [meeting.silent]);
  useEffect(() => {
    if (mic.error || problem || !turn.sound) setOpen(true);
  }, [mic.error, problem, turn.sound]);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const log = box.current;
    if (!log || paused || !open) return;
    const follow = () => {
      log.scrollTop = log.scrollHeight;
    };
    follow();
    // The initial observer delivery can arrive after the visitor scrolls up.
    let width = log.clientWidth,
      height = log.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === log.clientWidth && height === log.clientHeight) return;
      width = log.clientWidth;
      height = log.clientHeight;
      follow();
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [turn.history, turn.preview, turn.phase, paused, open]);
  function closeChat() {
    setPaused(false);
    setOpen(false);
    heading.current?.focus();
  }
  const summary =
    turn.phase === "speaking"
      ? "Speaking"
      : turn.welcoming
        ? "Starting greeting…"
        : turn.phase === "thinking"
          ? "Thinking…"
          : turn.phase === "listening"
            ? "Listening…"
            : turn.pauseMs
              ? "Voice paused"
              : mic.pending || (mic.stream && !turn.connected)
                ? "Connecting microphone…"
                : mic.stream
                  ? "Listening"
                  : "Microphone off";
  const leaveButton = (
    <Control label="Leave meeting" className="leave" click={leave}>
      <PhoneOff />
      <span>Leave</span>
    </Control>
  );
  const alert =
    problem ||
    mic.error ||
    camera.error ||
    (turn.pauseMs
      ? "Voice limit reached. Listening resumes automatically within " +
        Math.ceil(turn.pauseMs / 1000) +
        " seconds. Please repeat your question then."
      : turn.message);
  return (
    <main className="call">
      <div className="workspace" data-expanded={expanded && open}>
        {!meeting.silent && (
          <section className="stage" aria-label="Meeting participants">
            <div
              ref={stage}
              className="agent-video"
              data-state={turn.phase}
              data-turn={
                turn.history.length - Number(turn.history[0]?.question === "")
              }
              data-greeting={
                turn.history.length === 1 && turn.history[0].question === ""
              }
            >
              {connecting ? (
                <div className="connecting" role="status">
                  <LoaderCircle aria-hidden="true" size={28} />
                  Connecting…
                </div>
              ) : typeof avatar === "string" ? (
                <AgentPortrait config={config} />
              ) : null}
            </div>
            <div className="agent-tag">
              <h2 tabIndex={-1} ref={heading}>
                {config.participantName}
              </h2>
              <span>AI representation</span>
            </div>
            {!connecting && (
              <div
                className="activity"
                role="status"
                data-active={
                  turn.phase === "speaking" || turn.phase === "listening"
                }
              >
                <AudioLines size={17} />
                {summary}
              </div>
            )}
            <SelfView devices={devices} />
          </section>
        )}
        {open && (
          <section
            className="chat"
            aria-label={meeting.silent ? "Text chat" : "Meeting chat"}
          >
            <div className="chat-heading">
              {meeting.silent ? (
                <>
                  <div>
                    <h2 ref={heading} tabIndex={-1}>
                      {config.participantName}
                    </h2>
                    <span>AI representation · Text only</span>
                  </div>
                  {leaveButton}
                </>
              ) : (
                <>
                  <h2>
                    <MessageSquare size={19} /> Chat
                  </h2>
                  <Control
                    label={expanded ? "Restore chat" : "Expand chat"}
                    click={() => setExpanded(!expanded)}
                  >
                    {expanded ? <Minimize2 /> : <Maximize2 />}
                  </Control>
                  <Control label="Close chat" click={closeChat}>
                    <X />
                  </Control>
                </>
              )}
            </div>
            <div className="thread">
              <div
                role="log"
                aria-label="Conversation"
                ref={box}
                onScroll={(event) => {
                  const el = event.currentTarget;
                  setPaused(
                    el.scrollHeight - el.scrollTop - el.clientHeight > 32,
                  );
                }}
                tabIndex={0}
              >
                {turn.history.map(({ question, answer }, i) => (
                  <div key={i}>
                    {question && (
                      <p className="outgoing">
                        <strong>You</strong>
                        <ChatMessage text={question} />
                      </p>
                    )}
                    {answer && (
                      <p>
                        <strong>{config.participantName}</strong>
                        <ChatMessage text={answer} />
                      </p>
                    )}
                  </div>
                ))}
                {turn.preview && (
                  <p className="outgoing">
                    <strong>You</strong>
                    <ChatMessage text={turn.preview} />
                  </p>
                )}
                {turn.phase === "thinking" && !turn.history.at(-1)?.answer && (
                  <small>Thinking…</small>
                )}
              </div>
              {paused && (
                <button className="latest" onClick={() => setPaused(false)}>
                  <ArrowDown size={16} />
                  Latest
                </button>
              )}
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (meeting.silent && turn.phase === "thinking") return;
                if (turn.submit(question)) {
                  setPaused(false);
                  setQuestion("");
                  input.current?.focus();
                }
              }}
            >
              <input
                ref={input}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Type a question"
                aria-label="Your question"
                onKeyDown={(e) => {
                  if (!meeting.silent && e.key === "Escape") closeChat();
                }}
              />
              <button
                aria-label="Send"
                disabled={
                  !question.trim() ||
                  (meeting.silent && turn.phase === "thinking")
                }
              >
                <Send size={19} />
              </button>
            </form>
          </section>
        )}
      </div>
      {alert && <p role="alert">{alert}</p>}
      {!meeting.silent && (
        <div className="dock">
          <MicControl mic={mic} toggle={toggleMic} audio={meeting.audio} />
          <Control
            label={
              camera.stream || camera.pending
                ? "Turn off camera"
                : "Turn on camera"
            }
            click={toggleCamera}
            className={camera.stream ? "" : "off"}
          >
            {camera.stream ? <Video /> : <VideoOff />}
          </Control>
          <Control
            label="Meeting chat"
            pressed={open}
            click={() => (open ? closeChat() : setOpen(true))}
          >
            <MessageSquare />
          </Control>
          <Control
            label="Reply audio"
            click={turn.toggleSound}
            pressed={turn.sound}
          >
            {turn.sound ? <Volume2 /> : <VolumeX />}
          </Control>
          {leaveButton}
        </div>
      )}
    </main>
  );
}

export function MeetingApp({ config }: { config: MeetingConfig }) {
  const [agent] = useState(() => createAgentClient(config.agentBaseUrl));
  const [meeting, setMeeting] = useState<Meeting>();
  const avatar = useAvatar(config.staticPortrait || !!meeting?.silent);
  const [joining, setJoining] = useState(false);
  const [problem, setProblem] = useState("");
  const [settings, setSettings] = useState(false);
  const voiceSupported = config.hosted || !!speechRecognition();
  const devices = useDevices(voiceSupported);
  const { mic, camera, speaker } = devices;
  const [muted, setMuted] = useState(!voiceSupported);
  const initialMic = !muted && !mic.error && !mic.stream && !mic.pending;
  const [restore, setRestore] = useState(false);
  const joinButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (restore && !meeting && !joining) joinButton.current?.focus();
  }, [restore, meeting, joining]);
  useEffect(() => {
    if (mic.error) setMuted(true);
  }, [mic.error]);
  useEffect(() => {
    if (meeting?.audio) return setCallAudioMode();
  }, [meeting?.audio]);
  useEffect(() => {
    if (meeting?.audio)
      void routeAudio(meeting.audio, speaker).catch(() =>
        setProblem("Speaker unavailable. Select another output in settings."),
      );
  }, [meeting, speaker]);
  const stopMic = mic.stop;
  const voiceFailed = useCallback(
    (reason: string) => {
      stopMic();
      setMuted(true);
      setProblem(reason);
    },
    [stopMic],
  );
  function toggleMic() {
    setProblem("");
    const active = !!mic.stream || mic.pending;
    if (active) mic.stop();
    else void mic.start();
    setMuted(active);
  }
  function toggleCamera() {
    if (camera.pending || camera.stream) camera.stop();
    else void camera.start();
  }
  async function join(silent = false) {
    if (joining) return;
    setJoining(true);
    setProblem("");
    setRestore(false);
    if (silent) {
      stopMic();
      camera.stop();
    }
    const audio = config.hosted && !silent ? new AudioContext() : undefined;
    if (audio) void audio.resume().catch(() => {});
    if (!silent && initialMic) void mic.start();
    try {
      const session = await agent.start(
        AbortSignal.timeout(config.requestTimeoutMs),
      );
      setMeeting({ session, audio, silent });
    } catch (error) {
      stopMic();
      void audio?.close();
      setProblem(
        error instanceof MeetingProblem
          ? error.message
          : "The meeting couldn’t connect. Try joining again.",
      );
      setRestore(true);
    } finally {
      setJoining(false);
    }
  }
  function leave() {
    if (!meeting) return;
    mic.stop();
    camera.stop();
    void meeting.audio?.close();
    setMeeting(undefined);
    setProblem("");
    setRestore(true);
    void agent
      .end(
        meeting.session.sessionId,
        AbortSignal.timeout(config.requestTimeoutMs),
      )
      .catch(() => undefined);
  }
  const alert = problem || mic.error || camera.error;
  return (
    <div className={meeting ? "in-call" : "prejoin"}>
      <RoomHeader
        links={config.links}
        joined={!!meeting}
        settings={meeting?.silent ? undefined : () => setSettings(true)}
      />
      {meeting ? (
        <Room
          config={config}
          avatar={avatar}
          meeting={meeting}
          devices={devices}
          agent={agent}
          leave={leave}
          toggleMic={toggleMic}
          toggleCamera={toggleCamera}
          problem={problem}
          voiceFailed={voiceFailed}
        />
      ) : (
        <main className="lobby">
          <section className="preview" aria-label="Your devices">
            <SelfView devices={devices}>
              <div className="preview-buttons">
                <MicControl mic={mic} toggle={toggleMic} initial={initialMic} />
                <Control
                  label={
                    camera.stream || camera.pending
                      ? "Turn off camera"
                      : "Turn on camera"
                  }
                  click={toggleCamera}
                  className={camera.stream ? "" : "off"}
                >
                  {camera.stream ? <Video /> : <VideoOff />}
                </Control>
              </div>
            </SelfView>
            <Pickers devices={devices} hosted={config.hosted} />
          </section>
          <section className="invite">
            <div className="portrait">
              <AgentPortrait config={config} />
              <i />
            </div>
            <h1>{config.participantName}</h1>
            <p className="role">{config.participantRole}</p>
            <div className="disclosure">
              <AudioLines size={16} />
              AI representative
            </div>
            <button
              ref={joinButton}
              className="join"
              aria-description={
                initialMic || mic.pending
                  ? "Request microphone access for the audio meeting"
                  : mic.stream
                    ? "Audio meeting with mic on"
                    : "Audio meeting with mic off"
              }
              disabled={joining}
              onClick={() => void join()}
            >
              {joining ? "Joining…" : "Join meeting"}
              <ArrowRight size={19} />
            </button>
            <p className="join-note">
              Talk to my AI representative by voice or text.
            </p>
            <button
              className="text-join"
              aria-description="Text only"
              disabled={joining}
              onClick={() => void join(true)}
            >
              <Keyboard size={18} />
              Chat by text
            </button>
            {alert && <p role="alert">{alert}</p>}
          </section>
        </main>
      )}
      {settings && (
        <DeviceDialog
          devices={devices}
          hosted={config.hosted}
          checkMic={meeting ? undefined : toggleMic}
          close={() => setSettings(false)}
        />
      )}
    </div>
  );
}
