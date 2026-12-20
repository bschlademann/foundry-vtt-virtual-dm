# Bugtracker

## Offen

### Ctrl+C beim Server-Shutdown erzeugt störende Zusatzausgaben

- **Status:** offen (später kümmern)
- **Beobachtet:** Beim Beenden von `pnpm dev:server` mit Ctrl+C erscheint:
  - `[virtual-dm:info] Received SIGINT, shutting down`
  - `[virtual-dm:info] WebSocket hub closed`
  - mehrfach `Waiting for the debugger to disconnect...`
  - `Batchvorgang abbrechen (J/N)?` (Windows-cmd), teils doppelt / mit `^C`
- **Reproduktion:** `pnpm dev:server` starten, Client verbindet sich, dann Ctrl+C im Terminal.
- **Einordnung:**
  - Die Zeilen `Received SIGINT, shutting down` / `WebSocket hub closed` kommen vom eigenen Shutdown-Handler in `packages/server/src/index.ts` und sind funktional korrekt.
  - `Batchvorgang abbrechen (J/N)?` kommt typisch vom Windows-`pnpm.cmd`-/Batch-Wrapper, nicht vom Server-Code.
  - `Waiting for the debugger to disconnect...` kommt von Node Inspector/Auto-Attach (z. B. VS Code JavaScript-Debug-Terminal oder gesetztes `NODE_OPTIONS`).
- **Mögliche Ansätze (später prüfen):**
  - `NODE_OPTIONS` und VS Code `debug.javascript.autoAttachFilter` prüfen/deaktivieren.
  - Dev-Server in PowerShell ohne cmd-Wrapper starten (z. B. direkt `pnpm exec tsx watch src/index.ts`).
  - Dev-Skript auf nativen Node-Watch umstellen (z. B. `node --import tsx --watch src/index.ts`) und prüfen, ob die `tsx watch`-Schicht entfallen kann.
  - Optional Shutdown-Verhalten prüfen: `process.exit(0)` nach Cleanup ggf. durch `process.exitCode = 0` ersetzen (nur nach Test mit Watch-Modus).
