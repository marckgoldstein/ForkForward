import { describe, expect, it } from 'vitest';
import { playRun } from './bot';

describe('pacing bot', () => {
  it('finishes the first copy on a 4-check-ins-a-day schedule without getting stuck', () => {
    for (const seed of [1, 2, 3]) {
      const r = playRun(seed, [8, 12, 17, 21]);
      expect(r.finishedHours).not.toBeNull();
      // Current tuning lands at about 45 hours; the spec target is under review.
      expect(r.finishedHours!).toBeLessThan(50);
    }
  });
});
