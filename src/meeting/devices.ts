import {
  useState,
  useEffect,
  useEffectEvent,
  useRef,
  useCallback,
} from "react";

type Kind = "audio" | "video";

const micDenied =
  "Microphone access was denied. Allow it in your browser settings or type instead.";

function useDevice(kind: Kind, preview = false) {
  const [id, setId] = useState("");
  const [stream, setStream] = useState<MediaStream>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const current = useRef<MediaStream | undefined>(undefined);
  const version = useRef(0);

  const release = useCallback(() => {
    version.current++;
    current.current?.getTracks().forEach((track) => track.stop());
    current.current = undefined;
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [release]);
  const stop = useCallback(() => {
    release();
    setPending(false);
    setStream(undefined);
    setError("");
  }, [release]);
  async function start(deviceId = id) {
    stop();
    const revision = version.current;
    setPending(true);
    try {
      const constraints =
        kind === "audio"
          ? {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: false,
            }
          : { width: { ideal: 960 }, height: { ideal: 540 } };
      const next = await navigator.mediaDevices.getUserMedia({
        [kind]: {
          ...constraints,
          deviceId: deviceId ? { exact: deviceId } : undefined,
        },
      });
      if (revision !== version.current) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      current.current = next;
      next.getTracks()[0].onended = () => {
        if (revision !== version.current) return;
        stop();
        setError(
          kind === "audio"
            ? "Microphone disconnected. You can type instead."
            : "Camera disconnected.",
        );
      };
      setStream(next);
    } catch (reason) {
      if (revision !== version.current) return;
      const denied =
        reason instanceof DOMException && reason.name === "NotAllowedError";
      setError(
        kind === "audio"
          ? denied
            ? micDenied
            : "Microphone unavailable. You can type instead."
          : denied
            ? "Camera access was denied."
            : "Camera unavailable.",
      );
    } finally {
      if (revision === version.current) setPending(false);
    }
  }
  const previewMic = useEffectEvent((permission: PermissionState) => {
    if (permission === "granted") void start();
    if (permission === "denied") setError(micDenied);
  });
  useEffect(() => {
    if (!preview || !navigator.permissions?.query) return;
    const revision = version.current;
    async function checkPermission() {
      try {
        const permission = await navigator.permissions.query({
          name: "microphone",
        });
        // A manual start, mute, text join or unmount supersedes this lookup.
        if (revision === version.current) previewMic(permission.state);
      } catch {
        // Browsers without microphone permission queries wait for a click.
      }
    }
    void checkPermission();
  }, [preview]);
  function select(deviceId: string) {
    setId(deviceId);
    if (pending || stream) void start(deviceId);
  }
  return { stream, pending, error, id, select, start, stop };
}

export function useDevices(previewMic: boolean) {
  const mic = useDevice("audio", previewMic);
  const camera = useDevice("video");
  const [speaker, setSpeaker] = useState("");
  const [list, setList] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let active = true;
    const update = () =>
      void media
        .enumerateDevices()
        .then((devices) => {
          if (active)
            setList(
              devices.filter((d) => d.deviceId && d.deviceId !== "default"),
            );
        })
        .catch(() => {});
    update();
    media.addEventListener("devicechange", update);
    return () => {
      active = false;
      media.removeEventListener("devicechange", update);
    };
  }, [mic.stream, camera.stream]);
  return { mic, camera, speaker, setSpeaker, list };
}
export type Devices = ReturnType<typeof useDevices>;
