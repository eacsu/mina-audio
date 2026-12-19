import { useEffect, useRef, useState } from "react";
import { IconButton, Select } from "@eacsu/mina-ui";
import { Headphones, Mic, Music2, Square, X } from "lucide-react";
import { MicrophoneCapture, type AudioSession } from "@eacsu/mina-audio/stream";
import { Live } from "./scenarios";
import { useAnalysisPanel } from "./analysis-panel";
import { AudioWorkbench, useAnalysisParameters, type WorkbenchProps } from "@eacsu/mina-audio/workbench";
import { LiveAudioPlayer, useWindowPlayer } from "@eacsu/mina-audio/playback";
import workletURL from "@eacsu/mina-audio/pcm-worklet.js?url";

function message(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  switch (error.name) {
    case "NotSupportedError":
      return "浏览器未能开启麦克风，请检查 HTTPS 证书信任和设备支持。";
    case "NotAllowedError":
      return "麦克风权限被拒绝，请在浏览器的网站设置中允许访问后重试。";
    case "OverconstrainedError":
    case "NotFoundError":
      return "找不到所选麦克风，请检查连接或切换到系统默认设备。";
    case "NotReadableError":
      return "无法读取麦克风，请检查设备是否被占用。";
    default:
      return error.message;
  }
}

function Recording({ session, ...props }: { session: AudioSession } & Omit<WorkbenchProps, "source">) {
  const player = useWindowPlayer(session);
  return <AudioWorkbench source={session.history} realtime={false} transport player={player} {...props} />;
}

function Stats({
  session,
  settings,
  live,
}: {
  session: AudioSession;
  settings: MediaTrackSettings;
  live: boolean;
}) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => refresh((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [live]);
  const { start, end, format } = session.history;
  const enabled = [
    settings.autoGainControl && "自动增益",
    settings.noiseSuppression && "降噪",
    settings.echoCancellation && "回声消除",
  ].filter(Boolean);
  const unknown = [settings.autoGainControl, settings.noiseSuppression, settings.echoCancellation].includes(
    undefined,
  );
  return (
    <div className="telemetry">
      <span>{live ? "采集中" : "已停止"}</span>
      <span>分析 {format.sampleRate / 1000} kHz</span>
      {settings.sampleRate && <span>输入 {settings.sampleRate / 1000} kHz</span>}
      <span>
        {enabled.length
          ? "仍启用 " + enabled.join("、")
          : unknown
            ? "浏览器未报告全部音频处理设置"
            : "自动增益、降噪及回声消除已关闭"}
      </span>
      <span>
        采集缓存 {(end - start).toFixed(1)} s · {(session.bytes / 2 ** 20).toFixed(1)} MiB
      </span>
      <span>丢样 {session.droppedSamples}</span>
    </div>
  );
}

export function MicrophoneLab() {
  const { settings, panel, resetBand } = useAnalysisParameters();
  const [devices, list] = useState<MediaDeviceInfo[]>([]);
  const [device, select] = useState("default");
  const [status, set] = useState<"demo" | "waiting" | "live" | "stopped">("demo");
  const [error, fail] = useState("");
  const [monitor, listen] = useState(false);
  const [speaker] = useState(() => new LiveAudioPlayer({ workletURL }));
  const generation = useRef(0);
  const [capture] = useState(
    () =>
      new MicrophoneCapture({
        workletURL,
        onFrame: (frame) => {
          if (speaker.state === "running") speaker.push(frame);
        },
        onError: (err) => {
          stop();
          fail(message(err));
        },
      }),
  );
  const live = status === "live";
  const waiting = status === "waiting";
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const inputs = await capture.devices().catch(() => []);
      if (!cancelled) list(inputs.filter((d) => d.deviceId && d.deviceId !== "default"));
    };
    void refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener("devicechange", refresh);
    };
  }, [capture, status]);
  useEffect(() => {
    const close = () => {
      generation.current++;
      speaker.stop();
      capture.dispose();
    };
    function leave() {
      close();
      listen(false);
      set("demo");
    }
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      close();
    };
  }, [capture, speaker]);

  function stop() {
    generation.current++;
    speaker.stop();
    listen(false);
    capture.stop();
    set(capture.session ? "stopped" : "demo");
  }
  async function start(id: string) {
    const token = ++generation.current;
    speaker.stop();
    listen(false);
    fail("");
    if (status === "demo") resetBand();
    set("waiting");
    try {
      if (id === "default") await capture.start();
      else await capture.switchDevice(id);
      if (token === generation.current) set("live");
    } catch (e) {
      if (token !== generation.current) return;
      stop();
      fail(message(e));
    }
  }
  async function toggleMonitor() {
    if (monitor) {
      speaker.stop();
      listen(false);
      return;
    }
    const token = generation.current;
    try {
      await speaker.start();
      if (token === generation.current) listen(true);
    } catch (e) {
      if (token === generation.current) fail(message(e));
    }
  }
  const session = capture.session;
  const limit = (session?.history.format.sampleRate ?? 48000) / 2;
  const { fields, display } = panel(limit, status === "demo" ? 1200 : limit);
  const { toggle, content } = useAnalysisPanel(fields, 1159);
  const analysis = session && { session, settings };
  return (
    <>
      <div className="ma-controls mic-controls">
        <IconButton
          label={waiting ? "取消请求" : live ? "停止采集" : "开启麦克风"}
          variant={live ? "primary" : "ghost"}
          onClick={() => (live || waiting ? stop() : void start(device))}
        >
          {waiting ? <X /> : live ? <Square fill="currentColor" /> : <Mic />}
        </IconButton>
        <Select
          label="输入设备"
          className="ma-line"
          value={device}
          disabled={waiting}
          options={[
            { value: "default", label: "系统默认麦克风" },
            ...devices.map((d, i) => ({ value: d.deviceId, label: d.label || "麦克风 " + (i + 1) })),
          ]}
          onValueChange={(v) => {
            select(v);
            if (live) void start(v);
          }}
        />
        {live && (
          <>
            <IconButton
              label={monitor ? "关闭麦克风返听" : "开启麦克风返听"}
              selected={monitor}
              aria-pressed={monitor}
              onClick={toggleMonitor}
            >
              <Headphones />
            </IconButton>
            <small>返听请佩戴耳机，避免啸叫</small>
          </>
        )}
        {waiting && <span role="status">正在请求麦克风…</span>}
        {session && !waiting && (
          <IconButton
            label="返回示例曲"
            onClick={() => {
              stop();
              capture.dispose();
              fail("");
              resetBand();
              set("demo");
            }}
          >
            <Music2 />
          </IconButton>
        )}
        {toggle}
      </div>
      <div className="lab-body">
        <div className="mic-plots">
          {error && <p role="alert">{error}</p>}
          {status === "demo" ? (
            <Live analysis={{ settings, display }} />
          ) : (
            !waiting &&
            session && (
              <>
                {live ? (
                  <AudioWorkbench
                    source={session.history}
                    realtime
                    seconds={10}
                    {...display}
                    analysis={analysis}
                  />
                ) : (
                  <Recording session={session} {...display} analysis={analysis} />
                )}
                <Stats session={session} settings={capture.trackSettings!} live={live} />
              </>
            )
          )}
        </div>
        {content}
      </div>
    </>
  );
}
