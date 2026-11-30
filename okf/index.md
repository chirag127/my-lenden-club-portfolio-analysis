---
type: index
title: LenDenClub Portfolio Analysis — OKF Bundle
owner: chirag127
repo: https://github.com/chirag127/my-lenden-club-portfolio-analysis
updated: 2026-11-30
trust_tier: owner-attested
---

# LenDenClub Portfolio Analysis — OKF Bundle

Static analytics site for the LenDenClub P2P loan book.

## Concepts

| File | Type | Description |
|------|------|-------------|
| [data-export.md](data-export.md) | dataset | Current 7,746-loan validated list export |

## Stack

- Vite 8 · React 19 · TypeScript 5.9 · ECharts 6 · React Router 7
- Hosting: GitHub Pages (hash routing, relative asset base)
- Live site: <https://gh.oriz.in/my-lenden-club-portfolio-analysis/>

## Notes

- Current export: 7,746 loans (3,845 open / 3,901 closed), captured 2026-11-30.
- Historical 5,567-loan enriched dataset retained under `#/historical/`.
- Risk, demographic, and cash-flow charts require fields not present in the list export; those sections are labelled unavailable in the UI.
