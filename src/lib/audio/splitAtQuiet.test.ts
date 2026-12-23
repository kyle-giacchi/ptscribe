import { describe, expect, it } from 'vitest';
import { splitAtQuiet } from './splitAtQuiet';

const RATE = 1000;
const loud = (sec: number) => new Float32Array(sec * RATE).fill(0.5);

describe('splitAtQuiet', () => {
  it('keeps audio of up to 30 s whole', () => {
    expect(splitAtQuiet(loud(30), RATE)).toEqual([loud(30)]);
  });

  it('cuts inside the pause, losing and repeating nothing', () => {
    const audio = loud(50);
    audio.fill(0, 24 * RATE, 25 * RATE);
    const pieces = splitAtQuiet(audio, RATE);
    expect(pieces).toHaveLength(2);
    expect(pieces[0].length).toBeGreaterThan(24 * RATE);
    expect(pieces[0].length).toBeLessThan(25 * RATE);
    expect(pieces[0].length + pieces[1].length).toBe(audio.length);
  });

  it('never exceeds 30 s when there is no pause', () => {
    const pieces = splitAtQuiet(loud(95), RATE);
    expect(Math.max(...pieces.map((p) => p.length))).toBeLessThanOrEqual(30 * RATE);
    expect(pieces.reduce((n, p) => n + p.length, 0)).toBe(95 * RATE);
  });
});
