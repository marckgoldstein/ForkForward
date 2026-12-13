import { describe, expect, it } from 'vitest';
import { playRun } from './bot';

describe('pacing bot', () => {
  it('finishes the first copy on a 4-check-ins-a-day schedule without getting stuck', () => {
    for (const seed of [1, 2, 3]) {
      const r = playRun(seed, [8, 12, 17, 21]);
      expect(r.finishedHours).not.toBeNull();
      // Spec target: 40 to 48 hours on 4 check-ins a day.
      expect(r.finishedHours!).toBeLessThan(50);
    }
  });
});
