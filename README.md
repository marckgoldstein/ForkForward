# Replicant game (working title)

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

- `src/sim/` pure simulation code, no DOM. `config.ts` holds every tuning number.
- `src/main.ts` UI entry (placeholder until milestone 4).
