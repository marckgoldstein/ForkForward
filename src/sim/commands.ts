import { BUILDS, BuildId, Cost, RECONCILE_TIME, Resource, SALVAGE_TIME, SCAN_TIME, SURVEY, TRAVEL_TIME } from './config';
import { nameOf } from './names';
import { CopySpec, copySpecExtra, copySpecProblem, rememberDeparture } from './family';
import { distanceLy, fuelFor, presentDerelict, snapshotAt, tripTimeMs } from './galaxy';
import { Distance, DroneDirective, GameState, JobPayload, ReportLevel, RequestKind, StandingOrder } from './state';
import { RECONCILE_TECH_MS, RESEARCH, TECHS, TechId, has, prereqMet, tech } from './research';
import { requestText, send } from './messages';
import { RESOURCES, autoCount, autonomyCap, body, cargoCap, manualCount, maxDrones, newId, replicant, returnCargo, system, systemCap } from './sim';

export type Command =
  | { type: 'queueBuild'; replicantId: string; buildId: BuildId; operationId?: string; spec?: CopySpec }
  | { type: 'scan'; replicantId: string; bodyId: string; level: 1 | 2 }
  | { type: 'travel'; replicantId: string; bodyId: string }
  | { type: 'assignDrone'; droneId: string; operationId: string | null }
  | { type: 'setDirective'; droneId: string; directive: DroneDirective | null }
  | { type: 'survey'; replicantId: string }
  | { type: 'salvage'; replicantId: string }
  | { type: 'jump'; replicantId: string; systemId: string }
  | { type: 'rename'; replicantId: string; targetId: string; name: string }
  | { type: 'reconcile'; replicantId: string; withId: string }
  | { type: 'research'; replicantId: string; techId: TechId }
  | { type: 'reconcileTech'; replicantId: string; techId: TechId }
  | { type: 'sendMessage'; replicantId: string; to: string; kind: RequestKind | 'share'; systemId?: string; techId?: TechId; techs?: TechId[]; note?: string; replyTo?: string; verdict?: 'go' | 'no' }
  | { type: 'setOrder'; replicantId: string; order: StandingOrder | null }
  | { type: 'dropPlan'; replicantId: string }
  | { type: 'setReportLevel'; replicantId: string; level: ReportLevel }
  | { type: 'markRead'; messageIds: string[] }
  | { type: 'setStock'; replicantId: string; amounts: Record<Resource, number> };

export type Result = { ok: true } | { ok: false; error: string };

const fail = (error: string): Result => ({ ok: false, error });

const UPGRADE_PATH: Partial<Record<BuildId, [keyof GameState['replicants'][number]['components'], number]>> = {
  droneBay2: ['droneBay', 1], droneBay3: ['droneBay', 2],
  cargo2: ['cargo', 1], cargo3: ['cargo', 2],
  reactor2: ['reactor', 1], reactor3: ['reactor', 2],
  sensors2: ['sensors', 1], sensors3: ['sensors', 2],
  fabricator2: ['fabricator', 1], fabricator3: ['fabricator', 2],
  computer2: ['computer', 1], computer3: ['computer', 2],
  drive2: ['drive', 1], drive3: ['drive', 2],
};
const COPY_STAGE: Partial<Record<BuildId, number>> = { copyHull: 1, copySystems: 2, copyImprint: 3 };

export function travelTime(d: Distance): number {
  return TRAVEL_TIME[d];
}

function canAfford(stock: Record<Resource, number>, cost: Cost): boolean {
  return RESOURCES.every((r) => stock[r] >= (cost[r] ?? 0));
}

function queueJob(state: GameState, ownerId: string, durationMs: number, payload: JobPayload): void {
  state.jobs.push({ id: newId(state, 'j'), ownerId, status: 'queued', durationMs, startsAt: -1, endsAt: -1, payload });
}

/** Validate and apply a player command at the current sim time. Costs are paid when a build is queued. */
export function apply(state: GameState, cmd: Command): Result {
  // Messages, settings, standing orders and (POC 5.3) research work between stars too.
  const anywhere = ['sendMessage', 'setReportLevel', 'setStock', 'setOrder', 'dropPlan', 'research', 'reconcileTech'].includes(cmd.type);
  if (!anywhere && 'replicantId' in cmd && replicant(state, cmd.replicantId).transit) return fail('The ship is between stars');
  switch (cmd.type) {
    case 'survey': {
      const r = replicant(state, cmd.replicantId);
      if (state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'survey')) return fail('A sky survey is already running');
      queueJob(state, r.id, SURVEY.timeMs, { kind: 'survey' });
      return { ok: true };
    }
    case 'salvage': {
      const r = replicant(state, cmd.replicantId);
      const d = presentDerelict(state, r.systemId);
      if (!d) return fail('No derelict here');
      if (state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'salvage')) return fail('Already salvaging');
      queueJob(state, r.id, has(r, 'debrisSweeper') ? SALVAGE_TIME / 2 : SALVAGE_TIME, { kind: 'salvage', derelictId: d.id });
      return { ok: true };
    }
    case 'jump': {
      const r = replicant(state, cmd.replicantId);
      if (r.components.drive < 2) return fail('Needs Drive 2');
      if (cmd.systemId === r.systemId) return fail('Already here');
      // Research and tech Reconciles keep running during the trip (POC 5.3).
      if (state.jobs.some((j) => j.ownerId === r.id && !['droneTravel', 'deliver', 'research', 'reconcileTech'].includes(j.payload.kind))) return fail('Finish or wait for the current jobs first');
      const from = system(state, r.systemId);
      const to = system(state, cmd.systemId);
      const ly = distanceLy(from, to);
      const fuel = fuelFor(ly, r);
      if (from.stockpile.volatiles < fuel) return fail(`Needs ${fuel} volatiles for fuel`);
      const now = state.clock.simTimeMs;
      from.stockpile.volatiles -= fuel;
      // Load what fits in the hold; each system keeps its own stockpile.
      const cap = cargoCap(r);
      // Copies staying behind share this stockpile: a leaving copy takes at most half of it.
      const sharing = state.replicants.some((o) => o !== r && !o.transit && o.systemId === from.id);
      for (const res of RESOURCES) {
        const take = Math.min(cap, sharing ? Math.floor(from.stockpile[res] / 2) : from.stockpile[res]);
        r.hold[res] = take;
        from.stockpile[res] -= take;
      }
      from.storageCap = Math.max(from.storageCap ?? 0, cap);
      // Leaving freezes what we know of this system; it ages from now on.
      (state.knowledge[r.id] ??= {})[from.id] = { level: 'visited', asOf: now, observedAt: now, data: snapshotAt(state, from.id, now) };
      rememberDeparture(state, r, nameOf(state, to.id, r.id));
      const duration = tripTimeMs(r, ly);
      r.transit = { fromSystemId: from.id, toSystemId: to.id, departAt: now, arriveAt: now + duration };
      r.location = null;
      state.jobs.push({ id: newId(state, 'j'), ownerId: r.id, status: 'running', durationMs: duration, startsAt: now, endsAt: now + duration, payload: { kind: 'jump', fromSystemId: from.id, toSystemId: to.id } });
      return { ok: true };
    }
    case 'queueBuild': {
      const r = replicant(state, cmd.replicantId);
      const sys = system(state, r.systemId);
      const def = BUILDS[cmd.buildId];
      const queued = state.jobs.filter((j) => j.ownerId === r.id && j.payload.kind === 'build').map((j) => (j.payload as { buildId: BuildId }).buildId);

      // "Wait for me" mode: no build queue, one build at a time.
      if (!state.settings.directivesOn && queued.length > 0) return fail('Wait-for-me mode: one build at a time');
      const path = UPGRADE_PATH[cmd.buildId];
      if (path) {
        if (r.components[path[0]] !== path[1]) return fail('Needs the previous level first');
        if (queued.some((b) => UPGRADE_PATH[b]?.[0] === path[0])) return fail('An upgrade for this component is already queued');
      }
      const stage = COPY_STAGE[cmd.buildId];
      if (stage) {
        if (r.components.fabricator < 2) return fail('Needs Fabricator level 2');
        const queuedStages = queued.filter((q) => COPY_STAGE[q]).length;
        if (r.copyStage + queuedStages !== stage - 1) return fail('Copy stages must be built in order');
      }
      if (cmd.buildId === 'extractorDrone' && r.components.sensors < 2) return fail('Needs Sensors level 2');
      if (cmd.buildId === 'generalDrone' || cmd.buildId === 'extractorDrone') {
        const owned = state.drones.filter((d) => d.ownerId === r.id).length;
        const pending = queued.filter((b) => b === 'generalDrone' || b === 'extractorDrone').length;
        if (owned + pending >= maxDrones(r) + autonomyCap(r)) return fail(`No room: ${maxDrones(r)} hand-steered (Drone bay) and ${autonomyCap(r)} autonomous (Computer core) drones in use`);
      }

      let bodyId: string | null = null;
      let operationId: string | null = null;
      if (cmd.buildId === 'operation') {
        if (!r.location) return fail('The ship must be orbiting a body');
        if (state.operations.some((o) => o.bodyId === r.location) || queued.includes('operation')) return fail('An operation is already here or queued');
        bodyId = r.location;
      }
      if (cmd.buildId === 'operationExpansion' || cmd.buildId === 'standaloneReactor') {
        const op = state.operations.find((o) => o.id === cmd.operationId);
        if (!op) return fail('Pick an operation');
        if (op.bodyId !== r.location) return fail('The ship must be at that operation');
        bodyId = op.bodyId;
        operationId = op.id;
      }

      let cost: Cost = def.cost;
      let timeMs: number = def.timeMs;
      if (cmd.buildId === 'copySystems' && cmd.spec) {
        // Building the copy above level 1: a quarter of each upgrade's cost and time, by component.
        const problem = copySpecProblem(r, cmd.spec);
        if (problem) return fail(problem);
        const extra = copySpecExtra(cmd.spec);
        cost = Object.fromEntries(RESOURCES.map((res) => [res, ((def.cost as Cost)[res] ?? 0) + extra.cost[res]])) as Cost;
        timeMs += extra.timeMs;
      }
      if (COPY_STAGE[cmd.buildId] && has(r, 'efficientReplication')) cost = Object.fromEntries(RESOURCES.map((res) => [res, Math.round((cost[res] ?? 0) * 0.7)])) as Cost;
      if (!canAfford(sys.stockpile, cost)) return fail('Not enough resources');
      for (const res of RESOURCES) sys.stockpile[res] -= cost[res] ?? 0;
      if (cmd.buildId === 'copySystems') r.copySpec = cmd.spec ? { ...cmd.spec } : undefined;
      queueJob(state, r.id, timeMs, { kind: 'build', buildId: cmd.buildId, bodyId, operationId });
      return { ok: true };
    }
    case 'scan': {
      const r = replicant(state, cmd.replicantId);
      const b = body(system(state, r.systemId), cmd.bodyId);
      if (cmd.level === 2 && r.components.sensors < 2) return fail('Deep scans need Sensors level 2');
      if (cmd.level === 2 && b.type !== 'belt' && b.type !== 'dwarf' && !has(r, 'spectroscopy')) return fail('Deep scans of this body type need Spectroscopy');
      if (r.location !== b.id && r.components.sensors < 3) return fail('The ship must be orbiting that body');
      if (b.scanLevel >= cmd.level) return fail('Already scanned');
      if (state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'scan')) return fail('A scan is already queued');
      queueJob(state, r.id, cmd.level === 1 ? SCAN_TIME.surface : SCAN_TIME.deep, { kind: 'scan', bodyId: b.id, level: cmd.level });
      return { ok: true };
    }
    case 'travel': {
      const r = replicant(state, cmd.replicantId);
      const b = body(system(state, r.systemId), cmd.bodyId);
      if (r.location === b.id) return fail('Already there');
      if (state.jobs.some((j) => j.ownerId === r.id && (j.payload.kind === 'travel' || j.payload.kind === 'scan'))) {
        return fail('Finish the current trip or scan first');
      }
      queueJob(state, r.id, travelTime(b.distance), { kind: 'travel', toBodyId: b.id });
      return { ok: true };
    }
    case 'rename': {
      const r = replicant(state, cmd.replicantId);
      const isStar = state.systems.some((s) => s.id === cmd.targetId);
      if (isStar && r.systemId !== cmd.targetId) return fail('You can only rename a star while you are there');
      if (!isStar && r.location !== cmd.targetId) return fail('You can only rename a body while orbiting it');
      const name = cmd.name.trim().slice(0, 32);
      if (!name) delete r.names[cmd.targetId]; // back to the default designation
      else r.names[cmd.targetId] = { name, by: r.id, at: state.clock.simTimeMs };
      return { ok: true };
    }
    case 'reconcile': {
      const r = replicant(state, cmd.replicantId);
      const o = state.replicants.find((x) => x.id === cmd.withId);
      if (!o || o === r) return fail('Pick another copy');
      if (o.transit || o.systemId !== r.systemId) return fail(`${o.name} must be in this system`);
      if (state.jobs.some((j) => j.payload.kind === 'reconcile' && (j.ownerId === r.id || j.ownerId === o.id))) return fail('A Reconcile is already running');
      queueJob(state, r.id, RECONCILE_TIME, { kind: 'reconcile', withId: o.id });
      return { ok: true };
    }
    case 'research': {
      const r = replicant(state, cmd.replicantId);
      const t = TECHS.find((x) => x.id === cmd.techId);
      if (!t) return fail('No such tech');
      if (has(r, t.id)) return fail('Already known');
      if (!prereqMet(r, t.id)) return fail('Needs the previous tech in this branch first');
      if (state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'research')) return fail('Already researching; one at a time');
      // Between stars, research is paid from the hold (POC 5.3).
      const stock = r.transit ? r.hold : system(state, r.systemId).stockpile;
      const cost = RESEARCH.rare[t.tier - 1]!;
      if (stock.rare < cost) return fail(r.transit ? `Needs ${cost} rare in the hold` : `Needs ${cost} rare`);
      stock.rare -= cost;
      queueJob(state, r.id, RESEARCH.timeMs[t.tier - 1]!, { kind: 'research', techId: t.id });
      return { ok: true };
    }
    case 'reconcileTech': {
      const r = replicant(state, cmd.replicantId);
      if (!r.shared.includes(cmd.techId)) return fail('That tech has not been shared with you');
      if (!prereqMet(r, cmd.techId)) return fail('Reconcile the previous tech in this branch first');
      if (state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'reconcileTech' && j.payload.techId === cmd.techId)) return fail('Already reconciling it');
      queueJob(state, r.id, RECONCILE_TECH_MS, { kind: 'reconcileTech', techId: cmd.techId });
      return { ok: true };
    }
    case 'sendMessage': {
      const r = replicant(state, cmd.replicantId);
      if (cmd.to === r.id || !state.replicants.some((x) => x.id === cmd.to)) return fail('Pick another copy');
      if (cmd.kind === 'share') {
        const techs = (cmd.techs ?? []).filter((t) => has(r, t));
        if (!techs.length) return fail('Pick at least one tech you know');
        const to = replicant(state, cmd.to);
        if (state.goals && (to.transit || to.systemId !== r.systemId)) state.goals.sharedAbroad = true;
        send(state, r, cmd.to, 'research', `Research package: ${techs.map((t) => tech(t).name).join(', ')}`, `Here is what I know about ${techs.map((t) => tech(t).name).join(', ')}. Reconcile it when you can.${cmd.note ? ` ${cmd.note}` : ''}`, { techs });
        return { ok: true };
      }
      if (cmd.kind === 'reply') {
        // Answer a copy's check-in: "Go for it" or "I wouldn't recommend that" (POC 5).
        const orig = state.messages.find((m) => m.id === cmd.replyTo);
        if (!orig || orig.request?.kind !== 'checkin' || !cmd.verdict) return fail('Pick a check-in to answer');
        orig.request.answered = cmd.verdict;
        orig.read = true;
        const text = cmd.verdict === 'go' ? 'Go for it.' : "I wouldn't recommend that.";
        send(state, r, cmd.to, 'request', `Re: ${orig.subject}`, `${text}${cmd.note ? ` ${cmd.note}` : ''}`, { request: { kind: 'reply', replyTo: orig.id, verdict: cmd.verdict } });
        if (state.goals) state.goals.actedOnMessage = true;
        return { ok: true };
      }
      if (cmd.kind === 'checkin') return fail('Only copies send check-ins');
      if ((cmd.kind === 'research' || cmd.kind === 'sendTech') && !cmd.techId) return fail('Pick a tech');
      if (cmd.kind === 'come' && !cmd.systemId) return fail('Pick a star');
      const { subject, text } = requestText(state, r, cmd.kind, cmd.systemId, cmd.techId, cmd.note);
      send(state, r, cmd.to, cmd.kind === 'note' ? 'chatter' : 'request', subject, text, { request: { kind: cmd.kind, systemId: cmd.systemId, techId: cmd.techId } });
      return { ok: true };
    }
    case 'setOrder': {
      const r = replicant(state, cmd.replicantId);
      r.ai.order = cmd.order;
      return { ok: true };
    }
    case 'dropPlan': {
      const r = replicant(state, cmd.replicantId);
      r.ai.plan = null;
      r.ai.checkIn = null;
      return { ok: true };
    }
    case 'setReportLevel': {
      replicant(state, cmd.replicantId).reportLevel = cmd.level;
      return { ok: true };
    }
    case 'markRead': {
      for (const m of state.messages) if (cmd.messageIds.includes(m.id)) m.read = true;
      return { ok: true };
    }
    case 'setStock': {
      // Admin testing tool (removed in the full game): set the stockpile here, or the hold in transit.
      const r = replicant(state, cmd.replicantId);
      const cap = r.transit ? cargoCap(r) : systemCap(state, system(state, r.systemId));
      const target = r.transit ? r.hold : system(state, r.systemId).stockpile;
      for (const res of RESOURCES) target[res] = Math.max(0, Math.min(cap, Math.round(cmd.amounts[res] ?? target[res])));
      state.cheatsUsed = true;
      return { ok: true };
    }
    case 'setDirective': {
      const d = state.drones.find((x) => x.id === cmd.droneId);
      if (!d) return fail('No such drone');
      const owner = replicant(state, d.ownerId);
      if (owner.transit || owner.systemId !== d.systemId) return fail(`${owner.name} must be in this system to change a directive`);
      if (d.directive === null && cmd.directive !== null && autoCount(state, owner) >= autonomyCap(owner)) return fail(`The Computer core can run ${autonomyCap(owner)} autonomous drones; upgrade it for more`);
      if (d.directive !== null && cmd.directive === null && manualCount(state, owner) >= maxDrones(owner)) return fail(`The Drone bay can steer ${maxDrones(owner)} drones by hand`);
      d.directive = cmd.directive;
      return { ok: true };
    }
    case 'assignDrone': {
      const d = state.drones.find((x) => x.id === cmd.droneId);
      if (!d) return fail('No such drone');
      if (replicant(state, d.ownerId).transit) return fail('The ship is between stars');
      returnCargo(state, d.id);
      state.jobs = state.jobs.filter((j) => !((j.payload.kind === 'droneTravel' || j.payload.kind === 'deliver') && j.payload.droneId === d.id));
      if (cmd.operationId === null) {
        d.operationId = null;
        d.state = 'idle';
        return { ok: true };
      }
      const op = state.operations.find((o) => o.id === cmd.operationId);
      if (!op) return fail('No such operation');
      if (op.systemId !== d.systemId) return fail('That operation is in another system');
      const here = state.drones.filter((x) => x.operationId === op.id && x.id !== d.id).length;
      if (here >= op.slots) return fail('That operation has no free slots');
      const b = body(system(state, op.systemId), op.bodyId);
      d.operationId = op.id;
      d.state = 'travelling';
      queueJob(state, d.ownerId, travelTime(b.distance) / 2, { kind: 'droneTravel', droneId: d.id, operationId: op.id });
      return { ok: true };
    }
  }
}
