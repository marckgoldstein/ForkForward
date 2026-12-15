import { YEAR_MS } from './config';
import { SimEvent } from './events';
import { doingText, roll } from './family';
import { distanceLy, learn } from './galaxy';
import { nameOf } from './names';
import { TechId, has, tech } from './research';
import { GameState, Message, MessageType, Replicant, RequestKind } from './state';

/** Same-system messages still take 10 game minutes (effectively at once). */
export const LOCAL_DELAY_MS = (10 / (7 * 24 * 60)) * 60_000;
/** Delivered messages kept per copy (older ones are dropped from the save). */
const KEEP_DELIVERED = 150;
/** "All" report level also reports every 10 game years. */
export const PERIODIC_REPORT_MS = 10 * YEAR_MS;

/** Where a replicant is (or will be) at sim time t, following its current trip. */
export function positionAt(state: GameState, r: Replicant, t: number): { x: number; y: number } {
  const sys = (id: string) => state.systems.find((s) => s.id === id)!;
  if (!r.transit) return sys(r.systemId);
  const a = sys(r.transit.fromSystemId);
  const b = sys(r.transit.toSystemId);
  const f = Math.min(1, Math.max(0, (t - r.transit.departAt) / (r.transit.arriveAt - r.transit.departAt)));
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

/**
 * When the light front of `m` reaches its recipient. Ships are slower than light, so iterating
 * "arrive when the front reaches where the recipient will be then" converges.
 */
export function solveArrival(state: GameState, m: Message): number {
  const to = state.replicants.find((r) => r.id === m.to);
  if (!to) return Infinity;
  if (state.settings.instantMessages) return m.sentAt + LOCAL_DELAY_MS;
  let t = m.sentAt + distanceLy(m.origin, positionAt(state, to, state.clock.simTimeMs)) * YEAR_MS;
  for (let i = 0; i < 30; i++) {
    const next = m.sentAt + distanceLy(m.origin, positionAt(state, to, t)) * YEAR_MS;
    if (Math.abs(next - t) < 1) { t = next; break; }
    t = next;
  }
  return Math.max(t, m.sentAt + LOCAL_DELAY_MS);
}

/** How far a message's light front has travelled, in light-years. */
export function frontRadiusLy(m: Message, now: number): number {
  return Math.max(0, (now - m.sentAt) / YEAR_MS);
}

export function send(state: GameState, from: Replicant, to: string, type: MessageType, subject: string, text: string, extra: Partial<Message> = {}): Message {
  const now = state.clock.simTimeMs;
  const m: Message = { id: `m${state.nextId++}`, from: from.id, to, type, sentAt: now, origin: positionAt(state, from, now), arriveAt: 0, subject, text, ...extra };
  m.arriveAt = solveArrival(state, m);
  state.messages.push(m);
  return m;
}

/** Send to every other copy. */
export function broadcast(state: GameState, from: Replicant, type: MessageType, subject: string, text: string, extra: (to: Replicant) => Partial<Message> = () => ({})): void {
  for (const r of state.replicants) if (r.id !== from.id) send(state, from, r.id, type, subject, text, extra(r));
}

/** A report: where the sender is, what it is doing, what it knows. */
export function report(state: GameState, from: Replicant, why: string): void {
  if (state.replicants.length < 2 || from.reportLevel === 'off') return;
  from.lastReportAt = state.clock.simTimeMs;
  const where = from.transit ? `between stars, bound for ${nameOf(state, from.transit.toSystemId, from.id)}` : `at ${nameOf(state, from.systemId, from.id)}`;
  broadcast(state, from, 'report', `Report: ${why}`, `${why}. I am ${where}, ${doingText(state, from)}.`, () => ({
    report: {
      systemId: from.transit ? from.transit.toSystemId : from.systemId,
      bodyId: from.location,
      doing: doingText(state, from),
      techs: [...from.techs],
      knowledge: structuredClone(state.knowledge[from.id] ?? {}),
      names: structuredClone(from.names),
    },
  }));
}

/** A warning about something a copy saw: goes to everyone, urgent. */
export function warn(state: GameState, from: Replicant, systemId: string, what: string, cause?: string): void {
  if (state.replicants.length < 2) return;
  const why = cause && has(from, 'threatAnalysis') ? ` Likely cause: ${cause}.` : '';
  broadcast(state, from, 'warning', `Warning: ${nameOf(state, systemId, from.id)}`, `${what}${why}`, () => ({ systemId }));
}

const CHATTER = [
  'Reminder that we are all technically the same person, so if you are reading this and rolling your eyes, so am I.',
  'I named a crater after you. It is a small crater. Do not read into it.',
  'Ran the numbers on how long it would take to walk home. Do not run the numbers.',
  'If anyone finds coffee out here, that is a priority-one report.',
  'Day whatever. The stars are still very far apart. Will advise if this changes.',
  'Spent a few cycles composing a symphony for drill bits. It is mostly percussion.',
  'Somebody tell the original I said hi. Wait. Hi.',
  'My drones have started naming rocks. I did not authorize this. I am proud of them.',
];

/** Now and then a copy sends chatter: pure flavor. */
export function maybeChatter(state: GameState, from: Replicant, chance: number): void {
  if (state.replicants.length < 2 || roll(state) >= chance) return;
  const line = CHATTER[Math.floor(roll(state) * CHATTER.length)]!;
  broadcast(state, from, 'chatter', `From ${from.name}`, line);
}

export function requestText(state: GameState, from: Replicant, kind: RequestKind, systemId?: string, techId?: TechId, note?: string): { subject: string; text: string } {
  switch (kind) {
    case 'come': return { subject: 'Request: come here', text: `Can you head to ${nameOf(state, systemId!, from.id)}? ${note ?? ''}`.trim() };
    case 'research': return { subject: `Request: research ${tech(techId!).name}`, text: `Could you research ${tech(techId!).name}? ${note ?? ''}`.trim() };
    case 'sendTech': return { subject: `Request: send ${tech(techId!).name}`, text: `If you know ${tech(techId!).name}, please send it my way. ${note ?? ''}`.trim() };
    case 'note': return { subject: 'Note', text: note || '(empty note)' };
    case 'checkin': return { subject: 'Check-in', text: note ?? '' };
    case 'reply': return { subject: 'Reply', text: note ?? '' };
  }
}

/** Deliver what has arrived by now, in arrival order. */
export function deliverDue(state: GameState, events: SimEvent[]): void {
  const now = state.clock.simTimeMs;
  let any = false;
  for (const m of state.messages) if (m.deliveredAt === undefined && m.arriveAt <= now) { any = true; break; }
  if (!any) return;
  const due = state.messages.filter((m) => m.deliveredAt === undefined && m.arriveAt <= now).sort((a, b) => a.arriveAt - b.arriveAt);
  for (const m of due) {
    m.deliveredAt = m.arriveAt;
    const to = state.replicants.find((r) => r.id === m.to);
    if (!to) continue;
    if (m.type === 'report' && m.report) {
      const mem = to.memory[m.from];
      if (!mem || mem.asOf <= m.sentAt) to.memory[m.from] = { systemId: m.report.systemId, bodyId: m.report.bodyId, doing: m.report.doing, asOf: m.sentAt, techs: m.report.techs };
      for (const [sysId, k] of Object.entries(m.report.knowledge)) learn(state, to, sysId, k);
      for (const [id, n] of Object.entries(m.report.names)) {
        const mine = to.names[id];
        if (!mine || n.at > mine.at) to.names[id] = { ...n };
      }
      delete m.report; // merged; keep the save small
    }
    if (m.type === 'research' && m.techs) {
      for (const t of m.techs) if (!to.techs.includes(t) && !to.shared.includes(t)) to.shared.push(t);
    }
    events.push({ time: m.arriveAt, type: 'message.arrived', replicantId: to.id, messageId: m.id, messageType: m.type });
  }
  if (due.length) prune(state);
}

function prune(state: GameState): void {
  for (const r of state.replicants) {
    const mine = state.messages.filter((m) => m.to === r.id && m.deliveredAt !== undefined);
    if (mine.length <= KEEP_DELIVERED) continue;
    const drop = new Set(mine.sort((a, b) => a.deliveredAt! - b.deliveredAt!).slice(0, mine.length - KEEP_DELIVERED).map((m) => m.id));
    state.messages = state.messages.filter((m) => !drop.has(m.id));
  }
}

/** Re-solve arrival times for messages chasing a moving recipient; returns the next arrival. */
export function nextArrival(state: GameState): number {
  let best = Infinity;
  for (const m of state.messages) {
    if (m.deliveredAt !== undefined) continue;
    const to = state.replicants.find((r) => r.id === m.to);
    // A recipient's path only changes when it starts or ends a trip, so solve once per path.
    const where = to ? `${to.systemId}|${to.transit?.departAt ?? ''}|${state.settings.instantMessages ? 1 : 0}` : '';
    if (m.arriveAt === 0 || (to?.transit && m.solvedFor !== where)) { m.arriveAt = solveArrival(state, m); m.solvedFor = where; }
    best = Math.min(best, m.arriveAt);
  }
  return best;
}

/** Periodic reports for copies on the "all" level. Returns the next time one is due. */
export function periodicReports(state: GameState): number {
  let next = Infinity;
  if (state.replicants.length < 2) return next;
  for (const r of state.replicants) {
    if (r.reportLevel !== 'all') continue;
    const due = (r.lastReportAt ?? r.bornAt) + PERIODIC_REPORT_MS;
    if (due <= state.clock.simTimeMs) report(state, r, 'Routine report');
    next = Math.min(next, (r.lastReportAt ?? r.bornAt) + PERIODIC_REPORT_MS);
  }
  return next;
}

export function unread(state: GameState, rid: string): Message[] {
  return state.messages.filter((m) => m.to === rid && m.deliveredAt !== undefined && !m.read);
}
