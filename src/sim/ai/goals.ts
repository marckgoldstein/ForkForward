// POC 5: what a copy could do next, and how much it wants to.
// score = (sum over drives of weight x affinity) x value x feasibility x order x reply (no random noise:
// Marck decided copies play as well as the player, with no handicaps).

import { BUILDS, BuildId, Cost, MINING_RATES, Resource, UPGRADE_CHAIN, YEAR_MS } from '../config';
import { copySpecExtra } from '../family';
import { distanceLy, fuelFor, knowledgeOf } from '../galaxy';
import { nameOf } from '../names';
import { BRANCHES, RESEARCH, TECHS, TechId, has, prereqMet, tech } from '../research';
import { RESOURCES, autonomyCap, canMine, cargoCap, maxDrones, operationRate, system, systemCap } from '../sim';
import type { AiPlan, Components, GameState, GoalKind, Replicant, StandingOrder } from '../state';
import { DRIVES, Drive, Drives } from './drives';

/** Affinity of each goal for each drive (rows from the POC 5 plan's affinity table). */
export const AFFINITY: Record<GoalKind, Record<Drive, number>> = {
  survey: { explorer: 1.0, builder: 0.2, scientist: 0.8, replicator: 0.1, homebody: 0.3, social: 0.1 },
  scan: { explorer: 1.0, builder: 0.2, scientist: 0.8, replicator: 0.1, homebody: 0.3, social: 0.1 },
  operation: { explorer: 0.1, builder: 1.0, scientist: 0.1, replicator: 0.5, homebody: 0.8, social: 0.1 },
  reactor: { explorer: 0.0, builder: 0.9, scientist: 0.1, replicator: 0.4, homebody: 0.7, social: 0.0 },
  expand: { explorer: 0.0, builder: 0.9, scientist: 0.1, replicator: 0.4, homebody: 0.7, social: 0.0 },
  drone: { explorer: 0.1, builder: 1.0, scientist: 0.1, replicator: 0.5, homebody: 0.8, social: 0.1 },
  upgrade: { explorer: 0.4, builder: 0.8, scientist: 0.5, replicator: 0.6, homebody: 0.5, social: 0.1 },
  research: { explorer: 0.3, builder: 0.3, scientist: 1.0, replicator: 0.3, homebody: 0.4, social: 0.2 },
  reconcile: { explorer: 0.0, builder: 0.1, scientist: 0.4, replicator: 0.1, homebody: 0.3, social: 1.0 },
  travel: { explorer: 1.0, builder: 0.1, scientist: 0.3, replicator: 0.5, homebody: 0.0, social: 0.3 },
  copy: { explorer: 0.3, builder: 0.3, scientist: 0.1, replicator: 1.0, homebody: 0.1, social: 0.4 },
  answer: { explorer: 0.1, builder: 0.2, scientist: 0.2, replicator: 0.1, homebody: 0.6, social: 1.0 },
};

/** Upgrades use a row per component instead of the generic "upgrade" row. */
const COMPONENT_AFFINITY: Record<keyof Components, Partial<Record<Drive, number>>> = {
  reactor: { builder: 0.6, homebody: 0.5 },
  droneBay: { builder: 0.8, homebody: 0.5, replicator: 0.3 },
  fabricator: { builder: 0.7, replicator: 1.0 },
  sensors: { explorer: 0.9, scientist: 0.7 },
  cargo: { builder: 0.5, replicator: 0.4, explorer: 0.3 },
  computer: { scientist: 0.6, builder: 0.5 },
  drive: { explorer: 1.0, replicator: 0.5 },
};

/** Research branches each drive leans toward. */
const BRANCH_DRIVE: Record<string, Drive[]> = {
  propulsion: ['explorer'], fabrication: ['builder', 'replicator'], biology: ['scientist'], defense: ['homebody'],
};

export interface Candidate { goal: GoalKind; target?: string; score: number; value: number; feasible: number; cost?: Cost; why: string }

const SURVEY_EVERY = 30 * YEAR_MS;
const RECONCILE_EVERY = 10 * YEAR_MS;

export function affinity(d: Drives, row: Partial<Record<Drive, number>>): number {
  return DRIVES.reduce((n, k) => n + d[k] * (row[k] ?? 0), 0);
}

export function orderMult(order: StandingOrder | null, goal: GoalKind, target?: string): number {
  if (!order) return 1;
  if (order === 'stay') return ['operation', 'reactor', 'expand', 'drone', 'upgrade'].includes(goal) ? 3 : goal === 'travel' ? 0.2 : 1;
  if (order === 'explore') return ['survey', 'scan', 'travel'].includes(goal) ? 3 : 1;
  if (order === 'grow') return goal === 'copy' ? 3 : 1;
  if (order === 'noCopies') return goal === 'copy' ? 0.1 : 1;
  if (order === 'noTravel') return goal === 'travel' ? 0.1 : 1;
  if (order.startsWith('research:')) return goal === 'research' && target && tech(target as TechId).branch === order.slice(9) ? 3 : 1;
  return 1;
}

/** The family soft cap: past 15 copies the urge to replicate fades; at 30 only a "Grow the family" order builds more. */
export function softCapMult(state: GameState, order: StandingOrder | null): number {
  // Copies already being built count too, so the family doesn't overshoot the cap.
  const n = state.replicants.length + state.replicants.filter((r) => r.copyStage > 0).length;
  if (n >= 30) return order === 'grow' ? 0.2 : 0;
  if (n >= 25) return 0.2;
  if (n >= 15) return 0.5;
  return 1;
}

/** Share of a cost already in stock: 1 when affordable now (keeping the reserve for metals and volatiles). */
export function feasibility(stock: Record<Resource, number>, cost: Cost, reserve = 0): number {
  let f = 1;
  for (const res of RESOURCES) {
    const need = (cost[res] ?? 0) + (res === 'rare' ? 0 : reserve);
    if (!(cost[res] ?? 0)) continue;
    f = Math.min(f, need <= 0 ? 1 : Math.max(0, stock[res]) / need);
  }
  return f >= 1 ? 1 : f * 0.8;
}

export function stockOf(state: GameState, r: Replicant): Record<Resource, number> {
  return r.transit ? r.hold : system(state, r.systemId).stockpile;
}

/** Copies keep 15% of the stockpile cap in metals and volatiles for emergencies (not for copy stages or fuel). */
export function reserveOf(state: GameState, r: Replicant): number {
  return r.transit ? 0 : Math.round(0.15 * systemCap(state, system(state, r.systemId)));
}

export function copyCost(r: Replicant, buildId: 'copyHull' | 'copySystems' | 'copyImprint'): Cost {
  let cost: Cost = { ...BUILDS[buildId].cost };
  if (buildId === 'copySystems') {
    const extra = copySpecExtra(r.components);
    cost = Object.fromEntries(RESOURCES.map((res) => [res, ((BUILDS.copySystems.cost as Cost)[res] ?? 0) + extra.cost[res]])) as Cost;
  }
  if (has(r, 'efficientReplication')) cost = Object.fromEntries(RESOURCES.map((res) => [res, Math.round((cost[res] ?? 0) * 0.7)])) as Cost;
  return cost;
}

/** The next copy stage to build, or null if none (stages queued count as built). */
export function nextCopyStage(state: GameState, r: Replicant): 'copyHull' | 'copySystems' | 'copyImprint' | null {
  const queued = state.jobs.filter((j) => j.ownerId === r.id && j.payload.kind === 'build' && ['copyHull', 'copySystems', 'copyImprint'].includes(j.payload.buildId)).length;
  const stage = r.copyStage + queued;
  return stage === 0 ? 'copyHull' : stage === 1 ? 'copySystems' : stage === 2 ? 'copyImprint' : null;
}

/** Another copy you are inhabiting shares this system: an AI guest touches nothing of that stockpile but fuel. */
export function guestOfPlayer(state: GameState, r: Replicant): boolean {
  if (r.id === state.pov || r.transit) return false;
  const p = state.replicants.find((x) => x.id === state.pov);
  return !!p && !p.transit && p.systemId === r.systemId;
}

/** Every goal this copy could take on now, scored. */
export function candidates(state: GameState, r: Replicant): Candidate[] {
  const out: Candidate[] = [];
  const now = state.clock.simTimeMs;
  const d = r.drives;
  const order = r.ai.order;
  const blocked = (goal: GoalKind, target?: string) => (r.ai.blocked[`${goal}|${target ?? ''}`] ?? -1) > now;
  const add = (goal: GoalKind, target: string | undefined, value: number, cost: Cost | undefined, why: string, row: Partial<Record<Drive, number>> = AFFINITY[goal], reserve = 0) => {
    if (value <= 0 || blocked(goal, target)) return;
    // No metal coming in here: what metal there is goes to a metal mine and a drone first.
    if (bootstrapping && cost?.metals && goal !== 'operation' && goal !== 'drone' && goal !== 'travel') return;
    const feasible = cost ? feasibility(stockOf(state, r), cost, reserve) : 1;
    let score = affinity(d, row) * value * feasible * orderMult(order, goal, target);
    if (goal === 'copy') score *= softCapMult(state, order);
    // Sharing a system with other copies: building here gets less appealing, moving on more.
    if (crowd > 0 && ['operation', 'reactor', 'expand', 'drone', 'upgrade', 'copy'].includes(goal)) score /= 1 + 0.5 * crowd;
    if (score > 0) out.push({ goal, target, score: Math.round(score * 1000) / 1000, value, feasible, cost, why });
  };
  const mine = state.jobs.filter((j) => j.ownerId === r.id);
  // No metal coming in, though this star has some to mine: metal goes to a metal mine and a drone first.
  const metalHere = !r.transit && canProduce(state, r.systemId, 'metals');
  const bootstrapping = metalHere && !state.operations.some((o) => o.systemId === r.systemId && operationRate(state, o).metals > 0);
  const crowd = r.transit ? 0 : state.replicants.filter((o) => o !== r && !o.transit && o.systemId === r.systemId).length;

  // Research works anywhere, even between stars (POC 5.3).
  if (!mine.some((j) => j.payload.kind === 'research') && !guestOfPlayer(state, r)) {
    for (const t of TECHS) {
      if (has(r, t.id) || r.shared.includes(t.id) || !prereqMet(r, t.id)) continue;
      const lean = (BRANCH_DRIVE[t.branch] ?? []).reduce((m, k) => Math.max(m, d[k]), 0);
      add('research', t.id, 0.4 + 0.1 * lean, { rare: RESEARCH.rare[t.tier - 1]! }, `${tech(t.id).name} (${BRANCHES.find((b) => b.id === t.branch)!.name})`);
    }
  }
  if (r.transit) return out;

  const sys = system(state, r.systemId);
  const guest = guestOfPlayer(state, r);
  const reserve = reserveOf(state, r);
  const ops = state.operations.filter((o) => o.systemId === sys.id);
  const myDrones = state.drones.filter((x) => x.ownerId === r.id);
  const idleHere = myDrones.filter((x) => x.systemId === sys.id && x.operationId === null);
  const freeSlots = ops.filter((o) => canMine(state, 'general', o)).reduce((n, o) => n + Math.max(0, o.slots - state.drones.filter((x) => x.operationId === o.id).length), 0);
  const building = (id: BuildId) => mine.some((j) => j.payload.kind === 'build' && j.payload.buildId === id);

  // Exploring this system and the sky.
  if (!mine.some((j) => j.payload.kind === 'survey') && now - (r.ai.surveyed[sys.id] ?? -Infinity) > SURVEY_EVERY) add('survey', sys.id, 0.8, undefined, 'see what the sky looks like from here');
  if (!mine.some((j) => j.payload.kind === 'scan')) {
    for (const b of sys.bodies) {
      if (b.scanLevel === 0) add('scan', `${b.id}:1`, 0.7, undefined, `surface scan of ${nameOf(state, b.id, r.id)}`);
      else if (b.scanLevel === 1 && r.components.sensors >= 2 && (b.type === 'belt' || b.type === 'dwarf' || has(r, 'spectroscopy'))) add('scan', `${b.id}:2`, 0.6, undefined, `deep scan of ${nameOf(state, b.id, r.id)}`);
    }
  }
  // Talking to another copy here.
  for (const o of state.replicants) {
    if (o === r || o.transit || o.systemId !== sys.id || o.id === state.pov) continue;
    if (mine.some((j) => j.payload.kind === 'reconcile') || state.jobs.some((j) => j.ownerId === o.id && j.payload.kind === 'reconcile')) continue;
    add('reconcile', o.id, 0.7, undefined, `swap notes with ${o.name}`);
  }

  if (!guest) {
    // Mining: operations, power, slots and drones.
    if (!building('operation')) {
      for (const b of sys.bodies) {
        if (b.scanLevel === 0 || ops.some((o) => o.bodyId === b.id)) continue;
        const rates = MINING_RATES[b.type].general;
        const yieldRes = RESOURCES.filter((res) => rates[res] > 0 && b.deposits[res] > 0 && (res !== 'rare' || b.scanLevel >= 2));
        if (!yieldRes.length) continue;
        if (bootstrapping && metalHere && !yieldRes.includes('metals')) continue;
        const cap = Math.max(1, systemCap(state, sys));
        const need = Math.max(...yieldRes.map((res) => 1 - Math.min(1, sys.stockpile[res] / cap)));
        const rate = yieldRes.reduce((n, res) => n + rates[res] * (res === 'rare' ? 10 : 1), 0) / 50;
        // A mine without drones is wasted metal: only open one when a drone is free or can be built, and not while another mine sits empty.
        const emptyMine = ops.some((o) => !state.drones.some((x) => x.operationId === o.id));
        const drones = emptyMine ? 0.1 : idleHere.length > 0 ? 1 : myDrones.length < maxDrones(r) + autonomyCap(r) ? 0.4 : 0.1;
        add('operation', b.id, Math.min(1, rate) * (0.5 + need) * drones, BUILDS.operation.cost, `open a mine on ${nameOf(state, b.id, r.id)}`, AFFINITY.operation, reserve);
      }
    }
    for (const o of ops) {
      if (!canMine(state, 'general', o) && !canMine(state, 'extractor', o)) continue; // worked out: no point powering or growing it
      const working = state.drones.filter((x) => x.operationId === o.id).length;
      if (working > 0 && o.reactors === 0 && !building('standaloneReactor')) add('reactor', o.id, state.drones.some((x) => x.operationId === o.id && x.state === 'unpowered') ? 1 : 0.8, BUILDS.standaloneReactor.cost, `power the mine on ${nameOf(state, o.bodyId, r.id)} when the ship is away`, AFFINITY.reactor, reserve);
      if (working >= o.slots && idleHere.length > 0 && !building('operationExpansion')) add('expand', o.id, 0.6, BUILDS.operationExpansion.cost, `make room at ${nameOf(state, o.bodyId, r.id)}`, AFFINITY.expand, reserve);
    }
    const pendingDrones = mine.filter((j) => j.payload.kind === 'build' && (j.payload.buildId === 'generalDrone' || j.payload.buildId === 'extractorDrone')).length;
    if (myDrones.length + pendingDrones < maxDrones(r) + autonomyCap(r) && freeSlots > idleHere.length + pendingDrones) {
      add('drone', 'generalDrone', 0.7, BUILDS.generalDrone.cost, 'another drone for an empty slot', AFFINITY.drone, reserve);
      const rareOp = ops.some((o) => { const b = sys.bodies.find((x) => x.id === o.bodyId)!; return (b.type === 'belt' || b.type === 'dwarf') && b.scanLevel >= 2 && b.deposits.rare > 0; });
      if (rareOp && r.components.sensors >= 2 && !myDrones.some((x) => x.kind === 'extractor')) add('drone', 'extractorDrone', 0.6, BUILDS.extractorDrone.cost, 'an extractor for rare elements', AFFINITY.drone, reserve);
    }
    // Upgrades, one per component at a time.
    for (const [comp, chain] of Object.entries(UPGRADE_CHAIN) as [keyof Components, readonly BuildId[]][]) {
      const lvl = r.components[comp];
      const next = chain[lvl - 1];
      if (!next || chain.some((b) => building(b))) continue;
      let value = 0.6;
      if (comp === 'fabricator' && lvl === 1) value = 0.9; // copies need Fabricator 2
      if (comp === 'drive' && lvl === 1) value = 0.85; // and a drive to leave
      if (comp === 'droneBay' && myDrones.length < maxDrones(r)) value = 0.3;
      add('upgrade', next, value, BUILDS[next].cost, `upgrade the ${comp} to level ${lvl + 1}`, COMPONENT_AFFINITY[comp], reserve);
    }
    // Replication (POC 5.2): needs Fabricator 2.
    const stage = nextCopyStage(state, r);
    if (r.components.fabricator >= 2 && stage && !copyStarved(state, r)) add('copy', String(state.replicants.length), 0.9, copyCost(r, stage), stage === 'copyHull' ? 'build another copy' : 'finish the copy in progress');
  }

  // Travel (POC 5.2): known stars with nobody there or heading there, as far as I know.
  // A half-built copy normally keeps a copy home, unless this system can't supply what it still needs.
  if (r.components.drive >= 2 && ((!r.copyStage && !nextCopyStageQueued(state, r)) || copyStarved(state, r) || slowStar(r))) {
    // A star that has run out of metals or volatiles for good is a place to leave.
    const starved = !canProduce(state, sys.id, 'metals') || !canProduce(state, sys.id, 'volatiles') || copyStarved(state, r) || slowStar(r);
    const claimed = new Set<string>([...Object.values(r.memory).map((m) => m.systemId)]);
    for (const m of state.messages) if (m.to === r.id && m.deliveredAt !== undefined && m.trip && m.trip.arriveAt > now - 50 * YEAR_MS) claimed.add(m.trip.toSystemId);
    for (const [sysId, k] of Object.entries(state.knowledge[r.id] ?? {})) {
      if (sysId === sys.id || claimed.has(sysId)) continue;
      const to = system(state, sysId);
      const ly = distanceLy(sys, to);
      if (ly > 16) continue;
      const fuel = fuelFor(ly, r);
      if (fuel > cargoCap(r)) continue;
      const fresh = k.level === 'visited' ? 0.4 : 1;
      const value = 0.9 * fresh * (1 / (1 + ly / 6)) * (1 + 1.5 * crowd) * (starved ? 3 : 1);
      const kit = starterKit(state, r);
      add('travel', sysId, value, { volatiles: fuel + kit.volatiles, metals: kit.metals }, `head for ${nameOf(state, sysId, r.id)} (${ly.toFixed(1)} ly)`);
    }
  }
  void knowledgeOf;
  return out;
}

/**
 * Enough to start over at a new star (a mine and a drone) plus fuel for one more hop in case that star
 * has no volatiles; doubled when the stockpile is shared, since a leaving copy takes half. A resource this
 * system can't produce isn't waited for: the copy takes what there is.
 */
export function starterKit(state: GameState, r: Replicant): { metals: number; volatiles: number } {
  const sharing = !r.transit && state.replicants.some((o) => o !== r && !o.transit && o.systemId === r.systemId);
  const k = sharing ? 2 : 1;
  const stock = stockOf(state, r);
  const kit = { metals: k * ((BUILDS.operation.cost.metals ?? 0) + (BUILDS.generalDrone.cost.metals ?? 0) + 40), volatiles: k * ((BUILDS.generalDrone.cost.volatiles ?? 0) + 20 + fuelFor(6, r)) };
  // Waited three years for supplies already: this star is slow, so go with what there is.
  // (Never with less than a mine's worth of metal, unless this star can't make more anyway.)
  if ((r.ai.kitWaits ?? 0) >= 3) { kit.metals = Math.min(kit.metals, k * ((BUILDS.operation.cost.metals ?? 0) + 10)); kit.volatiles = 0; }
  if (!r.transit) for (const res of ['metals', 'volatiles'] as const) if (!canProduce(state, r.systemId, res)) kit[res] = Math.min(kit[res], Math.max(0, Math.floor(stock[res]) - (res === 'volatiles' ? fuelFor(16, r) : 0)));
  return kit;
}

/** Could this system ever supply a resource: a body that still holds it and a drone that can mine it there? */
export function canProduce(state: GameState, systemId: string, res: Resource): boolean {
  return system(state, systemId).bodies.some((b) => b.deposits[res] > 0 && (MINING_RATES[b.type].general[res] > 0 || (res === 'rare' && MINING_RATES[b.type].extractorRare > 0)));
}

/** Copy plans waited out eight times in a row (most of a decade): this star can't keep up, so moving on becomes an option. */
function slowStar(r: Replicant): boolean {
  return (r.ai.copyWaits ?? 0) >= 8;
}

/** The copy in progress needs something this system has run out of for good. */
export function copyStarved(state: GameState, r: Replicant): boolean {
  if (r.transit) return false;
  const stage = nextCopyStage(state, r);
  if (!stage) return false;
  const cost = copyCost(r, stage);
  const stock = stockOf(state, r);
  return (['metals', 'volatiles', 'rare'] as const).some((res) => (cost[res] ?? 0) > stock[res] && !canProduce(state, r.systemId, res));
}

function nextCopyStageQueued(state: GameState, r: Replicant): boolean {
  return state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'build' && ['copyHull', 'copySystems', 'copyImprint'].includes(j.payload.buildId));
}

/** A plain-language line for a plan, as copies report it ("Plan: open a mine on Ross 128-2"). */
export function planLabel(state: GameState, r: Replicant, p: AiPlan): string {
  const t = p.target ?? '';
  const body = (id: string) => nameOf(state, id.split(':')[0]!, r.id);
  const label: Record<GoalKind, () => string> = {
    survey: () => 'survey the sky',
    scan: () => `${t.endsWith(':2') ? 'deep' : 'surface'} scan of ${body(t)}`,
    operation: () => `open a mine on ${body(t)}`,
    reactor: () => `build a reactor at ${body(state.operations.find((o) => o.id === t)?.bodyId ?? '')}`,
    expand: () => `expand the mine at ${body(state.operations.find((o) => o.id === t)?.bodyId ?? '')}`,
    drone: () => (t === 'extractorDrone' ? 'build an extractor drone' : 'build a drone'),
    upgrade: () => `upgrade: ${t.replace(/(\d)$/, ' $1')}`,
    research: () => `research ${tech(t as TechId).name}`,
    reconcile: () => `Reconcile with ${state.replicants.find((x) => x.id === t)?.name ?? 'a copy'}`,
    travel: () => `travel to ${nameOf(state, t, r.id)}`,
    copy: () => 'build a copy',
    answer: () => 'answer a request',
  };
  return label[p.goal]() + (p.waiting ? ` (${p.waiting})` : '');
}

/** Standing orders the player can pin from inside a copy (strong nudges, never locks). */
export const ORDER_NAMES: Record<string, string> = {
  stay: 'Stay and build',
  explore: 'Explore outward',
  grow: 'Grow the family',
  noCopies: 'No copies',
  noTravel: 'No travel',
  ...Object.fromEntries(BRANCHES.map((b) => [`research:${b.id}`, `Research ${b.name.toLowerCase()}`])),
};
