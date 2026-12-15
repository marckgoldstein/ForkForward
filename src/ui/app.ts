import morphdom from 'morphdom';
import { ORDER_NAMES, planLabel } from '../sim/ai/goals';
import { think } from '../sim/ai/think';
import { DRIVES, DRIVE_NAMES, describeDrives } from '../sim/ai/drives';
import { AUTO_RATE, UPGRADE_CHAIN, BUILDS, BuildId, COMPONENTS, DRIVE, OP_STORE, RECONCILE_TIME, Resource, SALVAGE_TIME, SCAN_TIME, SURVEY, YEAR_MS } from '../sim/config';
import { formatAge, formatDuration, formatGameDate } from '../sim/clock';
import { apply, Command, travelTime } from '../sim/commands';
import { SimEvent } from '../sim/events';
import { advance, autoCount, autonomyCap, cargoCap, manualCount, operationRate, runningOnAuto, storeTotal, supervised, systemCap, catchUp, fabricatorSpeed, maxDrones, startFramejack } from '../sim/sim';
import { Components, GameState, Message, MessageType, Replicant, HISTORY_LIMIT, StandingOrder, StartKind, StarSystem, migrate, newGame } from '../sim/state';
import { BRANCHES, RECONCILE_TECH_MS, RESEARCH, TECHS, TechDef, TechId, has, prereqMet, prerequisite, tech } from '../sim/research';
import { frontRadiusLy, unread } from '../sim/messages';
import { COPY_BASE, INTERESTS, copySpecExtra, doingText as doingTextLocal, eventOwner, pov, switchPov } from '../sim/family';
import { distanceLy, fuelFor, knowledgeOf, presentDerelict, shipPosition, surveyRange, tripTimeMs } from '../sim/galaxy';
import { BUILD_NAMES, bodyName, costText, eventText, systemName } from './text';
import { Digest, Screen, digest, needsYou, poc2Progress, poc3Progress, power } from './view-model';
import { narrate } from './narrator';
import { tipFor } from './tips';
import { download, record } from './telemetry';
import { CLASS_NOTES, defaultName, nameOf } from '../sim/names';

const SURVEY_AFTER_MS = 2 * 60_000;
const SURVEY_QUESTIONS = ['Did you know what to do?', 'Did it feel worth checking in?', 'Was it fun or funny?'];
const POC2_QUESTION = 'Could you tell which information was out of date?';
const POC3_QUESTIONS = ['Did you always know which copy you were?', 'Could you tell the copies apart?'];
const POC5_QUESTIONS = ['Did your copies feel like they had minds of their own?', 'Did warping into a copy still feel worth it?', 'Did a copy ever surprise you? (5 = often)'];
const POC4_QUESTIONS = ['Did the message delay add tension (5) rather than frustration (1)?', 'Did the research choices feel meaningful?', 'Did the animations help you see what was happening?'];
const TYPE_LABEL: Record<MessageType, string> = { report: 'Report', request: 'Request', research: 'Research', warning: 'Warning', chatter: 'Chatter' };
interface Compose { to: string; kind: 'note' | 'come' | 'research' | 'sendTech' | 'share'; systemId?: string; techId?: TechId; techs: TechId[]; note: string }
type LogFilter = 'all' | 'log' | 'events' | 'family';

const SAVE_KEY = 'forkforward.save';
const AWAY_FOR_DIGEST_MS = 5 * 60_000;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface TimelineItem { time: number; text: string; kind: 'log' | 'event'; rid: string }

interface UiState { screen: Screen; selectedBody: string | null; selectedStar: string | null; digest: Digest | null; flash: string | null; toast: { text: string; ok: boolean; at: number; instant?: boolean } | null; logFilter: LogFilter; survey: Record<number, number>; surveyDone: boolean; chooseStart: boolean; interests: string[]; arrived: { rid: string; since: number } | null; copySpec: Components | null; inboxTab: 'in' | 'out'; inboxFilter: MessageType | 'all'; openMsg: string | null; compose: Compose | null; cheat: boolean; cheatDraft: Record<Resource, string>; aiPanel: boolean; wipe: { color: string; at: number } | null }

const freshUi = (): UiState => ({ screen: 'bridge', selectedBody: null, selectedStar: null, digest: null, flash: null, toast: null, logFilter: 'all', survey: {}, surveyDone: false, chooseStart: false, interests: [], arrived: null, copySpec: null, inboxTab: 'in', inboxFilter: 'all', openMsg: null, compose: null, cheat: false, cheatDraft: { metals: '', volatiles: '', rare: '' }, aiPanel: false, wipe: null });

/** How long a confirmation popup stays up (real ms). */
const TOAST_MS = 8_000;

export class App {
  private state: GameState;
  private ui: UiState = freshUi();
  private sessionStart = 0;
  private tipEl: HTMLDivElement = document.createElement('div');
  private mouse: { x: number; y: number } | null = null;
  /** POC 4 animation bookkeeping: what has been shown, where ships were, last stockpile, last screen. */
  private seen = new Set<string>();
  private lastLoc = new Map<string, { x: number; y: number }>();
  private lastStock: Record<string, number> = {};
  private lastScreen: Screen | null = null;

  constructor(private root: HTMLElement, private now: () => number = Date.now) {
    const loaded = this.load();
    this.state = loaded ?? newGame(Math.floor(Math.random() * 2 ** 31), this.now());
    this.sessionStart = this.now();
    let away = 0;
    if (loaded) {
      const before = structuredClone(this.state);
      away = this.now() - this.state.clock.lastSeenReal;
      const events = this.step({ awayMs: away });
      if (away >= AWAY_FOR_DIGEST_MS) this.ui.digest = digest(before, this.state, events, away);
    } else {
      this.step();
      this.ui.chooseStart = true; // a new game offers the POC 1 or POC 2 start
    }
    record(this.state, 'session.start', { awayMs: away, newGame: !loaded }, this.now());
    this.ui.selectedBody = pov(this.state).location;
    root.addEventListener('click', (e) => this.onClick(e));
    // Tooltips: one floating box, re-resolved from the mouse position so it survives the 1s redraw
    // and works on disabled buttons (which get no mouse events of their own).
    this.tipEl.className = 'tip';
    this.tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(this.tipEl);
    document.addEventListener('mousemove', (e) => { if (this.mouse && Math.abs(e.clientX - this.mouse.x) + Math.abs(e.clientY - this.mouse.y) > 3) this.tipHold = false; this.mouse = { x: e.clientX, y: e.clientY }; this.updateTip(); });
    document.addEventListener('mouseleave', () => { this.mouse = null; this.updateTip(); });
    addEventListener('scroll', () => this.updateTip(), { passive: true });
    setInterval(() => {
      this.step();
      // Redraws patch the page in place, so typing in a field or holding a button is never interrupted.
      const a = document.activeElement;
      if (document.hidden) return; // nothing to animate in a hidden tab
      void a;
      this.render();
    }, 1000);
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.key === 't' || e.key === 'T') this.toggleAnim();
    });
    root.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (this.ui.compose && t.id === 'c-note') this.ui.compose.note = t.value;
      if (t.id.startsWith('cheat-')) this.ui.cheatDraft[t.id.slice(6) as Resource] = t.value;
    });
    root.addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement;
      if (!this.ui.compose) return;
      if (t.id === 'c-star') this.ui.compose.systemId = t.value;
      if (t.id === 'c-tech') this.ui.compose.techId = t.value as TechId;
    });
    setInterval(() => this.save(), 30_000);
    addEventListener('pagehide', () => this.save());
    this.save();
    this.render();
  }

  // ---------- persistence and clock ----------

  private load(): GameState | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const s = migrate(JSON.parse(raw) as GameState);
      if (!s) {
        alert('This save is from an older version of the game and cannot be loaded, so a new game will start.');
        return null;
      }
      s.history ??= [];
      s.inhabited ??= [s.pov];
      s.stats.droneHours ??= { working: 0, idle: 0 };
      s.framejack ??= null;
      return s;
    } catch {
      return null;
    }
  }

  private save(): void {
    localStorage.setItem(SAVE_KEY, JSON.stringify(this.state));
  }

  private step(ctx: { awayMs?: number } = {}): SimEvent[] {
    const events = catchUp(this.state, this.now());
    this.afterEvents(events, ctx);
    return events;
  }

  private afterEvents(events: SimEvent[], ctx: { awayMs?: number } = {}): void {
    narrate(this.state, events, ctx);
    if (events.some((e) => e.type === 'copy.finished')) record(this.state, 'milestone', { name: 'first copy' }, this.now());
    for (const e of events) {
      if (e.type === 'jump.finished') record(this.state, 'arrival', { systemId: e.systemId, ageYears: e.ageYears, wrong: e.wrong, notes: e.notes }, this.now());
      if (e.type === 'salvage.finished') record(this.state, 'salvage', { systemId: e.systemId, found: e.found }, this.now());
    }
    if (events.length) {
      this.state.history.push(...events.filter((e) => e.type !== 'job.started'));
      if (this.state.history.length > HISTORY_LIMIT) this.state.history.splice(0, this.state.history.length - HISTORY_LIMIT);
    }
  }

  private run(cmd: Command): void {
    this.step();
    const res = apply(this.state, cmd);
    this.ui.flash = null;
    record(this.state, 'command', { ...cmd, ok: res.ok, error: res.ok ? undefined : res.error }, this.now());
    this.afterEvents(advance(this.state, this.state.clock.simTimeMs)); // let queued jobs start right away
    this.toast(res.ok ? this.confirmText(cmd) : `Couldn't do that: ${res.error}.`, res.ok);
    if (['rename', 'setStock', 'setReportLevel', 'sendMessage', 'markRead', 'setOrder', 'dropPlan'].includes(cmd.type) && this.ui.toast) this.ui.toast.instant = true; // nothing to monitor
    this.save();
    this.render();
  }

  // ---------- input ----------

  private onClick(e: Event): void {
    // A tooltip left over the content after a click hides what changed; it returns when the mouse moves.
    this.tipEl.style.display = 'none';
    this.tipHold = true;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!el) return;
    const act = el.dataset.act!;
    const arg = el.dataset.arg ?? '';
    const [a, b] = arg.split('|');
    switch (act) {
      case 'screen':
        if (el.closest('.toast')) this.ui.toast = null;
        if (el.closest('.digest')) { record(this.state, 'digest.fix', { to: a }, this.now()); this.ui.digest = null; }
        this.ui.screen = a as Screen; if (b) this.ui.selectedBody = b; this.ui.flash = null;
        record(this.state, 'screen', { screen: a }, this.now());
        break;
      case 'toast-close': this.ui.toast = null; break;
      case 'anim-toggle': this.toggleAnim(); return;
      case 'inbox-tab': this.ui.inboxTab = a as 'in' | 'out'; break;
      case 'inbox-filter': this.ui.inboxFilter = a as MessageType | 'all'; break;
      case 'open-msg': {
        this.ui.openMsg = this.ui.openMsg === a ? null : a!;
        const m = this.state.messages.find((x) => x.id === a);
        if (m && !m.read) {
          apply(this.state, { type: 'markRead', messageIds: [m.id] });
          record(this.state, 'message.read', { type: m.type, ageMs: this.state.clock.simTimeMs - m.sentAt }, this.now());
          if (this.state.goals && (m.type === 'warning' || m.type === 'request')) this.state.goals.actedOnMessage = true;
          this.save();
        }
        break;
      }
      case 'goto-star':
        if (this.state.goals) this.state.goals.actedOnMessage = true;
        this.ui.screen = 'map'; this.ui.selectedStar = a!; break;
      case 'research':
        if (this.state.goals && this.ui.screen === 'inbox') this.state.goals.actedOnMessage = true;
        return this.run({ type: 'research', replicantId: this.state.pov, techId: a as TechId });
      case 'reconcileTech': return this.run({ type: 'reconcileTech', replicantId: this.state.pov, techId: a as TechId });
      case 'reply-tech':
        if (this.state.goals) this.state.goals.actedOnMessage = true;
        return this.run({ type: 'sendMessage', replicantId: this.state.pov, to: a!, kind: 'share', techs: [b as TechId] });
      case 'compose': this.ui.compose = { to: a!, kind: 'note', techs: [], note: '' }; this.ui.screen = 'family'; break;
      case 'compose-kind': if (this.ui.compose) { this.ui.compose.kind = a as Compose['kind']; this.ui.compose.techs = this.ui.compose.kind === 'share' ? [...pov(this.state).techs] : []; } break;
      case 'compose-tech': if (this.ui.compose) { const t = a as TechId; const l = this.ui.compose.techs; const i = l.indexOf(t); if (i >= 0) l.splice(i, 1); else l.push(t); } break;
      case 'compose-cancel': this.ui.compose = null; break;
      case 'compose-send': {
        const c = this.ui.compose;
        if (!c) break;
        const val = (id: string) => (this.root.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement | null)?.value;
        const cmd: Command = { type: 'sendMessage', replicantId: this.state.pov, to: c.to, kind: c.kind, systemId: c.kind === 'come' ? val('c-star') : undefined, techId: c.kind === 'research' || c.kind === 'sendTech' ? (val('c-tech') as TechId) : undefined, techs: c.kind === 'share' ? c.techs : undefined, note: val('c-note') || c.note || undefined };
        const res = apply(this.state, cmd);
        if (res.ok) { this.ui.compose = null; record(this.state, 'message.sent', { kind: c.kind }, this.now()); this.toast('Message sent at light speed. Track it in the Outbox.', true); this.ui.toast!.instant = true; this.save(); }
        else this.toast(`Couldn't send: ${res.error}.`, false);
        break;
      }
      case 'report-level': {
        const order = ['important', 'all', 'off'] as const;
        const r = pov(this.state);
        const next = order[(order.indexOf(r.reportLevel) + 1) % order.length]!;
        apply(this.state, { type: 'setReportLevel', replicantId: r.id, level: next });
        break;
      }
      case 'checkin': {
        const m = this.state.messages.find((x) => x.id === a);
        if (!m) break;
        record(this.state, 'checkin.reply', { verdict: b, goal: m.request?.goal }, this.now());
        return this.run({ type: 'sendMessage', replicantId: this.state.pov, to: m.from, kind: 'reply', replyTo: m.id, verdict: b as 'go' | 'no' });
      }
      case 'order': return this.run({ type: 'setOrder', replicantId: this.state.pov, order: (a || null) as StandingOrder | null });
      case 'drop-plan': return this.run({ type: 'dropPlan', replicantId: this.state.pov });
      case 'ai-open': this.ui.aiPanel = true; break;
      case 'ai-close': this.ui.aiPanel = false; break;
      case 'ai-think': {
        const r = this.state.replicants.find((x) => x.id === a);
        if (r && r.id !== this.state.pov) { const ev: SimEvent[] = []; think(this.state, r, ev); this.afterEvents(ev); this.save(); }
        break;
      }
      case 'cheat-open': {
        // Snapshot the amounts once: the boxes are a static override, not a live readout.
        const r = pov(this.state);
        const st = r.transit ? r.hold : this.here().stockpile;
        this.ui.cheatDraft = { metals: String(Math.floor(st.metals)), volatiles: String(Math.floor(st.volatiles)), rare: String(Math.floor(st.rare)) };
        this.ui.cheat = true; break;
      }
      case 'cheat-close': this.ui.cheat = false; break;
      case 'cheat-quick': this.ui.cheatDraft[a as Resource] = b!; break;
      case 'cheat-apply': {
        const v = (k: Resource) => Math.max(0, Number(this.ui.cheatDraft[k]) || 0);
        const amounts = { metals: v('metals'), volatiles: v('volatiles'), rare: v('rare') };
        record(this.state, 'admin.setStock', amounts, this.now());
        this.ui.cheat = false;
        return this.run({ type: 'setStock', replicantId: this.state.pov, amounts });
      }
      case 'filter': this.ui.logFilter = a as LogFilter; break;
      case 'skip': {
        // Testing tool: jump the whole simulation forward to when this job ends.
        this.step();
        const job = this.state.jobs.find((j) => j.id === a && j.status === 'running');
        if (job) {
          record(this.state, 'debug.skip', { jobId: job.id, skippedMs: Math.round(job.endsAt - this.state.clock.simTimeMs) }, this.now());
          const done = advance(this.state, job.endsAt);
          this.afterEvents(done);
          this.step();
          this.save();
          const first = done.map((e) => eventText(this.state, e)).find(Boolean);
          this.toast(`Skipped ahead to ${formatGameDate(this.state.clock.simTimeMs)}. ${first ?? ''}`.trim());
        }
        break;
      }
      case 'framejack': {
        this.step();
        const ev = startFramejack(this.state, this.now());
        this.afterEvents(ev);
        record(this.state, 'framejack', { ok: ev.length > 0 }, this.now());
        this.toast(ev.length ? 'Framejacking: the clock runs 3x for the next 10 minutes.' : 'No framejack charge available.', ev.length > 0);
        this.save();
        break;
      }
      case 'directive': return this.run({ type: 'setDirective', droneId: a!, directive: b === 'none' ? null : (b as 'keepMining' | 'moveWhenDepleted') });
      case 'setting': {
        const key = a as 'directivesOn' | 'framejackingOn' | 'needsFlagsOn' | 'instantMessages' | 'copyAi';
        this.state.settings[key] = key === 'copyAi' ? this.state.settings.copyAi === false : !this.state.settings[key];
        record(this.state, 'setting', { [key]: this.state.settings[key] }, this.now());
        this.save();
        break;
      }
      case 'survey': this.ui.survey[Number(a)] = Number(b); break;
      case 'survey-submit':
      case 'survey-skip': {
        const note = (this.root.querySelector('#survey-note') as HTMLTextAreaElement | null)?.value ?? '';
        record(this.state, 'survey', act === 'survey-skip' ? { skipped: true } : { answers: this.ui.survey, note }, this.now());
        this.ui.surveyDone = true;
        this.save();
        break;
      }
      case 'export-save': download(`forkforward-save-${new Date(this.now()).toISOString().slice(0, 10)}.json`, this.state); break;
      case 'export-telemetry': download(`forkforward-telemetry-${new Date(this.now()).toISOString().slice(0, 10)}.json`, { stats: this.state.stats, settings: this.state.settings, telemetry: this.state.telemetry }); break;
      case 'select': this.ui.selectedBody = a!; break;
      case 'rename': {
        const cur = nameOf(this.state, a!);
        const typed = window.prompt(`New name for ${cur} (leave empty to go back to ${defaultName(this.state, a!)}):`, cur);
        if (typed === null) return;
        return this.run({ type: 'rename', replicantId: this.state.pov, targetId: a!, name: typed });
      }
      case 'reconcile': return this.run({ type: 'reconcile', replicantId: this.state.pov, withId: a! });
      case 'star': this.ui.selectedStar = a!; break;
      case 'skysurvey': return this.run({ type: 'survey', replicantId: this.state.pov });
      case 'salvage': return this.run({ type: 'salvage', replicantId: this.state.pov });
      case 'jump': return this.run({ type: 'jump', replicantId: this.state.pov, systemId: a! });
      case 'start': {
        if (a === 'poc3' || a === 'poc4' || a === 'poc5') {
          const name = (this.root.querySelector('#orig-name') as HTMLInputElement | null)?.value.trim() || 'Replicant-1';
          if (this.ui.interests.length !== 3) { this.toast('Pick three interests first.', false); break; }
          this.startNew(a as StartKind, { originalName: name.slice(0, 24), interests: [...this.ui.interests] });
        } else this.startNew(a as StartKind);
        break;
      }
      case 'interest': {
        const i = this.ui.interests.indexOf(a!);
        if (i >= 0) this.ui.interests.splice(i, 1);
        else if (this.ui.interests.length < 3) this.ui.interests.push(a!);
        // keep the typed name across the redraw
        this.pendingName = (this.root.querySelector('#orig-name') as HTMLInputElement | null)?.value ?? this.pendingName;
        break;
      }
      case 'switch': {
        this.step();
        const from = this.state.pov;
        if (a === from) break;
        const since = switchPov(this.state, a!);
        record(this.state, 'pov.switch', { from, to: a, source: b || 'roster' }, this.now());
        this.ui.arrived = { rid: a!, since };
        this.ui.wipe = { color: pov(this.state).color, at: this.now() };
        this.ui.screen = 'bridge';
        this.ui.selectedBody = pov(this.state).location;
        this.ui.selectedStar = null;
        this.save();
        break;
      }
      case 'arrived-close': this.ui.arrived = null; break;
      case 'dismiss': this.ui.digest = null; break;
      case 'build': return this.run({ type: 'queueBuild', replicantId: this.state.pov, buildId: a as BuildId, operationId: b || undefined, ...(a === 'copySystems' ? { spec: this.copySpec() } : {}) });
      case 'spec': {
        const spec = this.copySpec();
        const me = pov(this.state).components;
        if (a === 'parity') this.ui.copySpec = { ...me };
        else if (a === 'bare') this.ui.copySpec = { ...COPY_BASE };
        else {
          const k = a as keyof Components;
          spec[k] = Math.max(1, Math.min(me[k], spec[k] + Number(b)));
          this.ui.copySpec = spec;
        }
        break;
      }
      case 'scan': return this.run({ type: 'scan', replicantId: this.state.pov, bodyId: a!, level: Number(b) as 1 | 2 });
      case 'travel': return this.run({ type: 'travel', replicantId: this.state.pov, bodyId: a! });
      case 'assign': return this.run({ type: 'assignDrone', droneId: a!, operationId: b === 'none' ? null : b! });
      case 'newgame':
        if (!confirm('Start a new game? This deletes your current save.')) return;
        this.ui.chooseStart = true;
        break;
    }
    this.render();
  }

  /** "+40M +30V +1.5R", leaving out zeros. */
  private rateText(r: Record<Resource, number>): string {
    return (['metals', 'volatiles', 'rare'] as Resource[]).filter((k) => r[k] > 0).map((k) => `+${Math.round(r[k] * 10) / 10}${k[0]!.toUpperCase()}`).join(' ');
  }

  private systemRate(): Record<Resource, number> {
    const total: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
    for (const op of this.state.operations.filter((o) => o.systemId === pov(this.state).systemId)) {
      const r = operationRate(this.state, op);
      for (const k of ['metals', 'volatiles', 'rare'] as Resource[]) total[k] += r[k];
    }
    return total;
  }

  private updateTip(): void {
    const m = this.mouse;
    const hit = m ? document.elementFromPoint(m.x, m.y)?.closest<HTMLElement | SVGElement>('[data-act]') : null;
    const text = hit && this.root.contains(hit)
      ? tipFor(this.state, hit.dataset.act ?? '', hit.dataset.arg ?? '', (hit.textContent ?? '').trim().replace(/\s+/g, ' '), hit.hasAttribute('disabled'))
      : null;
    if (!text || !m || this.tipHold) { this.tipEl.style.display = 'none'; return; }
    if (this.tipEl.textContent !== text) this.tipEl.textContent = text;
    this.tipEl.style.display = 'block';
    const w = this.tipEl.offsetWidth, h = this.tipEl.offsetHeight;
    const x = Math.min(m.x + 14, innerWidth - w - 8);
    const y = m.y + 20 + h > innerHeight ? m.y - h - 12 : m.y + 20;
    this.tipEl.style.left = `${Math.max(8, x)}px`;
    this.tipEl.style.top = `${Math.max(8, y)}px`;
  }

  /** The spec chosen for the next copy: parity by default, never above this copy's own levels. */
  private copySpec(): Components {
    const me = pov(this.state).components;
    const want = this.ui.copySpec ?? me;
    return Object.fromEntries((Object.keys(COPY_BASE) as (keyof Components)[]).map((k) => [k, Math.max(1, Math.min(me[k], want[k]))])) as unknown as Components;
  }

  private specPicker(): string {
    const r = pov(this.state);
    const locked = r.copyStage >= 2 || this.state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'build' && j.payload.buildId === 'copySystems');
    const spec = locked ? r.copySpec ?? COPY_BASE : this.copySpec();
    const names: Record<keyof Components, string> = { reactor: 'Reactor', droneBay: 'Drone bay', fabricator: 'Fabricator', sensors: 'Sensors', cargo: 'Cargo hold', computer: 'Computer core', drive: 'Drive' };
    const rows = (Object.keys(names) as (keyof Components)[]).map((k) => {
      const one = copySpecExtra({ ...COPY_BASE, [k]: spec[k] });
      const extra = (['metals', 'volatiles', 'rare'] as Resource[]).filter((x) => one.cost[x]).map((x) => `${one.cost[x]}${x[0]!.toUpperCase()}`).join(' ');
      const ctl = locked ? `${spec[k]}` : `${this.btn('−', 'spec', `${k}|-1`, spec[k] <= 1)} ${spec[k]} ${this.btn('+', 'spec', `${k}|1`, spec[k] >= r.components[k])}`;
      return `<tr><td>${names[k]}</td><td>${ctl}</td><td class="num quiet">${r.components[k]}</td><td>${extra || '<span class="quiet">-</span>'}</td><td class="num">${one.timeMs ? formatDuration(one.timeMs / fabricatorSpeed(r)) : ''}</td></tr>`;
    }).join('');
    const total = copySpecExtra(spec);
    const sys = BUILDS.copySystems;
    const sum = (['metals', 'volatiles', 'rare'] as Resource[]).map((x) => [x, ((sys.cost as Partial<Record<Resource, number>>)[x] ?? 0) + total.cost[x]] as const).filter(([, v]) => v).map(([x, v]) => `${v}${x[0]!.toUpperCase()}`).join(' ');
    return `<h3>Copy spec ${locked ? '<span class="quiet">(locked in: systems stage queued)</span>' : ''}</h3>
      <p class="quiet">Build the copy with any component up to your own level. Each level above 1 adds a quarter of that upgrade's normal cost and time to the systems stage; the copy doesn't need the upgrade chain.</p>
      ${locked ? '' : `<p>${this.btn('Match me (parity)', 'spec', 'parity')} ${this.btn('Bare (all level 1)', 'spec', 'bare')}</p>`}
      <table><tr><th>Component</th><th>Copy gets</th><th class="num">You have</th><th>Extra cost</th><th class="num">Extra time</th></tr>${rows}</table>
      <p>Systems stage at this spec: <b>${sum}</b>, ${formatDuration((sys.timeMs + total.timeMs) / fabricatorSpeed(r))}. Hull ${costText('copyHull')} and imprint ${costText('copyImprint')} are unchanged.</p>`;
  }

  private toast(text: string, ok = true): void {
    this.ui.toast = { text, ok, at: this.now() };
  }

  /** "X in progress" text for a command that just succeeded, read from the job it created. */
  private confirmText(cmd: Command): string {
    const s = this.state;
    const r = pov(s);
    const newest = [...s.jobs].reverse();
    const timing = (kind: string) => {
      const j = newest.find((x) => x.payload.kind === kind);
      if (!j) return 'in progress';
      return j.status === 'running' ? `in progress, ${this.remaining(j.endsAt)} left` : 'queued, starts when the current one finishes';
    };
    switch (cmd.type) {
      case 'queueBuild': {
        const j = newest.find((x) => x.payload.kind === 'build' && x.payload.buildId === cmd.buildId);
        const when = !j ? 'in progress' : j.status === 'running' ? `in progress, ${this.remaining(j.endsAt)} left` : `queued (${formatDuration(j.durationMs / fabricatorSpeed(r))} once the fabricator is free)`;
        if (cmd.spec) {
          const ex = copySpecExtra(cmd.spec);
          const paid = (['metals', 'volatiles', 'rare'] as Resource[]).map((x) => [x, ((BUILDS.copySystems.cost as Partial<Record<Resource, number>>)[x] ?? 0) + ex.cost[x]] as const).filter(([, v]) => v).map(([x, v]) => `${v}${x[0]!.toUpperCase()}`).join(' ');
          return `${BUILD_NAMES[cmd.buildId]} ${when}. Cost paid: ${paid} (spec included).`;
        }
        return `${BUILD_NAMES[cmd.buildId]} ${when}. Cost paid: ${costText(cmd.buildId)}.`;
      }
      case 'scan': return `${cmd.level === 2 ? 'Deep' : 'Surface'} scan of ${bodyName(s, cmd.bodyId)} ${timing('scan')}.`;
      case 'travel': return `Travelling to ${bodyName(s, cmd.bodyId)}: ${timing('travel')}.`;
      case 'survey': return `Sky survey ${timing('survey')}.`;
      case 'salvage': return `Salvage ${timing('salvage')}.`;
      case 'jump': return `Departed for ${systemName(s, cmd.systemId)}. Arriving in ${r.transit ? this.remaining(r.transit.arriveAt) : '?'} real time.`;
      case 'assignDrone': return cmd.operationId === null ? `Drone ${cmd.droneId} unassigned. It will ride along on the next interstellar trip.` : `Drone ${cmd.droneId} flying to ${bodyName(s, s.operations.find((o) => o.id === cmd.operationId)?.bodyId)}.`;
      case 'rename': return cmd.name.trim() ? `Renamed to "${cmd.name.trim().slice(0, 32)}". Other copies keep the old name until you Reconcile with them.` : 'Name cleared. Back to the catalog designation.';
      case 'reconcile': return `Reconcile with ${s.replicants.find((x) => x.id === cmd.withId)?.name} ${timing('reconcile')}.`;
      case 'research': return `Researching ${tech(cmd.techId).name}: ${timing('research')}.`;
      case 'reconcileTech': return `Reconciling ${tech(cmd.techId).name}: ${timing('reconcileTech')}.`;
      case 'sendMessage': return 'Message sent at light speed. Track it in the Outbox.';
      case 'setReportLevel': return `Report level set to ${cmd.level}.`;
      case 'markRead': return 'Marked read.';
      case 'setStock': return 'Resources set (admin cheat sheet).';
      case 'setOrder': return cmd.order ? `Standing order set: ${ORDER_NAMES[cmd.order] ?? cmd.order}. ${pov(s).name} will lean that way when you are elsewhere.` : 'Standing order cleared. This copy follows its own drives again.';
      case 'dropPlan': return 'Plan dropped. This copy will choose a new one when you leave.';
      case 'setDirective': return cmd.directive === null ? `Drone ${cmd.droneId} is now hand-steered: it mines only while a ship orbits its body.` : `Drone ${cmd.droneId} is on a directive: it works on its own and will ${cmd.directive === 'keepMining' ? 'stay put when its rock runs out' : 'move to another operation when its rock runs out'}.`;
    }
  }

  private toastView(): string {
    const t = this.ui.toast;
    if (!t || this.now() - t.at > TOAST_MS) return '';
    const link = t.instant ? '' : t.ok && this.ui.screen !== 'bridge' ? ` ${this.btn('Check the Bridge', 'screen', 'bridge')}` : t.ok ? ' <span class="quiet">Progress is under Jobs below.</span>' : '';
    return `<div id="toast-${t.at}" class="toast ${t.ok ? 'ok' : 'bad'}" role="status"><span>${t.ok ? '✓' : '!'} ${esc(t.text)}</span>${link} <button class="x" data-act="toast-close" aria-label="Dismiss">×</button></div>`;
  }

  private pendingName = '';
  private tipHold = false;

  private toggleAnim(): void {
    this.state.settings.animations = !this.anim();
    record(this.state, 'settings.animations', { on: this.state.settings.animations }, this.now());
    this.save();
    this.render();
  }

  private startNew(start: StartKind, family?: { originalName: string; interests: string[] }): void {
    localStorage.removeItem(SAVE_KEY);
    this.state = newGame(Math.floor(Math.random() * 2 ** 31), this.now(), start, family);
    this.ui = freshUi();
    this.ui.selectedBody = pov(this.state).location;
    this.sessionStart = this.now();
    this.step();
    record(this.state, 'session.start', { awayMs: 0, newGame: true, start }, this.now());
    this.save();
  }

  /** The system the ship is in (or left from, while in transit). */
  private here(): StarSystem {
    const r = pov(this.state);
    return this.state.systems.find((x) => x.id === r.systemId)!;
  }

  // ---------- rendering ----------

  private btn(label: string, act: string, arg = '', disabled = false): string {
    return `<button data-act="${act}" data-arg="${esc(arg)}"${disabled ? ' disabled' : ''}>${esc(label)}</button>`;
  }

  private remaining(endsAt: number): string {
    return formatDuration(endsAt - this.state.clock.simTimeMs);
  }

  render(): void {
    const s = this.state;
    const screens: Record<Screen, () => string> = { bridge: () => this.bridge(), ship: () => this.ship(), system: () => this.system(), map: () => this.starMap(), family: () => this.familyView(), inbox: () => this.inbox(), research: () => this.research(), log: () => this.log() };
    document.body.classList.toggle('text-only', !this.anim());
    if (this.ui.chooseStart) { this.patch(this.corner() + `<div id="start" class="${this.fresh('start') ? 'enter' : ''}">${this.startChooser()}</div>`); this.updateTip(); return; }
    const switched = this.lastScreen !== this.ui.screen;
    this.lastScreen = this.ui.screen;
    const wipe = this.ui.wipe && this.anim() && this.now() - this.ui.wipe.at < 400 ? `<div class="wipe" style="--c:${this.ui.wipe.color}"></div>` : '';
    this.patch(
      this.corner() +
      this.topBar() +
      (this.ui.flash ? `<div class="flash">${esc(this.ui.flash)}</div>` : '') +
      this.toastView() +
      `<main id="screen-${this.ui.screen}" class="${switched && this.anim() ? 'screen-enter' : ''}">${screens[this.ui.screen]()}</main>` +
      (this.ui.digest ? this.digestView(this.ui.digest) : this.ui.arrived ? this.arrivedView() : '') +
      this.cheatView() + this.aiPanelView() + wipe);
    this.updateTip();
    void s;
  }

  /**
   * Update the page in place instead of replacing it. Rebuilding every element each second restarted
   * every CSS animation (the flashing toasts) and swallowed clicks whose press and release straddled a
   * redraw. Morphing keeps unchanged elements, so animations play once and buttons stay put.
   */
  private patch(html: string): void {
    morphdom(this.root, `<div>${html}</div>`, {
      childrenOnly: true,
      onBeforeElUpdated: (from, to) => {
        if (from.isEqualNode(to)) return false;
        // A running progress bar animates on its own: leave it alone while it tracks the same job.
        if (from instanceof HTMLElement && to instanceof HTMLElement && from.dataset.k && from.dataset.k === to.dataset.k) return false;
        if (from instanceof HTMLSelectElement && from === document.activeElement) return false;
        if (from instanceof HTMLInputElement || from instanceof HTMLTextAreaElement) {
          // Keep what the player typed unless the game itself changed the value it shows.
          const before = from instanceof HTMLTextAreaElement ? from.defaultValue : from.getAttribute('value');
          const after = to instanceof HTMLTextAreaElement ? to.defaultValue : to.getAttribute('value');
          if (before === after) (to as HTMLInputElement).value = from.value;
        }
        return true;
      },
    });
  }

  // ---------- POC 4: animation helpers ----------

  /** Animations on, unless the player switched to text only (or the OS asks for reduced motion). */
  private anim(): boolean {
    const set = this.state.settings.animations;
    if (set !== undefined) return set;
    return !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /** ' enter' the first time a key is rendered, so new things animate in once and not on every redraw. */
  private fresh(key: string): string {
    if (this.seen.has(key)) return '';
    this.seen.add(key);
    return this.anim() ? ' enter' : '';
  }

  /** Keeps an endless animation's phase steady across the 1-second redraws. */
  private phase(periodMs: number): string {
    // Elements now persist between redraws, so looping animations keep their own rhythm. A delay that
    // changed every second (the old trick for rebuilt elements) would make them jump on each tick.
    void periodMs;
    return '';
  }

  /** Did an event like this happen in the last few seconds (sim time runs at about real time)? */
  private recent(pred: (e: SimEvent) => boolean, ms = 4000): boolean {
    const now = this.state.clock.simTimeMs;
    for (let i = this.state.history.length - 1; i >= 0; i--) {
      const e = this.state.history[i]!;
      if (e.time < now - ms) break;
      if (pred(e)) return true;
    }
    return false;
  }

  /** A progress bar: fills smoothly toward 100% over the remaining time, or [#####-----] in text only. */
  private bar(pct: number, remainingMs?: number, key?: string): string {
    const p = Math.max(0, Math.min(100, pct));
    if (!this.anim()) {
      const n = Math.round(p / 10);
      return `<span class="ascii">[${'#'.repeat(n)}${'-'.repeat(10 - n)}] ${Math.round(p)}%</span>`;
    }
    const moving = remainingMs !== undefined && remainingMs > 0 && remainingMs < 400 * 3_600_000;
    const style = moving ? `width:${p}%;--from:${p}%;animation-duration:${Math.round(remainingMs)}ms` : `width:${p}%`;
    const k = moving && key ? ` data-k="${esc(key)}:${this.state.framejack ? 'fj' : ''}"` : '';
    return `<div class="bar"><div class="${moving ? 'fill' : ''}"${k} style="${style}"></div></div>`;
  }

  private corner(): string {
    const on = this.anim();
    return `<button class="corner" data-act="anim-toggle">${on ? 'Animations: on' : 'Text only'}</button>`;
  }

  // ---------- POC 4: inbox ----------

  private inbox(): string {
    const s = this.state;
    const r = pov(s);
    const now = s.clock.simTimeMs;
    const tab = this.ui.inboxTab;
    const f = this.ui.inboxFilter;
    const name = (id: string) => {
      const x = s.replicants.find((y) => y.id === id);
      return x ? `<span style="color:${x.color}">● ${esc(x.name)}</span>` : '?';
    };
    const tabs = `${this.btn(`Inbox (${unread(s, r.id).length} unread)`, 'inbox-tab', 'in')} ${this.btn('Outbox', 'inbox-tab', 'out')}`.replace(`data-arg="${tab}"`, `data-arg="${tab}" class="tab on"`);
    const filters = (['all', 'report', 'request', 'research', 'warning', 'chatter'] as const)
      .map((t) => `<button class="tab${f === t ? ' on' : ''}" data-act="inbox-filter" data-arg="${t}">${t === 'all' ? 'All' : TYPE_LABEL[t]}</button>`).join('');
    if (tab === 'out') {
      const out = s.messages.filter((m) => m.from === r.id).sort((a, b) => b.sentAt - a.sentAt).slice(0, 60);
      const rows = out.map((m) => {
        const done = m.deliveredAt !== undefined;
        const pct = done ? 100 : (100 * (now - m.sentAt)) / Math.max(1, m.arriveAt - m.sentAt);
        const status = done ? `<span class="quiet">arrived ${formatGameDate(m.deliveredAt!)}</span>` : `${this.bar(pct, m.arriveAt - now, `m${m.id}`)} <span class="quiet">arrives in ${this.remaining(m.arriveAt)}</span>`;
        return `<tr><td><span class="tag t-${m.type}">${TYPE_LABEL[m.type]}</span></td><td>${name(m.to)}</td><td>${esc(m.subject)}</td><td class="quiet">${formatGameDate(m.sentAt)}</td><td>${status}</td></tr>`;
      }).join('');
      return `<h2>Messages</h2><p>${tabs}</p><p class="quiet">Messages travel at light speed: one light-year per game year, about 52 real minutes per light-year. They chase a recipient who moves.</p>
        ${rows ? `<table><tr><th>Type</th><th>To</th><th>Subject</th><th>Sent</th><th>Status</th></tr>${rows}</table>` : '<p class="quiet">Nothing sent yet. Send a message from the Family screen.</p>'}`;
    }
    const msgs = s.messages.filter((m) => m.to === r.id && m.deliveredAt !== undefined && (f === 'all' || m.type === f)).sort((a, b) => b.deliveredAt! - a.deliveredAt!).slice(0, 80);
    const rows = msgs.map((m) => {
      const open = this.ui.openMsg === m.id;
      const yrs = (now - m.sentAt) / YEAR_MS;
      const age = yrs < 0.1 ? 'just now' : `${yrs.toFixed(1)} years old`;
      const row = `<tr class="msg${m.read ? '' : ' unread'}${this.fresh(`msg-${m.id}`)}" data-act="open-msg" data-arg="${m.id}"><td><span class="tag t-${m.type}">${TYPE_LABEL[m.type]}</span></td><td>${name(m.from)}</td><td>${esc(m.subject)}</td><td class="quiet">${formatGameDate(m.sentAt)}</td><td class="quiet">received ${formatGameDate(m.deliveredAt!)} (${esc(age)})</td></tr>`;
      if (!open) return row;
      return `${row}<tr class="msgbody${this.fresh(`open-${m.id}`)}"><td></td><td colspan="4"><p>${esc(m.text)}</p><p>${this.messageActions(m)}</p></td></tr>`;
    }).join('');
    return `<h2>Messages</h2><p>${tabs}</p><p>${filters}</p>
      ${rows ? `<table><tr><th>Type</th><th>From</th><th>Subject</th><th>Sent</th><th>Received</th></tr>${rows}</table>` : '<p class="quiet">No messages yet. Light is slow.</p>'}`;
  }

  private messageActions(m: Message): string {
    const s = this.state;
    const r = pov(s);
    const acts: string[] = [];
    const q = m.request;
    if (q?.kind === 'come' && q.systemId) acts.push(this.btn(`Plan a trip to ${systemName(s, q.systemId)}`, 'goto-star', q.systemId));
    if (q?.kind === 'research' && q.techId) acts.push(this.btn(has(r, q.techId) ? `Already know ${tech(q.techId).name}` : `Research ${tech(q.techId).name}`, 'research', q.techId, has(r, q.techId)));
    if (q?.kind === 'sendTech' && q.techId) acts.push(this.btn(has(r, q.techId) ? `Send ${tech(q.techId).name}` : `You don't know ${tech(q.techId).name} yet`, 'reply-tech', `${m.from}|${q.techId}`, !has(r, q.techId)));
    if (q?.kind === 'checkin') {
      if (q.answered) acts.push(`<span class="quiet">You said: ${q.answered === 'go' ? '"Go for it"' : '"I wouldn\'t recommend that"'}</span>`);
      else { acts.push(this.btn('Go for it', 'checkin', `${m.id}|go`)); acts.push(this.btn("I wouldn't recommend that", 'checkin', `${m.id}|no`)); }
      if (q.goal === 'travel' && q.systemId) acts.push(this.btn('See the star', 'goto-star', q.systemId));
    }
    if (m.trip) acts.push(this.btn('See the trip on the star map', 'goto-star', m.trip.toSystemId));
    if (m.type === 'warning' && m.systemId) acts.push(this.btn('See it on the star map', 'goto-star', m.systemId));
    if (m.type === 'research') acts.push(this.btn('Open Research to Reconcile', 'screen', 'research'));
    acts.push(this.btn(`Reply to ${s.replicants.find((x) => x.id === m.from)?.name ?? 'sender'}`, 'compose', m.from));
    return acts.join(' ');
  }

  // ---------- POC 4: research ----------

  private research(): string {
    const s = this.state;
    const r = pov(s);
    const now = s.clock.simTimeMs;
    const job = s.jobs.find((j) => j.ownerId === r.id && j.payload.kind === 'research');
    const busy = !!job;
    const cell = (t: TechDef) => {
      const known = has(r, t.id);
      const shared = r.shared.includes(t.id);
      const mine = s.jobs.find((j) => j.ownerId === r.id && (j.payload.kind === 'research' || j.payload.kind === 'reconcileTech') && (j.payload as { techId: string }).techId === t.id);
      const ready = prereqMet(r, t.id);
      const prereq = prerequisite(t.id);
      let state: string;
      if (known) state = `<span class="ok${this.recent((e) => e.type === 'research.finished' && e.replicantId === r.id && e.techId === t.id) && this.anim() ? ' unlock' : ''}">✓ known</span>`;
      else if (mine) {
        const pct = mine.status === 'running' ? (100 * (now - mine.startsAt)) / Math.max(1, mine.endsAt - mine.startsAt) : 0;
        state = `${mine.payload.kind === 'research' ? 'Researching' : 'Reconciling'} ${mine.status === 'running' ? `(${this.remaining(mine.endsAt)})` : '(queued)'}${this.bar(pct, mine.status === 'running' ? mine.endsAt - now : undefined, `j${mine.id}`)}`;
      } else if (shared) state = `<span class="shared${this.anim() ? ' glow' : ''}" style="${this.phase(2400)}">Shared</span> ${this.btn(ready ? `Reconcile (${formatDuration(RECONCILE_TECH_MS)})` : `Reconcile: needs ${tech(prereq!).name}`, 'reconcileTech', t.id, !ready)}`;
      else if (!ready) state = `<span class="quiet">needs ${esc(tech(prereq!).name)}</span>`;
      else state = this.btn(busy ? 'Research: one at a time' : `Research (${formatDuration(RESEARCH.timeMs[t.tier - 1]!)}, ${RESEARCH.rare[t.tier - 1]}R)`, 'research', t.id, busy);
      const others = s.replicants.filter((o) => o.id !== r.id && r.memory[o.id]?.techs?.includes(t.id)).map((o) => `<span style="color:${o.color}">${esc(o.name)}</span> <span class="quiet">(${esc(formatAge(r.memory[o.id]!.asOf, now).replace('as of ', ''))})</span>`);
      return `<td class="tech${known ? ' known' : ''}"><b>${esc(t.name)}</b><br><span class="quiet">${esc(t.effect)}</span><br>${state}${others.length ? `<br><span class="quiet">Known by:</span> ${others.join(', ')}` : ''}</td>`;
    };
    const rows = [1, 2, 3].map((tier) => `<tr><td class="quiet">Tier ${tier}</td>${BRANCHES.map((b) => cell(TECHS.find((t) => t.branch === b.id && t.tier === tier)!)).join('')}</tr>`).join('');
    const waiting = r.shared.filter((t) => !has(r, t));
    return `<h2>Research</h2>
      <p class="quiet">Research is per copy: what ${esc(r.name)} learns, only ${esc(r.name)} knows, until it shares it by message or a Reconcile in the same system. Shared techs need a short Reconcile, in branch order. Salvaging a derelict or deep-scanning a dwarf planet halves the time left on the current research.</p>
      ${r.transit ? `<p class="goal">Between stars: research and tech Reconciles keep working, paid from the hold (${Math.floor(r.hold.rare)} rare aboard).</p>` : ''}
      ${waiting.length ? `<p class="goal">${waiting.length} shared tech${waiting.length === 1 ? '' : 's'} waiting for a Reconcile.</p>` : ''}
      <table class="research"><tr><th></th>${BRANCHES.map((b) => `<th>${esc(b.name)}</th>`).join('')}</tr>${rows}</table>
      <p class="quiet">"Known by" is what other copies' reports said, with their age.</p>`;
  }

  // ---------- POC 4: compose (on the Family screen) ----------

  private composeView(): string {
    const c = this.ui.compose;
    if (!c) return '';
    const s = this.state;
    const r = pov(s);
    const to = s.replicants.find((x) => x.id === c.to);
    if (!to) return '';
    const kinds: [Compose['kind'], string][] = [['note', 'Note'], ['come', 'Come to a star'], ['research', 'Research a tech'], ['sendTech', 'Send me a tech'], ['share', 'Share research']];
    const kindBtns = kinds.map(([k, label]) => `<button class="${c.kind === k ? 'on' : ''}" data-act="compose-kind" data-arg="${k}">${label}</button>`).join('');
    const known = s.systems.filter((x) => knowledgeOf(s, r, x.id));
    let field = '';
    if (c.kind === 'come') field = `<p>Star: <select id="c-star">${known.map((x) => `<option value="${x.id}"${c.systemId === x.id ? ' selected' : ''}>${esc(systemName(s, x.id))}</option>`).join('')}</select></p>`;
    if (c.kind === 'research' || c.kind === 'sendTech') field = `<p>Tech: <select id="c-tech">${TECHS.map((t) => `<option value="${t.id}"${c.techId === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></p>`;
    if (c.kind === 'share') field = r.techs.length ? `<p>Techs to send: ${r.techs.map((t) => `<button class="${c.techs.includes(t) ? 'on' : ''}" data-act="compose-tech" data-arg="${t}">${esc(tech(t).name)}</button>`).join(' ')}</p>` : '<p class="quiet">You don\'t know any techs yet. Research one first.</p>';
    const mem = r.memory[to.id];
    const at = !to.id ? null : mem ? s.systems.find((x) => x.id === mem.systemId) : null;
    const from = shipPosition(s, r);
    const ly = at ? distanceLy(from, at) : null;
    const eta = ly === null ? 'unknown (you have never heard where they are)' : ly < 0.01 ? 'moments (same system)' : `about ${formatDuration(ly * YEAR_MS)} real time (${ly.toFixed(1)} ly to where you last heard they were)`;
    return `<div class="compose${this.fresh(`compose-${c.to}`)}"><h3>Message to <span style="color:${to.color}">${esc(to.name)}</span></h3>
      <p>${kindBtns}</p>${field}
      <p>Note: <input id="c-note" maxlength="140" size="60" value="${esc(c.note)}" placeholder="optional"/></p>
      <p class="quiet">Light delay: ${esc(eta)}.</p>
      <p>${this.btn('Send', 'compose-send')} ${this.btn('Cancel', 'compose-cancel')}</p></div>`;
  }

  // ---------- POC 4: admin resource cheat sheet ----------

  private cheatView(): string {
    if (!this.ui.cheat) return '';
    const s = this.state;
    const r = pov(s);
    const st = r.transit ? r.hold : this.here().stockpile;
    const cap = r.transit ? cargoCap(r) : systemCap(s, this.here());
    const rows = (['metals', 'volatiles', 'rare'] as Resource[]).map((k) => `<tr><td>${k}</td><td class="num">${Math.floor(st[k])}</td><td class="num quiet">${cap}</td>
      <td><input id="cheat-${k}" type="number" min="0" max="${cap}" value="${esc(this.ui.cheatDraft[k])}" size="7"/></td>
      <td>${this.btn('0', 'cheat-quick', `${k}|0`)} ${this.btn('Half', 'cheat-quick', `${k}|${Math.floor(cap / 2)}`)} ${this.btn('Full', 'cheat-quick', `${k}|${cap}`)}</td></tr>`).join('');
    return `<div class="overlay"><div class="digest cheat">
      <h2>Resource cheat sheet <span class="quiet">(admin, testing only)</span></h2>
      <p class="quiet">Sets ${r.transit ? `${esc(r.name)}'s hold (between stars)` : `the stockpile at ${esc(systemName(s, r.systemId))}`}. Amounts above the cap (${cap}) are lowered to it. Using this marks the save as "cheats used". It goes away in the full game.</p>
      <table><tr><th>Resource</th><th class="num">Now</th><th class="num">Cap</th><th>Set to</th><th>Quick</th></tr>${rows}</table>
      <p>${this.btn('Apply', 'cheat-apply')} ${this.btn('Close', 'cheat-close')}</p></div></div>`;
  }

  // ---------- POC 4: system orbit diagram ----------

  private systemDiagram(sys: StarSystem): string {
    if (!this.anim()) return '';
    const s = this.state;
    const r = pov(s);
    const now = s.clock.simTimeMs;
    const W = 760, H = 190, sx = 34, sy = 95;
    const band: Record<string, number> = { near: 150, mid: 320, far: 480, veryFar: 660 };
    const used: Record<string, number> = {};
    const pos = new Map<string, { x: number; y: number }>();
    for (const b of sys.bodies) {
      const n = (used[b.distance] = (used[b.distance] ?? 0) + 1) - 1;
      const x = band[b.distance]! + n * 62;
      const radius = x - sx;
      // Alternate above and below the line, keeping each body on its own orbit circle.
      const lift = (n % 2 === 0 ? -1 : 1) * Math.min(55, 18 + radius * 0.06);
      pos.set(b.id, { x: sx + Math.sqrt(Math.max(0, radius * radius - lift * lift)), y: sy + lift });
    }
    const orbits = [...new Set(sys.bodies.map((b) => Math.round(Math.hypot(pos.get(b.id)!.x - sx, pos.get(b.id)!.y - sy))))]
      .map((rad) => `<circle cx="${sx}" cy="${sy}" r="${rad}" class="orbit"/>`).join('');
    const size: Record<string, number> = { rocky: 7, belt: 3, gas: 14, icy: 6, dwarf: 4 };
    const bodies = sys.bodies.map((b) => {
      const p = pos.get(b.id)!;
      const op = s.operations.find((o) => o.bodyId === b.id);
      const empty = b.deposits.metals + b.deposits.volatiles + b.deposits.rare <= 0;
      const sel = this.ui.selectedBody === b.id;
      const watched = op ? supervised(s, op) : false;
      const ring = op ? `<circle cx="${p.x}" cy="${p.y}" r="${size[b.type]! + 6}" class="${watched ? 'ring-sup' : 'ring-auto'}" style="${watched ? '' : this.phase(6000)}"/>` : '';
      const fill = op && !watched ? Math.min(1, storeTotal(op) / OP_STORE) : 0;
      const gauge = op && !watched ? `<rect x="${p.x - 12}" y="${p.y + size[b.type]! + 10}" width="24" height="3" class="gauge-bg"/><rect x="${p.x - 12}" y="${p.y + size[b.type]! + 10}" width="${(24 * fill).toFixed(1)}" height="3" class="gauge${fill >= 1 ? ' full' : ''}"/>` : '';
      const shape = b.type === 'belt'
        ? `<g class="belt">${[0, 1, 2, 3, 4, 5, 6].map((i) => `<circle cx="${p.x - 15 + i * 5}" cy="${p.y + (i % 2 ? 2 : -2)}" r="1.6"/>`).join('')}</g>`
        : `<circle cx="${p.x}" cy="${p.y}" r="${size[b.type]}" class="body b-${b.type}"/>`;
      const drones = op ? s.drones.filter((d) => d.operationId === op.id && (d.state === 'mining' || d.state === 'awaiting' || d.state === 'unpowered')).map((d, i) => {
        const a = (now / 4000 + i / 3) * Math.PI * 2;
        const rr = size[b.type]! + 3;
        return `<circle cx="${(p.x + rr * Math.cos(a)).toFixed(1)}" cy="${(p.y + rr * Math.sin(a)).toFixed(1)}" r="1.6" class="drone${d.state === 'mining' ? '' : ' idle'}"/>`;
      }).join('') : '';
      return `<g data-act="select" data-arg="${b.id}" class="${empty ? 'depleted' : ''}${sel ? ' sel' : ''}">${ring}${shape}${gauge}${drones}
        <text x="${p.x}" y="${p.y - size[b.type]! - 9}" class="lbl">${esc(bodyName(s, b.id))}</text><circle cx="${p.x}" cy="${p.y}" r="20" fill="transparent"/></g>`;
    }).join('');
    // Flying drones (to an operation, or delivering a store to a ship) as dots along their line.
    const flights = s.jobs.filter((j) => j.status === 'running' && (j.payload.kind === 'droneTravel' || j.payload.kind === 'deliver')).map((j) => {
      const p = j.payload as { kind: string; operationId: string; leg?: string };
      const op = s.operations.find((o) => o.id === p.operationId);
      if (!op || op.systemId !== sys.id) return '';
      const opPos = pos.get(op.bodyId)!;
      const ship = s.replicants.find((x) => !x.transit && x.systemId === sys.id && x.location);
      const shipPos = ship ? pos.get(ship.location!) ?? { x: sx, y: sy } : { x: sx, y: sy };
      const [a, b] = p.kind === 'deliver' && p.leg === 'out' ? [opPos, shipPos] : [shipPos, opPos];
      const f = (now - j.startsAt) / Math.max(1, j.endsAt - j.startsAt);
      const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      const x2 = a.x + (b.x - a.x) * Math.min(1, f + 1000 / Math.max(1, j.endsAt - j.startsAt)), y2 = a.y + (b.y - a.y) * Math.min(1, f + 1000 / Math.max(1, j.endsAt - j.startsAt));
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" class="route"/><circle r="2.2" class="drone fly${p.kind === 'deliver' ? ' cargo' : ''}" style="--x0:${x.toFixed(1)}px;--y0:${y.toFixed(1)}px;--x1:${x2.toFixed(1)}px;--y1:${y2.toFixed(1)}px"/>`;
    }).join('');
    // Ships: parked at a body, or gliding between bodies.
    const ships = s.replicants.filter((x) => !x.transit && x.systemId === sys.id).map((x) => {
      const travel = s.jobs.find((j) => j.ownerId === x.id && j.status === 'running' && j.payload.kind === 'travel');
      let px: number, py: number, qx: number, qy: number;
      if (travel && travel.payload.kind === 'travel') {
        const from = this.lastLoc.get(x.id) ?? { x: sx, y: sy };
        const to = pos.get(travel.payload.toBodyId)!;
        const f = (now - travel.startsAt) / Math.max(1, travel.endsAt - travel.startsAt);
        const g = Math.min(1, f + 1000 / Math.max(1, travel.endsAt - travel.startsAt));
        px = from.x + (to.x - from.x) * f; py = from.y + (to.y - from.y) * f;
        qx = from.x + (to.x - from.x) * g; qy = from.y + (to.y - from.y) * g;
      } else {
        const p = pos.get(x.location ?? '') ?? { x: sx, y: sy };
        this.lastLoc.set(x.id, p);
        px = qx = p.x; py = qy = p.y;
      }
      const off = x.id === r.id ? -26 : -34;
      return `<g class="ship fly" style="--x0:${px.toFixed(1)}px;--y0:${(py + off).toFixed(1)}px;--x1:${qx.toFixed(1)}px;--y1:${(qy + off).toFixed(1)}px"><polygon points="0,-6 -5,4 5,4" fill="none" stroke="${x.color}" stroke-width="1.6"/></g>`;
    }).join('');
    const der = presentDerelict(s, sys.id) ? `<g class="blink" style="${this.phase(1600)}"><rect x="${sx + 30}" y="${sy - 70}" width="7" height="7" transform="rotate(45 ${sx + 33.5} ${sy - 66.5})" class="derelict"/></g>` : '';
    return `<svg class="sysmap" viewBox="0 0 ${W} ${H}" role="img" aria-label="System diagram">
      ${orbits}<circle cx="${sx}" cy="${sy}" r="16" class="star"/><circle cx="${sx}" cy="${sy}" r="24" class="corona" style="${this.phase(5000)}"/>
      ${der}${bodies}${flights}${ships}</svg>`;
  }

  private topBar(): string {
    const s = this.state;
    const r = pov(s);
    const st = r.transit ? r.hold : this.here().stockpile;
    const cap = r.transit ? cargoCap(r) : systemCap(s, this.here());
    const p = power(s);
    const travel = s.jobs.find((j) => j.payload.kind === 'travel' && j.status === 'running');
    const where = r.transit ? `between stars, bound for ${systemName(s, r.transit.toSystemId)} (${this.remaining(r.transit.arriveAt)})`
      : r.location ? `orbiting ${bodyName(s, r.location)}${r.systemId !== 's1' ? `, ${systemName(s, r.systemId)}` : ''}` : `in transit${travel ? ` (${this.remaining(travel.endsAt)})` : ''}`;
    const res = (k: Resource, label: string) => {
      const v = Math.floor(st[k]);
      const key = `${r.id}-${r.transit ? 'hold' : r.systemId}-${k}`;
      const gain = this.anim() && this.lastStock[key] !== undefined && v - this.lastStock[key]! >= 5 ? ' gain' : '';
      this.lastStock[key] = v;
      return `<span class="${v >= cap ? 'full' : ''}${gain}">${label} ${v}/${cap}</span>`;
    };
    const fjCap = COMPONENTS.computer.framejackCap.at(r.components.computer - 1) ?? 0;
    const fj = !s.settings.framejackingOn ? '' : s.framejack
      ? ` · <span class="fj">FRAMEJACKING 3x (${formatDuration(s.framejack.endReal - this.now())} left)</span>`
      : ` · Framejack ${Math.floor(r.framejackCharge)}/${fjCap} ${this.btn('Engage', 'framejack', '', r.framejackCharge < 1)}`;
    const tab = (id: Screen, label: string) => `<button class="tab${this.ui.screen === id ? ' on' : ''}" data-act="screen" data-arg="${id}">${label}</button>`;
    return `<header class="${s.framejack && this.anim() ? 'fjon' : ''}" style="${s.framejack ? this.phase(2000) : ''}">
      <div><b style="color:${r.color}">● ${esc(r.name.toUpperCase())}</b>${s.replicants.length > 1 ? ` <span class="quiet">(copy ${s.replicants.indexOf(r) + 1} of ${s.replicants.length})</span>` : ''} · ${esc(where)} · ${formatGameDate(s.clock.simTimeMs)} · Power ${p.used}/${p.total}${fj}</div>
      <div>${r.transit ? 'In the hold: ' : ''}${res('metals', 'Metals')} ${res('volatiles', 'Volatiles')} ${res('rare', 'Rare')}${s.settings.adminTools !== false ? this.btn('Resources', 'cheat-open') + ' ' + (s.replicants.length > 1 ? this.btn('AI', 'ai-open') + ' ' : '') : ''}${r.transit ? '' : `<span class="quiet">Mining here: ${this.rateText(this.systemRate()) || 'nothing'} per hour</span>${runningOnAuto(s, r.systemId).length ? ` <span class="warn">· ${runningOnAuto(s, r.systemId).length} on auto rate (${Math.round(AUTO_RATE * 100)}%)</span>` : ''}`}</div>
      <nav>${tab('bridge', 'Bridge')}${tab('ship', 'Ship')}${tab('system', 'System')}${tab('map', 'Star map')}${tab('family', s.replicants.length > 1 ? `Family (${s.replicants.length})` : 'Family')}${s.replicants.length > 1 || s.start === 'poc4' || s.start === 'poc5' ? tab('inbox', unread(s, r.id).length ? `Messages (${unread(s, r.id).length})` : 'Messages') : ''}${tab('research', r.shared.some((t) => !has(r, t)) ? 'Research (!)' : 'Research')}${tab('log', 'Log')}</nav>
    </header>`;
  }

  private needsList(): string {
    const items = needsYou(this.state);
    if (!items.length) return '<p class="quiet">Nothing needs you. Everything is humming along.</p>';
    return `<ul class="needs">${items.map((n) => `<li class="${this.fresh(`need-${n.text}`).trim()}">! ${esc(n.text)} ${n.action ? this.btn(n.action.label, 'screen', `${n.action.screen}|${n.action.select ?? ''}`) : ''}</li>`).join('')}</ul>`;
  }

  private jobRows(): string {
    const s = this.state;
    const r = pov(s);
    const jobs = s.jobs.filter((j) => j.ownerId === r.id);
    if (!jobs.length) return '<p class="quiet">No jobs running.</p>';
    const rows = jobs.map((j) => {
      const p = j.payload;
      const what =
        p.kind === 'build' ? `Fabricator · ${BUILD_NAMES[p.buildId]}${p.bodyId ? ` at ${bodyName(s, p.bodyId)}` : ''}` :
        p.kind === 'scan' ? `Scan · ${p.level === 2 ? 'deep' : 'surface'} scan of ${bodyName(s, p.bodyId)}` :
        p.kind === 'travel' ? `Drive · travel to ${bodyName(s, p.toBodyId)}` :
        p.kind === 'jump' ? `Drive · interstellar trip to ${systemName(s, p.toSystemId)}` :
        p.kind === 'survey' ? 'Sensors · sky survey' :
        p.kind === 'salvage' ? 'Salvage · stripping the derelict' :
        p.kind === 'deliver' ? `Drone ${p.droneId} · ${p.leg === 'out' ? 'delivering from' : 'returning to'} ${bodyName(s, s.operations.find((o) => o.id === p.operationId)?.bodyId)}` :
        p.kind === 'research' ? `Research · ${tech(p.techId).name}` :
        p.kind === 'reconcileTech' ? `Research · Reconcile ${tech(p.techId).name}` :
        p.kind === 'reconcile' ? `Comms · Reconcile with ${s.replicants.find((x) => x.id === p.withId)?.name ?? '?'}` :
        `Drone ${p.droneId} · flying to ${bodyName(s, s.operations.find((o) => o.id === p.operationId)?.bodyId)}`;
      const when = j.status === 'running' ? this.remaining(j.endsAt) : p.kind === 'build' ? `queued (${formatDuration(j.durationMs / fabricatorSpeed(r))})` : 'waiting';
      const skip = j.status === 'running' ? this.btn('Skip', 'skip', j.id) : '';
      const pct = j.status === 'running' ? (100 * (s.clock.simTimeMs - j.startsAt)) / Math.max(1, j.endsAt - j.startsAt) : 0;
      const bar = j.status === 'running' ? this.bar(pct, j.endsAt - s.clock.simTimeMs, `j${j.id}`) : '';
      return `<tr class="${this.fresh(`job-${j.id}`).trim()}"><td>${esc(what)}</td><td class="jobbar">${bar}</td><td class="num">${when}</td><td>${skip}</td></tr>`;
    });
    return `<table><tr><th>Active jobs</th><th>progress</th><th class="num">real time left</th><th class="quiet">testing</th></tr>${rows.join('')}</table>`;
  }

  private bridge(): string {
    const s = this.state;
    const recent = this.timeline().slice(0, 8).map((t) => this.timelineLine(t)).join('');
    const r = pov(s);
    const myDrones = s.drones.filter((d) => d.ownerId === r.id);
    const mining = myDrones.filter((d) => d.state === 'mining').length;
    let trip = '';
    if (r.transit) {
      const t = r.transit;
      const pct = Math.round((100 * (s.clock.simTimeMs - t.departAt)) / (t.arriveAt - t.departAt));
      trip = `<h2>Trip</h2><p>${esc(systemName(s, t.fromSystemId))} → ${esc(systemName(s, t.toSystemId))}: <b>${pct}%</b>, arriving in ${this.remaining(t.arriveAt)} real time (${formatGameDate(t.arriveAt)}).</p>
        <div class="bar"><div style="width:${pct}%"></div></div>`;
    }
    let goal = '';
    if (s.start === 'poc2') {
      const g = poc2Progress(s);
      goal = `<p class="goal">POC 2 goal: visit 3 other stars (${Math.min(3, g.visited)}/3) and salvage a derelict (${Math.min(1, g.salvaged)}/1). ${this.btn('Star map', 'screen', 'map')}</p>`;
    }
    if (s.start === 'poc3') {
      const g = poc3Progress(s);
      goal = `<p class="goal">POC 3 goal: build two copies (${Math.min(2, g.copies)}/2), get one to another star (${Math.min(1, g.abroad)}/1), and be all three (${Math.min(3, g.inhabited)}/3). ${this.btn('Family', 'screen', 'family')}</p>`;
    }
    if (s.start === 'poc4') {
      const g = s.goals ?? {};
      const tick = (b?: boolean) => (b ? '✓' : '○');
      goal = `<p class="goal">POC 4 goal: ${tick(g.researched)} research a tech · ${tick(g.sharedAbroad)} send it to a copy at another star · ${tick(g.reconciledShared)} have a copy Reconcile a shared tech · ${tick(g.actedOnMessage)} act on a warning or request. ${this.btn('Research', 'screen', 'research')} ${this.btn('Messages', 'screen', 'inbox')}</p>`;
    }
    if (s.start === 'poc5') {
      const live = s.replicants.filter((x) => x.id !== r.id).length;
      goal = `<p class="goal">POC 5: your ${live} other cop${live === 1 ? 'y acts' : 'ies act'} on their own while you are here. Their plans are on the Family screen as you last heard them; check-ins and news arrive in Messages. ${this.btn('Family', 'screen', 'family')} ${this.btn('Messages', 'screen', 'inbox')}</p>`;
    }
    const paused = s.settings.copyAi !== false && s.replicants.length > 1 && (r.ai?.plan || r.ai?.side)
      ? `<p class="paused">While you're here, ${esc(r.name)}'s own plans are paused${r.ai.plan ? `: <b>${esc(planLabel(s, r, r.ai.plan))}</b>` : ''}${r.ai.side ? `${r.ai.plan ? ', and on the side' : ': on the side'} <b>${esc(planLabel(s, r, r.ai.side))}</b>` : ''}. It picks them up when you leave. ${this.btn('Drop its plans', 'drop-plan')}</p>` : '';
    const urgentList = unread(s, r.id).filter((m) => m.type === 'warning');
    const urgent = urgentList.length ? `<div class="urgent${this.fresh(`urgent-${urgentList[0]!.id}`)}">⚠ ${urgentList.length} unread warning${urgentList.length === 1 ? '' : 's'}: ${esc(urgentList[0]!.subject)} ${this.btn('Read', 'screen', 'inbox')}</div>` : '';
    const nUnread = unread(s, r.id).length;
    const inboxLine = s.replicants.length > 1 ? `<p>Messages: ${nUnread ? `<b class="badge${this.fresh(`unread-${nUnread}`)}">${nUnread} unread</b>` : 'none unread'} · ${s.messages.filter((m) => m.from === r.id && m.deliveredAt === undefined).length} in flight ${this.btn('Open', 'screen', 'inbox')}</p>` : '';
    const others = s.settings.needsFlagsOn ? s.replicants.filter((x) => x.id !== r.id && needsYou(s, x).length) : [];
    const flags = others.length ? `<p class="quiet">Other copies have something waiting: ${others.map((x) => this.btn(`● ${x.name}`, 'switch', `${x.id}|flag`)).join(' ')}</p>` : '';
    return `${urgent}${goal}${paused}<h2>Needs you</h2>${this.needsList()}${flags}${inboxLine}${trip}
      <h2>Jobs</h2>${this.jobRows()}
      <p>Drones: ${myDrones.length} (hand-steered ${manualCount(s, r)}/${maxDrones(r)}, autonomous ${autoCount(s, r)}/${autonomyCap(r)}), ${mining} mining · Operations here: ${s.operations.filter((o) => o.systemId === r.systemId).length}</p>
      <h2>Recent</h2>${recent ? `<ul class="log">${recent}</ul>` : '<p class="quiet">Nothing yet.</p>'}
      ${this.surveyView()}`;
  }

  /** This copy's journal and events; 'family' shows every copy's, each signed. */
  private timeline(filter: LogFilter = 'all'): TimelineItem[] {
    const s = this.state;
    const me = s.pov;
    const all = filter === 'family';
    const items: TimelineItem[] = [];
    if (filter !== 'events') for (const l of s.log) if (all || l.rid === me) items.push({ time: l.time, text: l.text, kind: 'log', rid: l.rid });
    if (filter !== 'log') for (const e of s.history) {
      const owner = eventOwner(s, e) ?? 'r1';
      if (!all && owner !== me) continue;
      const t = eventText(s, e);
      if (t) items.push({ time: e.time, text: t, kind: 'event', rid: owner });
    }
    return items.sort((a, b) => b.time - a.time);
  }

  private timelineLine(t: TimelineItem): string {
    const who = this.state.replicants.find((r) => r.id === t.rid);
    const sign = who && t.kind === 'log' && this.state.replicants.length > 1 ? ` <span class="sign" style="color:${who.color}">— ${esc(who.name)}</span>` : '';
    const typed = this.fresh(`tl-${t.time}-${t.text.slice(0, 40)}`) ? ' type' : '';
    return `<li class="${t.kind}${typed}"><span class="quiet">${formatGameDate(t.time)}</span> ${esc(t.text)}${sign}</li>`;
  }

  private surveyView(): string {
    if (this.ui.surveyDone || this.ui.digest || this.now() - this.sessionStart < SURVEY_AFTER_MS) return '';
    const qs = this.state.start === 'poc5' ? [...SURVEY_QUESTIONS, ...POC5_QUESTIONS] : this.state.start === 'poc4' ? [...SURVEY_QUESTIONS, ...POC4_QUESTIONS] : this.state.start === 'poc3' ? [...SURVEY_QUESTIONS, ...POC3_QUESTIONS] : this.state.start === 'poc2' ? [...SURVEY_QUESTIONS, POC2_QUESTION] : SURVEY_QUESTIONS;
    const rows = qs.map((q, i) => `<div>${esc(q)} ${[1, 2, 3, 4, 5].map((v) => `<button class="${this.ui.survey[i] === v ? 'on' : ''}" data-act="survey" data-arg="${i}|${v}">${v}</button>`).join('')}</div>`).join('');
    return `<div class="survey"><h3>Quick check-in survey (1 = no, 5 = very)</h3>${rows}
      <textarea id="survey-note" rows="2" placeholder="Anything else? (optional)"></textarea>
      <div>${this.btn('Submit', 'survey-submit', '', Object.keys(this.ui.survey).length < qs.length)} ${this.btn('Skip', 'survey-skip')}</div></div>`;
  }

  private ship(): string {
    const r = pov(this.state);
    const c = r.components;
    const chainOf = (next: BuildId | null) => (Object.values(UPGRADE_CHAIN) as readonly (readonly BuildId[])[]).find((l) => next && l.includes(next)) ?? [];
    const row = (name: string, lvl: number, now: string, next: BuildId | null, nextText: string) =>
      `<tr class="${next && this.state.jobs.some((j) => j.ownerId === r.id && j.status === 'running' && j.payload.kind === 'build' && j.payload.buildId === next) && this.anim() ? 'building' : ''}${this.anim() && this.recent((e) => e.type === 'build.finished' && e.replicantId === r.id && (chainOf(next).includes(e.buildId) || (!next && name.length > 0 && BUILD_NAMES[e.buildId].startsWith(name)))) ? ' levelup' : ''}" style="${this.phase(1800)}"><td>${name}</td><td class="num">${lvl}</td><td>${now}</td><td>${next ? nextText : '<span class="quiet">max for POC 1</span>'}</td>
       <td>${next ? `${costText(next)} · ${formatDuration(BUILDS[next].timeMs / fabricatorSpeed(r))}` : ''}</td><td>${next ? (this.state.jobs.some((j) => j.ownerId === r.id && j.payload.kind === 'build' && chainOf(next).includes(j.payload.buildId)) ? this.btn('Upgrading…', 'build', next, true) : this.btn('Upgrade', 'build', next)) : ''}</td></tr>`;
    const pick = <T>(lvl: number, list: T[]): T | null => list[lvl - 1] ?? null;
    const copyNext: BuildId | null = (['copyHull', 'copySystems', 'copyImprint'] as BuildId[])[r.copyStage] ?? null;
    const copyQueued = this.state.jobs.filter((j) => j.ownerId === r.id && j.payload.kind === 'build' && j.payload.buildId.startsWith('copy')).length;
    const stageName = ['not started', 'hull built', 'systems installed'][r.copyStage];
    const kids = this.state.replicants.filter((x) => x.parentId === r.id).map((x) => x.name);
    return `<h2>Ship</h2><table>
      <tr><th>Component</th><th class="num">Lvl</th><th>Now</th><th>Next level</th><th>Cost</th><th></th></tr>
      ${row('Reactor', c.reactor, `${[6, 10, 15][c.reactor - 1]} power`, pick(c.reactor, ['reactor2', 'reactor3'] as BuildId[]), `${[10, 15][c.reactor - 1]} power`)}
      ${row('Drone bay', c.droneBay, `control ${maxDrones(r)} drones`, pick(c.droneBay, ['droneBay2', 'droneBay3'] as BuildId[]), `control ${[4, 6][c.droneBay - 1]} drones`)}
      ${row('Fabricator', c.fabricator, `${fabricatorSpeed(r)}x build speed`, pick(c.fabricator, ['fabricator2', 'fabricator3'] as BuildId[]), c.fabricator === 1 ? '1.5x, unlocks the copy' : '2x')}
      ${row('Sensors', c.sensors, ['surface scans', 'deep scans', 'scan anywhere'][c.sensors - 1]!, pick(c.sensors, ['sensors2', 'sensors3'] as BuildId[]), c.sensors === 1 ? 'deep scans (rare)' : 'scan from anywhere')}
      ${row('Cargo hold', c.cargo, `${cargoCap(r)} each`, pick(c.cargo, ['cargo2', 'cargo3'] as BuildId[]), `${[1500, 4000][c.cargo - 1]} each`)}
      ${row('Computer core', c.computer, `${autonomyCap(r)} autonomous drones, framejack cap ${[4, 8, 12][c.computer - 1]}`, pick(c.computer, ['computer2', 'computer3'] as BuildId[]), `${[10, 15][c.computer - 1]} autonomous drones`)}
      ${row('Drive', c.drive, c.drive === 1 ? 'in-system only' : `interstellar, ${DRIVE.speedC[c.drive - 1]}c`, pick(c.drive, ['drive2', 'drive3'] as BuildId[]), c.drive === 1 ? `interstellar travel at ${DRIVE.speedC[1]}c` : `${DRIVE.speedC[2]}c`)}
    </table>
    <h2>Drones</h2>
    <p>${this.btn(`Build general drone (${costText('generalDrone')})`, 'build', 'generalDrone')}
       ${this.btn(`Build extractor drone (${costText('extractorDrone')})`, 'build', 'extractorDrone')}</p>
    <h2>Replicate Yourself</h2>
    ${c.fabricator < 2
      ? `<p class="quiet">${kids.length ? `Copies built so far: ${esc(kids.join(', '))}. ` : ''}Building a copy of yourself needs Fabricator 2. Upgrade the fabricator above to unlock it.</p>`
      : `<p>${this.copyPips(r)} ${kids.length ? `Copies built so far: ${esc(kids.join(', '))}. ` : ''}Next copy: ${stageName}. A new copy gets the spec below, one drone and a copy of what you know.</p>
    <p>${copyNext && r.copyStage + copyQueued < 3 ? this.btn(`Queue ${BUILD_NAMES[(['copyHull', 'copySystems', 'copyImprint'] as BuildId[])[r.copyStage + copyQueued]!]}`, 'build', (['copyHull', 'copySystems', 'copyImprint'] as BuildId[])[r.copyStage + copyQueued]!) : ''}</p>
    ${this.specPicker()}`}
    ${this.selfView()}`;
  }

  /** POC 5: who this copy is (only it knows its own drives) and the standing order it follows while you are elsewhere. */
  private selfView(): string {
    const s = this.state;
    const r = pov(s);
    if (!r.drives) return '';
    const on = s.settings.copyAi !== false;
    const orders: [StandingOrder | '', string][] = [['', 'None (own drives)'], ['stay', ORDER_NAMES.stay!], ['explore', ORDER_NAMES.explore!], ['grow', ORDER_NAMES.grow!], ['noCopies', ORDER_NAMES.noCopies!], ['noTravel', ORDER_NAMES.noTravel!], ...BRANCHES.map((b) => [`research:${b.id}` as StandingOrder, ORDER_NAMES[`research:${b.id}`]!] as [StandingOrder, string])];
    const cur = r.ai?.order ?? '';
    const btns = orders.map(([o, label]) => `<button class="${cur === o ? 'on' : ''}" data-act="order" data-arg="${o}">${esc(label)}</button>`).join(' ');
    return `<h2>Who you are</h2>
      <p>${esc(describeDrives(r.drives))}. <span class="quiet">You know yourself; no other copy can see this, and you can't see theirs.</span></p>
      <p class="quiet">${DRIVES.map((k) => `${DRIVE_NAMES[k]} ${'●'.repeat(Math.round(r.drives[k]))}${'○'.repeat(3 - Math.round(r.drives[k]))}`).join(' · ')}</p>
      <h3>Standing order</h3>
      <p class="quiet">${on ? `When you leave, ${esc(r.name)} runs itself. A standing order is a strong nudge, not a lock: a copy with strong drives may still follow them.` : 'Copies acting on their own is switched off (Log, Settings), so orders have no effect right now.'}</p>
      <p>${btns}</p>`;
  }

  /** Admin, testing only: every copy's drives, plans and recent decisions (removed in the full game). */
  private aiPanelView(): string {
    if (!this.ui.aiPanel) return '';
    const s = this.state;
    const now = s.clock.simTimeMs;
    const rows = s.replicants.map((r) => {
      const ai = r.ai;
      if (!ai || !r.drives) return '';
      const drv = DRIVES.map((k) => `${DRIVE_NAMES[k].slice(0, 3)} ${r.drives[k].toFixed(1)}`).join(' ');
      const log = ai.log.slice(-6).reverse().map((d) => `<li><span class="quiet">${formatGameDate(d.at)}</span> ${esc(d.chose)}${d.note ? ` <span class="quiet">(${esc(d.note)})</span>` : ''}${d.top.length ? ` <span class="quiet">· ${d.top.map((t) => `${t.goal}${t.target ? ` ${t.target}` : ''} ${t.score.toFixed(2)}`).join(', ')}</span>` : ''}</li>`).join('');
      const ci = ai.checkIn ? ` · check-in until ${formatGameDate(ai.checkIn.until)} (${ai.checkIn.replies.length} repl${ai.checkIn.replies.length === 1 ? 'y' : 'ies'})` : '';
      return `<tr><td style="color:${r.color}"><b>${esc(r.name)}</b>${r.id === s.pov ? ' <span class="quiet">(you)</span>' : ''}<br><span class="quiet">${esc(systemName(s, r.transit ? r.transit.toSystemId : r.systemId))}${r.transit ? ' (in transit)' : ''}</span></td>
        <td class="quiet">${drv}<br>order: ${ai.order ? esc(ORDER_NAMES[ai.order] ?? ai.order) : 'none'} · done ${ai.done} · failed ${ai.failed}</td>
        <td>${ai.plan ? esc(planLabel(s, r, ai.plan)) : '<span class="quiet">no plan</span>'}${ai.side ? `<br><span class="quiet">side:</span> ${esc(planLabel(s, r, ai.side))}` : ''}${ci}<br><span class="quiet">next think ${r.id === s.pov ? 'paused (you are here)' : formatDuration(Math.max(0, ai.nextThinkAt - now))}</span> ${r.id === s.pov ? '' : this.btn('Think now', 'ai-think', r.id)}
        <ul class="ailog">${log}</ul></td></tr>`;
    }).join('');
    return `<div class="overlay"><div class="digest aipanel">
      <h2>Copy AI <span class="quiet">(admin, testing only)</span></h2>
      <p class="quiet">Every copy's drives, plans and latest decisions with their top scores. Players never see other copies' drives; this panel is for tuning and goes away in the full game.</p>
      <table><tr><th>Copy</th><th>Drives</th><th>Plan and decisions</th></tr>${rows}</table>
      <p>${this.btn('Close', 'ai-close')}</p></div></div>`;
  }

  /** Three pips for the copy stages: filled when built, shimmering while one builds. */
  private copyPips(r: Replicant): string {
    const running = this.state.jobs.find((j) => j.ownerId === r.id && j.status === 'running' && j.payload.kind === 'build' && j.payload.buildId.startsWith('copy'));
    const pips = [0, 1, 2].map((i) => {
      const cls = i < r.copyStage ? 'pip done' : running && i === r.copyStage ? 'pip building' : 'pip';
      return `<span class="${cls}" style="${this.phase(1800)}"></span>`;
    }).join('');
    return this.anim() ? `<span class="pips" title="Copy stages">${pips}</span>` : `<span class="ascii">[${'#'.repeat(r.copyStage)}${'-'.repeat(3 - r.copyStage)}]</span>`;
  }

  private system(): string {
    const s = this.state;
    const r = pov(s);
    if (r.transit) {
      const t = r.transit;
      const pct = (100 * (s.clock.simTimeMs - t.departAt)) / (t.arriveAt - t.departAt);
      const field = this.anim() ? `<div class="starfield" style="${this.phase(60000)}"></div>` : '';
      return `<h2>Between stars</h2>${field}<p>Bound for ${esc(systemName(s, t.toSystemId))}, arriving in ${this.remaining(t.arriveAt)}. Nothing out here but me and the hold.</p>${this.bar(pct, t.arriveAt - s.clock.simTimeMs, `t${t.departAt}`)}`;
    }
    const sys = this.here();
    const dist = { near: 'near', mid: 'mid', far: 'far', veryFar: 'v. far' };
    const known = (b: (typeof sys.bodies)[number]) => {
      if (b.scanLevel === 0) return '?';
      const parts: string[] = [];
      if (b.deposits.metals > 0 && ['rocky', 'belt', 'dwarf'].includes(b.type)) parts.push(`Metals ${Math.round(b.deposits.metals)}`);
      if (b.deposits.volatiles > 0 && ['gas', 'icy', 'dwarf'].includes(b.type)) parts.push(`Volatiles ${Math.round(b.deposits.volatiles)}`);
      if (b.scanLevel >= 2 && ['belt', 'dwarf'].includes(b.type)) parts.push(`Rare ${Math.round(b.deposits.rare)}`);
      else if (['belt', 'dwarf'].includes(b.type)) parts.push('rare? (deep scan)');
      const marks = [b.strippedAt !== undefined ? 'strip-mined by someone' : '', b.scorchedAt !== undefined ? 'flare-scorched' : ''].filter(Boolean);
      return [parts.join(', ') || 'nothing useful', ...marks].join(' · ');
    };
    const rows = sys.bodies.map((b) => {
      const op = s.operations.find((o) => o.bodyId === b.id);
      const drones = op ? s.drones.filter((d) => d.operationId === op.id) : [];
      const watched = op ? supervised(s, op) : false;
      const stored = op ? storeTotal(op) : 0;
      const storeText = !op ? '' : watched ? ' · collecting' : ` · store ${Math.floor(stored)}/${OP_STORE}${stored >= OP_STORE - 1 ? ' FULL' : ''}`;
      const opText = op ? `${drones.length}/${op.slots} drones, ${op.reactors ? `${op.reactors} reactor(s)` : r.location === b.id ? 'ship-powered' : 'no power'}${storeText}` : '-';
      const rate = op ? this.rateText(operationRate(s, op)) : '';
      const rateText = op ? (rate ? `${rate}${watched ? '' : ` (auto ${Math.round(AUTO_RATE * 100)}%)`}` : 'nothing') : '';
      const sel = this.ui.selectedBody === b.id;
      const custom = nameOf(s, b.id) !== b.name ? ` <span class="quiet">(${esc(b.name)})</span>` : '';
      return `<tr class="${sel ? 'sel' : ''}" data-act="select" data-arg="${b.id}"><td>${r.location === b.id ? '*' : ' '} ${esc(bodyName(s, b.id))}${custom}</td><td title="${esc(CLASS_NOTES[b.cls])}">${esc(b.cls)}</td><td>${dist[b.distance]}</td>
        <td>${['none', 'surface', 'deep'][b.scanLevel]}</td><td>${esc(known(b))}</td><td>${esc(opText)}</td><td class="num">${esc(rateText)}</td></tr>`;
    });
    const der = presentDerelict(s, sys.id);
    const salvaging = s.jobs.some((j) => j.payload.kind === 'salvage');
    const derelict = der ? `<p class="goal">A derelict probe drifts here. ${salvaging ? 'Salvage under way.' : this.btn(`Salvage (${formatDuration(SALVAGE_TIME)})`, 'salvage')}</p>` : '';
    const starCustom = nameOf(s, sys.id) !== sys.name ? ` <span class="quiet">(${esc(sys.name)})</span>` : '';
    const auto = runningOnAuto(s, sys.id);
    const autoNote = auto.length ? `<p class="goal">Running on auto: ${auto.length} operation${auto.length === 1 ? '' : 's'} away from your ship ${auto.length === 1 ? 'mines' : 'mine'} at the auto rate (${Math.round(AUTO_RATE * 100)}% of full) and ${auto.length === 1 ? 'holds' : 'hold'} the output in ${auto.length === 1 ? 'its' : 'their'} store. Orbit a body to collect from it at full rate; when a store fills, a drone flies it to the nearest ship.</p>` : '';
    return `${autoNote}<h2>${esc(systemName(s, sys.id))}${starCustom} ${this.btn('Rename star', 'rename', sys.id)}</h2><p class="quiet">${esc(sys.starType)} star · * ship is here · click a row to select it · hover a class for what it means</p>${derelict}
      ${this.systemDiagram(sys)}
      <table><tr><th>Body</th><th>Class</th><th>Dist</th><th>Scan</th><th>Known deposits</th><th>Operation</th><th class="num">Mining per hour</th></tr>${rows.join('')}</table>
      ${this.bodyPanel()}${this.dronePanel()}`;
  }

  private bodyPanel(): string {
    const s = this.state;
    const r = pov(s);
    if (r.transit) return '';
    const b = this.here().bodies.find((x) => x.id === this.ui.selectedBody);
    if (!b) return '';
    const here = r.location === b.id;
    const op = s.operations.find((o) => o.bodyId === b.id);
    const acts: string[] = [];
    if (!here) acts.push(this.btn(`Travel here (${formatDuration(travelTime(b.distance))})`, 'travel', b.id));
    if (b.scanLevel < 1) acts.push(this.btn(`Surface scan (${formatDuration(SCAN_TIME.surface)})`, 'scan', `${b.id}|1`));
    if (b.scanLevel < 2 && (b.type === 'belt' || b.type === 'dwarf')) acts.push(this.btn(r.components.sensors < 2 ? 'Deep scan: needs Sensors 2' : `Deep scan (${formatDuration(SCAN_TIME.deep)})`, 'scan', `${b.id}|2`, r.components.sensors < 2));
    const opQueued = s.jobs.some((j) => j.payload.kind === 'build' && j.payload.buildId === 'operation' && j.payload.bodyId === b.id);
    if (!op && opQueued) acts.push(this.btn('Operation under construction', 'build', 'operation', true));
    else if (!op) acts.push(this.btn(here ? `Build operation (${costText('operation')})` : 'Build operation: travel first', 'build', 'operation', !here));
    if (op) {
      acts.push(this.btn(here ? `Build reactor (${costText('standaloneReactor')})` : 'Build reactor: travel first', 'build', `standaloneReactor|${op.id}`, !here));
      acts.push(this.btn(here ? `Expand +2 slots (${costText('operationExpansion')})` : 'Expand: travel first', 'build', `operationExpansion|${op.id}`, !here));
    }
    acts.push(this.btn(here ? 'Rename' : 'Rename: travel first', 'rename', b.id, !here));
    return `<h3>Selected: ${esc(bodyName(s, b.id))}</h3><p class="quiet">${esc(b.cls)}: ${esc(CLASS_NOTES[b.cls])}. Catalog designation ${esc(b.name)}.</p><p>${acts.join(' ')}</p>`;
  }

  private dronePanel(): string {
    const s = this.state;
    const sysId = pov(s).systemId;
    const drones = s.drones.filter((d) => d.systemId === sysId);
    const elsewhere = s.drones.length - drones.length;
    if (!drones.length) return elsewhere ? `<p class="quiet">${elsewhere} drone(s) are working in other systems.</p>` : '';
    const rows = drones.map((d) => {
      const op = s.operations.find((o) => o.id === d.operationId);
      const where = op ? bodyName(s, op.bodyId) : '-';
      const targets = s.operations.filter((o) => o.id !== d.operationId && o.systemId === sysId).map((o) => this.btn(`→ ${bodyName(s, o.bodyId)}`, 'assign', `${d.id}|${o.id}`)).join(' ');
      const dir = d.directive === 'moveWhenDepleted'
        ? this.btn('auto: move when empty', 'directive', `${d.id}|keepMining`)
        : d.directive === 'keepMining'
          ? this.btn('auto: stay put', 'directive', `${d.id}|none`)
          : this.btn('hand-steered', 'directive', `${d.id}|moveWhenDepleted`);
      const owner = s.replicants.find((x) => x.id === d.ownerId)!;
      const mine = owner.id === s.pov;
      const tag = s.replicants.length > 1 ? ` <span style="color:${owner.color}">●</span>` : '';
      return `<tr><td>${d.id}${tag}</td><td>${d.kind}</td><td>${where}</td><td class="${d.state === 'unpowered' || d.state === 'idle' || d.state === 'awaiting' ? 'warn' : ''}">${d.state === 'awaiting' ? 'waiting for a ship' : d.state}</td>
        ${mine ? `<td>${dir}</td><td>${targets} ${op ? this.btn('Unassign', 'assign', `${d.id}|none`) : ''}</td>` : `<td colspan="2" class="quiet">${esc(owner.name)}'s drone: switch to ${esc(owner.name)} to give it orders</td>`}</tr>`;
    });
    const me = pov(s);
    const counts = `<p class="quiet">Hand-steered ${manualCount(s, me)}/${maxDrones(me)} (Drone bay) · autonomous ${autoCount(s, me)}/${autonomyCap(me)} (Computer core). Drones on a directive work on their own at ${Math.round(AUTO_RATE * 100)}% when no ship is at their body.</p>`;
    return `<h3>Drones</h3>${counts}<table><tr><th>Drone</th><th>Kind</th><th>At</th><th>State</th><th>Directive</th><th>Send to</th></tr>${rows.join('')}</table>
      ${elsewhere ? `<p class="quiet">${elsewhere} more drone(s) are working in other systems. Idle drones ride along on interstellar trips.</p>` : '<p class="quiet">Idle (unassigned) drones ride along on interstellar trips.</p>'}
      ${this.state.settings.directivesOn ? '' : '<p class="quiet">Wait-for-me mode: directives are off.</p>'}`;
  }

  // ---------- POC 2: start chooser and star map ----------

  private startChooser(): string {
    return `<div class="start"><h2>New game</h2>
      <div class="choice"><h3>POC 1 start</h3><p>One probe, one drone, an untouched home system. Build up from nothing toward the first copy.</p>${this.btn('Start from scratch', 'start', 'poc1')}</div>
      <div class="choice"><h3>POC 3 start: copies</h3><p>The developed home with Drive 2 and enough stock for a copy right away. Name the original and pick three interests; copies take their nicknames from them. Goal: build two copies, get one to another star, and be all three.</p>
        <p>Name: <input id="orig-name" maxlength="24" value="${esc(this.pendingName || 'Replicant-1')}" /></p>
        <p>Interests (${this.ui.interests.length}/3): ${Object.keys(INTERESTS).map((i) => `<button class="${this.ui.interests.includes(i) ? 'on' : ''}" data-act="interest" data-arg="${i}">${i}</button>`).join(' ')}</p>
        ${this.btn('Start with copies', 'start', 'poc3', this.ui.interests.length !== 3)}
        <p><b>POC 4 start: messages and research.</b> The same, plus two more copies already at two other stars. Talk across light-years, research per copy, share techs. Uses the name and interests above.</p>
        ${this.btn('Start spread across three stars', 'start', 'poc4', this.ui.interests.length !== 3)}
        <p><b>POC 5 start: a family with minds of its own.</b> The POC 4 start, but every copy you are not inhabiting explores, mines, researches, travels and builds more copies on its own, and checks in with you before big moves.</p>
        ${this.btn('Start a family that acts on its own', 'start', 'poc5', this.ui.interests.length !== 3)}</div>
      <div class="choice"><h3>POC 2 start: exploration</h3><p>The home system is already developed (three powered operations, Fabricator 2, Sensors 2, Cargo 2, four drones) and old sky data hints at a derelict probe out there. Goal: visit three other stars and salvage a derelict.</p>${this.btn('Start at the edge of the system', 'start', 'poc2')}</div>
    </div>`;
  }

  private familyView(): string {
    const s = this.state;
    const me = pov(s);
    const now = s.clock.simTimeMs;
    const rows = s.replicants.map((r) => {
      const self = r.id === me.id;
      const mem = me.memory[r.id];
      const parent = s.replicants.find((x) => x.id === r.parentId);
      let where: string;
      let doing: string;
      if (self) { where = r.transit ? `between stars, bound for ${systemName(s, r.transit.toSystemId)}` : `${bodyName(s, r.location)}, ${systemName(s, r.systemId)}`; doing = `you are here · ${doingTextLocal(s, r)}`; }
      else if (mem) {
        const live = mem.asOf >= now;
        where = `${mem.bodyId ? `${bodyName(s, mem.bodyId)}, ` : ''}${systemName(s, mem.systemId)}`;
        doing = `${mem.doing} <span class="age">${live ? '(in sight now)' : formatAge(mem.asOf, now)}</span>`;
      } else { where = '<span class="quiet">unknown</span>'; doing = '<span class="quiet">never met</span>'; }
      const flag = !self && s.settings.needsFlagsOn && needsYou(s, r).length ? `<span class="warn" title="">● needs you</span>` : '';
      return `<tr class="${self ? 'sel' : ''}"><td><b style="color:${r.color}">● ${esc(r.name)}</b>${r.generation ? ` <span class="quiet">gen ${r.generation}</span>` : ' <span class="quiet">original</span>'}</td>
        <td>${parent ? esc(parent.name) : '-'}</td><td>${self ? esc(where) : where}</td><td>${doing}</td><td class="quiet">${esc(r.quirk)}</td><td>${flag}</td>
        <td>${self ? `<span class="quiet">current</span> ${this.btn(`Reports: ${r.reportLevel}`, 'report-level')}` : `${this.btn(`Switch to ${r.name}`, 'switch', `${r.id}|roster`)} ${this.btn('Message', 'compose', r.id)} ${this.reconcileBtn(me, r)}`}</td></tr>`;
    });
    const hint = s.replicants.length === 1 ? '<p class="quiet">Just you so far. Build a copy on the Ship screen (three stages, needs Fabricator 2).</p>' : '';
    return `<h2>Family</h2>
      <p class="quiet">You are one copy at a time. Where the others are and what they are doing is what ${esc(me.name)} saw when you last shared a system, with its age. Switching is instant and free.</p>${hint}
      <table><tr><th>Copy</th><th>Parent</th><th>Where (last known)</th><th>Doing</th><th>Quirk</th><th></th><th></th></tr>${rows.join('')}</table>
      ${this.composeView()}`;
  }

  private reconcileBtn(me: Replicant, r: Replicant): string {
    const s = this.state;
    const together = !me.transit && !r.transit && me.systemId === r.systemId;
    const busy = s.jobs.some((j) => j.payload.kind === 'reconcile' && (j.ownerId === me.id || j.ownerId === r.id));
    if (busy) return this.btn('Reconciling...', 'reconcile', r.id, true);
    return this.btn(together ? `Reconcile (${formatDuration(RECONCILE_TIME)})` : 'Reconcile: same system only', 'reconcile', r.id, !together);
  }

  /** "Since you were last here" for the copy the player just switched into. */
  private arrivedView(): string {
    const s = this.state;
    const a = this.ui.arrived!;
    const r = s.replicants.find((x) => x.id === a.rid);
    if (!r) return '';
    const evs = s.history.filter((e) => e.time > a.since && eventOwner(s, e) === r.id).map((e) => eventText(s, e)).filter(Boolean) as string[];
    const logs = s.log.filter((l) => l.rid === r.id && l.time > a.since).slice(-3);
    const needs = needsYou(s, r);
    const st = r.transit ? null : s.systems.find((x) => x.id === r.systemId)!.stockpile;
    return `<div class="overlay"><div class="digest" style="border-color:${r.color}">
      <h2 style="color:${r.color}">You are now ${esc(r.name)}</h2>
      <p class="quiet">${a.since === r.bornAt && !(s.inhabited ?? []).slice(0, -1).includes(r.id) ? 'First time in this copy.' : `Last here ${formatAge(a.since, s.clock.simTimeMs).replace('as of ', '')}`} · quirk: ${esc(r.quirk)}</p>
      <p>${r.transit ? `Between stars, bound for ${esc(systemName(s, r.transit.toSystemId))}, arriving in ${this.remaining(r.transit.arriveAt)}.` : `At ${esc(bodyName(s, r.location))}, ${esc(systemName(s, r.systemId))}. Stockpile here: ${Math.floor(st!.metals)}M ${Math.floor(st!.volatiles)}V ${Math.floor(st!.rare)}R.`}</p>
      <h3>Since you were last here</h3>${evs.length ? `<ul>${evs.slice(-8).map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="quiet">Nothing finished.</p>'}
      ${logs.length ? `<h3>From ${esc(r.name)}'s log</h3><ul class="log">${logs.map((l) => `<li class="log">${esc(l.text)}</li>`).join('')}</ul>` : ''}
      <h3>Needs you</h3>${needs.length ? `<ul class="needs">${needs.map((n) => `<li>! ${esc(n.text)}</li>`).join('')}</ul>` : '<p class="quiet">Nothing.</p>'}
      <p>${this.btn('Continue', 'arrived-close')}</p></div></div>`;
  }

  private starMap(): string {
    const s = this.state;
    const r = pov(s);
    const now = s.clock.simTimeMs;
    const pos = shipPosition(s, r);
    const range = surveyRange(r);
    const dots = s.systems.map((sys) => {
      const k = knowledgeOf(s, r, sys.id);
      const ageY = k ? (now - k.asOf) / YEAR_MS : Infinity;
      const op = k ? Math.max(0.3, 1 - ageY / 30) : 0.35;
      const fill = !k ? '#484f58' : sys.id === 's1' ? '#58a6ff' : '#e6edf3';
      const sel = this.ui.selectedStar === sys.id;
      const visited = k?.level === 'visited';
      return `<g data-act="star" data-arg="${sys.id}">
        <circle cx="${sys.x}" cy="${sys.y}" r="0.9" fill="transparent"/>
        <circle cx="${sys.x}" cy="${sys.y}" r="${k ? 0.38 : 0.22}" fill="${fill}" fill-opacity="${op.toFixed(2)}"/>
        ${visited ? `<circle cx="${sys.x}" cy="${sys.y}" r="0.65" fill="none" stroke="#58a6ff" stroke-width="0.08" stroke-opacity="${op.toFixed(2)}"/>` : ''}
        ${k?.data.derelict ? `<rect x="${sys.x + 0.45}" y="${sys.y - 0.75}" width="0.4" height="0.4" fill="#f0b72f" fill-opacity="${op.toFixed(2)}" transform="rotate(45 ${sys.x + 0.65} ${sys.y - 0.55})"/>` : ''}
        ${sel ? `<circle cx="${sys.x}" cy="${sys.y}" r="0.95" fill="none" stroke="#f0b72f" stroke-width="0.1"/>` : ''}
        ${k ? `<text x="${sys.x + 0.6}" y="${sys.y + 0.3}" font-size="0.75" fill="#8b949e" fill-opacity="${op.toFixed(2)}">${esc(systemName(s, sys.id))}</text>` : ''}
      </g>`;
    }).join('');
    const path = r.transit ? (() => {
      const a = s.systems.find((x) => x.id === r.transit!.fromSystemId)!;
      const b = s.systems.find((x) => x.id === r.transit!.toSystemId)!;
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#58a6ff" stroke-width="0.08" stroke-dasharray="0.3 0.3"/>`;
    })() : '';
    const svg = `<svg viewBox="-21 -21 42 42" role="img" aria-label="Star map">
      ${[5, 10, 15, 20].map((ly) => `<circle cx="0" cy="0" r="${ly}" fill="none" stroke="#21262d" stroke-width="0.05"/>`).join('')}
      <circle cx="${pos.x}" cy="${pos.y}" r="${range}" fill="#58a6ff" fill-opacity="0.04" stroke="#58a6ff" stroke-opacity="0.5" stroke-width="0.06" stroke-dasharray="0.4 0.3"/>
      ${path}${this.heardTrips()}${dots}${this.copyMarkers()}${this.lightFronts()}
      ${this.recent((e) => e.type === 'survey.finished' && e.replicantId === r.id, 3000) ? `<circle cx="${pos.x}" cy="${pos.y}" r="${range}" class="sweep" style="--r:${range}px"/>` : ''}
      ${this.recent((e) => e.type === 'message.arrived' && e.replicantId === r.id, 3000) ? `<circle cx="${pos.x}" cy="${pos.y}" r="2" class="ping"/>` : ''}
      ${(() => { const p2 = r.transit ? (() => { const a = s.systems.find((x) => x.id === r.transit!.fromSystemId)!; const b = s.systems.find((x) => x.id === r.transit!.toSystemId)!; const f = Math.min(1, (now + 1000 - r.transit!.departAt) / (r.transit!.arriveAt - r.transit!.departAt)); return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }; })() : pos;
        return `<g class="fly" style="transform:translate(${p2.x}px,${p2.y}px)"><polygon points="0,-0.7 -0.45,0.35 0.45,0.35" fill="none" stroke="#3fb950" stroke-width="0.12"/></g>`; })()}
    </svg>`;
    const surveying = s.jobs.some((j) => j.payload.kind === 'survey');
    const surveyBtn = r.transit ? this.btn('Sky survey: not while between stars', 'skysurvey', '', true)
      : surveying ? this.btn('Sky survey under way', 'skysurvey', '', true)
      : this.btn(`Sky survey from here (${formatDuration(SURVEY.timeMs)}, ${range} ly)`, 'skysurvey');
    return `<h2>Star map</h2>
      <p class="quiet">Brighter dots = fresher data · grey = never observed · ◆ derelict signal · ring = visited · dashed circle = sensor range · ▲ the ship. Light is slow: a star 10 ly away is seen as it was 10 years ago.</p>
      <p>${surveyBtn}</p>
      ${this.anim() ? '' : this.outboxText()}
      <div class="mapwrap">${this.anim() ? svg : ''}<div class="starpanel">${this.starPanel()}</div></div>
      ${this.starTable()}`;
  }

  /** POC 5: trips other copies announced, once the news reached this copy (dotted, in the traveller's color). */
  private heardTrips(): string {
    const s = this.state;
    const now = s.clock.simTimeMs;
    const seen = new Set<string>();
    return s.messages.filter((m) => m.to === s.pov && m.deliveredAt !== undefined && m.trip && m.trip.arriveAt > now).reverse().map((m) => {
      if (seen.has(m.from)) return '';
      seen.add(m.from);
      const a = s.systems.find((x) => x.id === m.trip!.fromSystemId)!;
      const b = s.systems.find((x) => x.id === m.trip!.toSystemId)!;
      const who = s.replicants.find((x) => x.id === m.from);
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${who?.color ?? '#8b949e'}" stroke-width="0.07" stroke-dasharray="0.15 0.35" stroke-opacity="0.8"/>`;
    }).join('');
  }

  /** Light fronts of this copy's messages still in flight: rings growing at light speed from where each was sent. */
  private lightFronts(): string {
    const s = this.state;
    const now = s.clock.simTimeMs;
    return s.messages.filter((m) => m.from === s.pov && m.deliveredAt === undefined).map((m) => {
      const r0 = frontRadiusLy(m, now);
      const to = s.replicants.find((x) => x.id === m.to);
      return `<circle cx="${m.origin.x}" cy="${m.origin.y}" r="${Math.max(0.05, r0).toFixed(3)}" class="front" stroke="${to?.color ?? '#a5d6ff'}" style="${this.phase(3000)}"/>`;
    }).join('');
  }

  /** Text-only stand-in for light fronts. */
  private outboxText(): string {
    const s = this.state;
    const now = s.clock.simTimeMs;
    const lines = s.messages.filter((m) => m.from === s.pov && m.deliveredAt === undefined).map((m) => {
      const pct = Math.round((100 * (now - m.sentAt)) / Math.max(1, m.arriveAt - m.sentAt));
      return `<li>Message to ${esc(s.replicants.find((x) => x.id === m.to)?.name ?? '?')}: ${pct}% of the way, arrives in ${this.remaining(m.arriveAt)}</li>`;
    });
    return lines.length ? `<ul>${lines.join('')}</ul>` : '';
  }

  /** Other copies at their last known positions (as this copy remembers them), faded by age. */
  private copyMarkers(): string {
    const s = this.state;
    const me = pov(s);
    const now = s.clock.simTimeMs;
    return s.replicants.filter((r) => r.id !== me.id && me.memory[r.id]).map((r, i) => {
      const m = me.memory[r.id]!;
      const sys = s.systems.find((x) => x.id === m.systemId)!;
      const op = Math.max(0.3, 1 - (now - m.asOf) / YEAR_MS / 30);
      const dx = 0.7 + (i % 3) * 0.55;
      return `<g opacity="${op.toFixed(2)}"><circle cx="${sys.x - dx}" cy="${sys.y + 0.6}" r="0.32" fill="${r.color}"/><text x="${sys.x - dx - 0.2}" y="${sys.y + 1.6}" font-size="0.6" fill="${r.color}">${esc(r.name)}</text></g>`;
    }).join('');
  }

  private starPanel(): string {
    const s = this.state;
    const r = pov(s);
    const sys = s.systems.find((x) => x.id === this.ui.selectedStar);
    if (!sys) return '<p class="quiet">Click a star to see what you know about it.</p>';
    const here = !r.transit && r.systemId === sys.id;
    const from = r.transit ? shipPosition(s, r) : this.here();
    const ly = distanceLy(from, sys);
    const k = knowledgeOf(s, r, sys.id);
    const lines: string[] = [];
    lines.push(`<h3>${esc(systemName(s, sys.id))}${sys.id === 's1' ? ' (home)' : ''}</h3>`);
    lines.push(`<p>${ly.toFixed(1)} ly away</p>`);
    if (here) lines.push('<p>You are here. What you see is current.</p>');
    else if (!k) lines.push(`<p class="quiet">Never observed. A sky survey sees stars within ${surveyRange(r)} ly.</p>`);
    else lines.push(`<p>${k.level === 'visited' ? 'Visited. My notes are' : 'Sky data'} <span class="age">${formatAge(k.asOf, s.clock.simTimeMs)}</span></p>`);
    if (k) {
      const d = k.data;
      lines.push(`<p>${esc(d.starType)} star · ${d.bodyCount} bodies${d.derelict ? ' · <b class="age">derelict signal</b>' : ''}</p>`);
      const marks = [...d.stripped.map((b) => `${bodyName(s, b)} strip-mined`), ...d.scorched.map((b) => `${bodyName(s, b)} flare-scorched`)];
      if (marks.length) lines.push(`<p class="quiet">${esc(marks.join(' · '))}</p>`);
    }
    if (!here) {
      const t = tripTimeMs(r, ly);
      const fuel = fuelFor(ly, r);
      const stock = r.transit ? 0 : this.here().stockpile.volatiles;
      if (r.components.drive < 2) lines.push(`<p class="quiet">Interstellar travel needs Drive 2 (Ship screen).</p>${this.btn('Travel: needs Drive 2', 'jump', sys.id, true)}`);
      else {
        lines.push(`<p>Trip: ${formatDuration(t)} real time (${(t / YEAR_MS).toFixed(1)} game years) · fuel ${fuel} volatiles${!r.transit && stock < fuel ? ` <span class="warn">(have ${Math.floor(stock)})</span>` : ''}</p>`);
        lines.push(`<p class="quiet">The ship takes what fits in its hold (${cargoCap(r)} of each; half the stockpile at most if another copy stays here) and its idle drones. Operations without a reactor stop when you leave.</p>`);
        // Only this copy's own jobs block a trip; research and tech Reconciles carry on in transit (POC 5.3).
        const busy = s.jobs.some((j) => j.ownerId === r.id && !['droneTravel', 'deliver', 'research', 'reconcileTech'].includes(j.payload.kind));
        if (!r.transit) {
          const sharing = s.replicants.some((o) => o !== r && !o.transit && o.systemId === r.systemId);
          const rareAboard = Math.min(cargoCap(r), sharing ? Math.floor(this.here().stockpile.rare / 2) : Math.floor(this.here().stockpile.rare));
          const next = TECHS.filter((t) => !has(r, t.id) && prereqMet(r, t.id)).map((t) => RESEARCH.rare[t.tier - 1]!).sort((x, y) => x - y)[0];
          lines.push(`<p class="quiet">Research works between stars, paid from the hold: about ${rareAboard} rare would go aboard${next !== undefined ? `; your cheapest next tech needs ${next}${rareAboard < next ? ' <span class="warn">(not enough: gather rare before leaving)</span>' : ''}` : ''}. Research already running keeps going during the trip.</p>`);
        }
        const why = r.transit ? 'between stars' : busy ? 'finish current jobs first' : stock < fuel ? 'not enough fuel' : '';
        lines.push(this.btn(why ? `Travel: ${why}` : `Travel to ${systemName(s, sys.id)}`, 'jump', sys.id, !!why));
      }
    }
    return lines.join('');
  }

  private starTable(): string {
    const s = this.state;
    const r = pov(s);
    const from = r.transit ? shipPosition(s, r) : this.here();
    const now = s.clock.simTimeMs;
    const rows = s.systems
      .map((sys) => ({ sys, ly: distanceLy(from, sys), k: knowledgeOf(s, r, sys.id) }))
      .sort((a, b) => a.ly - b.ly)
      .map(({ sys, ly, k }) => {
        const age = k ? Math.round((now - k.asOf) / YEAR_MS) : null;
        const notes = k ? [k.data.derelict ? 'derelict signal' : '', k.data.stripped.length ? 'strip-mined belt' : '', k.data.scorched.length ? 'flare damage' : ''].filter(Boolean).join(', ') : '';
        const trip = r.components.drive >= 2 && ly > 0 ? formatDuration(tripTimeMs(r, ly)) : '-';
        const known = !k ? 'none' : !r.transit && r.systemId === sys.id ? 'here' : k.level;
        return `<tr class="${this.ui.selectedStar === sys.id ? 'sel' : ''}" data-act="star" data-arg="${sys.id}"><td>${esc(systemName(s, sys.id))}</td><td>${k ? esc(k.data.starType) : '?'}</td>
          <td class="num">${ly.toFixed(1)}</td><td>${known}</td><td class="num">${age === null ? '-' : known === 'here' ? 'live' : `${age} y`}</td><td>${esc(notes)}</td><td class="num">${trip}</td></tr>`;
      });
    return `<h3>Stars by distance</h3><table><tr><th>Star</th><th>Type</th><th class="num">ly</th><th>Known</th><th class="num">Info age</th><th>Notable</th><th class="num">Trip</th></tr>${rows.join('')}</table>`;
  }

  private log(): string {
    const f = this.ui.logFilter;
    const lines = this.timeline(f).map((t) => this.timelineLine(t)).join('');
    const fb = (id: LogFilter, label: string) => `<button class="tab${f === id ? ' on' : ''}" data-act="filter" data-arg="${id}">${label}</button>`;
    const st = this.state.settings;
    const dh = this.state.stats.droneHours;
    const idlePct = dh.working + dh.idle > 0 ? Math.round((100 * dh.idle) / (dh.working + dh.idle)) : 0;
    return `<h2>Log</h2><p>${fb('all', 'This copy')}${fb('log', 'Journal only')}${fb('events', 'Events only')}${this.state.replicants.length > 1 ? fb('family', 'All copies') : ''}</p>
      ${lines ? `<ul class="log">${lines}</ul>` : '<p class="quiet">Nothing yet.</p>'}
      <h2>Settings</h2>
      <p>Mode: ${this.btn(st.directivesOn ? 'Keep busy (directives on)' : 'Wait for me (directives off)', 'setting', 'directivesOn')}
         Framejacking: ${this.btn(st.framejackingOn ? 'On' : 'Off', 'setting', 'framejackingOn')}
         Needs flags for other copies: ${this.btn(st.needsFlagsOn ? 'On' : 'Off', 'setting', 'needsFlagsOn')}
         Message delay: ${this.btn(st.instantMessages ? 'Instant (testing)' : 'Light speed', 'setting', 'instantMessages')}
         Copies act on their own: ${this.btn(st.copyAi !== false ? 'On' : 'Off', 'setting', 'copyAi')}
         Animations: ${this.btn(this.anim() ? 'On' : 'Text only', 'anim-toggle')}</p>
      ${this.state.cheatsUsed ? '<p class="quiet">This save has used the admin resource cheat sheet.</p>' : ''}
      <p class="quiet">Drone idle time so far: ${idlePct}% · Lost to full hold: ${(['metals', 'volatiles', 'rare'] as Resource[]).map((k) => `${Math.round(this.state.stats.lostToCap[k])}${k[0]!.toUpperCase()}`).join(' ')}</p>
      <p>${this.btn('Export save', 'export-save')} ${this.btn('Export telemetry', 'export-telemetry')} ${this.btn('New game', 'newgame')}</p>`;
  }

  private digestView(d: Digest): string {
    const gained = (['metals', 'volatiles', 'rare'] as Resource[]).map((k) => `${d.gained[k] >= 0 ? '+' : ''}${Math.floor(d.gained[k])} ${k}`).join(' · ');
    const lost = !pov(this.state).transit && (['metals', 'volatiles', 'rare'] as Resource[]).some((k) => this.here().stockpile[k] >= systemCap(this.state, this.here()));
    const finished = d.finished.map((e) => eventText(this.state, e)).filter(Boolean) as string[];
    return `<div class="overlay"><div class="digest">
      <h2>While you were out</h2>
      <p class="quiet">${formatDuration(d.awayMs)} real · ${formatGameDate(d.fromSim)} to ${formatGameDate(d.toSim)}</p>
      <h3>Needs you</h3>${d.needs.length ? `<ul class="needs">${d.needs.map((n) => `<li>! ${esc(n.text)} ${n.action ? this.btn(n.action.label, 'screen', `${n.action.screen}|${n.action.select ?? ''}`) : ''}</li>`).join('')}</ul>` : '<p class="quiet">Nothing.</p>'}
      <h3>Finished</h3>${finished.length ? `<ul>${finished.map((t, i) => `<li class="${this.fresh(`dg-${d.toSim}-${i}`).trim()}" style="animation-delay:${i * 40}ms">${esc(t)}</li>`).join('')}</ul>` : '<p class="quiet">Nothing finished.</p>'}
      <h3>Gathered</h3><p>${gained}${lost ? ' (hold hit its cap; some was lost)' : ''}</p>
      ${(() => { const l = this.state.log.filter((x) => x.time > d.fromSim && x.time <= d.toSim).slice(-2); return l.length ? `<h3>From the log</h3><ul class="log">${l.map((x) => `<li class="log">${esc(x.text)}</li>`).join('')}</ul>` : ''; })()}
      <p>${this.btn('Continue', 'dismiss')}</p>
    </div></div>`;
  }
}
