import { useState, useRef, type HTMLAttributes } from "react";
import { Button, Select } from "@eacsu/mina-ui";
import { FileAudio, FolderOpen } from "lucide-react";
import { songTitle } from "./signals";
export type Input = File | "scarborough";

export function useAudioDrop(pick: (value: File) => void) {
  const [over, drag] = useState(false);
  const drop: HTMLAttributes<HTMLElement> & { "data-over": boolean } = {
    "data-over": over,
    onDragOver(e) {
      e.preventDefault();
      drag(true);
    },
    onDragLeave(e) {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) drag(false);
    },
    onDrop(e) {
      e.preventDefault();
      drag(false);
      const file = e.dataTransfer.files[0];
      if (file) pick(file);
    },
  };
  return { over, drop };
}

export function SourceBar({
  input,
  pick,
  over,
  channels,
  channel,
  setChannel,
  offline,
}: {
  input: Input;
  pick: (value: Input) => void;
  over: boolean;
  channels?: number;
  channel?: number | "mix";
  setChannel?: (v: number | "mix") => void;
  offline?: boolean;
}) {
  const uploader = useRef<HTMLInputElement>(null);
  return (
    <div className="source-bar">
      <FileAudio size={18} />
      {input === "scarborough" ? (
        <span className="song-title">{songTitle}</span>
      ) : (
        <Select
          className="ma-line"
          label="音频来源"
          options={[
            { value: "file", label: input.name },
            { value: "scarborough", label: songTitle },
          ]}
          value="file"
          onValueChange={(v) => {
            if (v === "scarborough") pick("scarborough");
          }}
        />
      )}
      {channels !== undefined && channels > 1 && (
        <Select
          className="ma-line"
          label="声道"
          options={[
            { value: "mix", label: "混音" },
            ...Array.from({ length: channels }, (_, i) => ({
              value: String(i),
              label: "声道 " + (i + 1),
            })),
          ]}
          value={String(channel)}
          onValueChange={(v) => setChannel?.(v === "mix" ? v : +v)}
        />
      )}
      <input
        hidden
        ref={uploader}
        type="file"
        accept={offline ? "audio/*" : ".wav,.flac,.mp3"}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) pick(file);
          e.target.value = "";
        }}
      />
      <Button
        data-ma-playback-space=""
        onClick={() => uploader.current?.click()}
        onKeyUp={(event) => {
          // While replacing the audio, the player may be unmounted on keydown.
          if (event.key === " ") event.preventDefault();
        }}
      >
        <FolderOpen size={16} /> 打开音频
      </Button>
      <span>{over ? "松开以分析" : offline ? "可拖入本地音频" : "可拖入 WAV、FLAC 或 MP3"}</span>
    </div>
  );
}
