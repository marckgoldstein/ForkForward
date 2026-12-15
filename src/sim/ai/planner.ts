// POC 5: carrying out a plan, one step per think, through the same commands the player uses.

import { BUILDS, BuildId, Cost, YEAR_MS } from '../config';
import { Command, apply } from '../commands';
import { distanceLy, fuelFor, tripTimeMs } from '../galaxy';
import { nameOf } from '../names';
import { has } from '../research';
import { operationRate, system } from '../sim';
import type { AiPlan, GameState, Replicant } from '../state';
import type { TechId } from '../research';
import { copyCost, nextCopyStage, softCapMult, starterKit, stockOf } from './goals';

export type StepResult = { kind: 'done' } | { kind: 'busy' } | { kind: 'wait'; why: string } | { kind: 'fail'; why: string };

/** Metal kept back from upgrades, reactors and expansions: a mine plus a drone. */
export const KEEP_METALS = (BUILDS.operation.cost.metals ?? 0) + (BUILDS.generalDrone.cost.metals ?? 0);

/** Only kept while no mine here is bringing in metal: then it's the copy's way back. */
function keepMetals(state: GameState, r: Replicant): number {
  const flowing = state.operations.some((o) => o.systemId === r.systemId && operationRate(state, o).metals > 0);
  return flowing ? 0 : KEEP_METALS;
}

const done = (): StepResult => ({ kind: 'done' });
const busy = (): StepResult => ({ kind: 'busy' });
const wait = (why: string): StepResult => ({ kind: 'wait', why });
const fail = (why: string): StepResult => ({ kind: 'fail', why });

/** Issue a command; a refusal that is only about resources is a wait, anything else a failure. */
function issue(state: GameState, cmd: Command): StepResult {
  const res = apply(state, cmd);
  if (res.ok) return busy();
  return /Not enough|Needs \d+ (rare|volatiles)|Finish the current|Finish or wait|already queued|already running/.test(res.error) ? wait(res.error.toLowerCase()) : fail(res.error);
}

function jobsOf(state: GameState, r: Replicant) {
  return state.jobs.filter((j) => j.ownerId === r.id);
}

/** Fly to a body in this system first, unless the ship is there (or can scan from anywhere). */
function goTo(state: GameState, r: Replicant, bodyId: string): StepResult | null {
  if (r.location === bodyId) return null;
  if (jobsOf(state, r).some((j) => j.payload.kind === 'travel')) return busy();
  return issue(state, { type: 'travel', replicantId: r.id, bodyId });
}

function shortfall(state: GameState, r: Replicant, cost: Partial<Record<string, number>>): string | null {
  const stock = stockOf(state, r);
  const missing = (['metals', 'volatiles', 'rare'] as const).filter((res) => (cost[res] ?? 0) > stock[res]).map((res) => `${Math.ceil((cost[res] ?? 0) - stock[res])} ${res}`);
  return missing.length ? `waiting for ${missing.join(', ')}` : null;
}

/** A build plan: queue it once, done when its job is gone. */
function buildOnce(state: GameState, r: Replicant, p: AiPlan, buildId: BuildId, cmd: Command): StepResult {
  const queued = jobsOf(state, r).some((j) => j.payload.kind === 'build' && j.payload.buildId === buildId);
  if (p.issued) return queued ? busy() : done();
  const res = issue(state, cmd);
  if (res.kind === 'busy') p.issued = true;
  return res;
}

export function step(state: GameState, r: Replicant, p: AiPlan): StepResult {
  const t = p.target ?? '';
  const sys = r.transit ? null : system(state, r.systemId);
  if (r.transit && p.goal !== 'research' && p.goal !== 'travel') return wait('between stars');
  switch (p.goal) {
    case 'survey': {
      if ((r.ai.surveyed[r.systemId] ?? -Infinity) >= p.startedAt) return done();
      if (jobsOf(state, r).some((j) => j.payload.kind === 'survey')) return busy();
      return issue(state, { type: 'survey', replicantId: r.id });
    }
    case 'scan': {
      const [bodyId, lvl] = t.split(':') as [string, string];
      const level = Number(lvl) as 1 | 2;
      const b = sys!.bodies.find((x) => x.id === bodyId);
      if (!b) return fail('no such body');
      if (b.scanLevel >= level) return done();
      if (jobsOf(state, r).some((j) => j.payload.kind === 'scan')) return busy();
      if (r.components.sensors < 3) { const g = goTo(state, r, bodyId); if (g) return g; }
      return issue(state, { type: 'scan', replicantId: r.id, bodyId, level });
    }
    case 'operation': {
      if (state.operations.some((o) => o.bodyId === t)) return done();
      if (jobsOf(state, r).some((j) => j.payload.kind === 'build' && j.payload.buildId === 'operation')) return busy();
      const short = shortfall(state, r, { metals: 100 });
      if (short) return wait(short);
      const g = goTo(state, r, t); if (g) return g;
      return issue(state, { type: 'queueBuild', replicantId: r.id, buildId: 'operation' });
    }
    case 'reactor':
    case 'expand': {
      const op = state.operations.find((o) => o.id === t);
      if (!op) return fail('the operation is gone');
      const buildId: BuildId = p.goal === 'reactor' ? 'standaloneReactor' : 'operationExpansion';
      if (p.issued) return buildOnce(state, r, p, buildId, { type: 'queueBuild', replicantId: r.id, buildId, operationId: op.id });
      const short = shortfall(state, r, buildId === 'standaloneReactor' ? { metals: 100 + keepMetals(state, r), volatiles: 40 } : { metals: 150 + keepMetals(state, r), volatiles: 30 });
      if (short) return wait(short);
      const g = goTo(state, r, op.bodyId); if (g) return g;
      return buildOnce(state, r, p, buildId, { type: 'queueBuild', replicantId: r.id, buildId, operationId: op.id });
    }
    case 'drone':
    case 'upgrade': {
      if (!p.issued && p.goal === 'upgrade') {
        // Keep enough metal to open a mine and build a drone, so a copy can always restart its mining.
        const c: Cost = BUILDS[t as BuildId].cost;
        const short = shortfall(state, r, { ...c, metals: (c.metals ?? 0) + keepMetals(state, r) });
        if (short) return wait(short);
      }
      return buildOnce(state, r, p, t as BuildId, { type: 'queueBuild', replicantId: r.id, buildId: t as BuildId });
    }
    case 'research': {
      if (has(r, t as TechId)) return done();
      if (jobsOf(state, r).some((j) => j.payload.kind === 'research')) return busy();
      return issue(state, { type: 'research', replicantId: r.id, techId: t as TechId });
    }
    case 'reconcile': {
      const o = state.replicants.find((x) => x.id === t);
      const running = state.jobs.some((j) => j.payload.kind === 'reconcile' && j.ownerId === r.id);
      if (p.issued) return running ? busy() : done();
      if (!o || o.transit || o.systemId !== r.systemId) return fail('they left');
      const res = issue(state, { type: 'reconcile', replicantId: r.id, withId: o.id });
      if (res.kind === 'busy') p.issued = true;
      return res;
    }
    case 'travel': {
      if (!r.transit && r.systemId === t) return done();
      if (r.transit) return r.transit.toSystemId === t ? busy() : fail('headed elsewhere');
      const blocking = jobsOf(state, r).filter((j) => !['droneTravel', 'deliver', 'research', 'reconcileTech'].includes(j.payload.kind));
      if (blocking.length) return busy(); // finishing its own jobs first (a sky survey can take two years) doesn't count as stuck
      const to = system(state, t);
      const ly = distanceLy(sys!, to);
      const fuel = fuelFor(ly, r);
      if (sys!.stockpile.volatiles < fuel) return wait(`waiting for ${Math.ceil(fuel - sys!.stockpile.volatiles)} volatiles of fuel`);
      // Don't arrive empty-handed: bring enough to open a mine and build a drone.
      if (!p.viaRequest) {
        const kit = starterKit(state, r);
        const short = shortfall(state, r, { metals: kit.metals, volatiles: fuel + kit.volatiles });
        if (short) return wait(`${short} to take along`);
      }
      const res = issue(state, { type: 'jump', replicantId: r.id, systemId: t });
      if (res.kind === 'busy') bringDrones(state, r);
      return res;
    }
    case 'copy': {
      const stage = nextCopyStage(state, r);
      const building = jobsOf(state, r).some((j) => j.payload.kind === 'build' && ['copyHull', 'copySystems', 'copyImprint'].includes(j.payload.buildId));
      if (state.replicants.length > Number(t) && !building && r.copyStage === 0) return done();
      if (!stage) return building ? busy() : done();
      // At the family's cap, don't lay down a new hull (one already started may finish).
      if (stage === 'copyHull' && softCapMult(state, r.ai.order) === 0) return fail('the family is big enough');
      const cost = copyCost(r, stage);
      const short = shortfall(state, r, { ...cost, metals: (cost.metals ?? 0) + keepMetals(state, r) });
      if (short) return building ? busy() : wait(short);
      return issue(state, { type: 'queueBuild', replicantId: r.id, buildId: stage, ...(stage === 'copySystems' ? { spec: { ...r.components } } : {}) });
    }
    case 'answer':
      return done();
  }
}

/**
 * Unassigned drones travel with the ship, so take up to two along to start mining at once:
 * all of them if nobody else is staying, half if another copy stays to use the rest.
 */
function bringDrones(state: GameState, r: Replicant): void {
  const from = r.transit!.fromSystemId;
  const staying = state.replicants.some((o) => o !== r && !o.transit && o.systemId === from);
  const mine = state.drones.filter((d) => d.ownerId === r.id && d.systemId === from && d.kind === 'general' && d.state !== 'delivering' && d.state !== 'travelling');
  const take = Math.min(2, staying ? Math.floor(mine.length / 2) : mine.length);
  const opOf = (id: string | null) => state.operations.find((o) => o.id === id);
  mine.sort((a, b) => (a.operationId === null ? -1 : 0) - (b.operationId === null ? -1 : 0) || (opOf(a.operationId)?.reactors ?? 0) - (opOf(b.operationId)?.reactors ?? 0));
  for (const d of mine.slice(0, take)) {
    if (d.operationId === null) continue;
    d.operationId = null;
    d.state = 'idle';
    state.jobs = state.jobs.filter((j) => !((j.payload.kind === 'droneTravel' || j.payload.kind === 'deliver') && j.payload.droneId === d.id));
  }
}

/** Years until a trip to `systemId` would end, for announcements. */
export function tripYears(state: GameState, r: Replicant, systemId: string): number {
  return tripTimeMs(r, distanceLy(system(state, r.systemId), system(state, systemId))) / YEAR_MS;
}

export { nameOf };
