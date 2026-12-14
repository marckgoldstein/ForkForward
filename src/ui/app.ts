import { BUILDS, BuildId, COMPONENTS, Resource, SCAN_TIME } from '../sim/config';
import { formatDuration, formatGameDate } from '../sim/clock';
import { apply, Command, travelTime } from '../sim/commands';
import { SimEvent } from '../sim/events';
import { advance, cargoCap, catchUp, fabricatorSpeed, maxDrones, startFramejack } from '../sim/sim';
import { GameState, HISTORY_LIMIT, SAVE_VERSION, newGame } from '../sim/state';
import { BUILD_NAMES, bodyName, costText, eventText } from './text';
import { Digest, Screen, digest, needsYou, power } from './view-model';
import { narrate } from './narrator';
import { download, record } from './telemetry';

const SURVEY_AFTER_MS = 2 * 60_000;
const SURVEY_QUESTIONS = ['Did you know what to do?', 'Did it feel worth checking in?', 'Was it fun or funny?'];
type LogFilter = 'all' | 'log' | 'events';

const SAVE_KEY = 'forkforward.save';
const AWAY_FOR_DIGEST_MS = 5 * 60_000;
const R = 'r1';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface UiState { screen: Screen; selectedBody: string | null; digest: Digest | null; flash: string | null; logFilter: LogFilter; survey: Record<number, number>; surveyDone: boolean }

export class App {
  private state: GameState;
  private ui: UiState = { screen: 'bridge', selectedBody: null, digest: null, flash: null, logFilter: 'all', survey: {}, surveyDone: false };
  private sessionStart = 0;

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
    }
    record(this.state, 'session.start', { awayMs: away, newGame: !loaded }, this.now());
    this.ui.selectedBody = this.state.replicants[0]!.location;
    root.addEventListener('click', (e) => this.onClick(e));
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
        if (confirm('This save is from an older version and cannot be loaded. Start over?')) return null;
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
    if (events.length) {
      this.state.history.push(...events.filter((e) => e.type !== 'job.started'));
      if (this.state.history.length > HISTORY_LIMIT) this.state.history.splice(0, this.state.history.length - HISTORY_LIMIT);
    }
  }

  private run(cmd: Command): void {
    this.step();
    const res = apply(this.state, cmd);
    this.ui.flash = res.ok ? null : res.error;
    record(this.state, 'command', { ...cmd, ok: res.ok, error: res.ok ? undefined : res.error }, this.now());
    this.step(); // let queued jobs start right away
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
        if (el.closest('.digest')) { record(this.state, 'digest.fix', { to: a }, this.now()); this.ui.digest = null; }
        this.ui.screen = a as Screen; if (b) this.ui.selectedBody = b; this.ui.flash = null;
        record(this.state, 'screen', { screen: a }, this.now());
        break;
      case 'filter': this.ui.logFilter = a as LogFilter; break;
      case 'skip': {
        // Testing tool: jump the whole simulation forward to when this job ends.
        this.step();
        const job = this.state.jobs.find((j) => j.id === a && j.status === 'running');
        if (job) {
          record(this.state, 'debug.skip', { jobId: job.id, skippedMs: Math.round(job.endsAt - this.state.clock.simTimeMs) }, this.now());
          this.afterEvents(advance(this.state, job.endsAt));
          this.step();
          this.save();
        }
        break;
      }
      case 'framejack': {
        this.step();
        const ev = startFramejack(this.state, this.now());
        this.afterEvents(ev);
        record(this.state, 'framejack', { ok: ev.length > 0 }, this.now());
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
      case 'dismiss': this.ui.digest = null; break;
      case 'build': return this.run({ type: 'queueBuild', replicantId: R, buildId: a as BuildId, operationId: b || undefined });
      case 'scan': return this.run({ type: 'scan', replicantId: R, bodyId: a!, level: Number(b) as 1 | 2 });
      case 'travel': return this.run({ type: 'travel', replicantId: R, bodyId: a! });
      case 'assign': return this.run({ type: 'assignDrone', droneId: a!, operationId: b === 'none' ? null : b! });
      case 'newgame':
        if (!confirm('Start a new game? This deletes your current save.')) return;
        localStorage.removeItem(SAVE_KEY);
        this.state = newGame(Math.floor(Math.random() * 2 ** 31), this.now());
        this.ui = { screen: 'bridge', selectedBody: this.state.replicants[0]!.location, digest: null, flash: null, logFilter: 'all', survey: {}, surveyDone: false };
        this.step();
        this.save();
        break;
    }
    this.render();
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
    const screens: Record<Screen, () => string> = { bridge: () => this.bridge(), ship: () => this.ship(), system: () => this.system(), log: () => this.log() };
    this.root.innerHTML =
      this.topBar() +
      (this.ui.flash ? `<div class="flash">${esc(this.ui.flash)}</div>` : '') +
      `<main>${screens[this.ui.screen]()}</main>` +
      (this.ui.digest ? this.digestView(this.ui.digest) : '');
    void s;
  }

  private topBar(): string {
    const s = this.state;
    const r = s.replicants[0]!;
    const st = s.systems[0]!.stockpile;
    const cap = cargoCap(r);
    const p = power(s);
    const travel = s.jobs.find((j) => j.payload.kind === 'travel' && j.status === 'running');
    const where = r.location ? `orbiting ${bodyName(s, r.location)}` : `in transit${travel ? ` (${this.remaining(travel.endsAt)})` : ''}`;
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
      <div>${res('metals', 'Metals')} ${res('volatiles', 'Volatiles')} ${res('rare', 'Rare')}</div>
      <nav>${tab('bridge', 'Bridge')}${tab('ship', 'Ship')}${tab('system', 'System')}${tab('log', 'Log')}</nav>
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
    return `<h2>Needs you</h2>${this.needsList()}
      <h2>Jobs</h2>${this.jobRows()}
      <p>Drones: ${s.drones.length}/${maxDrones(s.replicants[0]!)}, ${mining} mining · Operations: ${s.operations.length}</p>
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
    const rows = SURVEY_QUESTIONS.map((q, i) => `<div>${esc(q)} ${[1, 2, 3, 4, 5].map((v) => `<button class="${this.ui.survey[i] === v ? 'on' : ''}" data-act="survey" data-arg="${i}|${v}">${v}</button>`).join('')}</div>`).join('');
    return `<div class="survey"><h3>Quick check-in survey (1 = no, 5 = very)</h3>${rows}
      <textarea id="survey-note" rows="2" placeholder="Anything else? (optional)"></textarea>
      <div>${this.btn('Submit', 'survey-submit', '', Object.keys(this.ui.survey).length < SURVEY_QUESTIONS.length)} ${this.btn('Skip', 'survey-skip')}</div></div>`;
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
      <tr><td>Drive</td><td class="num">1</td><td>in-system travel</td><td class="quiet">interstellar: locked</td><td></td><td></td></tr>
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
    const sys = s.systems[0]!;
    const dist = { near: 'near', mid: 'mid', far: 'far', veryFar: 'v. far' };
    const known = (b: (typeof sys.bodies)[number]) => {
      if (b.scanLevel === 0) return '?';
      const parts: string[] = [];
      if (b.deposits.metals > 0 && ['rocky', 'belt', 'dwarf'].includes(b.type)) parts.push(`Metals ${Math.round(b.deposits.metals)}`);
      if (b.deposits.volatiles > 0 && ['gas', 'icy', 'dwarf'].includes(b.type)) parts.push(`Volatiles ${Math.round(b.deposits.volatiles)}`);
      if (b.scanLevel >= 2 && ['belt', 'dwarf'].includes(b.type)) parts.push(`Rare ${Math.round(b.deposits.rare)}`);
      else if (['belt', 'dwarf'].includes(b.type)) parts.push('rare? (deep scan)');
      return parts.join(', ') || 'nothing useful';
    };
    const rows = sys.bodies.map((b) => {
      const op = s.operations.find((o) => o.bodyId === b.id);
      const drones = op ? s.drones.filter((d) => d.operationId === op.id) : [];
      const opText = op ? `${drones.length}/${op.slots} drones, ${op.reactors ? `${op.reactors} reactor(s)` : r.location === b.id ? 'ship-powered' : 'no power'}` : '-';
      const sel = this.ui.selectedBody === b.id;
      return `<tr class="${sel ? 'sel' : ''}" data-act="select" data-arg="${b.id}"><td>${r.location === b.id ? '*' : ' '} ${esc(b.name)}</td><td>${dist[b.distance]}</td>
        <td>${['none', 'surface', 'deep'][b.scanLevel]}</td><td>${esc(known(b))}</td><td>${esc(opText)}</td></tr>`;
    });
    return `<h2>${esc(sys.name)}</h2><p class="quiet">* ship is here · click a row to select it</p>
      <table><tr><th>Body</th><th>Dist</th><th>Scan</th><th>Known deposits</th><th>Operation</th></tr>${rows.join('')}</table>
      ${this.bodyPanel()}${this.dronePanel()}`;
  }

  private bodyPanel(): string {
    const s = this.state;
    const r = s.replicants[0]!;
    const b = s.systems[0]!.bodies.find((x) => x.id === this.ui.selectedBody);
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
    if (!s.drones.length) return '';
    const rows = s.drones.map((d) => {
      const op = s.operations.find((o) => o.id === d.operationId);
      const where = op ? bodyName(s, op.bodyId) : '-';
      const targets = s.operations.filter((o) => o.id !== d.operationId).map((o) => this.btn(`→ ${bodyName(s, o.bodyId)}`, 'assign', `${d.id}|${o.id}`)).join(' ');
      const dir = d.directive === 'moveWhenDepleted'
        ? this.btn('move when empty', 'directive', `${d.id}|keepMining`)
        : this.btn('stay put', 'directive', `${d.id}|moveWhenDepleted`);
      return `<tr><td>${d.id}</td><td>${d.kind}</td><td>${where}</td><td class="${d.state === 'unpowered' || d.state === 'idle' ? 'warn' : ''}">${d.state}</td>
        <td>${dir}</td><td>${targets} ${op ? this.btn('Unassign', 'assign', `${d.id}|none`) : ''}</td></tr>`;
    });
    return `<h3>Drones</h3><table><tr><th>Drone</th><th>Kind</th><th>At</th><th>State</th><th>Directive</th><th>Send to</th></tr>${rows.join('')}</table>
      ${this.state.settings.directivesOn ? '' : '<p class="quiet">Wait-for-me mode: directives are off.</p>'}`;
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
    const lost = (['metals', 'volatiles', 'rare'] as Resource[]).some((k) => this.state.systems[0]!.stockpile[k] >= cargoCap(this.state.replicants[0]!));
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
