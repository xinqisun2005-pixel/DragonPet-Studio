import fs from 'node:fs';
import path from 'node:path';

const OUT_WAV = 'D:\\agent\\opencode\\demo-video\\assets\\bgm-sfx.wav';
const SR = 48000;
const DURATION = 80; // 80 seconds
const TOTAL = SR * DURATION;

const left = new Float32Array(TOTAL);
const right = new Float32Array(TOTAL);

function midiToHz(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

// Warm Rhodes / soft FM electric-piano voice
function addSoftNote(startSec, durSec, midi, vol, pan = 0) {
  const startIdx = Math.max(0, Math.floor(startSec * SR));
  const endIdx = Math.min(TOTAL, Math.floor((startSec + durSec) * SR));
  const hz = midiToHz(midi);
  const lGain = vol * Math.cos(((pan + 1) * Math.PI) / 4);
  const rGain = vol * Math.sin(((pan + 1) * Math.PI) / 4);
  const attack = Math.min(0.035, durSec * 0.15);

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SR;
    const env =
      t < attack
        ? t / attack
        : Math.exp(-((t - attack) / (durSec * 0.48))) * Math.min(1, (durSec - t) / 0.08);
    const fundamental = Math.sin(2 * Math.PI * hz * t);
    const harmonic2 = 0.22 * Math.sin(2 * Math.PI * hz * 2 * t) * Math.exp(-t * 2.8);
    const harmonic3 = 0.06 * Math.sin(2 * Math.PI * hz * 3 * t) * Math.exp(-t * 4.5);
    const s = (fundamental + harmonic2 + harmonic3) * env;
    left[i] += s * lGain;
    right[i] += s * rGain;
  }
}

// Warm airy pad chord
function addPadChord(startSec, durSec, midis, vol) {
  const startIdx = Math.max(0, Math.floor(startSec * SR));
  const endIdx = Math.min(TOTAL, Math.floor((startSec + durSec) * SR));
  const freqs = midis.map(midiToHz);
  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SR;
    const env =
      Math.min(1, t / 0.65) * Math.min(1, (durSec - t) / 0.75) * (0.86 + 0.14 * Math.sin(2 * Math.PI * 0.5 * t));
    let sl = 0;
    let sr = 0;
    for (let k = 0; k < freqs.length; k++) {
      const f = freqs[k];
      sl += Math.sin(2 * Math.PI * (f * 0.9992) * t + k * 0.7);
      sr += Math.sin(2 * Math.PI * (f * 1.0008) * t + k * 1.1);
    }
    const norm = (vol / freqs.length) * env;
    left[i] += sl * norm;
    right[i] += sr * norm;
  }
}

// Soft tactile mechanical UI click
function addClick(atSec, pitch = 920, vol = 0.16) {
  const startIdx = Math.floor(atSec * SR);
  const len = Math.floor(0.028 * SR);
  for (let i = 0; i < len && startIdx + i < TOTAL; i++) {
    const t = i / SR;
    const env = Math.exp(-t * 170);
    const s = (Math.sin(2 * Math.PI * pitch * t) * 0.65 + Math.sin(2 * Math.PI * pitch * 2.3 * t) * 0.35) * env * vol;
    left[startIdx + i] += s;
    right[startIdx + i] += s;
  }
}

// Crisp filtered ASCII digital sweep for page transitions
function addAsciiSweep(atSec, vol = 0.11) {
  const startIdx = Math.floor(atSec * SR);
  const dur = 0.38;
  const len = Math.floor(dur * SR);
  let lp = 0;
  let seed = Math.floor(atSec * 1000) + 42;
  for (let i = 0; i < len && startIdx + i < TOTAL; i++) {
    const t = i / SR;
    seed = (seed * 16807) % 2147483647;
    const white = ((seed - 1) / 2147483646) * 2 - 1;
    const env = Math.sin((t / dur) * Math.PI) * Math.exp(-t * 1.8);
    const alpha = 0.08 + 0.14 * Math.sin((t / dur) * Math.PI);
    lp += alpha * (white - lp);
    const tone = Math.sin(2 * Math.PI * (240 + 480 * (t / dur)) * t) * 0.25;
    const s = (lp * 0.85 + tone) * env * vol;
    left[startIdx + i] += s * 0.95;
    right[startIdx + i] += s * 1.05;
  }
}

// Pleasant warm two-tone chime (success / approval / reminder)
function addChime(atSec, vol = 0.14) {
  addSoftNote(atSec, 0.45, 76, vol, -0.15); // E5
  addSoftNote(atSec + 0.08, 0.65, 83, vol * 0.95, 0.18); // B5
}

// Subtle low guardrail block pulse
function addBlockPulse(atSec, vol = 0.16) {
  addSoftNote(atSec, 0.16, 48, vol, 0);
  addSoftNote(atSec + 0.11, 0.22, 43, vol * 0.9, 0);
}

// 1. Ambient chord progression across 80s (4s per chord, 20 bars)
const progression = [
  [48, 55, 59, 62, 64], // Cmaj9
  [45, 52, 55, 59, 60], // Am9
  [41, 48, 52, 55, 57], // Fmaj9
  [43, 50, 55, 59, 62]  // G6/9
];

const arpPatterns = [
  [64, 67, 71, 74, 76, 74, 71, 67],
  [60, 64, 67, 71, 72, 71, 67, 64],
  [57, 60, 64, 69, 72, 69, 64, 60],
  [59, 62, 67, 71, 74, 71, 67, 62]
];

for (let bar = 0; bar < 20; bar++) {
  const t0 = bar * 4;
  const chord = progression[bar % 4];
  const arp = arpPatterns[bar % 4];

  // Warm pad bed
  addPadChord(t0, 4.15, chord, 0.15);

  // Soft bass root
  addSoftNote(t0, 3.8, chord[0] - 12, 0.11, 0);

  // Delicate Rhodes arpeggio notes (skip on final fade-out bar)
  if (bar < 19) {
    for (let step = 0; step < 8; step++) {
      const noteTime = t0 + step * 0.5;
      const pan = ((step % 4) - 1.5) * 0.22;
      addSoftNote(noteTime, 0.9, arp[step], 0.055, pan);
    }
  }

  // Ultra-subtle soft pulse tick on beats 1, 2, 3, 4 (starts from Act 2, stops in Act 8)
  if (bar >= 2 && bar < 18) {
    for (let beat = 0; beat < 4; beat++) {
      addClick(t0 + beat * 1.0, beat === 0 ? 180 : 1200, beat === 0 ? 0.05 : 0.018);
    }
  }
}

// 2. Synchronized UI & Transition SFX
[7.85, 29.85, 41.85, 53.85, 65.85, 73.85].forEach((t) => addAsciiSweep(t, 0.12));
[11.8, 19.2, 32.8, 36.2, 39.0, 44.2, 57.6, 63.0].forEach((t) => addClick(t, 980, 0.15));
[16.8, 22.4, 49.4, 58.1].forEach((t) => addChime(t, 0.13));
addBlockPulse(60.6, 0.16);

// 3. Master fade-in (0.8s) + fade-out (2.8s) + soft limiter
for (let i = 0; i < TOTAL; i++) {
  const t = i / SR;
  let gain = 1;
  if (t < 0.8) gain = t / 0.8;
  if (t > DURATION - 2.8) gain = Math.max(0, (DURATION - t) / 2.8);
  left[i] = Math.tanh(left[i] * gain * 1.15) * 0.88;
  right[i] = Math.tanh(right[i] * gain * 1.15) * 0.88;
}

// Write 16-bit Stereo WAV
const dataBytes = TOTAL * 4;
const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + dataBytes, 4);
header.write('WAVE', 8);
header.write('fmt ', 12);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20); // PCM
header.writeUInt16LE(2, 22); // Stereo
header.writeUInt32LE(SR, 24);
header.writeUInt32LE(SR * 4, 28);
header.writeUInt16LE(4, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(dataBytes, 40);

const pcm = Buffer.alloc(dataBytes);
for (let i = 0; i < TOTAL; i++) {
  const l = Math.max(-1, Math.min(1, left[i]));
  const r = Math.max(-1, Math.min(1, right[i]));
  pcm.writeInt16LE(Math.round(l * 32767), i * 4);
  pcm.writeInt16LE(Math.round(r * 32767), i * 4 + 2);
}

fs.mkdirSync(path.dirname(OUT_WAV), { recursive: true });
fs.writeFileSync(OUT_WAV, Buffer.concat([header, pcm]));
console.log(`Generated soundtrack: ${OUT_WAV} (${(dataBytes / 1024 / 1024).toFixed(2)} MB)`);
