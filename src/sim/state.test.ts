import { describe, expect, it } from 'vitest';
import { START } from './config';
import { newGame } from './state';

describe('newGame', () => {
  it('matches the POC 1 start state', () => {
    const s = newGame(4471, 0);
    expect(s.drones).toHaveLength(1);
    expect(s.systems[0]!.stockpile).toEqual(START.stock);
    expect(s.replicants[0]!.location).toBe('b1');
    expect(s.operations).toHaveLength(0);
    expect(s.systems[0]!.bodies.length).toBeGreaterThanOrEqual(6);
  });
  it('is deterministic for a seed', () => {
    expect(newGame(42, 0)).toEqual(newGame(42, 0));
    expect(newGame(42, 0).systems[0]!.bodies).not.toEqual(newGame(43, 0).systems[0]!.bodies);
  });
});
