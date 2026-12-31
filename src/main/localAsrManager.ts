import { app } from 'electron';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalAsrStatus } from '../shared/types';

interface SherpaOfflineStream {
  acceptWaveform: (wave: { sampleRate: number; samples: Float32Array }) => void;
}

interface SherpaOfflineRecognizer {
  createStream: () => SherpaOfflineStream;
  decode: (stream: SherpaOfflineStream) => void;
  getResult: (stream: SherpaOfflineStream) => { text?: string };
}

interface SherpaModule {
  OfflineRecognizer: new (config: Record<string, unknown>) => SherpaOfflineRecognizer;
}

function decodePcm16Wav(arrayBuffer: ArrayBuffer): { sampleRate: number; samples: Float32Array } {
  const view = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 44) {
    throw new Error('音频数据过短，请重新录制。');
  }

  // Verify RIFF header
  const riff = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3)
  );
  if (riff !== 'RIFF') {
    throw new Error('本地离线识别仅支持 16kHz WAV 录音格式。');
  }

  let sampleRate = 16000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataOffset = 44;
  let dataLength = arrayBuffer.byteLength - 44;

  // Walk RIFF chunks cleanly in case extra metadata chunks exist
  let offset = 12;
  while (offset + 8 <= arrayBuffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      numChannels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataLength = Math.min(size, arrayBuffer.byteLength - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }

  if (bitsPerSample !== 16) {
    throw new Error(`不支持的 WAV 位深 (${bitsPerSample}-bit)，需要 16-bit PCM。`);
  }

  const totalFrames = Math.floor(dataLength / (2 * Math.max(1, numChannels)));
  const samples = new Float32Array(totalFrames);
  let pos = dataOffset;
  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      sum += view.getInt16(pos, true) / 32768;
      pos += 2;
    }
    samples[i] = sum / numChannels;
  }

  return { sampleRate, samples };
}

export class LocalAsrManager {
  private recognizer: SherpaOfflineRecognizer | null = null;
  private loadingPromise: Promise<SherpaOfflineRecognizer> | null = null;
  private readonly modelDir: string;

  constructor(customModelDir?: string) {
    if (customModelDir) {
      this.modelDir = customModelDir;
    } else if (app.isPackaged) {
      this.modelDir = path.join(process.resourcesPath, 'asr-models', 'sense-voice');
    } else {
      this.modelDir = path.join(app.getAppPath(), 'resources', 'asr-models', 'sense-voice');
    }
  }

  getStatus(): LocalAsrStatus {
    const modelPath = path.join(this.modelDir, 'model.int8.onnx');
    const tokensPath = path.join(this.modelDir, 'tokens.txt');
    const ready = existsSync(modelPath) && existsSync(tokensPath);
    return {
      ready,
      modelDir: this.modelDir,
      engine: 'SenseVoiceSmall (int8 CPU 离线引擎)',
      message: ready
        ? this.recognizer
          ? '内置离线语音引擎已加载就绪（纯 CPU，零 AI API 消耗）'
          : '内置离线语音模型文件完整，首次录音时自动秒级加载'
        : `未找到内置语音模型文件：${this.modelDir}`
    };
  }

  private async ensureRecognizer(): Promise<SherpaOfflineRecognizer> {
    if (this.recognizer) return this.recognizer;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      const modelPath = path.join(this.modelDir, 'model.int8.onnx');
      const tokensPath = path.join(this.modelDir, 'tokens.txt');
      if (!existsSync(modelPath) || !existsSync(tokensPath)) {
        throw new Error(`未找到内置离线语音模型（${modelPath}），请检查资源目录。`);
      }

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sherpa = require('sherpa-onnx-node') as SherpaModule;
      const numThreads = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2) || 2));
      const rec = new sherpa.OfflineRecognizer({
        featConfig: {
          sampleRate: 16000,
          featureDim: 80
        },
        modelConfig: {
          senseVoice: {
            model: modelPath,
            language: '', // auto-detect zh/en mixed speech
            useInverseTextNormalization: 1
          },
          tokens: tokensPath,
          numThreads,
          provider: 'cpu',
          debug: 0
        }
      });
      this.recognizer = rec;
      return rec;
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  async transcribeWav(audioBuffer: ArrayBuffer): Promise<string> {
    const { sampleRate, samples } = decodePcm16Wav(audioBuffer);
    if (samples.length < sampleRate * 0.25) {
      return '';
    }

    // Check RMS energy so pure silence doesn't hallucinate random punctuation
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / samples.length);
    if (rms < 0.0025) {
      return '';
    }

    const rec = await this.ensureRecognizer();
    const stream = rec.createStream();
    stream.acceptWaveform({ sampleRate, samples });
    rec.decode(stream);
    const result = rec.getResult(stream);
    return (result?.text ?? '').replace(/\s+/g, ' ').trim();
  }
}
