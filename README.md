# Fork Forward (working title)

A casual, mostly passive 4X about a self-replicating probe mind. This repo holds the POCs; each one isolates one system.

**Current: POC 1, first probe** (clock, ship and idle loop). The design doc and POC 1 spec live in the project's Claude Doc.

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
- `src/main.ts` UI entry (placeholder until milestone 4).
