import { BUILDS, BuildId, DRIVE, POWER_DRAW, SALVAGE_TIME, SCAN_TIME, STANDALONE_REACTOR_POWER, SURVEY, YEAR_MS } from '../sim/config';
import { formatAge, formatDuration } from '../sim/clock';
import { travelTime } from '../sim/commands';
import { distanceLy, fuelFor, knowledgeOf, surveyRange, tripTimeMs } from '../sim/galaxy';
import { cargoCap, fabricatorSpeed } from '../sim/sim';
import { GameState } from '../sim/state';
import { INTERESTS, pov } from '../sim/family';
import { defaultName, nameOf } from '../sim/names';
import { RECONCILE_TECH_MS, RESEARCH, TECHS } from '../sim/research';
import { BUILD_NAMES, bodyName, costText } from './text';

// Verbose hover help for every clickable thing. Built at hover time from the element's
// data-act / data-arg, so tips always match the live state.

const BUILD_WHAT: Record<BuildId, string> = {
  operation: 'A mining hub on the body the ship is orbiting. Drones assigned to it mine that body. It has 2 drone slots and needs power: the ship powers it while orbiting here, or a standalone reactor powers it when you leave.',
  operationExpansion: 'Adds 2 more drone slots to this operation.',
  standaloneReactor: `A fusion reactor at this operation giving ${STANDALONE_REACTOR_POWER} power, so its drones keep mining after the ship leaves. Without one, the operation stops when you go.`,
  generalDrone: 'A general mining drone. It mines whatever the body offers: metals on rocky worlds and belts, volatiles on gas giants and icy worlds, and a little rare on deep-scanned belts and dwarfs. Draws 1 power.',
  extractorDrone: 'A specialist drone that mines only rare elements, about 2.5x faster than a general drone, on deep-scanned belts and dwarf planets. Draws 2 power. Needs Sensors 2.',
  droneBay2: 'Lets the ship steer 4 drones by hand instead of 2. Drones on a directive count against the Computer core instead.',
  droneBay3: 'Lets the ship steer 6 drones by hand.',
  cargo2: 'Raises the stockpile cap to 1500 of each resource (from 600). Anything mined past the cap is lost. Also how much the ship carries on interstellar trips.',
  cargo3: 'Raises the stockpile cap to 4000 of each resource.',
  reactor2: 'Ship reactor to 10 power (from 6). Ship power runs the fabricator (2), scans and surveys (1), and drones at the body the ship orbits.',
  reactor3: 'Ship reactor to 15 power.',
  sensors2: 'Unlocks deep scans (which reveal rare elements) and extractor drones. Sky survey range grows to 14 light-years.',
  sensors3: 'Scan any body in the system from anywhere, and sky surveys reach 20 light-years.',
  fabricator2: 'Builds 1.5x faster, and is required to build the copy.',
  fabricator3: 'Builds 2x faster.',
  computer2: 'Runs 10 autonomous drones on directives (from 5), and raises the framejack charge cap from 4 to 8.',
  computer3: 'Runs 15 autonomous drones on directives (from 10), and raises the framejack charge cap from 8 to 12.',
  drive2: `Interstellar drive at ${DRIVE.speedC[1]}c. Unlocks travel between stars on the Star map. Trips cost ${DRIVE.fuelPerLy} volatiles per light-year.`,
  drive3: `Doubles interstellar speed to ${DRIVE.speedC[2]}c, halving trip times.`,
  copyHull: 'Stage 1 of 3 of the copy: the hull. Stages must be built in order.',
  copySystems: 'Stage 2 of 3 of the copy: its components, at the spec you choose below (up to your own levels; each level above 1 adds 25% of that upgrade\'s cost and time).',
  copyImprint: 'Stage 3 of 3: imprint a copy of your mind into the new ship. Finishing this completes POC 1.',
};

const SCREENS: Record<string, string> = {
  bridge: 'Bridge: what needs you, running jobs with time left, trip progress and recent events.',
  ship: 'Ship: upgrade components (reactor, drone bay, fabricator, sensors, cargo, computer, drive), build drones and the copy.',
  system: 'System: the bodies in the system the ship is in, what you know about their deposits, operations, mining rates, drones and salvage.',
  map: 'Star map: nearby stars, how old your information about each one is, sky surveys and interstellar travel.',
  family: 'Family: every copy, where it was when you last saw it, its quirk, and the Switch button to become it.',
  inbox: 'Messages: what reached this copy (reports, requests, shared research, warnings, chatter), with when each was sent and received, plus the Outbox with light fronts in flight.',
  research: 'Research: 12 techs in 4 branches, per copy. Research, see who else knows what, and Reconcile techs other copies shared.',
  log: 'Log: the replicant\'s journal and event history, plus settings, exports and New game.',
};

function buildTip(state: GameState, id: BuildId): string {
  const r = pov(state);
  const time = formatDuration(BUILDS[id].timeMs / fabricatorSpeed(r));
  return `${BUILD_NAMES[id]}: ${BUILD_WHAT[id]}\n\nCost: ${costText(id) || 'free'}, paid when you queue it. Build time: ${time} at your fabricator speed. Uses ${POWER_DRAW.fabricator} ship power while building. One build runs at a time; more wait in the queue.`;
}

export function tipFor(state: GameState, act: string, arg: string, label: string, disabled: boolean): string | null {
  const r = pov(state);
  const [a, b] = arg.split('|');
  let tip: string | null = null;
  switch (act) {
    case 'screen': tip = SCREENS[a ?? ''] ?? null; break;
    case 'build': tip = buildTip(state, a as BuildId); break;
    case 'scan':
      tip = b === '2'
        ? `Deep scan of ${bodyName(state, a)}: reveals rare elements so drones can mine them. Takes ${formatDuration(SCAN_TIME.deep)} and ${POWER_DRAW.scan} power. Needs Sensors 2 and the ship orbiting the body (Sensors 3 scans from anywhere).`
        : `Surface scan of ${bodyName(state, a)}: shows its metals and volatiles. Takes ${formatDuration(SCAN_TIME.surface)} and ${POWER_DRAW.scan} power. The ship must be orbiting it (unless you have Sensors 3).`;
      break;
    case 'travel': {
      const body = state.systems.flatMap((s) => s.bodies).find((x) => x.id === a);
      tip = `Fly the ship to ${bodyName(state, a)} within this system${body ? `, ${formatDuration(travelTime(body.distance))}` : ''}. Operations here with no standalone reactor lose power when the ship leaves.`;
      break;
    }
    case 'assign':
      tip = b === 'none'
        ? 'Pull this drone off its operation. Idle drones mine nothing, but they ride along on interstellar trips.'
        : `Send this drone to the ${bodyName(state, state.operations.find((o) => o.id === b)?.bodyId)} operation. It flies there (half the ship's travel time) and starts mining if the operation has a free slot and power.`;
      break;
    case 'directive':
      tip = b === 'keepMining'
        ? 'Directive "move when empty": the drone works on its own, imbued with your intent. When this body runs out it moves to the richest operation in the system that has room and its own reactor; if there is none, it parks and waits. Away from your ship it mines at 80%. Click to switch to "stay put".'
        : b === 'none'
          ? 'Directive "stay put": the drone works on its own and never leaves this body, even when it runs out. Away from your ship it mines at 80%. Click to make it hand-steered.'
          : 'Hand-steered: no directive. The drone counts against your Drone bay instead of the Computer core, and only mines while a ship orbits its body. Click to give it the "move when empty" directive (uses a Computer core slot). You must be in this system to change directives.';
      break;
    case 'skip': tip = 'Testing tool: jump the whole simulation forward to the moment this job finishes. Everything else (mining, other jobs, the galaxy) advances by the same amount.'; break;
    case 'framejack': tip = 'Framejack: spend 1 charge to run the clock at 3x for the next 10 real minutes. Charges build at 1 per hour up to your computer core\'s cap.'; break;
    case 'setting':
      tip = a === 'instantMessages'
        ? 'Testing comparison: messages arrive almost at once instead of at light speed, so you can feel the game with and without the delay. Messages already in flight keep their arrival time.'
        : a === 'directivesOn'
        ? 'Keep busy: drones follow their directives and builds queue up while you\'re away. Wait for me: one build at a time, no directives, so nothing happens without you.'
        : a === 'copyAi' ? 'POC 5: copies you are not inhabiting explore, mine, research, travel and build copies on their own, and check in before big moves. Off, they only finish what you queued (the POC 3 and 4 behavior).'
        : a === 'needsFlagsOn' ? 'Show a flag when another copy has something waiting, even though this copy could not know it. Turn off to play strictly one mind at a time.'
        : 'Turn the framejacking mechanic on or off. Off, charges stop building.';
      break;
    case 'skysurvey':
      tip = `Sky survey: observe every star within ${surveyRange(r)} ly (set by Sensors level). Takes ${formatDuration(SURVEY.timeMs)} and ${POWER_DRAW.scan} power. Light is slow: each star is seen as it was when its light left it, so a star 10 ly away shows how it looked 10 years ago. Newer light updates your map and the log notes what changed.`;
      break;
    case 'salvage': tip = `Salvage the derelict probe here: ${formatDuration(SALVAGE_TIME)}, adds its metals and rare elements to this system's stockpile. Derelicts can be taken by someone else, but not while you're in the system.`; break;
    case 'jump': {
      const sys = state.systems.find((x) => x.id === a);
      if (!sys) break;
      const here = state.systems.find((x) => x.id === r.systemId)!;
      const ly = distanceLy(here, sys);
      const t = tripTimeMs(r, ly);
      tip = `Travel to ${nameOf(state, sys.id)}, ${ly.toFixed(1)} ly away.` + (r.components.drive < 2 ? ' Needs Drive 2.' :
        ` Takes ${formatDuration(t)} real time (${(t / YEAR_MS).toFixed(1)} game years). Fuel: ${fuelFor(ly, r)} volatiles, paid when you leave. The ship carries up to ${cargoCap(r)} of each resource from this stockpile, plus idle drones. Drones at operations stay behind; operations without a standalone reactor stop. All other jobs must be finished first.`);
      break;
    }
    case 'star': case 'select-star': {
      const sys = state.systems.find((x) => x.id === a);
      if (!sys) break;
      const k = knowledgeOf(state, r, sys.id);
      tip = `${nameOf(state, sys.id)}: ${!k ? 'never observed' : !r.transit && r.systemId === sys.id ? 'you are here (current)' : `${k.level === 'visited' ? 'visited, notes' : 'sky data'} ${formatAge(k.asOf, state.clock.simTimeMs)}`}. Click for details and travel.`;
      break;
    }
    case 'select': tip = `Select ${bodyName(state, a)} to see actions for it: travel, scans, operation, reactor, expansion.`; break;
    case 'start':
      tip = a === 'poc5' ? 'POC 5: the POC 4 family of three, but the copies you are not inhabiting act on their own: they mine, research (even between stars), travel, build copies, and check in with you before big moves. Each copy has hidden drives that shape its choices.'
        : a === 'poc4' ? 'POC 4: a family of three copies at three stars. Test light-lag messages, per-copy research and tech Reconcile. Copies only do what you queue.'
        : a === 'poc3' ? 'POC 3: build copies and switch between them. Each copy sees only what it knows.'
        : a === 'poc2'
        ? 'POC 2: a developed home system and old sky data. Test exploration: sky surveys, light delay, interstellar trips, a changing galaxy.'
        : 'POC 1: start from nothing with one drone. Test the idle loop toward the first copy (about 40 to 48 hours).';
      break;
    case 'newgame': tip = 'Delete this save and start over. You pick a POC start (1 to 5).'; break;
    case 'export-save': tip = 'Download the full save as a JSON file.'; break;
    case 'export-telemetry': tip = 'Download playtest telemetry (actions, sessions, survey answers, arrivals) as a JSON file to share.'; break;
    case 'filter': tip = a === 'family' ? 'Every copy\'s journal and events together, each line signed.' : a === 'log' ? 'Show only the replicant\'s journal entries.' : a === 'events' ? 'Show only events (builds, arrivals, power changes).' : 'Show journal entries and events together.'; break;
    case 'survey': tip = 'Rate 1 (no) to 5 (very).'; break;
    case 'survey-submit': tip = 'Send your answers to telemetry. Fill in every question first.'; break;
    case 'survey-skip': tip = 'Skip the survey for this session.'; break;
    case 'dismiss': tip = 'Close the summary and go to the game.'; break;
    case 'toast-close': tip = 'Dismiss this message.'; break;
    case 'switch': {
      const to = state.replicants.find((x) => x.id === a);
      tip = to ? `Switch to ${to.name}: you see what ${to.name} sees, its jobs, its log, its map knowledge. Instant and free. The copy you leave keeps running its queued jobs.` : null;
      break;
    }
    case 'interest': tip = `Copies take nicknames from the original's interests (${a}: ${(INTERESTS[a ?? ''] ?? []).join(', ')}). Pick three.`; break;
    case 'spec':
      tip = a === 'parity' ? 'Set every component of the copy to your own level. Costs the most, but the copy starts as capable as you.'
        : a === 'bare' ? 'Every component at level 1: the cheapest and fastest copy, but it has to upgrade itself (and with Drive 1 it cannot leave the system).'
        : `${b === '1' ? 'Raise' : 'Lower'} the copy's ${a} level. Each level above 1 adds 25% of that upgrade's normal cost and time to the systems stage. You can't give a copy more than you have.`;
      break;
    case 'rename': {
      const isStar = state.systems.some((x) => x.id === a);
      tip = `Give this ${isStar ? 'star' : 'body'} your own name (up to 32 characters). ${isStar ? 'You can rename a star while you are in its system.' : 'You can rename a body while you are orbiting it.'} The name is yours: other copies keep calling it ${defaultName(state, a ?? '')} until you Reconcile with them. Leave the box empty to go back to the catalog designation.`;
      break;
    }
    case 'reconcile': {
      const o = state.replicants.find((x) => x.id === a);
      tip = `Info Reconcile with ${o?.name ?? 'this copy'}: ten minutes of comparing notes. You both end up with the newest star reports, the newest sightings of other copies, and each other's names for stars and planets (the more recent name wins). Both copies must be in the same system.`;
      break;
    }
    case 'anim-toggle': tip = 'Switch between animations and a covert text-only mode: no motion, no shapes, one muted color, and every graphic as text. Shortcut: T. Your choice is saved.'; break;
    case 'inbox-tab': tip = a === 'out' ? 'Messages you sent: where each light front is and when it arrives.' : 'Messages that reached this copy, newest first.'; break;
    case 'inbox-filter': tip = a === 'all' ? 'Show every message type.' : `Show only ${a} messages.`; break;
    case 'open-msg': tip = 'Open this message (marks it read). Requests and warnings have one-click actions.'; break;
    case 'goto-star': tip = 'Open the star map with this star selected, so you can plan a trip or check what you know about it.'; break;
    case 'research': {
      const t = TECHS.find((x) => x.id === a);
      tip = t ? `Research ${t.name} (tier ${t.tier}): ${t.effect} Takes ${formatDuration(RESEARCH.timeMs[t.tier - 1]!)} real time, costs ${RESEARCH.rare[t.tier - 1]} rare and draws ${POWER_DRAW.scan} ship power. One research at a time per copy. Only this copy learns it; share it by message or a same-system Reconcile.` : null;
      break;
    }
    case 'reconcileTech': {
      const t = TECHS.find((x) => x.id === a);
      tip = t ? `Reconcile ${t.name}: fold the shared research into this copy's own knowledge. Takes ${formatDuration(RECONCILE_TECH_MS)}, no materials. Branch order still applies.` : null;
      break;
    }
    case 'reply-tech': tip = 'Send this tech back to the copy that asked, as a research package. It travels at light speed and they still need to Reconcile it.'; break;
    case 'compose': tip = 'Write to this copy. Messages travel at light speed, about 52 real minutes per light-year, and chase the recipient if it moves. They read it when you next switch into them.'; break;
    case 'compose-kind':
      tip = a === 'note' ? 'A free-text note.' : a === 'come' ? 'Ask them to come to a star. When they read it, they get a button to plan the trip.' : a === 'research' ? 'Ask them to research a tech. They get a one-click Research button.' : a === 'sendTech' ? 'Ask them to send you a tech they know.' : 'Send a research package: techs you know. They need a short Reconcile for each.';
      break;
    case 'compose-tech': tip = 'Include or leave out this tech in the package.'; break;
    case 'compose-send': tip = 'Send at light speed. You can follow it in the Outbox, and on the star map as a growing light ring.'; break;
    case 'compose-cancel': tip = 'Discard this message.'; break;
    case 'report-level': tip = 'Which events this copy reports to the others automatically. Important: arrivals, new copies, techs, warnings. All: those plus a routine report every 10 game years. Off: nothing automatic (warnings still go out). More copies means more messages.'; break;
    case 'cheat-open': tip = 'Admin testing tool: set the amount of each resource here (or in the hold between stars). Like Skip, it goes away in the full game, and using it marks the save as "cheats used".'; break;
    case 'cheat-quick': tip = 'Fill in this amount (press Apply to set it).'; break;
    case 'cheat-apply': tip = 'Set the resources to the amounts typed, lowered to the cap if needed.'; break;
    case 'cheat-close': tip = 'Close without changing anything.'; break;
    case 'arrived-close': tip = 'Close the summary and take over this copy.'; break;
    case 'checkin': tip = b === 'go'
      ? 'Reply "Go for it": the copy weighs your encouragement against its own drives. Your reply travels at light speed, so it only counts if it arrives before the copy decides (its message says roughly when).'
      : 'Reply "I wouldn\'t recommend that": a copy that values the family\'s opinion will probably drop the idea for a while; a strong-willed one may go ahead anyway. Your reply travels at light speed and only counts if it arrives before the copy decides.'; break;
    case 'order': tip = !a ? 'No standing order: when you leave, this copy follows its own drives.'
      : a === 'stay' ? 'Stay and build: while you are elsewhere, this copy strongly prefers mines, reactors, drones and upgrades here, and rarely travels. A nudge, not a lock.'
      : a === 'explore' ? 'Explore outward: strongly prefers surveys, scans and trips to new stars.'
      : a === 'grow' ? 'Grow the family: strongly prefers building copies. Past 30 copies, this order is the only way a copy builds another.'
      : a === 'noCopies' ? 'No copies: this copy almost never builds a copy while you are away.'
      : a === 'noTravel' ? 'No travel: this copy almost never leaves its star while you are away (it can still answer a "come here" request).'
      : `Research focus: strongly prefers techs in ${a.slice(9)} while you are away.`; break;
    case 'drop-plan': tip = 'Throw away the plans this copy had when you arrived. When you leave, it chooses new ones from its drives and standing order.'; break;
    case 'ai-open': tip = 'Admin testing tool: see every copy\'s drives, plans and recent decisions with their scores. Players never see other copies\' drives; this panel goes away in the full game.'; break;
    case 'ai-close': tip = 'Close the copy AI panel.'; break;
    case 'ai-think': tip = 'Testing: make this copy think right now instead of waiting for its next turn (a finished job, a message, or every 13 game weeks).'; break;
  }
  if (!tip) return null;
  if (disabled) tip = `Unavailable now: ${label}.\n\n${tip}`;
  return tip;
}
