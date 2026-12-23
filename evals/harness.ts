// Runs inside the browser so evals go through the app's own code, workers and models.
import { runCaptureEnd } from '@/services/capture/runCaptureEnd';
import { transcribeWithLocalWhisper } from '@/hooks/useBackgroundTranscription';
import { transcribeFloat32Parallel } from '@/services/ai/client/localWhisper';
import { scrubPII, type PipelineDtype } from '@/services/ai/client/privacyFilter';
import { encodeOpusWebm } from '@/lib/audio/opusEncoder';
import { detectRegexPII } from '@/lib/pii/regexPII';
import { applySpans, mergeSpans, type PIISpan } from '@/lib/pii/scrubSpans';
import { defaultAppData } from '@/schemas';
import type { Scrubbed } from './score';

async function fetchAudio(path: string): Promise<Blob> {
  const res = await fetch(path);
  if (!res.ok || res.headers.get('Content-Type')?.startsWith('text/html')) {
    throw new Error(`${path} is missing. Run: npm run eval:audio`);
  }
  return res.blob();
}

/** Same steps as usePrivacyFilter: the pattern pass, then the model on top of it. */
async function scrub(text: string): Promise<Scrubbed> {
  const quick = detectRegexPII(text);
  const { spans } = await scrubPII(text);
  return {
    quick: applySpans(text, quick).scrubbed,
    deep: applySpans(text, mergeSpans(quick, spans)).scrubbed,
  };
}

const harness = {
  /** Load the model in every worker the app may use, so no visit's time includes a download. */
  async warmUp(model: string) {
    const silence = () => new Float32Array(16_000);
    await transcribeFloat32Parallel([silence()], model);
    await transcribeFloat32Parallel([silence(), silence(), silence()], model);
    await scrubPII('warm up');
  },

  /** Pattern pass plus one model, or patterns alone when `model` is null. */
  async scanText(text: string, model: string | null, dtype: PipelineDtype): Promise<PIISpan[]> {
    const quick = detectRegexPII(text);
    if (!model) return quick;
    return mergeSpans(quick, (await scrubPII(text, undefined, model, dtype)).spans);
  },

  async runVisit(id: string, model: string, script: string) {
    const audio = await fetchAudio(`/evals/audio/${id}.webm`);
    const started = performance.now();
    const capture = await runCaptureEnd({
      clips: [{ id, index: 0, durationSec: 0, status: 'ready', createdAt: 0, updatedAt: 0 }],
      loadAudio: async () => audio,
      silenceDetection: defaultAppData().settings.audio.silenceDetection,
    });
    if (!capture.silenced || capture.trimFailures) throw new Error(`${id}: silence removal failed`);
    const result = await transcribeWithLocalWhisper(capture.silenced, undefined, undefined, model);
    if (!result.ok) throw new Error(`${id}: ${result.error}`);
    const seconds = (performance.now() - started) / 1000;
    return {
      seconds,
      transcript: result.text,
      scrubbed: await scrub(result.text),
      scrubbedScript: await scrub(script),
    };
  },

  /** Mix room noise into a spoken visit and encode it the way recordings are; returns base64. */
  async encodeAudio(id: string, room: string, otherIds: string[]): Promise<string> {
    const ctx = new AudioContext({ sampleRate: 48_000 });
    const decode = async (name: string) => {
      const wav = await fetchAudio(`/node_modules/.cache/ptscribe/eval-wav/${name}.wav`);
      return (await ctx.decodeAudioData(await wav.arrayBuffer())).getChannelData(0);
    };
    const samples = await decode(id);
    const noisy = room === 'noisy';
    // Several voices at once, so the background is chatter and not a second transcript.
    const babble = noisy ? await Promise.all(otherIds.map(decode)) : [];
    const noiseLevel = noisy ? 0.02 : 0.002;
    let seed = 1; // fixed, so regenerating gives the same noise
    for (let i = 0; i < samples.length; i++) {
      seed = (seed * 48271) % 2147483647;
      samples[i] += (seed / 1073741823.5 - 1) * noiseLevel;
      for (const voice of babble) samples[i] += voice[i % voice.length] * 0.06;
    }
    const { blob, ok } = await encodeOpusWebm(samples, 48_000);
    if (!ok || !blob.type.includes('webm')) throw new Error(`${id}: Opus encoding failed`);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  },
};

declare global {
  interface Window {
    evalHarness: typeof harness;
  }
}
window.evalHarness = harness;
