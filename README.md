# Virtual DM für Foundry VTT

Ein virtueller Dungeon Master für **Foundry VTT v14 + D&D 5e**. Er leitet
Szenen aus Markdown-Abenteuern, verkörpert NPCs mit **OGAS**, Wissen und
gerichteten Beziehungen und führt Würfe über die Foundry-API aus.

Der vollständige Plan liegt in [`plan.md`](./plan.md).

## Architektur in Kurzform

```text
Foundry VTT (Desktop-App)          Virtual-DM Server (Node/TS)
  virtual-dm Modul        <--WS-->   Orchestrator + LLM-Adapter
  • Chat-Panel                       Campaign-Store (JSON)
  • PC-Import                        Markdown-Parser
  • Würfe / ChatMessage
```

- **Das Modul** ist dünn: UI, Foundry-Aktionen, WebSocket-Brücke.
- **Der Server** entscheidet über Regeln, Würfe und Zustand und ruft das
  Sprachmodell auf.
- **Das Modell** schreibt Prosa und schlägt Checks vor – es würfelt nie selbst.

## Projektstruktur

```text
packages/
  shared/   Zod-Schemas, Typen, Turn-Contract, Utilities
  server/   WebSocket-Hub, Orchestrator, LLM-Adapter, Store, Parser
  module/   Foundry-Modul (ApplicationV2, esbuild)
campaigns/  Kampagnendaten (JSON)
docs/adr/   Architekturentscheidungen
```

## Entwicklung

Voraussetzungen: Node ≥ 22 und pnpm.

```bash
pnpm install
pnpm test        # Vitest
pnpm typecheck   # tsc über alle Pakete
```

Konfiguration: `.env.example` nach `.env` kopieren und anpassen.

## Status

Aktuell: **M0** – Projektgerüst, Workspaces, Tests, ADRs.
Nächste Schritte: M1 (Foundry-Bridge-Spike) und M2 (Import, Checks, Chat).
