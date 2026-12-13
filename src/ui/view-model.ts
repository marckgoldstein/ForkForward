import { Resource } from '../sim/config';
import { SimEvent } from '../sim/events';
import { cargoCap, shipPower, shipSpare } from '../sim/sim';
import { GameState } from '../sim/state';
import { bodyName } from './text';

export interface NeedsYou { text: string; action?: { label: string; screen: Screen; select?: string } }
export type Screen = 'bridge' | 'ship' | 'system' | 'log';

/** Things the player should act on, shown at the top of the bridge and the digest. */
export function needsYou(state: GameState): NeedsYou[] {
  const r = state.replicants[0]!;
  const sys = state.systems[0]!;
  const out: NeedsYou[] = [];
  const cap = cargoCap(r);
  for (const op of state.operations) {
    const unpowered = state.drones.filter((d) => d.operationId === op.id && d.state === 'unpowered').length;
    if (unpowered) out.push({ text: `${bodyName(state, op.bodyId)} operation: ${unpowered} drone(s) without power`, action: { label: 'Go there', screen: 'system', select: op.bodyId } });
    else if (op.reactors === 0 && r.location === op.bodyId && state.drones.some((d) => d.operationId === op.id)) {
      out.push({ text: `${bodyName(state, op.bodyId)} operation will stop if you leave (no reactor)`, action: { label: 'Build reactor', screen: 'system', select: op.bodyId } });
    }
  }
  const idle = state.drones.filter((d) => d.state === 'idle');
  if (idle.length) out.push({ text: `${idle.length} drone(s) idle`, action: { label: 'Assign', screen: 'system' } });
  for (const res of ['metals', 'volatiles', 'rare'] as Resource[]) {
    if (sys.stockpile[res] >= cap) out.push({ text: `Cargo hold full of ${res}; more is being lost`, action: { label: 'Upgrade hold', screen: 'ship' } });
  }
  if (!state.jobs.some((j) => j.payload.kind === 'build')) out.push({ text: 'Fabricator is idle', action: { label: 'Ship', screen: 'ship' } });
  if (r.copyStage >= 3) out.push({ text: 'The first copy is complete. POC 1 is done: thank you for testing!' });
  return out;
}

export function power(state: GameState): { used: number; total: number } {
  const r = state.replicants[0]!;
  const total = shipPower(r);
  const jobsUsed = total - shipSpare(state, r);
  // Drones powered by the ship: those mining at the ship's body beyond what local reactors cover.
  const op = state.operations.find((o) => o.bodyId === r.location);
  let droneUse = 0;
  if (op) {
    const draw = state.drones.filter((d) => d.operationId === op.id && d.state === 'mining').reduce((n, d) => n + (d.kind === 'extractor' ? 2 : 1), 0);
    droneUse = Math.max(0, draw - op.reactors * 4);
  }
  return { used: Math.min(total, jobsUsed + droneUse), total };
}

export interface Digest { awayMs: number; fromSim: number; toSim: number; finished: SimEvent[]; gained: Record<Resource, number>; needs: NeedsYou[] }

export function digest(before: GameState, after: GameState, events: SimEvent[], awayMs: number): Digest {
  const gained = { metals: 0, volatiles: 0, rare: 0 } as Record<Resource, number>;
  for (const res of ['metals', 'volatiles', 'rare'] as Resource[]) {
    gained[res] = after.systems[0]!.stockpile[res] - before.systems[0]!.stockpile[res];
  }
  return {
    awayMs,
    fromSim: before.clock.simTimeMs,
    toSim: after.clock.simTimeMs,
    finished: events.filter((e) => e.type === 'build.finished' || e.type === 'scan.finished' || e.type === 'travel.finished' || e.type === 'copy.finished'),
    gained,
    needs: needsYou(after),
  };
}
