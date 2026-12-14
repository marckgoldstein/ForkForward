import { BUILDS, BuildId, COMPONENTS, DRIVE, Resource, SALVAGE_TIME, SCAN_TIME, SURVEY, YEAR_MS } from '../sim/config';
import { formatAge, formatDuration, formatGameDate } from '../sim/clock';
import { apply, Command, travelTime } from '../sim/commands';
import { SimEvent } from '../sim/events';
import { advance, cargoCap, operationRate, catchUp, fabricatorSpeed, maxDrones, startFramejack } from '../sim/sim';
import { GameState, HISTORY_LIMIT, SAVE_VERSION, StartKind, StarSystem, newGame } from '../sim/state';
import { distanceLy, fuelFor, knowledgeOf, presentDerelict, shipPosition, surveyRange, tripTimeMs } from '../sim/galaxy';
import { BUILD_NAMES, bodyName, costText, eventText, systemName } from './text';
import { Digest, Screen, digest, needsYou, poc2Progress, power } from './view-model';
import { narrate } from './narrator';
import { tipFor } from './tips';
import { download, record } from './telemetry';

const SURVEY_AFTER_MS = 2 * 60_000;
const SURVEY_QUESTIONS = ['Did you know what to do?', 'Did it feel worth checking in?', 'Was it fun or funny?'];
const POC2_QUESTION = 'Could you tell which information was out of date?';
type LogFilter = 'all' | 'log' | 'events';

const SAVE_KEY = 'forkforward.save';
const AWAY_FOR_DIGEST_MS = 5 * 60_000;
const R = 'r1';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface UiState { screen: Screen; selectedBody: string | null; selectedStar: string | null; digest: Digest | null; flash: string | null; toast: { text: string; ok: boolean; at: number } | null; logFilter: LogFilter; survey: Record<number, number>; surveyDone: boolean; chooseStart: boolean }

const freshUi = (): UiState => ({ screen: 'bridge', selectedBody: null, selectedStar: null, digest: null, flash: null, toast: null, logFilter: 'all', survey: {}, surveyDone: false, chooseStart: false });

/** How long a confirmation popup stays up (real ms). */
const TOAST_MS = 8_000;

export class App {
  private state: GameState;
  private ui: UiState = freshUi();
  private sessionStart = 0;
  private tipEl: HTMLDivElement = document.createElement('div');
  private mouse: { x: number; y: number } | null = null;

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
    this.ui.selectedBody = this.state.replicants[0]!.location;
    root.addEventListener('click', (e) => this.onClick(e));
    // Tooltips: one floating box, re-resolved from the mouse position so it survives the 1s redraw
    // and works on disabled buttons (which get no mouse events of their own).
    this.tipEl.className = 'tip';
    this.tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(this.tipEl);
    document.addEventListener('mousemove', (e) => { this.mouse = { x: e.clientX, y: e.clientY }; this.updateTip(); });
    document.addEventListener('mouseleave', () => { this.mouse = null; this.updateTip(); });
    addEventListener('scroll', () => this.updateTip(), { passive: true });
    setInterval(() => {
      this.step();
      // Don't redraw under the player's cursor while they type in the survey.
      if (!(document.activeElement instanceof HTMLTextAreaElement)) this.render();
    }, 1000);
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
      const s = JSON.parse(raw) as GameState;
      if (s.version !== SAVE_VERSION) {
        alert('This save is from an older version of the game and cannot be loaded, so a new game will start.');
        return null;
      }
      s.history ??= [];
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
    this.save();
    this.render();
  }

  // ---------- input ----------

  private onClick(e: Event): void {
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
      case 'directive': return this.run({ type: 'setDirective', droneId: a!, directive: b as 'keepMining' | 'moveWhenDepleted' });
      case 'setting': {
        const key = a as 'directivesOn' | 'framejackingOn';
        this.state.settings[key] = !this.state.settings[key];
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
      case 'star': this.ui.selectedStar = a!; break;
      case 'skysurvey': return this.run({ type: 'survey', replicantId: R });
      case 'salvage': return this.run({ type: 'salvage', replicantId: R });
      case 'jump': return this.run({ type: 'jump', replicantId: R, systemId: a! });
      case 'start': this.startNew(a as StartKind); break;
      case 'dismiss': this.ui.digest = null; break;
      case 'build': return this.run({ type: 'queueBuild', replicantId: R, buildId: a as BuildId, operationId: b || undefined });
      case 'scan': return this.run({ type: 'scan', replicantId: R, bodyId: a!, level: Number(b) as 1 | 2 });
      case 'travel': return this.run({ type: 'travel', replicantId: R, bodyId: a! });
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
    for (const op of this.state.operations.filter((o) => o.systemId === this.state.replicants[0]!.systemId)) {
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
    if (!text || !m) { this.tipEl.style.display = 'none'; return; }
    if (this.tipEl.textContent !== text) this.tipEl.textContent = text;
    this.tipEl.style.display = 'block';
    const w = this.tipEl.offsetWidth, h = this.tipEl.offsetHeight;
    const x = Math.min(m.x + 14, innerWidth - w - 8);
    const y = m.y + 20 + h > innerHeight ? m.y - h - 12 : m.y + 20;
    this.tipEl.style.left = `${Math.max(8, x)}px`;
    this.tipEl.style.top = `${Math.max(8, y)}px`;
  }

  private toast(text: string, ok = true): void {
    this.ui.toast = { text, ok, at: this.now() };
  }

  /** "X in progress" text for a command that just succeeded, read from the job it created. */
  private confirmText(cmd: Command): string {
    const s = this.state;
    const r = s.replicants[0]!;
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
        return `${BUILD_NAMES[cmd.buildId]} ${when}. Cost paid: ${costText(cmd.buildId)}.`;
      }
      case 'scan': return `${cmd.level === 2 ? 'Deep' : 'Surface'} scan of ${bodyName(s, cmd.bodyId)} ${timing('scan')}.`;
      case 'travel': return `Travelling to ${bodyName(s, cmd.bodyId)}: ${timing('travel')}.`;
      case 'survey': return `Sky survey ${timing('survey')}.`;
      case 'salvage': return `Salvage ${timing('salvage')}.`;
      case 'jump': return `Departed for ${systemName(s, cmd.systemId)}. Arriving in ${r.transit ? this.remaining(r.transit.arriveAt) : '?'} real time.`;
      case 'assignDrone': return cmd.operationId === null ? `Drone ${cmd.droneId} unassigned. It will ride along on the next interstellar trip.` : `Drone ${cmd.droneId} flying to ${bodyName(s, s.operations.find((o) => o.id === cmd.operationId)?.bodyId)}.`;
      case 'setDirective': return `Drone ${cmd.droneId} will ${cmd.directive === 'keepMining' ? 'stay put when its rock runs out' : 'move to another operation when its rock runs out'}.`;
    }
  }

  private toastView(): string {
    const t = this.ui.toast;
    if (!t || this.now() - t.at > TOAST_MS) return '';
    const link = t.ok && this.ui.screen !== 'bridge' ? ` ${this.btn('Check the Bridge', 'screen', 'bridge')}` : t.ok ? ' <span class="quiet">Progress is under Jobs below.</span>' : '';
    return `<div class="toast ${t.ok ? 'ok' : 'bad'}" role="status"><span>${t.ok ? '✓' : '!'} ${esc(t.text)}</span>${link} <button class="x" data-act="toast-close" aria-label="Dismiss">×</button></div>`;
  }

  private startNew(start: StartKind): void {
    localStorage.removeItem(SAVE_KEY);
    this.state = newGame(Math.floor(Math.random() * 2 ** 31), this.now(), start);
    this.ui = freshUi();
    this.ui.selectedBody = this.state.replicants[0]!.location;
    this.sessionStart = this.now();
    this.step();
    record(this.state, 'session.start', { awayMs: 0, newGame: true, start }, this.now());
    this.save();
  }

  /** The system the ship is in (or left from, while in transit). */
  private here(): StarSystem {
    const r = this.state.replicants[0]!;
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
    const screens: Record<Screen, () => string> = { bridge: () => this.bridge(), ship: () => this.ship(), system: () => this.system(), map: () => this.starMap(), log: () => this.log() };
    if (this.ui.chooseStart) { this.root.innerHTML = this.startChooser(); this.updateTip(); return; }
    this.root.innerHTML =
      this.topBar() +
      (this.ui.flash ? `<div class="flash">${esc(this.ui.flash)}</div>` : '') +
      this.toastView() +
      `<main>${screens[this.ui.screen]()}</main>` +
      (this.ui.digest ? this.digestView(this.ui.digest) : '');
    this.updateTip();
    void s;
  }

  private topBar(): string {
    const s = this.state;
    const r = s.replicants[0]!;
    const st = r.transit ? r.hold : this.here().stockpile;
    const cap = cargoCap(r);
    const p = power(s);
    const travel = s.jobs.find((j) => j.payload.kind === 'travel' && j.status === 'running');
    const where = r.transit ? `between stars, bound for ${systemName(s, r.transit.toSystemId)} (${this.remaining(r.transit.arriveAt)})`
      : r.location ? `orbiting ${bodyName(s, r.location)}${r.systemId !== 's1' ? `, ${this.here().name}` : ''}` : `in transit${travel ? ` (${this.remaining(travel.endsAt)})` : ''}`;
    const res = (k: Resource, label: string) => {
      const v = Math.floor(st[k]);
      return `<span class="${v >= cap ? 'full' : ''}">${label} ${v}/${cap}</span>`;
    };
    const fjCap = COMPONENTS.computer.framejackCap.at(r.components.computer - 1) ?? 0;
    const fj = !s.settings.framejackingOn ? '' : s.framejack
      ? ` · <span class="fj">FRAMEJACKING 3x (${formatDuration(s.framejack.endReal - this.now())} left)</span>`
      : ` · Framejack ${Math.floor(r.framejackCharge)}/${fjCap} ${this.btn('Engage', 'framejack', '', r.framejackCharge < 1)}`;
    const tab = (id: Screen, label: string) => `<button class="tab${this.ui.screen === id ? ' on' : ''}" data-act="screen" data-arg="${id}">${label}</button>`;
    return `<header>
      <div><b>${esc(r.name.toUpperCase())}</b> · ${esc(where)} · ${formatGameDate(s.clock.simTimeMs)} · Power ${p.used}/${p.total}${fj}</div>
      <div>${r.transit ? 'In the hold: ' : ''}${res('metals', 'Metals')} ${res('volatiles', 'Volatiles')} ${res('rare', 'Rare')}${r.transit ? '' : `<span class="quiet">Mining here: ${this.rateText(this.systemRate()) || 'nothing'} per hour</span>`}</div>
      <nav>${tab('bridge', 'Bridge')}${tab('ship', 'Ship')}${tab('system', 'System')}${tab('map', 'Star map')}${tab('log', 'Log')}</nav>
    </header>`;
  }

  private needsList(): string {
    const items = needsYou(this.state);
    if (!items.length) return '<p class="quiet">Nothing needs you. Everything is humming along.</p>';
    return `<ul class="needs">${items.map((n) => `<li>! ${esc(n.text)} ${n.action ? this.btn(n.action.label, 'screen', `${n.action.screen}|${n.action.select ?? ''}`) : ''}</li>`).join('')}</ul>`;
  }

  private jobRows(): string {
    const s = this.state;
    const r = s.replicants[0]!;
    if (!s.jobs.length) return '<p class="quiet">No jobs running.</p>';
    const rows = s.jobs.map((j) => {
      const p = j.payload;
      const what =
        p.kind === 'build' ? `Fabricator · ${BUILD_NAMES[p.buildId]}${p.bodyId ? ` at ${bodyName(s, p.bodyId)}` : ''}` :
        p.kind === 'scan' ? `Scan · ${p.level === 2 ? 'deep' : 'surface'} scan of ${bodyName(s, p.bodyId)}` :
        p.kind === 'travel' ? `Drive · travel to ${bodyName(s, p.toBodyId)}` :
        p.kind === 'jump' ? `Drive · interstellar trip to ${systemName(s, p.toSystemId)}` :
        p.kind === 'survey' ? 'Sensors · sky survey' :
        p.kind === 'salvage' ? 'Salvage · stripping the derelict' :
        `Drone ${p.droneId} · flying to ${bodyName(s, s.operations.find((o) => o.id === p.operationId)?.bodyId)}`;
      const when = j.status === 'running' ? this.remaining(j.endsAt) : p.kind === 'build' ? `queued (${formatDuration(j.durationMs / fabricatorSpeed(r))})` : 'waiting';
      const skip = j.status === 'running' ? this.btn('Skip', 'skip', j.id) : '';
      return `<tr><td>${esc(what)}</td><td class="num">${when}</td><td>${skip}</td></tr>`;
    });
    return `<table><tr><th>Active jobs</th><th class="num">real time left</th><th class="quiet">testing</th></tr>${rows.join('')}</table>`;
  }

  private bridge(): string {
    const s = this.state;
    const recent = this.timeline().slice(0, 8).map((t) => this.timelineLine(t)).join('');
    const mining = s.drones.filter((d) => d.state === 'mining').length;
    const r = s.replicants[0]!;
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
    return `${goal}<h2>Needs you</h2>${this.needsList()}${trip}
      <h2>Jobs</h2>${this.jobRows()}
      <p>Drones: ${s.drones.length}/${maxDrones(r)}, ${mining} mining · Operations: ${s.operations.length}</p>
      <h2>Recent</h2>${recent ? `<ul class="log">${recent}</ul>` : '<p class="quiet">Nothing yet.</p>'}
      ${this.surveyView()}`;
  }

  private timeline(filter: LogFilter = 'all'): { time: number; text: string; kind: 'log' | 'event' }[] {
    const items: { time: number; text: string; kind: 'log' | 'event' }[] = [];
    if (filter !== 'events') for (const l of this.state.log) items.push({ time: l.time, text: l.text, kind: 'log' });
    if (filter !== 'log') for (const e of this.state.history) { const t = eventText(this.state, e); if (t) items.push({ time: e.time, text: t, kind: 'event' }); }
    return items.sort((a, b) => b.time - a.time);
  }

  private timelineLine(t: { time: number; text: string; kind: 'log' | 'event' }): string {
    return `<li class="${t.kind}"><span class="quiet">${formatGameDate(t.time)}</span> ${esc(t.text)}</li>`;
  }

  private surveyView(): string {
    if (this.ui.surveyDone || this.ui.digest || this.now() - this.sessionStart < SURVEY_AFTER_MS) return '';
    const qs = this.state.start === 'poc2' ? [...SURVEY_QUESTIONS, POC2_QUESTION] : SURVEY_QUESTIONS;
    const rows = qs.map((q, i) => `<div>${esc(q)} ${[1, 2, 3, 4, 5].map((v) => `<button class="${this.ui.survey[i] === v ? 'on' : ''}" data-act="survey" data-arg="${i}|${v}">${v}</button>`).join('')}</div>`).join('');
    return `<div class="survey"><h3>Quick check-in survey (1 = no, 5 = very)</h3>${rows}
      <textarea id="survey-note" rows="2" placeholder="Anything else? (optional)"></textarea>
      <div>${this.btn('Submit', 'survey-submit', '', Object.keys(this.ui.survey).length < qs.length)} ${this.btn('Skip', 'survey-skip')}</div></div>`;
  }

  private ship(): string {
    const r = this.state.replicants[0]!;
    const c = r.components;
    const row = (name: string, lvl: number, now: string, next: BuildId | null, nextText: string) =>
      `<tr><td>${name}</td><td class="num">${lvl}</td><td>${now}</td><td>${next ? nextText : '<span class="quiet">max for POC 1</span>'}</td>
       <td>${next ? `${costText(next)} · ${formatDuration(BUILDS[next].timeMs / fabricatorSpeed(r))}` : ''}</td><td>${next ? this.btn('Upgrade', 'build', next) : ''}</td></tr>`;
    const pick = <T>(lvl: number, list: T[]): T | null => list[lvl - 1] ?? null;
    const copyNext: BuildId | null = (['copyHull', 'copySystems', 'copyImprint'] as BuildId[])[r.copyStage] ?? null;
    const copyQueued = this.state.jobs.filter((j) => j.payload.kind === 'build' && j.payload.buildId.startsWith('copy')).length;
    const stageName = ['not started', 'hull built', 'systems installed', 'complete'][r.copyStage];
    return `<h2>Ship</h2><table>
      <tr><th>Component</th><th class="num">Lvl</th><th>Now</th><th>Next level</th><th>Cost</th><th></th></tr>
      ${row('Reactor', c.reactor, `${[6, 10, 15][c.reactor - 1]} power`, pick(c.reactor, ['reactor2', 'reactor3'] as BuildId[]), `${[10, 15][c.reactor - 1]} power`)}
      ${row('Drone bay', c.droneBay, `control ${maxDrones(r)} drones`, pick(c.droneBay, ['droneBay2', 'droneBay3'] as BuildId[]), `control ${[4, 6][c.droneBay - 1]} drones`)}
      ${row('Fabricator', c.fabricator, `${fabricatorSpeed(r)}x build speed`, pick(c.fabricator, ['fabricator2', 'fabricator3'] as BuildId[]), c.fabricator === 1 ? '1.5x, unlocks the copy' : '2x')}
      ${row('Sensors', c.sensors, ['surface scans', 'deep scans', 'scan anywhere'][c.sensors - 1]!, pick(c.sensors, ['sensors2', 'sensors3'] as BuildId[]), c.sensors === 1 ? 'deep scans (rare)' : 'scan from anywhere')}
      ${row('Cargo hold', c.cargo, `${cargoCap(r)} each`, pick(c.cargo, ['cargo2', 'cargo3'] as BuildId[]), `${[1500, 4000][c.cargo - 1]} each`)}
      ${row('Computer core', c.computer, `framejack cap ${[4, 8][c.computer - 1]}`, pick(c.computer, ['computer2'] as BuildId[]), 'cap 8')}
      ${row('Drive', c.drive, c.drive === 1 ? 'in-system only' : `interstellar, ${DRIVE.speedC[c.drive - 1]}c`, pick(c.drive, ['drive2', 'drive3'] as BuildId[]), c.drive === 1 ? `interstellar travel at ${DRIVE.speedC[1]}c` : `${DRIVE.speedC[2]}c`)}
    </table>
    <h2>Drones</h2>
    <p>${this.btn(`Build general drone (${costText('generalDrone')})`, 'build', 'generalDrone')}
       ${this.btn(`Build extractor drone (${costText('extractorDrone')})`, 'build', 'extractorDrone')}</p>
    <h2>Replication</h2>
    <p>Copy: ${stageName}. Needs Fabricator 2. Hull ${costText('copyHull')} · Systems ${costText('copySystems')} · Imprint ${costText('copyImprint')}</p>
    <p>${copyNext && r.copyStage + copyQueued < 3 ? this.btn(`Queue ${BUILD_NAMES[(['copyHull', 'copySystems', 'copyImprint'] as BuildId[])[r.copyStage + copyQueued]!]}`, 'build', (['copyHull', 'copySystems', 'copyImprint'] as BuildId[])[r.copyStage + copyQueued]!) : ''}</p>`;
  }

  private system(): string {
    const s = this.state;
    const r = s.replicants[0]!;
    if (r.transit) return `<h2>Between stars</h2><p>Bound for ${esc(systemName(s, r.transit.toSystemId))}, arriving in ${this.remaining(r.transit.arriveAt)}. Nothing out here but me and the hold.</p>`;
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
      const opText = op ? `${drones.length}/${op.slots} drones, ${op.reactors ? `${op.reactors} reactor(s)` : r.location === b.id ? 'ship-powered' : 'no power'}` : '-';
      const rateText = op ? this.rateText(operationRate(s, op)) || 'nothing' : '';
      const sel = this.ui.selectedBody === b.id;
      return `<tr class="${sel ? 'sel' : ''}" data-act="select" data-arg="${b.id}"><td>${r.location === b.id ? '*' : ' '} ${esc(b.name)}</td><td>${dist[b.distance]}</td>
        <td>${['none', 'surface', 'deep'][b.scanLevel]}</td><td>${esc(known(b))}</td><td>${esc(opText)}</td><td class="num">${esc(rateText)}</td></tr>`;
    });
    const der = presentDerelict(s, sys.id);
    const salvaging = s.jobs.some((j) => j.payload.kind === 'salvage');
    const derelict = der ? `<p class="goal">A derelict probe drifts here. ${salvaging ? 'Salvage under way.' : this.btn(`Salvage (${formatDuration(SALVAGE_TIME)})`, 'salvage')}</p>` : '';
    return `<h2>${esc(sys.name)}</h2><p class="quiet">${esc(sys.starType)} star · * ship is here · click a row to select it</p>${derelict}
      <table><tr><th>Body</th><th>Dist</th><th>Scan</th><th>Known deposits</th><th>Operation</th><th class="num">Mining per hour</th></tr>${rows.join('')}</table>
      ${this.bodyPanel()}${this.dronePanel()}`;
  }

  private bodyPanel(): string {
    const s = this.state;
    const r = s.replicants[0]!;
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
    return `<h3>Selected: ${esc(b.name)}</h3><p>${acts.join(' ')}</p>`;
  }

  private dronePanel(): string {
    const s = this.state;
    const sysId = s.replicants[0]!.systemId;
    const drones = s.drones.filter((d) => d.systemId === sysId);
    const elsewhere = s.drones.length - drones.length;
    if (!drones.length) return elsewhere ? `<p class="quiet">${elsewhere} drone(s) are working in other systems.</p>` : '';
    const rows = drones.map((d) => {
      const op = s.operations.find((o) => o.id === d.operationId);
      const where = op ? bodyName(s, op.bodyId) : '-';
      const targets = s.operations.filter((o) => o.id !== d.operationId && o.systemId === sysId).map((o) => this.btn(`→ ${bodyName(s, o.bodyId)}`, 'assign', `${d.id}|${o.id}`)).join(' ');
      const dir = d.directive === 'moveWhenDepleted'
        ? this.btn('move when empty', 'directive', `${d.id}|keepMining`)
        : this.btn('stay put', 'directive', `${d.id}|moveWhenDepleted`);
      return `<tr><td>${d.id}</td><td>${d.kind}</td><td>${where}</td><td class="${d.state === 'unpowered' || d.state === 'idle' ? 'warn' : ''}">${d.state}</td>
        <td>${dir}</td><td>${targets} ${op ? this.btn('Unassign', 'assign', `${d.id}|none`) : ''}</td></tr>`;
    });
    return `<h3>Drones</h3><table><tr><th>Drone</th><th>Kind</th><th>At</th><th>State</th><th>Directive</th><th>Send to</th></tr>${rows.join('')}</table>
      ${elsewhere ? `<p class="quiet">${elsewhere} more drone(s) are working in other systems. Idle drones ride along on interstellar trips.</p>` : '<p class="quiet">Idle (unassigned) drones ride along on interstellar trips.</p>'}
      ${this.state.settings.directivesOn ? '' : '<p class="quiet">Wait-for-me mode: directives are off.</p>'}`;
  }

  // ---------- POC 2: start chooser and star map ----------

  private startChooser(): string {
    return `<div class="start"><h2>New game</h2>
      <div class="choice"><h3>POC 1 start</h3><p>One probe, one drone, an untouched home system. Build up from nothing toward the first copy.</p>${this.btn('Start from scratch', 'start', 'poc1')}</div>
      <div class="choice"><h3>POC 2 start: exploration</h3><p>The home system is already developed (three powered operations, Fabricator 2, Sensors 2, Cargo 2, four drones) and old sky data hints at a derelict probe out there. Goal: visit three other stars and salvage a derelict.</p>${this.btn('Start at the edge of the system', 'start', 'poc2')}</div>
    </div>`;
  }

  private starMap(): string {
    const s = this.state;
    const r = s.replicants[0]!;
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
        ${k ? `<text x="${sys.x + 0.6}" y="${sys.y + 0.3}" font-size="0.75" fill="#8b949e" fill-opacity="${op.toFixed(2)}">${esc(sys.name)}</text>` : ''}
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
      ${path}${dots}
      <polygon points="${pos.x},${pos.y - 0.7} ${pos.x - 0.45},${pos.y + 0.35} ${pos.x + 0.45},${pos.y + 0.35}" fill="none" stroke="#3fb950" stroke-width="0.12"/>
    </svg>`;
    const surveying = s.jobs.some((j) => j.payload.kind === 'survey');
    const surveyBtn = r.transit ? this.btn('Sky survey: not while between stars', 'skysurvey', '', true)
      : surveying ? this.btn('Sky survey under way', 'skysurvey', '', true)
      : this.btn(`Sky survey from here (${formatDuration(SURVEY.timeMs)}, ${range} ly)`, 'skysurvey');
    return `<h2>Star map</h2>
      <p class="quiet">Brighter dots = fresher data · grey = never observed · ◆ derelict signal · ring = visited · dashed circle = sensor range · ▲ the ship. Light is slow: a star 10 ly away is seen as it was 10 years ago.</p>
      <p>${surveyBtn}</p>
      <div class="mapwrap">${svg}<div class="starpanel">${this.starPanel()}</div></div>
      ${this.starTable()}`;
  }

  private starPanel(): string {
    const s = this.state;
    const r = s.replicants[0]!;
    const sys = s.systems.find((x) => x.id === this.ui.selectedStar);
    if (!sys) return '<p class="quiet">Click a star to see what you know about it.</p>';
    const here = !r.transit && r.systemId === sys.id;
    const from = r.transit ? shipPosition(s, r) : this.here();
    const ly = distanceLy(from, sys);
    const k = knowledgeOf(s, r, sys.id);
    const lines: string[] = [];
    lines.push(`<h3>${esc(sys.name)}${sys.id === 's1' ? ' (home)' : ''}</h3>`);
    lines.push(`<p>${ly.toFixed(1)} ly away</p>`);
    if (here) lines.push('<p>You are here. What you see is current.</p>');
    else if (!k) lines.push(`<p class="quiet">Never observed. A sky survey sees stars within ${surveyRange(r)} ly.</p>`);
    else lines.push(`<p>${k.level === 'visited' ? 'Visited. My notes are' : 'Sky data'} <span class="age">${formatAge(k.asOf, s.clock.simTimeMs)}</span></p>`);
    if (k) {
      const d = k.data;
      lines.push(`<p>${esc(d.starType)} star · ${d.bodyCount} bodies${d.derelict ? ' · <b class="age">derelict signal</b>' : ''}</p>`);
      const marks = [...d.stripped.map((b) => `${b} strip-mined`), ...d.scorched.map((b) => `${b} flare-scorched`)];
      if (marks.length) lines.push(`<p class="quiet">${esc(marks.join(' · '))}</p>`);
    }
    if (!here) {
      const t = tripTimeMs(r, ly);
      const fuel = fuelFor(ly);
      const stock = r.transit ? 0 : this.here().stockpile.volatiles;
      if (r.components.drive < 2) lines.push(`<p class="quiet">Interstellar travel needs Drive 2 (Ship screen).</p>${this.btn('Travel: needs Drive 2', 'jump', sys.id, true)}`);
      else {
        lines.push(`<p>Trip: ${formatDuration(t)} real time (${(t / YEAR_MS).toFixed(1)} game years) · fuel ${fuel} volatiles${!r.transit && stock < fuel ? ` <span class="warn">(have ${Math.floor(stock)})</span>` : ''}</p>`);
        lines.push(`<p class="quiet">The ship takes what fits in its hold (${cargoCap(r)} of each) and idle drones. Operations without a reactor stop when you leave.</p>`);
        const busy = s.jobs.some((j) => j.payload.kind !== 'droneTravel');
        const why = r.transit ? 'between stars' : busy ? 'finish current jobs first' : stock < fuel ? 'not enough fuel' : '';
        lines.push(this.btn(why ? `Travel: ${why}` : `Travel to ${sys.name}`, 'jump', sys.id, !!why));
      }
    }
    return lines.join('');
  }

  private starTable(): string {
    const s = this.state;
    const r = s.replicants[0]!;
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
        return `<tr class="${this.ui.selectedStar === sys.id ? 'sel' : ''}" data-act="star" data-arg="${sys.id}"><td>${esc(sys.name)}</td><td>${k ? esc(k.data.starType) : '?'}</td>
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
    return `<h2>Log</h2><p>${fb('all', 'All')}${fb('log', 'Log entries only')}${fb('events', 'Events only')}</p>
      ${lines ? `<ul class="log">${lines}</ul>` : '<p class="quiet">Nothing yet.</p>'}
      <h2>Settings</h2>
      <p>Mode: ${this.btn(st.directivesOn ? 'Keep busy (directives on)' : 'Wait for me (directives off)', 'setting', 'directivesOn')}
         Framejacking: ${this.btn(st.framejackingOn ? 'On' : 'Off', 'setting', 'framejackingOn')}</p>
      <p class="quiet">Drone idle time so far: ${idlePct}% · Lost to full hold: ${(['metals', 'volatiles', 'rare'] as Resource[]).map((k) => `${Math.round(this.state.stats.lostToCap[k])}${k[0]!.toUpperCase()}`).join(' ')}</p>
      <p>${this.btn('Export save', 'export-save')} ${this.btn('Export telemetry', 'export-telemetry')} ${this.btn('New game', 'newgame')}</p>`;
  }

  private digestView(d: Digest): string {
    const gained = (['metals', 'volatiles', 'rare'] as Resource[]).map((k) => `${d.gained[k] >= 0 ? '+' : ''}${Math.floor(d.gained[k])} ${k}`).join(' · ');
    const lost = !this.state.replicants[0]!.transit && (['metals', 'volatiles', 'rare'] as Resource[]).some((k) => this.here().stockpile[k] >= cargoCap(this.state.replicants[0]!));
    const finished = d.finished.map((e) => eventText(this.state, e)).filter(Boolean) as string[];
    return `<div class="overlay"><div class="digest">
      <h2>While you were out</h2>
      <p class="quiet">${formatDuration(d.awayMs)} real · ${formatGameDate(d.fromSim)} to ${formatGameDate(d.toSim)}</p>
      <h3>Needs you</h3>${d.needs.length ? `<ul class="needs">${d.needs.map((n) => `<li>! ${esc(n.text)} ${n.action ? this.btn(n.action.label, 'screen', `${n.action.screen}|${n.action.select ?? ''}`) : ''}</li>`).join('')}</ul>` : '<p class="quiet">Nothing.</p>'}
      <h3>Finished</h3>${finished.length ? `<ul>${finished.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="quiet">Nothing finished.</p>'}
      <h3>Gathered</h3><p>${gained}${lost ? ' (hold hit its cap; some was lost)' : ''}</p>
      ${(() => { const l = this.state.log.filter((x) => x.time > d.fromSim && x.time <= d.toSim).slice(-2); return l.length ? `<h3>From the log</h3><ul class="log">${l.map((x) => `<li class="log">${esc(x.text)}</li>`).join('')}</ul>` : ''; })()}
      <p>${this.btn('Continue', 'dismiss')}</p>
    </div></div>`;
  }
}
