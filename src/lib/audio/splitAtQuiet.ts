const WINDOW_SEC = 30; // the most Whisper hears at once
const SEARCH_SEC = 10;
const FRAME_SEC = 0.2;

/**
 * Cut audio into pieces of at most 30 s, each cut at the quietest moment of the window's last
 * 10 s. Overlapping pieces instead makes the library guess how to join the texts, which drops,
 * repeats or blends sentences.
 */
export function splitAtQuiet(samples: Float32Array, sampleRate: number): Float32Array[] {
  const max = WINDOW_SEC * sampleRate;
  const frame = Math.round(FRAME_SEC * sampleRate);
  const pieces: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > max) {
    let cut = start + max;
    let quietest = Infinity;
    for (let f = start + max - SEARCH_SEC * sampleRate; f + frame <= start + max; f += frame / 2) {
      let energy = 0;
      for (let i = f; i < f + frame; i++) energy += samples[i] * samples[i];
      // `<=` keeps the latest of equals, so digital silence does not add needless pieces.
      if (energy <= quietest) {
        quietest = energy;
        cut = f + frame / 2;
      }
    }
    pieces.push(samples.subarray(start, cut));
    start = cut;
  }
  pieces.push(samples.subarray(start));
  return pieces;
}
