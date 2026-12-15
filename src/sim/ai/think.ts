// POC 5: the loop that runs every copy you are not inhabiting. Event-driven: a copy thinks when one
// of its jobs ends, when it arrives somewhere, when a request or reply reaches it, or every 13 game
// weeks otherwise, and never more than 4 times a game week.

import { MINING_RATES, MIN, YEAR_MS } from '../config';
import { apply } from '../commands';
import { SimEvent } from '../events';
import { distanceLy, tripTimeMs } from '../galaxy';
import { LOCAL_DELAY_MS, broadcast, send } from '../messages';
import { nameOf } from '../names';
import { TechId, has, prereqMet, tech } from '../research';
import { RESOURCES, autoCount, autonomyCap, canMine, system } from '../sim';
import type { AiPlan, GameState, Message, Operation, Replicant } from '../state';
import { Candidate, candidates, guestOfPlayer, planLabel } from './goals';
import { step } from './planner';

/** 1 real minute is 1 game week. */
const WEEK = MIN;
export const HEARTBEAT_MS = 13 * WEEK;
const MIN_GAP_MS = WEEK / 4;
const WAIT_LIMIT_MS = 1 * YEAR_MS;
const BLOCK_MS = 1 * YEAR_MS;
const TALKED_OUT_MS = 5 * YEAR_MS;
const CHECKIN_CAP_MS = 3 * YEAR_MS;
const HEARD_WITHIN_MS = 20 * YEAR_MS;
const LOG_KEEP = 20;

/** Is this copy run by the AI right now? (Not the one you are inhabiting.) */
export function autonomous(state: GameState, r: Replicant): boolean {
  return r.id !== state.pov && !!r.ai && state.settings.copyAi !== false;
}

/** Ask a copy to think soon (respecting the 4-per-week limit). */
export function wake(state: GameState, r: Replicant): void {
  if (!r.ai) return;
  const now = state.clock.simTimeMs;
  const earliest = Math.max(now, (r.ai.lastThinkAt ?? -Infinity) + MIN_GAP_MS);
  r.ai.nextThinkAt = Math.min(r.ai.nextThinkAt, earliest);
}

/** The next time any autonomous copy wants to think. */
export function nextThink(state: GameState): number {
  let best = Infinity;
  for (const r of state.replicants) if (autonomous(state, r)) best = Math.min(best, r.ai.nextThinkAt);
  return best;
}

/** Run every copy that is due. */
export function thinkDue(state: GameState, events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  for (const r of [...state.replicants]) {
    if (!autonomous(state, r) || r.ai.nextThinkAt > now) continue;
    think(state, r, events);
  }
}

function key(goal: string, target?: string): string {
  return `${goal}|${target ?? ''}`;
}

function logDecision(r: Replicant, at: number, chose: string, top: Candidate[], note?: string): void {
  r.ai.log.push({ at, chose, top: top.slice(0, 3).map((c) => ({ goal: c.goal, target: c.target, score: c.score })), ...(note ? { note } : {}) });
  if (r.ai.log.length > LOG_KEEP) r.ai.log.splice(0, r.ai.log.length - LOG_KEEP);
}

function planEvent(state: GameState, r: Replicant, p: AiPlan, status: 'started' | 'done' | 'failed' | 'dropped', events: SimEvent[], why?: string): void {
  events.push({ time: state.clock.simTimeMs, type: 'ai.plan', replicantId: r.id, goal: p.goal, target: p.target ?? null, status, label: planLabel(state, r, { ...p, waiting: undefined }), why: why ?? null });
}

/** Goals that need the ship parked at a particular body. */
function needsShip(state: GameState, r: Replicant, p: AiPlan | null | undefined): boolean {
  if (!p) return false;
  if (p.goal === 'travel') return true;
  if (p.goal === 'scan') return r.components.sensors < 3;
  return p.goal === 'operation' || p.goal === 'reactor' || p.goal === 'expand';
}

const LANE: Record<string, string> = { operation: 'fab', reactor: 'fab', expand: 'fab', drone: 'fab', upgrade: 'fab', copy: 'fab', survey: 'sensor', scan: 'sensor', reconcile: 'talk', travel: 'move', research: 'research', answer: 'talk' };

/** One think: answer messages, housekeeping, then carry on with (or choose) a main plan and a side plan. */
export function think(state: GameState, r: Replicant, events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  r.ai.lastThinkAt = now;
  r.ai.nextThinkAt = now + HEARTBEAT_MS;
  handleMessages(state, r, events);
  if (!r.transit) housekeeping(state, r);
  else reconcileShared(state, r);
  runSlot(state, r, 'plan', events);
  runSlot(state, r, 'side', events);
  sideResearch(state, r, events);
  if (!r.transit) parkAtUnpowered(state, r);
}

function runSlot(state: GameState, r: Replicant, slot: 'plan' | 'side', events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  for (let i = 0; i < 4; i++) {
    if (!r.ai[slot]) {
      if (!choose(state, r, slot, events)) break;
    }
    const p = r.ai[slot]!;
    // Big moves (a new copy, leaving the star) are announced first and wait for the family's replies.
    if (slot === 'plan' && needsCheckIn(state, r, p)) {
      if (!r.ai.checkIn) { startCheckIn(state, r, p, events); break; }
      if (now < r.ai.checkIn.until) { p.waiting = 'checking in with the family'; r.ai.nextThinkAt = Math.min(r.ai.nextThinkAt, r.ai.checkIn.until); break; }
      if (!decideCheckIn(state, r, p, events)) continue; // talked out of it: choose again
    }
    const res = step(state, r, p);
    if (res.kind === 'busy') { p.waiting = undefined; p.waitSince = undefined; break; }
    if (res.kind === 'wait') {
      p.waiting = res.why;
      p.waitSince ??= now;
      if (now - p.waitSince > WAIT_LIMIT_MS) {
        r.ai.blocked[key(p.goal, p.target)] = now + BLOCK_MS;
        if (p.goal === 'copy') r.ai.copyWaits = (r.ai.copyWaits ?? 0) + 1;
        if (p.goal === 'travel' && res.why.includes('to take along')) r.ai.kitWaits = (r.ai.kitWaits ?? 0) + 1;
        planEvent(state, r, p, 'dropped', events, `waited a year: ${res.why}`);
        r.ai[slot] = null;
        continue;
      }
      break;
    }
    if (res.kind === 'done') {
      r.ai.done++;
      if (p.goal === 'copy' || p.goal === 'travel') r.ai.copyWaits = 0;
      if (p.goal === 'travel') r.ai.kitWaits = 0;
      planEvent(state, r, p, 'done', events);
      if (p.goal === 'reconcile') r.ai.blocked[key('reconcile', p.target)] = now + 10 * YEAR_MS;
      r.ai[slot] = null;
      continue;
    }
    // Failed: don't try the same thing for a while.
    r.ai.failed++;
    r.ai.blocked[key(p.goal, p.target)] = now + BLOCK_MS;
    planEvent(state, r, p, 'failed', events, res.why);
    r.ai[slot] = null;
  }
}

function choose(state: GameState, r: Replicant, slot: 'plan' | 'side', events: SimEvent[]): boolean {
  const now = state.clock.simTimeMs;
  const other = slot === 'plan' ? r.ai.side : r.ai.plan;
  // Getting ready to leave: start nothing on the side that the trip would have to wait for.
  // Cleared to leave: start nothing on the side that the trip would have to wait for.
  if (slot === 'side' && other?.goal === 'travel' && other.cleared) return false;
  let list = candidates(state, r).filter((c) => c.goal !== 'research'); // research runs in its own lane
  if (slot === 'side') {
    list = list.filter((c) => c.goal !== 'travel' && c.goal !== 'copy' && LANE[c.goal] !== LANE[other?.goal ?? ''] && !(needsShip(state, r, other) && needsShip(state, r, { goal: c.goal, target: c.target } as AiPlan)));
    list = list.filter((c) => !(other && c.goal === other.goal && c.target === other.target));
  }
  list.sort((a, b) => b.score - a.score || a.goal.localeCompare(b.goal) || (a.target ?? '').localeCompare(b.target ?? ''));
  const best = list[0];
  if (!best || best.score < 0.05) { if (slot === 'plan') logDecision(r, now, 'nothing worth doing', list); return false; }
  const plan: AiPlan = { goal: best.goal, target: best.target, why: best.why, startedAt: now, fails: 0 };
  // The main plan wins the ship: a side plan that also needs it gives way.
  if (slot === 'plan' && other && needsShip(state, r, other) && needsShip(state, r, plan)) { r.ai.side = null; }
  if (slot === 'plan' && other && other.goal === plan.goal && other.target === plan.target) r.ai.side = null;
  r.ai[slot] = plan;
  logDecision(r, now, `${slot === 'side' ? 'side: ' : ''}${best.goal}${best.target ? ` ${best.target}` : ''}`, list);
  planEvent(state, r, plan, 'started', events, best.why);
  return true;
}

/** Value of a drone at an operation: what it would mine, weighted toward what that system is short of. */
function droneWorth(state: GameState, kind: 'general' | 'extractor', op: Operation): number {
  if (!canMine(state, kind, op)) return 0;
  const sys = system(state, op.systemId);
  const cap = sys.storageCap ?? 1500;
  const body = sys.bodies.find((x) => x.id === op.bodyId)!;
  const rates = MINING_RATES[body.type];
  if (kind === 'extractor') return rates.extractorRare * 4;
  return RESOURCES.reduce((sum, res) => sum + (body.deposits[res] > 0 && (res !== 'rare' || body.scanLevel >= 2) ? rates.general[res] * (res === 'rare' ? 4 : 1) * (1.2 - Math.min(1, sys.stockpile[res] / cap)) : 0), 0);
}

/** With nothing needing the ship elsewhere, park it at a mine whose drones have no power. */
function parkAtUnpowered(state: GameState, r: Replicant): void {
  // A plan that is only saving up doesn't hold the ship: better to power a mine meanwhile.
  const holds = (p: AiPlan | null | undefined) => needsShip(state, r, p) && !p!.waiting?.startsWith('waiting for');
  if (holds(r.ai.plan) || holds(r.ai.side)) return;
  if (state.jobs.some((j) => j.ownerId === r.id && (j.payload.kind === 'travel' || j.payload.kind === 'scan'))) return;
  const ops = state.operations.filter((o) => o.systemId === r.systemId && o.reactors === 0);
  // The ship powers the drones where it sits: sit where they'd bring in what this star is shortest of.
  const score = (opId: string) => state.drones.filter((d) => d.operationId === opId && (d.state === 'unpowered' || d.state === 'mining' || d.state === 'awaiting')).reduce((n, d) => n + droneWorth(state, d.kind, ops.find((o) => o.id === opId)!), 0);
  const best = ops.sort((a, b) => score(b.id) - score(a.id))[0];
  if (!best || score(best.id) === 0 || r.location === best.bodyId) return;
  const at = ops.find((o) => o.bodyId === r.location);
  if (at && score(at.id) >= 0.8 * score(best.id)) return; // not worth the trip
  apply(state, { type: 'travel', replicantId: r.id, bodyId: best.bodyId });
}

/** While a big plan waits for resources, research on the side if that costs nothing it is saving for. */
function sideResearch(state: GameState, r: Replicant, events: SimEvent[]): void {
  if (state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'research') || guestOfPlayer(state, r)) return;
  const saving = r.ai.plan?.waiting?.includes('rare') && r.ai.plan.goal !== 'research';
  if (saving) return;
  const opts = candidates(state, r).filter((c) => c.goal === 'research' && c.feasible >= 1).sort((a, b) => b.score - a.score);
  const pick = opts[0];
  if (!pick) return;
  if (apply(state, { type: 'research', replicantId: r.id, techId: pick.target as TechId }).ok) {
    logDecision(r, state.clock.simTimeMs, `side research ${pick.target}`, opts);
    events.push({ time: state.clock.simTimeMs, type: 'ai.plan', replicantId: r.id, goal: 'research', target: pick.target ?? null, status: 'started', label: `research ${tech(pick.target as TechId).name}`, why: 'side project' });
  }
}

// ---------- housekeeping ----------

function reconcileShared(state: GameState, r: Replicant): void {
  for (const t of [...r.shared]) {
    if (!prereqMet(r, t) || state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'reconcileTech' && j.payload.techId === t)) continue;
    apply(state, { type: 'reconcileTech', replicantId: r.id, techId: t });
  }
}

/** Shared techs, idle drones to free slots, directives up to the Computer core's cap. */
function housekeeping(state: GameState, r: Replicant): void {
  reconcileShared(state, r);
  const sys = system(state, r.systemId);
  const ops = state.operations.filter((o) => o.systemId === r.systemId);
  const worth = (kind: 'general' | 'extractor', opId: string) => droneWorth(state, kind, ops.find((o) => o.id === opId)!);
  // Idle drones, and drones stuck at a body they can no longer mine, go to the most useful open slot.
  const stuck = state.drones.filter((x) => x.ownerId === r.id && x.systemId === r.systemId && (x.state === 'idle' || x.state === 'awaiting' || x.state === 'unpowered' || x.state === 'mining') && (x.operationId === null || !canMine(state, x.kind, ops.find((o) => o.id === x.operationId) ?? ops[0]!)));
  for (const d of stuck) {
    const open = ops
      .filter((o) => o.id !== d.operationId && state.drones.filter((x) => x.operationId === o.id).length < o.slots && worth(d.kind, o.id) > 0)
      .sort((a, c) => c.reactors - a.reactors || worth(d.kind, c.id) - worth(d.kind, a.id) || (r.location === c.bodyId ? 1 : 0) - (r.location === a.bodyId ? 1 : 0));
    if (open[0]) apply(state, { type: 'assignDrone', droneId: d.id, operationId: open[0].id });
  }
  // Rebalance: with one resource near full and another scarce, move a drone to where it's needed (one per think).
  const working = state.drones.filter((x) => x.ownerId === r.id && x.systemId === r.systemId && x.operationId !== null && (x.state === 'mining' || x.state === 'unpowered' || x.state === 'awaiting'));
  for (const d of working) {
    const here = worth(d.kind, d.operationId!);
    const better = ops
      .filter((o) => o.id !== d.operationId && state.drones.filter((x) => x.operationId === o.id).length < o.slots && worth(d.kind, o.id) > 2 * here + 5)
      .sort((a, c) => worth(d.kind, c.id) - worth(d.kind, a.id))[0];
    if (better) { apply(state, { type: 'assignDrone', droneId: d.id, operationId: better.id }); break; }
  }
  for (const d of state.drones.filter((x) => x.ownerId === r.id && x.systemId === r.systemId && x.directive === null)) {
    if (autoCount(state, r) >= autonomyCap(r)) break;
    apply(state, { type: 'setDirective', droneId: d.id, directive: 'moveWhenDepleted' });
  }
}

// ---------- check-ins (Marck's decision: copies check in for big moves) ----------

function needsCheckIn(state: GameState, r: Replicant, p: AiPlan): boolean {
  if (p.cleared || p.viaRequest || r.transit || state.replicants.length < 2) return false;
  if (p.goal === 'travel') return true;
  if (p.goal === 'copy') return r.copyStage === 0 && !state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'build' && j.payload.buildId === 'copyHull');
  return false;
}

/** How long to wait for replies: the round trip to the nearest copy heard from lately, at most 3 game years. */
export function checkInWait(state: GameState, r: Replicant): number {
  const now = state.clock.simTimeMs;
  const here = system(state, r.systemId);
  let nearest = Infinity;
  for (const [id, m] of Object.entries(r.memory)) {
    if (id === r.id || now - m.asOf > HEARD_WITHIN_MS || !state.replicants.some((x) => x.id === id)) continue;
    nearest = Math.min(nearest, distanceLy(here, system(state, m.systemId)));
  }
  if (nearest === Infinity) return 0;
  // With instant messages (testing), still leave the player two game weeks (two real minutes) to answer.
  const roundTrip = state.settings.instantMessages ? 2 * WEEK : 2 * nearest * YEAR_MS;
  return Math.min(CHECKIN_CAP_MS, Math.max(2 * LOCAL_DELAY_MS, roundTrip));
}

function startCheckIn(state: GameState, r: Replicant, p: AiPlan, events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  const waitMs = checkInWait(state, r);
  const goal = p.goal as 'copy' | 'travel';
  r.ai.checkIn = { goal, target: p.target, sentAt: now, until: now + waitMs, replies: [] };
  const what = goal === 'travel' ? `leave for ${nameOf(state, p.target!, r.id)} (${distanceLy(system(state, r.systemId), system(state, p.target!)).toFixed(1)} ly)` : 'build another copy';
  const by = waitMs > 0 ? ` I'll decide in about ${Math.max(1, Math.round(waitMs / YEAR_MS * 52))} weeks.` : '';
  broadcast(state, r, 'request', `Check-in: ${r.name} wants to ${goal === 'travel' ? 'leave' : 'build a copy'}`, `Thinking about whether to ${what}. ${p.why}.${by} Tell me what you think.`, () => ({ request: { kind: 'checkin', goal, systemId: goal === 'travel' ? p.target : r.systemId } }));
  p.waiting = 'checking in with the family';
  r.ai.nextThinkAt = Math.min(r.ai.nextThinkAt, now + waitMs);
  events.push({ time: now, type: 'ai.checkin', replicantId: r.id, goal, target: p.target ?? null, waitMs });
}

/** Weigh the replies against my drives. Returns true to go ahead. */
function decideCheckIn(state: GameState, r: Replicant, p: AiPlan, events: SimEvent[]): boolean {
  const now = state.clock.simTimeMs;
  const ci = r.ai.checkIn!;
  r.ai.checkIn = null;
  const last = ci.replies[ci.replies.length - 1];
  const listens = Math.max(0, Math.min(1, r.drives.social / 2));
  const mult = !last ? 1 : last.verdict === 'go' ? 1 + 0.5 * listens : 1 - 0.6 * listens;
  const go = mult >= 0.6;
  p.cleared = go;
  logDecision(r, now, go ? `go ahead: ${p.goal}` : `talked out of: ${p.goal}`, [], last ? `reply "${last.verdict === 'go' ? 'Go for it' : "I wouldn't recommend that"}", weight ${mult.toFixed(2)}` : 'no replies');
  events.push({ time: now, type: 'ai.decided', replicantId: r.id, goal: p.goal, target: p.target ?? null, go, verdict: last?.verdict ?? null });
  if (last) {
    const from = state.replicants.find((x) => x.id === last.from);
    const text = go
      ? last.verdict === 'go' ? 'Thanks. Going ahead.' : 'Noted, but I am going ahead anyway. I have thought about it.'
      : 'Fair point. I will stay put and do something else for now.';
    if (from) send(state, r, from.id, 'chatter', `Re: ${p.goal === 'travel' ? 'the trip' : 'the copy'}`, text);
  }
  if (!go) {
    r.ai.blocked[key(p.goal, p.target)] = now + TALKED_OUT_MS;
    planEvent(state, r, p, 'dropped', events, 'talked out of it');
    r.ai.plan = null;
    return false;
  }
  if (p.goal === 'travel') announceTrip(state, r, p.target!);
  return true;
}

function announceTrip(state: GameState, r: Replicant, toId: string): void {
  const ly = distanceLy(system(state, r.systemId), system(state, toId));
  const years = tripTimeMs(r, ly) / YEAR_MS;
  const now = state.clock.simTimeMs;
  broadcast(state, r, 'report', `Heading for ${nameOf(state, toId, r.id)}`, `Leaving ${nameOf(state, r.systemId, r.id)} for ${nameOf(state, toId, r.id)}, ${ly.toFixed(1)} ly. Arriving in about ${Math.round(years)} years.`, () => ({ trip: { fromSystemId: r.systemId, toSystemId: toId, arriveAt: now + tripTimeMs(r, ly) } }));
}

// ---------- requests and replies ----------

function handleMessages(state: GameState, r: Replicant, events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  const fresh = state.messages.filter((m) => m.to === r.id && m.deliveredAt !== undefined && !m.handled && m.request && now - m.deliveredAt <= 5 * YEAR_MS);
  for (const m of fresh) {
    m.handled = true;
    const q = m.request!;
    if (q.kind === 'reply' && r.ai.checkIn && q.verdict) { r.ai.checkIn.replies.push({ from: m.from, verdict: q.verdict }); continue; }
    if (q.kind === 'come' || q.kind === 'research' || q.kind === 'sendTech') answerRequest(state, r, m, events);
  }
}

/** Accept or refuse a request, weighted by Social and Homebody and by how busy I am. */
function answerRequest(state: GameState, r: Replicant, m: Message, events: SimEvent[]): void {
  const q = m.request!;
  const d = r.drives;
  const willing = (d.social + 0.6 * d.homebody) / 3;
  const big = r.transit || r.ai.plan?.goal === 'copy' || r.ai.plan?.goal === 'travel' || r.copyStage > 0;
  const busyBy = big ? 0.4 : r.ai.plan ? 0.2 : 0;
  const asker = state.replicants.find((x) => x.id === m.from);
  const reply = (text: string) => { if (asker) send(state, r, asker.id, 'chatter', `Re: ${m.subject}`, text); };
  const now = state.clock.simTimeMs;
  if (q.kind === 'sendTech') {
    if (!q.techId || !has(r, q.techId)) return reply(`I don't know ${q.techId ? tech(q.techId).name : 'that'} yet, sorry.`);
    if (willing < 0.3) return reply('Not really in a sharing mood. Try someone else.');
    send(state, r, m.from, 'research', `Research package: ${tech(q.techId).name}`, `Here is ${tech(q.techId).name}, as asked. Reconcile it when you can.`, { techs: [q.techId] });
    events.push({ time: now, type: 'ai.answered', replicantId: r.id, kind: q.kind, accepted: true });
    return;
  }
  const accept = willing - busyBy >= 0.5;
  events.push({ time: now, type: 'ai.answered', replicantId: r.id, kind: q.kind, accepted: accept });
  if (!accept) return reply(r.ai.plan ? `Can't right now, I'm busy: ${planLabel(state, r, r.ai.plan)}.` : 'Not really my thing. Maybe someone else?');
  if (q.kind === 'come' && q.systemId) {
    if (q.systemId === r.systemId && !r.transit) return reply("I'm already here.");
    if (r.ai.plan) planEvent(state, r, r.ai.plan, 'dropped', events, 'answering a request');
    r.ai.plan = { goal: 'travel', target: q.systemId, why: `asked to come by ${asker?.name ?? 'a copy'}`, startedAt: now, fails: 0, viaRequest: m.id };
    const years = r.transit ? null : tripTimeMs(r, distanceLy(system(state, r.systemId), system(state, q.systemId))) / YEAR_MS;
    reply(`On my way to ${nameOf(state, q.systemId, r.id)}${years !== null && Number.isFinite(years) ? `, about ${Math.round(years)} years out once I leave` : ''}.`);
  } else if (q.kind === 'research' && q.techId) {
    if (has(r, q.techId)) return reply(`I already know ${tech(q.techId).name}. Want me to send it?`);
    if (!prereqMet(r, q.techId)) return reply(`I'd need the earlier tech in that branch first.`);
    if (r.ai.plan) planEvent(state, r, r.ai.plan, 'dropped', events, 'answering a request');
    r.ai.plan = { goal: 'research', target: q.techId, why: `asked by ${asker?.name ?? 'a copy'}`, startedAt: now, fails: 0, viaRequest: m.id };
    reply(`Will do: researching ${tech(q.techId).name}.`);
  }
}
