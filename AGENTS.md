# AGENTS.md — LenDenClub Portfolio Analysis

This project follows the workspace-wide rules in [`C:\ws\AGENTS.md`](../../../../AGENTS.md).

## Project Overview

Static analytics site for the LenDenClub P2P loan book. Runs entirely in the
browser with no backend. Hosted on GitHub Pages.

- **Stack:** Vite 8 · React 19 · TypeScript 5.9 · ECharts 6 · React Router 7
- **Live site:** <https://gh.oriz.in/my-lenden-club-portfolio-analysis/>
- **OKF bundle:** [`okf/index.md`](okf/index.md)

## Key Conventions

- Current data lives in `public/data/` as static JSON files.
- Historical 5,567-loan enriched dataset is preserved under the `#/historical/` route.
- Risk, demographic, and cash-flow charts that require fields absent from the
  current list export must be labelled unavailable — never shown with stale values.
- Run `npm run build` and `npm test` before committing; both must pass.
- Always include the hire-me footer block (see workspace `AGENTS.md` §20).
- Do not commit raw personal identifiers (PAN, phone, email, investor IDs).
