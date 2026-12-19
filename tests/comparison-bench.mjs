// Run inside the benchmark's isolated same-origin Chromium page.
export async function compareRates() {
  const { createAudioSession, MicrophoneCapture } = await import("/stream.js");
  const packets = [];
  const mic = new MicrophoneCapture({
    outputSampleRate: 16000,
    format: "pcm16",
    channels: 1,
    packetSamples: 1600,
    onPacket: (p) => packets.push(p),
  });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    await mic.start();
    await sleep(450);
    await mic.pause();
    await mic.flush();
    const n = packets.length;
    await sleep(220);
    if (!mic.paused || n === 0 || packets.length !== n) throw Error("暂停期间产生数据或麦克风未输出");
    await mic.resume();
    await sleep(345);
    await mic.stopAndFlush();
    let cursor = 0;
    for (const p of packets) {
      if (
        !(p.samples instanceof Int16Array) ||
        p.startSample !== cursor ||
        p.sampleRate !== 16000 ||
        p.samples.length > 1600
      )
        throw Error("采集输出格式或时间戳不正确");
      cursor += p.samples.length;
    }
    if (packets.length <= n + 1 || !packets.at(-1).final || packets.filter((p) => p.final).length !== 1)
      throw Error("尾包不完整");
  } finally {
    mic.dispose();
  }
  const reports = [];
  for (const sampleRate of [16000, 24000, 48000]) {
    const sessions = await Promise.all(
      [0, 1].map(() =>
        createAudioSession({ sampleRate, replay: "int16", backend: "wasm", analysisPolicy: "lossless" }),
      ),
    );
    const samples = Int16Array.from({ length: sampleRate / 10 }, (_, i) => Math.sin(i * 0.15) * 12000);
    const allocated = sessions.reduce((sum, s) => sum + s.bytes, 0);
    const begin = performance.now();
    let dispatch = 0,
      maxQueued = 0;
    for (let n = 0; n < 1250; n++) {
      const before = performance.now();
      const jobs = sessions.map((s) => s.appendPCM({ samples, sampleRate, startSample: n * samples.length }));
      dispatch += performance.now() - before;
      maxQueued = Math.max(maxQueued, ...sessions.map((s) => s.queuedSeconds));
      await Promise.all(jobs);
    }
    const elapsed = performance.now() - begin;
    const bytes = sessions.reduce((sum, s) => sum + s.bytes, 0);
    if (
      bytes !== allocated ||
      sessions.some((s) => s.droppedSamples || s.history.gaps || s.pcmStart !== 5 || s.pcmEnd !== 125)
    )
      throw Error("双轨回听范围或队列异常");
    reports.push({
      sampleRate,
      dualRealtime: Math.round(125000 / elapsed),
      dispatchMsPerPair: dispatch / 1250,
      maxQueued,
      MiB: bytes / 2 ** 20,
    });
    sessions.forEach((s) => s.dispose());
  }
  return reports;
}
