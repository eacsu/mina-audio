import { analyze, type AudioView } from "@eacsu/mina-audio/core";

export const songTitle = "斯卡布罗集市 · D 多利亚";
export const rate = 24000;

// Traditional melody, transposed from the Dupont Music Circle E Dorian transcription.
// https://abcnotation.com/tunePage?a=dmc.lizmilner.com%2Fviewabc.vbhtml%3Ffile%3DScarborough+Fair%2F0002
export function createMelody(sampleRate: number, semitones = 0, speed = 1) {
  const tonic = 62 + semitones; // D4 before transposition
  const dorian = [0, 2, 3, 5, 7, 9, 10];
  const beatsPerMinute = 112;
  // Zero-based scale degrees relative to D4. Negative degrees descend into the lower octave.
  // Ties in the score are combined into single notes. Null denotes a rest.
  const melody: readonly (readonly [degree: number | null, beats: number])[] = [
    [0, 2],
    [0, 1],
    [4, 1],
    [4, 1],
    [4, 1],
    [1, 1.5],
    [2, 0.5],
    [1, 1],
    [0, 3],
    [null, 1],
    [4, 1],
    [6, 1],
    [7, 2],
    [6, 1],
    [4, 1],
    [5, 1],
    [3, 1],
    [4, 4],
    [null, 1],
    [7, 1],
    [7, 2],
    [7, 1],
    [6, 2],
    [4, 0.5],
    [4, 0.5],
    [4, 1],
    [3, 1],
    [2, 1],
    [1, 1],
    [-1, 4],
    [null, 1],
    [0, 2],
    [4, 1],
    [3, 2],
    [2, 1],
    [1, 1],
    [0, 1],
    [-1, 1],
    [0, 5],
    [null, 1],
  ];
  const samplesPerBeat = (sampleRate * 60) / (beatsPerMinute * speed);
  const length = Math.round(melody.reduce((sum, [, beats]) => sum + beats, 0) * samplesPerBeat);
  const notes: { midi: number; start: number; end: number; phaseStep: number; attack: number; release: number }[] = [];
  let elapsedBeats = 0;
  for (const [degree, beats] of melody) {
    const start = Math.round(elapsedBeats * samplesPerBeat);
    elapsedBeats += beats;
    if (degree === null) continue;
    const end = Math.round(elapsedBeats * samplesPerBeat);
    const octave = Math.floor(degree / dorian.length);
    const midi = tonic + octave * 12 + dorian[degree - octave * dorian.length];
    const phaseStep = (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12)) / sampleRate;
    const attack = Math.round(sampleRate * 0.025);
    const release = Math.round(sampleRate * (beats >= 3 ? 0.13 : 0.065));
    notes.push({ midi, start, end, phaseStep, attack, release });
  }
  // Compute phase relative to each note, even across packet and loop boundaries.
  function render(from: number, output: Float32Array | Int16Array) {
    const amplitude = output instanceof Int16Array ? 0.24 * 32767 : 0.24;
    output.fill(0);
    for (let origin = -(from % length); origin < output.length; origin += length) {
      for (const note of notes) {
        const start = origin + note.start;
        const end = origin + note.end;
        if (end <= 0) continue;
        if (start >= output.length) break;
        for (let i = Math.max(start, 0); i < Math.min(output.length, end); i++) {
          const fade = Math.min(1, (i - start) / note.attack, (end - 1 - i) / note.release);
          const envelope = 0.5 - 0.5 * Math.cos(Math.PI * fade);
          output[i] = amplitude * envelope * Math.sin((i - start) * note.phaseStep);
        }
      }
    }
  }
  return { length, render, notes };
}

const original = createMelody(rate);
export const song = new Float32Array(original.length);
original.render(0, song);
export const songDuration = song.length / rate;
export const songFile = wav(song);

let cachedView: AudioView | undefined;
export function songView() {
  return (cachedView ??= analyze(song, { sampleRate: rate }));
}

// Each rest in the score starts a new phrase.
interface Note {
  start: number;
  end: number;
  text: string;
}
export const phrases: { start: number; end: number; notes: Note[] }[] = [];
const pitchNames = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
for (const { start, end, midi } of original.notes) {
  const pitch = pitchNames[midi % 12] + (Math.floor(midi / 12) - 1);
  const note = { start: start / rate, end: end / rate, text: pitch };
  const last = phrases.at(-1);
  if (last && last.end === note.start) {
    last.end = note.end;
    last.notes.push(note);
  } else {
    phrases.push({ start: note.start, end: note.end, notes: [note] });
  }
}

export function wav(samples: Float32Array) {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  function ascii(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  }
  ascii(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, bytes.byteLength - 44, true);
  samples.forEach((x, i) =>
    view.setInt16(44 + i * 2, Math.round(Math.min(1, Math.max(-1, x)) * 32767), true),
  );
  return new Blob([bytes], { type: "audio/wav" });
}
