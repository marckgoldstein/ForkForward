# Fork Forward (working title)

A casual, mostly passive 4X about a self-replicating probe mind. This repo holds the POCs; each one isolates one system.

**Current: POC 3, replication and POV switching** (copies with names and quirks, a Family screen, switching between copies, per-copy logs and memories). POC 1 and POC 2 are still playable: a new game offers all three starts. The design doc and POC specs live in the project's Claude Doc.

Testing tool: every running job, including interstellar trips, has a **Skip** button that jumps the simulation to when it ends.

## Run

```
npm install
npm run dev        # local dev server
npm test           # unit tests
npm run build      # typecheck + production build
```

## Layout

- `src/sim/` pure simulation code, no DOM.
  - `config.ts` every tuning number
  - `state.ts` save shape and `newGame(seed)`
  - `sim.ts` `advance(state, toSimMs)` jumps between job completions; `catchUp(state, nowReal)` applies the offline rule
  - `commands.ts` `apply(state, command)` validates and applies player actions
  - `events.ts` what the simulation reports (for the digest, log and telemetry)
  - `family.ts` POC 3: making copies, nicknames and quirks, who is inhabited, what copies remember of each other
  - `galaxy.ts` POC 2: star generation, each system's seeded timeline, light-delayed knowledge, trip time and fuel
- `src/ui/` screens (`app.ts`), narrator, digest and telemetry.
