import {
  BUILDS,
  COMPONENTS,
  HOUR,
  MINING_RATES,
  POWER_DRAW,
  Resource,
  STANDALONE_REACTOR_POWER,
  OPERATION_SLOTS,
} from './config';
import { offlineSimMs } from './clock';
import { SimEvent } from './events';
import { Body, Drone, GameState, Job, Operation, Replicant, StarSystem } from './state';

export const RESOURCES: Resource[] = ['metals', 'volatiles', 'rare'];

// ---------- lookups ----------

export function system(state: GameState, id: string): StarSystem {
  const s = state.systems.find((x) => x.id === id);
  if (!s) throw new Error(`no system ${id}`);
  return s;
}
export function body(sys: StarSystem, id: string): Body {
  const b = sys.bodies.find((x) => x.id === id);
  if (!b) throw new Error(`no body ${id}`);
  return b;
}
export function replicant(state: GameState, id: string): Replicant {
  const r = state.replicants.find((x) => x.id === id);
  if (!r) throw new Error(`no replicant ${id}`);
  return r;
}
export function cargoCap(r: Replicant): number {
  return COMPONENTS.cargo.cap.at(r.components.cargo - 1) ?? 0;
}
export function shipPower(r: Replicant): number {
  return COMPONENTS.reactor.power.at(r.components.reactor - 1) ?? 0;
}
export function maxDrones(r: Replicant): number {
  return COMPONENTS.droneBay.maxDrones.at(r.components.droneBay - 1) ?? 0;
}
export function fabricatorSpeed(r: Replicant): number {
  return COMPONENTS.fabricator.speed.at(r.components.fabricator - 1) ?? 1;
}
export function droneDraw(d: Drone): number {
  return d.kind === 'extractor' ? POWER_DRAW.extractorDrone : POWER_DRAW.generalDrone;
}
export function jobDraw(job: Job): number {
  if (job.status !== 'running') return 0;
  if (job.payload.kind === 'build') return POWER_DRAW.fabricator;
  if (job.payload.kind === 'scan') return POWER_DRAW.scan;
  return 0;
}
export function newId(state: GameState, prefix: string): string {
  return `${prefix}${state.nextId++}`;
}

// ---------- power ----------

/** Ship power left over after running jobs. */
export function shipSpare(state: GameState, r: Replicant): number {
  const used = state.jobs.filter((j) => j.ownerId === r.id).reduce((n, j) => n + jobDraw(j), 0);
  return shipPower(r) - used;
}

/**
 * Decide which drones at operations have power. Standalone reactors power their own
 * operation first; the ship's spare power covers drones at the body it is orbiting.
 * Drones are powered in id order, so the newest drone waits first.
 */
export function assignPower(state: GameState, events: SimEvent[]): void {
  const spare = new Map(state.replicants.map((r) => [r.id, Math.max(0, shipSpare(state, r))]));
  for (const op of state.operations) {
    let local = op.reactors * STANDALONE_REACTOR_POWER;
    const ship = state.replicants.find((r) => r.systemId === op.systemId && r.location === op.bodyId);
    const before = operationPowered(state, op);
    const drones = state.drones
      .filter((d) => d.operationId === op.id && d.state !== 'travelling' && d.state !== 'idle')
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    for (const d of drones) {
      const need = droneDraw(d);
      if (local >= need) {
        local -= need;
        d.state = 'mining';
      } else if (ship && (spare.get(ship.id) ?? 0) >= need) {
        spare.set(ship.id, (spare.get(ship.id) ?? 0) - need);
        d.state = 'mining';
      } else {
        d.state = 'unpowered';
      }
    }
    const after = operationPowered(state, op);
    if (drones.length > 0 && before !== after) {
      events.push({ time: state.clock.simTimeMs, type: after ? 'operation.powered' : 'operation.unpowered', operationId: op.id });
    }
  }
}

function operationPowered(state: GameState, op: Operation): boolean {
  return !state.drones.some((d) => d.operationId === op.id && d.state === 'unpowered');
}

// ---------- mining ----------

/** Mine for `dtMs` real ms at the rates set by the current drone states. Linear, so splitting dt gives the same result. */
function mine(state: GameState, dtMs: number, events: SimEvent[]): void {
  if (dtMs <= 0) return;
  const hours = dtMs / HOUR;
  for (const sys of state.systems) {
    const owner = state.replicants.find((r) => r.systemId === sys.id);
    const cap = owner ? cargoCap(owner) : 0;
    const gained: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
    for (const op of state.operations.filter((o) => o.systemId === sys.id)) {
      const b = body(sys, op.bodyId);
      const rates = MINING_RATES[b.type];
      const want: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
      for (const d of state.drones) {
        if (d.operationId !== op.id || d.state !== 'mining') continue;
        if (d.kind === 'general') {
          want.metals += rates.general.metals * hours;
          want.volatiles += rates.general.volatiles * hours;
          if (b.scanLevel >= 2) want.rare += rates.general.rare * hours;
        } else if (b.scanLevel >= 2) {
          want.rare += rates.extractorRare * hours;
        }
      }
      for (const res of RESOURCES) {
        if (want[res] <= 0 || b.deposits[res] <= 0) continue;
        const take = Math.min(want[res], b.deposits[res]);
        b.deposits[res] -= take;
        gained[res] += take;
        if (b.deposits[res] <= 1e-9) {
          b.deposits[res] = 0;
          events.push({ time: state.clock.simTimeMs, type: 'body.depleted', bodyId: b.id, resource: res });
        }
      }
    }
    for (const res of RESOURCES) {
      if (gained[res] <= 0) continue;
      const wasFull = sys.stockpile[res] >= cap;
      const room = Math.max(0, cap - sys.stockpile[res]);
      const kept = Math.min(room, gained[res]);
      sys.stockpile[res] += kept;
      state.stats.lostToCap[res] += gained[res] - kept;
      if (!wasFull && sys.stockpile[res] >= cap) {
        events.push({ time: state.clock.simTimeMs, type: 'hold.full', resource: res });
      }
    }
  }
}

// ---------- jobs ----------

/** Start queued jobs that can run now: one build, one scan and one trip per replicant, power permitting. */
function startQueued(state: GameState, events: SimEvent[]): void {
  for (const r of state.replicants) {
    const mine = state.jobs.filter((j) => j.ownerId === r.id);
    for (const job of mine.filter((j) => j.status === 'queued')) {
      const kind = job.payload.kind;
      const busy = mine.some((j) => j.status === 'running' && j.payload.kind === kind);
      if (busy && kind !== 'droneTravel') continue;
      const draw = kind === 'build' ? POWER_DRAW.fabricator : kind === 'scan' ? POWER_DRAW.scan : 0;
      if (draw > shipSpare(state, r)) continue;
      const duration = kind === 'build' ? job.durationMs / fabricatorSpeed(r) : job.durationMs;
      job.status = 'running';
      job.startsAt = state.clock.simTimeMs;
      job.endsAt = state.clock.simTimeMs + duration;
      if (kind === 'travel') r.location = null;
      events.push({ time: state.clock.simTimeMs, type: 'job.started', jobId: job.id, kind });
    }
  }
}

function finish(state: GameState, job: Job, events: SimEvent[]): void {
  const r = replicant(state, job.ownerId);
  const sys = system(state, r.systemId);
  const t = job.endsAt;
  const p = job.payload;
  state.jobs = state.jobs.filter((j) => j !== job);
  switch (p.kind) {
    case 'travel':
      r.location = p.toBodyId;
      events.push({ time: t, type: 'travel.finished', bodyId: p.toBodyId });
      break;
    case 'scan':
      body(sys, p.bodyId).scanLevel = Math.max(body(sys, p.bodyId).scanLevel, p.level) as 0 | 1 | 2;
      events.push({ time: t, type: 'scan.finished', bodyId: p.bodyId, level: p.level });
      break;
    case 'droneTravel': {
      const d = state.drones.find((x) => x.id === p.droneId);
      if (d && d.operationId === p.operationId) {
        d.state = 'unpowered'; // assignPower decides right after
        events.push({ time: t, type: 'drone.arrived', droneId: d.id, operationId: p.operationId });
      }
      break;
    }
    case 'build':
      applyBuild(state, r, p.buildId, p.bodyId, p.operationId);
      events.push({ time: t, type: 'build.finished', buildId: p.buildId, bodyId: p.bodyId });
      if (p.buildId === 'copyImprint') events.push({ time: t, type: 'copy.finished', replicantId: r.id });
      break;
  }
}

function applyBuild(state: GameState, r: Replicant, id: keyof typeof BUILDS, bodyId: string | null, operationId: string | null): void {
  const c = r.components;
  switch (id) {
    case 'operation':
      state.operations.push({ id: newId(state, 'op'), systemId: r.systemId, bodyId: bodyId!, slots: OPERATION_SLOTS.base, reactors: 0 });
      break;
    case 'operationExpansion': {
      const op = state.operations.find((o) => o.id === operationId);
      if (op) op.slots += OPERATION_SLOTS.perExpansion;
      break;
    }
    case 'standaloneReactor': {
      const op = state.operations.find((o) => o.id === operationId);
      if (op) op.reactors += 1;
      break;
    }
    case 'generalDrone':
    case 'extractorDrone':
      state.drones.push({
        id: newId(state, 'd'),
        ownerId: r.id,
        kind: id === 'generalDrone' ? 'general' : 'extractor',
        operationId: null,
        directive: 'keepMining',
        state: 'idle',
      });
      break;
    case 'droneBay2': case 'droneBay3': c.droneBay += 1; break;
    case 'cargo2': case 'cargo3': c.cargo += 1; break;
    case 'reactor2': case 'reactor3': c.reactor += 1; break;
    case 'sensors2': case 'sensors3': c.sensors += 1; break;
    case 'fabricator2': case 'fabricator3': c.fabricator += 1; break;
    case 'computer2': c.computer += 1; break;
    case 'copyHull': r.copyStage = 1; break;
    case 'copySystems': r.copyStage = 2; break;
    case 'copyImprint': r.copyStage = 3; break;
  }
}

// ---------- the clock ----------

/**
 * Move the simulation forward to `toSimMs`, jumping between job completions.
 * Mutates `state` and returns what happened. Rates are constant between completions,
 * so one big jump gives the same result as many small ticks.
 */
export function advance(state: GameState, toSimMs: number): SimEvent[] {
  const events: SimEvent[] = [];
  for (let guard = 0; guard < 100_000; guard++) {
    startQueued(state, events);
    assignPower(state, events);
    const running = state.jobs.filter((j) => j.status === 'running');
    const next = running.reduce((m, j) => Math.min(m, j.endsAt), Infinity);
    const segEnd = Math.min(next, toSimMs);
    mine(state, segEnd - state.clock.simTimeMs, events);
    state.clock.simTimeMs = segEnd;
    if (next > toSimMs) break;
    for (const job of running.filter((j) => j.endsAt <= segEnd).sort((a, b) => a.endsAt - b.endsAt || a.id.localeCompare(b.id))) {
      finish(state, job, events);
    }
  }
  return events;
}

/** Bring the game up to `nowReal`, applying the offline speed rule to the time since it was last seen. */
export function catchUp(state: GameState, nowReal: number): SimEvent[] {
  const away = nowReal - state.clock.lastSeenReal;
  state.clock.lastSeenReal = nowReal;
  if (away <= 0) return [];
  return advance(state, state.clock.simTimeMs + offlineSimMs(away));
}
