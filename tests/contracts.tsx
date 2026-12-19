import { Spectrogram, Waveform, AudioScope } from "@eacsu/mina-audio";
import { AudioHistory } from "@eacsu/mina-audio/core";
import { LiveAudioPlayer, AudioPreview } from "@eacsu/mina-audio/playback";
import { AudioWorkbench } from "@eacsu/mina-audio/workbench";
const history = new AudioHistory({ sampleRate: 48000 });
const audio = <AudioWorkbench source={history} scale="mel" />;
const live = new LiveAudioPlayer();
// @ts-expect-error 无采样率
history.append({ samples: new Float32Array(0), start: 0 });

import { createAudioSession, openAudioStream } from "@eacsu/mina-audio/stream";
import { createTransform } from "@eacsu/mina-audio/wasm";
import { useWindowPlayer, PlaybackControls } from "@eacsu/mina-audio/playback";
import { AudioComparison, AudioMonitor } from "@eacsu/mina-audio/workbench";
const tracks = [
  { source: history, label: "A" },
  { source: history, label: "B" },
] as const;
const compare = <AudioComparison tracks={tracks} />;
const monitor = <AudioMonitor tracks={tracks} focus={0} onFocusChange={() => {}} />;
function FileControl({ file }: { file: Awaited<ReturnType<typeof openAudioStream>> }) {
  return <PlaybackControls player={useWindowPlayer(file)} />;
}
const transform = createTransform({ sampleRate: 16000 }, "js");
// @ts-expect-error 频率轴不是分析参数
createAudioSession({ sampleRate: 16000, scale: "log" });

import { AudioAnalysisDialog } from "@eacsu/mina-audio/workbench";
import { AudioPlayer, useAudioPlayer } from "@eacsu/mina-audio/playback";
import { audition } from "@eacsu/mina-audio";
function Analysis({ file }: { file: File }) {
  const player = useAudioPlayer(file);
  return (
    <>
      {player.media}
      <AudioPlayer src={file} analysis={false} />
      <AudioPreview src={file} analysis />
      <Spectrogram source={history} scale="speech" palette={audition} />
      <AudioAnalysisDialog src={file} player={player} open onOpenChange={() => {}} />
    </>
  );
}
