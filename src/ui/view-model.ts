import { Resource } from '../sim/config';
import { SimEvent } from '../sim/events';
import { shipPower, shipSpare, systemCap } from '../sim/sim';
import { GameState } from '../sim/state';
import { bodyName } from './text';
import { presentDerelict } from '../sim/galaxy';
import { pov } from '../sim/family';
import { Replicant } from '../sim/state';

export interface NeedsYou { text: string; action?: { label: string; screen: Screen; select?: string } }
export type Screen = 'bridge' | 'ship' | 'system' | 'map' | 'family' | 'inbox' | 'research' | 'log';

/** Things the player should act on, shown at the top of the bridge and the digest. */
export function needsYou(state: GameState, r: Replicant = pov(state)): NeedsYou[] {
  const sys = state.systems.find((x) => x.id === r.systemId)!;
  const out: NeedsYou[] = [];
  if (r.transit) return out; // nothing to do between stars but wait
  const cap = systemCap(state, sys);
  for (const op of state.operations.filter((o) => o.systemId === sys.id)) {
    const unpowered = state.drones.filter((d) => d.operationId === op.id && d.state === 'unpowered').length;
    if (unpowered) out.push({ text: `${bodyName(state, op.bodyId)} operation: ${unpowered} drone(s) without power`, action: { label: 'Go there', screen: 'system', select: op.bodyId } });
    else if (op.reactors === 0 && r.location === op.bodyId && state.drones.some((d) => d.operationId === op.id)) {
      out.push({ text: `${bodyName(state, op.bodyId)} operation will stop if you leave (no reactor)`, action: { label: 'Build reactor', screen: 'system', select: op.bodyId } });
    }
  }
  const sharedWaiting = r.shared.filter((t) => !(r.techs ?? []).includes(t));
  if (sharedWaiting.length) out.push({ text: `${sharedWaiting.length} shared tech(s) waiting for a Reconcile`, action: { label: 'Research', screen: 'research' } });
  const waiting = state.drones.filter((d) => d.state === 'awaiting' && d.systemId === sys.id && d.ownerId === r.id);
  if (waiting.length) out.push({ text: `${waiting.length} hand-steered drone(s) waiting for a ship; give them a directive to work on their own`, action: { label: 'Drones', screen: 'system' } });
  const idle = state.drones.filter((d) => d.state === 'idle' && d.systemId === sys.id && d.ownerId === r.id);
  if (idle.length) out.push({ text: `${idle.length} drone(s) idle`, action: { label: 'Assign', screen: 'system' } });
  for (const res of ['metals', 'volatiles', 'rare'] as Resource[]) {
    if (sys.stockpile[res] >= cap) out.push({ text: `Cargo hold full of ${res}; more is being lost`, action: { label: 'Upgrade hold', screen: 'ship' } });
  }
  if (presentDerelict(state, sys.id) && !state.jobs.some((j) => j.payload.kind === 'salvage' && j.ownerId === r.id)) out.push({ text: 'A derelict probe is drifting here', action: { label: 'Salvage', screen: 'system' } });
  if (!state.jobs.some((j) => j.payload.kind === 'build' && j.ownerId === r.id)) out.push({ text: 'Fabricator is idle', action: { label: 'Ship', screen: 'ship' } });
  if (state.start === 'poc2') {
    const p = poc2Progress(state);
    if (p.visited >= 3 && p.salvaged >= 1) out.push({ text: 'POC 2 goal reached: three new stars visited and a derelict salvaged. Thank you for testing!' });
  }
  if (state.start === 'poc1' && state.replicants.length > 1) out.push({ text: 'The first copy is complete. POC 1 is done: thank you for testing!' });
  if (state.start === 'poc4' && state.goals) {
    const g = state.goals;
    if (g.researched && g.sharedAbroad && g.reconciledShared && g.actedOnMessage) out.push({ text: 'POC 4 goal reached: researched, shared across light-years, reconciled, and acted on a message. Thank you for testing!' });
  }
  if (state.start === 'poc3') {
    const p = poc3Progress(state);
    if (p.copies >= 2 && p.abroad >= 1 && p.inhabited >= 3 && state.start === 'poc3') out.push({ text: 'POC 3 goal reached: two copies built, one at another star, and you have been all three. Thank you for testing!' });
  }
  return out;
}

export function power(state: GameState, r: Replicant = pov(state)): { used: number; total: number } {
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
  // Everything owned anywhere, including what the ship carries, so trips don't read as losses.
  const total = (s: GameState, res: Resource) => s.systems.reduce((n, x) => n + x.stockpile[res], 0) + s.replicants.reduce((n, r) => n + (r.hold?.[res] ?? 0), 0);
  for (const res of ['metals', 'volatiles', 'rare'] as Resource[]) gained[res] = total(after, res) - total(before, res);
  return {
    awayMs,
    fromSim: before.clock.simTimeMs,
    toSim: after.clock.simTimeMs,
    finished: events.filter((e) => ['build.finished', 'scan.finished', 'travel.finished', 'copy.finished', 'jump.finished', 'survey.finished', 'salvage.finished'].includes(e.type)),
    gained,
    needs: needsYou(after),
  };
}

/** POC 2 goal: visit three other stars and salvage a derelict. */
export function poc2Progress(state: GameState): { visited: number; salvaged: number } {
  const r = pov(state);
  const known = state.knowledge[r.id] ?? {};
  const visited = state.systems.filter((x) => x.id !== 's1' && (known[x.id]?.level === 'visited' || (!r.transit && r.systemId === x.id))).length;
  return { visited, salvaged: state.galaxy.derelicts.filter((d) => d.goneBy === 'salvaged').length };
}

/** POC 3 goal: two copies built, one of them at another star, and the player has been all three. */
export function poc3Progress(state: GameState): { copies: number; abroad: number; inhabited: number } {
  const copies = state.replicants.filter((r) => r.parentId !== null);
  return {
    copies: copies.length,
    abroad: copies.filter((r) => r.transit || r.systemId !== 's1').length,
    inhabited: (state.inhabited ?? ['r1']).length,
  };
}
