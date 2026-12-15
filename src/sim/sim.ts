import {
  BUILDS,
  COMPONENTS,
  HOUR,
  MINING_RATES,
  POWER_DRAW,
  Resource,
  STANDALONE_REACTOR_POWER,
  OPERATION_SLOTS,
  COMPONENTS as C,
  FRAMEJACK,
  TRAVEL_TIME,
  YEAR_MS,
  AUTO_RATE,
  OP_STORE,
} from './config';
import { autoName, makeCopy, pov, reconcile, updateMemories } from './family';
import { nameOf } from './names';
import { nextThink, thinkDue, wake } from './ai/think';
import { deliverDue, maybeChatter, nextArrival, periodicReports, report, warn } from './messages';
import { has, tech } from './research';
import { applyDueChanges, differences, knowledgeOf, learn, nextChangeTime, skySurvey, snapshotAt, StarKnowledge } from './galaxy';
import { offlineSimMs } from './clock';
import { SimEvent } from './events';
import { Body, Distance, Drone, GameState, Job, Operation, Replicant, StarSystem } from './state';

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
/** How many drones on a directive the Computer core can run. */
export function autonomyCap(r: Replicant): number {
  return (COMPONENTS.computer.autonomyCap.at(r.components.computer - 1) ?? 0) + ((r.techs ?? []).includes('autonomyKernel') ? 3 : 0);
}
/** Drones on a directive (autonomous) and hand-steered drones, for a replicant. */
export function autoCount(state: GameState, r: Replicant): number {
  return state.drones.filter((d) => d.ownerId === r.id && d.directive !== null).length;
}
export function manualCount(state: GameState, r: Replicant): number {
  return state.drones.filter((d) => d.ownerId === r.id && d.directive === null).length;
}
/** Is a ship orbiting this operation's body? Supervised operations mine at full rate and collect straight away. */
export function supervised(state: GameState, op: Operation): boolean {
  return state.replicants.some((r) => !r.transit && r.systemId === op.systemId && r.location === op.bodyId);
}
export function storeTotal(op: Operation): number {
  return op.store.metals + op.store.volatiles + op.store.rare;
}
/** A drone pulled off a delivery puts what it carried back in its operation's store. */
export function returnCargo(state: GameState, droneId: string): void {
  const j = state.jobs.find((x) => x.payload.kind === 'deliver' && x.payload.droneId === droneId);
  if (!j || j.payload.kind !== 'deliver') return;
  const op = state.operations.find((o) => o.id === (j.payload as { operationId: string }).operationId);
  if (op) for (const res of RESOURCES) op.store[res] += j.payload.cargo[res];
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
  if (job.payload.kind === 'scan' || job.payload.kind === 'survey' || job.payload.kind === 'salvage' || job.payload.kind === 'research') return POWER_DRAW.scan;
  return 0;
}
export function newId(state: GameState, prefix: string): string {
  return `${prefix}${state.nextId++}`;
}

/** The replicant parked in a system, if any (not one in transit). */
export function parkedIn(state: GameState, systemId: string): Replicant | undefined {
  return state.replicants.find((r) => !r.transit && r.systemId === systemId);
}

/** Stockpile cap for a system: the hold of the replicant there, or of the last one to leave. */
export function systemCap(state: GameState, sys: StarSystem): number {
  const here = state.replicants.filter((r) => !r.transit && r.systemId === sys.id);
  return here.length ? Math.max(...here.map(cargoCap)) : sys.storageCap ?? 0;
}

/** Add resources to a system's stockpile up to its cap; the rest is lost and counted. */
export function deposit(state: GameState, sys: StarSystem, add: Partial<Record<Resource, number>>): void {
  const cap = systemCap(state, sys);
  for (const res of RESOURCES) {
    const v = add[res] ?? 0;
    if (v <= 0) continue;
    const kept = Math.min(v, Math.max(0, cap - sys.stockpile[res]));
    sys.stockpile[res] += kept;
    state.stats.lostToCap[res] += v - kept;
  }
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
      .filter((d) => d.operationId === op.id && d.state !== 'travelling' && d.state !== 'idle' && d.state !== 'delivering')
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    const watched = !!ship;
    for (const d of drones) {
      // Without a ship at the body, only drones on a directive work (and only with directives on).
      if (!watched && (d.directive === null || !state.settings.directivesOn)) { d.state = 'awaiting'; continue; }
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

/**
 * What an operation mines per real hour right now: powered drones only, deposits that remain,
 * at the auto rate without a ship at the body, and nothing while its store is full and unwatched.
 */
export function operationRate(state: GameState, op: Operation): Record<Resource, number> {
  const b = body(system(state, op.systemId), op.bodyId);
  const rates = MINING_RATES[b.type];
  const out: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
  for (const d of state.drones) {
    if (d.operationId !== op.id || d.state !== 'mining') continue;
    if (d.kind === 'general') {
      const cryo = (b.type === 'icy' || b.type === 'gas') && state.replicants.some((x) => x.id === d.ownerId && (x.techs ?? []).includes('cryoVolatiles')) ? 1.5 : 1;
      out.metals += rates.general.metals;
      out.volatiles += rates.general.volatiles * cryo;
      if (b.scanLevel >= 2) out.rare += rates.general.rare;
    } else if (b.scanLevel >= 2) out.rare += rates.extractorRare;
  }
  const watched = supervised(state, op);
  for (const res of RESOURCES) {
    if (b.deposits[res] <= 0) out[res] = 0;
    else if (!watched) out[res] *= AUTO_RATE;
  }
  if (!watched && storeTotal(op) >= OP_STORE - 1e-6) for (const res of RESOURCES) out[res] = 0;
  return out;
}

/** Is any operation in this system mining at the auto rate right now? */
export function runningOnAuto(state: GameState, systemId: string): Operation[] {
  return state.operations.filter((o) => o.systemId === systemId && !supervised(state, o) && RESOURCES.some((r) => operationRate(state, o)[r] > 0));
}

function operationPowered(state: GameState, op: Operation): boolean {
  return !state.drones.some((d) => d.operationId === op.id && d.state === 'unpowered');
}

// ---------- mining ----------

/** Mine for `dtMs` real ms at the rates set by the current drone states. Linear, so splitting dt gives the same result. */
function mine(state: GameState, dtMs: number, events: SimEvent[]): void {
  if (dtMs <= 0) return;
  const hours = dtMs / HOUR;
  for (const d of state.drones) {
    if (d.state === 'mining') state.stats.droneHours.working += hours;
    else if (d.state === 'idle' || d.state === 'unpowered') state.stats.droneHours.idle += hours;
  }
  if (state.settings.framejackingOn) {
    for (const r of state.replicants) {
      const cap = C.computer.framejackCap.at(r.components.computer - 1) ?? 0;
      r.framejackCharge = Math.min(cap, r.framejackCharge + FRAMEJACK.chargePerHour * hours);
    }
  }
  for (const sys of state.systems) {
    if (!state.operations.some((o) => o.systemId === sys.id)) continue;
    const cap = systemCap(state, sys);
    const gained: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
    const depleted: string[] = [];
    for (const op of state.operations.filter((o) => o.systemId === sys.id)) {
      const b = body(sys, op.bodyId);
      const watched = supervised(state, op);
      const rate = operationRate(state, op);
      const want: Record<Resource, number> = { metals: rate.metals * hours, volatiles: rate.volatiles * hours, rare: rate.rare * hours };
      if (!watched) {
        // Unwatched output goes into the operation's own store, which holds OP_STORE in all.
        const room = Math.max(0, OP_STORE - storeTotal(op));
        const total = want.metals + want.volatiles + want.rare;
        if (total > room) for (const res of RESOURCES) want[res] *= room / total;
      }
      for (const res of RESOURCES) {
        if (want[res] <= 0 || b.deposits[res] <= 0) continue;
        const take = Math.min(want[res], b.deposits[res]);
        b.deposits[res] -= take;
        if (watched) gained[res] += take;
        else op.store[res] += take;
        if (b.deposits[res] <= 1e-6) {
          b.deposits[res] = 0;
          events.push({ time: state.clock.simTimeMs, type: 'body.depleted', bodyId: b.id, resource: res });
          depleted.push(op.id);
        }
      }
    }
    for (const opId of depleted) relocateDrones(state, opId, events);
    for (const res of RESOURCES) {
      if (gained[res] <= 0) continue;
      const wasFull = sys.stockpile[res] >= cap;
      const room = Math.max(0, cap - sys.stockpile[res]);
      const kept = Math.min(room, gained[res]);
      sys.stockpile[res] += kept;
      state.stats.lostToCap[res] += gained[res] - kept;
      if (!wasFull && sys.stockpile[res] >= cap) {
        events.push({ time: state.clock.simTimeMs, type: 'hold.full', systemId: sys.id, resource: res });
      }
    }
  }
}

/** Move up to the hold limit from an operation's store into its system's stockpile; the rest stays in the store. */
export function collectFrom(state: GameState, op: Operation, from: Record<Resource, number> = op.store): Record<Resource, number> {
  const sys = system(state, op.systemId);
  const cap = systemCap(state, sys);
  const got: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
  for (const res of RESOURCES) {
    const take = Math.min(from[res], Math.max(0, cap - sys.stockpile[res]));
    if (take <= 0) continue;
    sys.stockpile[res] += take;
    from[res] -= take;
    got[res] = take;
  }
  return got;
}

/**
 * Collection: a ship orbiting a body empties that operation's store. An unwatched operation whose
 * store is full sends one drone with the whole store to the nearest ship in the system, then back.
 */
function collectAndDeliver(state: GameState, events: SimEvent[]): void {
  for (const op of state.operations) {
    if (storeTotal(op) <= 0) continue;
    if (supervised(state, op)) { collectFrom(state, op); continue; }
    if (storeTotal(op) < OP_STORE - 1e-6) continue;
    const sys = system(state, op.systemId);
    const ships = state.replicants.filter((r) => !r.transit && r.systemId === op.systemId && r.location);
    if (!ships.length) {
      if (!op.waiting) {
        op.waiting = true;
        events.push({ time: state.clock.simTimeMs, type: 'store.full', operationId: op.id });
        const owner = state.replicants.find((r) => state.drones.some((d) => d.operationId === op.id && d.ownerId === r.id));
        if (owner) warn(state, owner, op.systemId, `The ${nameOf(state, op.bodyId, owner.id)} operation's store is full and nobody is there to collect it. Mining there has stopped.`);
      }
      continue;
    }
    if (state.drones.some((d) => d.operationId === op.id && d.state === 'delivering')) continue;
    const carrier = state.drones
      .filter((d) => d.operationId === op.id && d.state === 'mining')
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))[0];
    if (!carrier) continue;
    const order: Distance[] = ['near', 'mid', 'far', 'veryFar'];
    const at = order.indexOf(body(sys, op.bodyId).distance);
    const target = ships.sort((a, b) => Math.abs(order.indexOf(body(sys, a.location!).distance) - at) - Math.abs(order.indexOf(body(sys, b.location!).distance) - at))[0]!;
    const gap = Math.abs(order.indexOf(body(sys, target.location!).distance) - at);
    op.waiting = false;
    carrier.state = 'delivering';
    const cargo = { ...op.store };
    op.store = { metals: 0, volatiles: 0, rare: 0 };
    state.jobs.push({ id: newId(state, 'j'), ownerId: carrier.ownerId, status: 'queued', durationMs: deliveryLegMs(gap), startsAt: -1, endsAt: -1, payload: { kind: 'deliver', droneId: carrier.id, operationId: op.id, leg: 'out', cargo } });
    events.push({ time: state.clock.simTimeMs, type: 'delivery.sent', operationId: op.id, droneId: carrier.id, toId: target.id });
  }
}

/** One leg of a drone delivery: 10 minutes plus 8 per orbit band between the operation and the ship. */
export function deliveryLegMs(bands: number): number {
  return (10 + 8 * bands) * 60_000;
}

/** Can this drone still mine anything at this operation's body? */
export function canMine(state: GameState, droneKind: Drone['kind'], op: Operation): boolean {
  const b = body(system(state, op.systemId), op.bodyId);
  const rates = MINING_RATES[b.type];
  if (droneKind === 'extractor') return b.scanLevel >= 2 && rates.extractorRare > 0 && b.deposits.rare > 0;
  return RESOURCES.some((r) => rates.general[r] > 0 && b.deposits[r] > 0 && (r !== 'rare' || b.scanLevel >= 2));
}

/** Directive: drones at a depleted body move to the richest operation with room where they can mine. */
function relocateDrones(state: GameState, opId: string, events: SimEvent[]): void {
  if (!state.settings.directivesOn) return;
  const from = state.operations.find((o) => o.id === opId)!;
  for (const d of state.drones.filter((x) => x.operationId === opId && x.directive === 'moveWhenDepleted')) {
    if (canMine(state, d.kind, from)) continue;
    const options = state.operations
      .filter((o) => o.id !== opId && o.systemId === from.systemId && canMine(state, d.kind, o))
      .filter((o) => state.drones.filter((x) => x.operationId === o.id).length < o.slots)
      .filter((o) => o.reactors > 0) // locked intent: it only goes where it can work on its own
      .sort((a, b) => totalDeposit(state, b) - totalDeposit(state, a));
    const to = options[0];
    if (!to) { events.push({ time: state.clock.simTimeMs, type: 'drone.parked', droneId: d.id, operationId: opId }); continue; }
    d.operationId = to.id;
    d.state = 'travelling';
    const dist = body(system(state, to.systemId), to.bodyId).distance;
    state.jobs.push({ id: newId(state, 'j'), ownerId: d.ownerId, status: 'queued', durationMs: TRAVEL_TIME[dist] / 2, startsAt: -1, endsAt: -1, payload: { kind: 'droneTravel', droneId: d.id, operationId: to.id } });
    events.push({ time: state.clock.simTimeMs, type: 'drone.moved', droneId: d.id, operationId: to.id });
  }
}

function totalDeposit(state: GameState, op: Operation): number {
  const b = body(system(state, op.systemId), op.bodyId);
  return b.deposits.metals + b.deposits.volatiles + b.deposits.rare * 20;
}

// ---------- jobs ----------

/** Start queued jobs that can run now: one build, one scan and one trip per replicant, power permitting. */
function startQueued(state: GameState, events: SimEvent[]): void {
  for (const r of state.replicants) {
    const mine = state.jobs.filter((j) => j.ownerId === r.id);
    for (const job of mine.filter((j) => j.status === 'queued')) {
      const kind = job.payload.kind;
      const busy = mine.some((j) => j.status === 'running' && j.payload.kind === kind);
      if (busy && kind !== 'droneTravel' && kind !== 'deliver') continue;
      const draw = kind === 'build' ? POWER_DRAW.fabricator : kind === 'scan' || kind === 'survey' || kind === 'salvage' || kind === 'research' ? POWER_DRAW.scan : 0;
      if (draw > shipSpare(state, r)) continue;
      const duration = kind === 'build' ? (job.durationMs / fabricatorSpeed(r)) * (has(r, 'precisionFab') ? 0.8 : 1) : job.durationMs;
      job.status = 'running';
      job.startsAt = state.clock.simTimeMs;
      job.endsAt = state.clock.simTimeMs + duration;
      if (kind === 'travel') r.location = null;
      events.push({ time: state.clock.simTimeMs, type: 'job.started', replicantId: r.id, jobId: job.id, kind, ...(job.payload.kind === 'build' ? { buildId: job.payload.buildId } : {}) });
    }
  }
}

function finish(state: GameState, job: Job, events: SimEvent[]): void {
  const r = replicant(state, job.ownerId);
  const t = job.endsAt;
  const p = job.payload;
  state.jobs = state.jobs.filter((j) => j !== job);
  if (p.kind === 'jump') return arrive(state, r, p.toSystemId, events);
  if (p.kind === 'deliver') return deliverLeg(state, job, events);
  const sys = system(state, r.systemId);
  switch (p.kind) {
    case 'survey': {
      const res = skySurvey(state, r);
      if (r.ai) r.ai.surveyed[r.systemId] = t;
      events.push({ time: t, type: 'survey.finished', replicantId: r.id, ...res });
      for (const c of res.changes) warn(state, r, c.systemId, `New light from ${nameOf(state, c.systemId, r.id)} (${c.ageYears.toFixed(1)} years old): ${c.notes.join(', ')}.`, 'unknown activity in that system');
      break;
    }
    case 'research':
    case 'reconcileTech': {
      if (!r.techs.includes(p.techId)) r.techs.push(p.techId);
      r.shared = r.shared.filter((x) => x !== p.techId);
      events.push({ time: t, type: 'research.finished', replicantId: r.id, techId: p.techId, how: p.kind === 'research' ? 'research' : 'reconcile' });
      if (state.goals) { if (p.kind === 'research') state.goals.researched = true; else state.goals.reconciledShared = true; }
      report(state, r, `Learned ${tech(p.techId).name}`);
      maybeChatter(state, r, 0.15);
      break;
    }
    case 'reconcile': {
      const o = state.replicants.find((x) => x.id === p.withId);
      const ok = !!o && !o.transit && o.systemId === r.systemId;
      const res = ok ? reconcile(state, r, o!) : { names: 0, stars: 0, theirNames: 0 };
      events.push({ time: t, type: 'reconcile.finished', replicantId: r.id, withId: p.withId, ok, ...res });
      break;
    }
    case 'salvage': {
      const d = state.galaxy.derelicts.find((x) => x.id === p.derelictId);
      const found = !!d && d.goneAt === null;
      if (d && found) {
        d.goneAt = t;
        d.goneBy = 'salvaged';
        const bonus = has(r, 'debrisSweeper') ? 1.25 : 1;
        deposit(state, sys, { metals: Math.round(d.metals * bonus), rare: Math.round(d.rare * bonus) });
        boostResearch(state, r, events);
      }
      events.push({ time: t, type: 'salvage.finished', replicantId: r.id, systemId: sys.id, metals: found ? d!.metals : 0, rare: found ? d!.rare : 0, found });
      break;
    }
    case 'travel':
      r.location = p.toBodyId;
      events.push({ time: t, type: 'travel.finished', replicantId: r.id, bodyId: p.toBodyId });
      break;
    case 'scan':
      body(sys, p.bodyId).scanLevel = Math.max(body(sys, p.bodyId).scanLevel, p.level) as 0 | 1 | 2;
      if (p.level === 2 && body(sys, p.bodyId).type === 'dwarf') boostResearch(state, r, events);
      events.push({ time: t, type: 'scan.finished', replicantId: r.id, bodyId: p.bodyId, level: p.level });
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
      events.push({ time: t, type: 'build.finished', replicantId: r.id, buildId: p.buildId, bodyId: p.bodyId });
      if (p.buildId === 'operation' && p.bodyId && r.id !== state.pov) events.push(...autoName(state, r, p.bodyId, 0.5, 0));
      if (p.buildId === 'copyImprint') {
        const child = makeCopy(state, r);
        events.push({ time: t, type: 'copy.finished', replicantId: r.id, childId: child.id });
        report(state, r, `A new copy, ${child.name}, is online`);
      }
      break;
  }
}

/** A discovery halves the remaining time of the research this copy is running. */
function boostResearch(state: GameState, r: Replicant, events: SimEvent[]): void {
  const j = state.jobs.find((x) => x.ownerId === r.id && x.status === 'running' && x.payload.kind === 'research');
  if (!j || j.payload.kind !== 'research') return;
  const now = state.clock.simTimeMs;
  j.endsAt = now + (j.endsAt - now) / 2;
  events.push({ time: now, type: 'research.boost', replicantId: r.id, techId: j.payload.techId });
}

function applyBuild(state: GameState, r: Replicant, id: keyof typeof BUILDS, bodyId: string | null, operationId: string | null): void {
  const c = r.components;
  switch (id) {
    case 'operation':
      state.operations.push({ id: newId(state, 'op'), systemId: r.systemId, bodyId: bodyId!, slots: OPERATION_SLOTS.base, reactors: 0, store: { metals: 0, volatiles: 0, rare: 0 } });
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
        systemId: r.systemId,
        kind: id === 'generalDrone' ? 'general' : 'extractor',
        operationId: null,
        directive: autoCount(state, r) < autonomyCap(r) ? 'moveWhenDepleted' : null,
        state: 'idle',
      });
      break;
    case 'droneBay2': case 'droneBay3': c.droneBay += 1; break;
    case 'cargo2': case 'cargo3': c.cargo += 1; break;
    case 'reactor2': case 'reactor3': c.reactor += 1; break;
    case 'sensors2': case 'sensors3': c.sensors += 1; break;
    case 'fabricator2': case 'fabricator3': c.fabricator += 1; break;
    case 'computer2': case 'computer3': c.computer += 1; break;
    case 'drive2': case 'drive3': c.drive += 1; break;
    case 'copyHull': r.copyStage = 1; break;
    case 'copySystems': r.copyStage = 2; break;
    case 'copyImprint': break; // the copy itself is made in finish()
  }
}

// ---------- interstellar ----------

/** Arrival: unload the hold, bring drones aboard into the system, and compare old data with what is here. */
function deliverLeg(state: GameState, job: Job, events: SimEvent[]): void {
  const p = job.payload as Extract<Job['payload'], { kind: 'deliver' }>;
  const d = state.drones.find((x) => x.id === p.droneId);
  const op = state.operations.find((o) => o.id === p.operationId);
  if (!d || !op) return;
  if (p.leg === 'out') {
    const someone = state.replicants.some((r) => !r.transit && r.systemId === op.systemId);
    const got = someone ? collectFrom(state, op, p.cargo) : { metals: 0, volatiles: 0, rare: 0 };
    events.push({ time: job.endsAt, type: 'delivery.arrived', operationId: op.id, droneId: d.id, got });
    state.jobs.push({ id: newId(state, 'j'), ownerId: d.ownerId, status: 'queued', durationMs: job.durationMs, startsAt: -1, endsAt: -1, payload: { ...p, leg: 'back' } });
  } else {
    for (const res of RESOURCES) op.store[res] += p.cargo[res]; // whatever did not fit comes back
    d.state = 'unpowered'; // assignPower decides right after
  }
}

function arrive(state: GameState, r: Replicant, toSystemId: string, events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  const sys = system(state, toSystemId);
  const old: StarKnowledge | null = knowledgeOf(state, r, toSystemId);
  for (const d of state.drones) if (d.ownerId === r.id && d.operationId === null && d.systemId === r.transit?.fromSystemId) d.systemId = sys.id;
  r.systemId = sys.id;
  r.location = sys.bodies[0]!.id;
  r.transit = null;
  deposit(state, sys, r.hold);
  r.hold = { metals: 0, volatiles: 0, rare: 0 };
  // Visiting a system collects what its operations have stored, up to the hold limit.
  for (const op of state.operations.filter((o) => o.systemId === sys.id)) { collectFrom(state, op); op.waiting = false; }
  const actual = snapshotAt(state, sys.id, now);
  learn(state, r, sys.id, { level: 'visited', asOf: now, observedAt: now, data: actual });
  const notes = old ? differences(old.data, actual, (id) => nameOf(state, id, r.id)) : [];
  if (notes.length) warn(state, r, sys.id, `Arrived at ${nameOf(state, sys.id, r.id)} and found it changed: ${notes.join(', ')}.`, 'another probe working this system');
  report(state, r, `Arrived at ${nameOf(state, sys.id, r.id)}`);
  maybeChatter(state, r, 0.2);
  // Copies you are not inhabiting give things their own names.
  if (r.id !== state.pov) events.push(...autoName(state, r, sys.id, 0.25, 0.6));
  const gone = old?.data.derelict && !actual.derelict ? state.galaxy.derelicts.filter((d) => d.systemId === sys.id && d.goneBy === 'taken' && d.goneAt !== null && d.goneAt > old.asOf) : [];
  if (gone.length) notes.push('someone left tool marks');
  events.push({
    time: now,
    type: 'jump.finished',
    replicantId: r.id,
    systemId: sys.id,
    ageYears: old ? (now - old.asOf) / YEAR_MS : null,
    notes,
    wrong: notes.length > 0,
  });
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
    applyDueChanges(state);
    const before = events.length;
    deliverDue(state, events);
    // Requests, replies and warnings make the recipient think soon (POC 5).
    for (const e of events.slice(before)) if (e.type === 'message.arrived' && (e.messageType === 'request' || e.messageType === 'research')) { const to = state.replicants.find((x) => x.id === e.replicantId); if (to) wake(state, to); }
    thinkDue(state, events);
    const reportDue = periodicReports(state);
    collectAndDeliver(state, events);
    startQueued(state, events);
    assignPower(state, events);
    const running = state.jobs.filter((j) => j.status === 'running');
    const next = running.reduce((m, j) => Math.min(m, j.endsAt), Infinity);
    // A deposit running dry is also a boundary: rates change and directives may move drones.
    const dry = state.clock.simTimeMs + timeToDepletion(state);
    // So is a change in the galaxy's timeline (a belt stripped changes mining rates).
    const msgNext = Math.max(state.clock.simTimeMs, Math.min(nextArrival(state), reportDue));
    const thinkNext = Math.max(state.clock.simTimeMs + 1, nextThink(state));
    const segEnd = Math.min(next, dry, toSimMs, Math.max(state.clock.simTimeMs, nextChangeTime(state)), msgNext, thinkNext);
    mine(state, segEnd - state.clock.simTimeMs, events);
    state.clock.simTimeMs = segEnd;
    if (segEnd >= toSimMs && next > toSimMs) break;
    if (next > segEnd) continue;
    for (const job of running.filter((j) => j.endsAt <= segEnd).sort((a, b) => a.endsAt - b.endsAt || a.id.localeCompare(b.id))) {
      finish(state, job, events);
      const owner = state.replicants.find((x) => x.id === job.ownerId);
      if (owner) wake(state, owner);
    }
    if (state.replicants.length > 1) updateMemories(state);
  }
  return events;
}

/** Real ms until the first deposit being mined runs out at current rates (Infinity if none). */
function timeToDepletion(state: GameState): number {
  let best = Infinity;
  for (const op of state.operations) {
    const b = body(system(state, op.systemId), op.bodyId);
    const perHour = operationRate(state, op);
    let total = 0;
    for (const res of RESOURCES) {
      total += perHour[res];
      if (perHour[res] > 0 && b.deposits[res] > 0) best = Math.min(best, (b.deposits[res] / perHour[res]) * HOUR);
    }
    // An unwatched store filling up is a boundary too: mining stops and a drone sets off.
    if (total > 0 && !supervised(state, op)) best = Math.min(best, (Math.max(0, OP_STORE - storeTotal(op)) / total) * HOUR);
  }
  return best;
}

/** Bring the game up to `nowReal`, applying the offline speed rule to the time since it was last seen. */
export function catchUp(state: GameState, nowReal: number): SimEvent[] {
  const from = state.clock.lastSeenReal;
  const away = nowReal - from;
  state.clock.lastSeenReal = nowReal;
  if (away <= 0) return [];
  let simMs = offlineSimMs(away);
  const fj = state.framejack;
  if (fj) {
    // Framejacking: the overlap with its window runs at FRAMEJACK.speed instead of 1x.
    const overlap = Math.max(0, Math.min(nowReal, fj.endReal) - Math.max(from, fj.startReal));
    simMs += overlap * (FRAMEJACK.speed - 1);
    if (nowReal >= fj.endReal) state.framejack = null;
  }
  return advance(state, state.clock.simTimeMs + simMs);
}

/** Spend one framejack charge: the local clock runs faster for FRAMEJACK.durationMs of real time. */
export function startFramejack(state: GameState, nowReal: number): SimEvent[] {
  const r = pov(state);
  if (!state.settings.framejackingOn || r.framejackCharge < 1 || state.framejack) return [];
  r.framejackCharge -= 1;
  state.framejack = { startReal: nowReal, endReal: nowReal + FRAMEJACK.durationMs };
  return [{ time: state.clock.simTimeMs, type: 'framejack.started', replicantId: r.id }];
}
