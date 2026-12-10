import {
  ABILITY_LABELS_DE,
  SKILL_LABELS_DE,
  clampDc,
  type AbilityKey,
  type CheckErrorMessage,
  type CheckResultMessage,
  type ClientMessage,
  type PcSheet,
  type RequestCheckMessage,
  type ServerMessage,
  type SkillKey,
} from "@virtual-dm/shared";

import { silentLogger, type Logger } from "./logger";

/** Everything the bridge needs from the hub, faked in tests. */
export interface BridgeTransport {
  sendTo(clientId: string, message: ServerMessage): boolean;
  broadcast(message: ServerMessage): number;
}

export interface BridgeOptions {
  transport: BridgeTransport;
  logger?: Logger;
  /** How long to wait for Foundry to report a roll before giving up. */
  checkTimeoutMs?: number;
  defaultDc?: number;
  now?: () => Date;
  randomId?: () => string;
}

export interface ImportedPc {
  foundryActorId: string;
  importedAt: string;
  sheet: PcSheet;
  raw: Record<string, unknown> | null;
}

export interface Bridge {
  handle(clientId: string, message: ClientMessage): void;
  onDisconnect(clientId: string): void;
  readonly pc: ImportedPc | null;
  readonly pendingChecks: number;
}

const DEFAULT_CHECK_TIMEOUT_MS = 20_000;
const DEFAULT_DC = 12;
const DM_ALIAS = "Spielleiter";

interface PendingCheck {
  clientId: string;
  dc: number;
  label: string;
  note: string | null;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Server-side state machine for the Foundry bridge.
 *
 * The bridge owns the truth: it decides the DC, remembers who was asked to roll
 * and derives success from the total Foundry reported. The module only relays
 * what the dice actually did.
 */
export function createBridge(options: BridgeOptions): Bridge {
  const { transport } = options;
  const logger = options.logger ?? silentLogger;
  const timeoutMs = options.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const defaultDc = options.defaultDc ?? DEFAULT_DC;
  const now = options.now ?? (() => new Date());
  const randomId = options.randomId ?? (() => crypto.randomUUID());

  let pc: ImportedPc | null = null;
  const pending = new Map<string, PendingCheck>();

  const notice = (text: string, clientId?: string): void => {
    if (clientId !== undefined) {
      transport.sendTo(clientId, { type: "notice", text });
      return;
    }
    transport.broadcast({ type: "notice", text });
  };

  const handleRequestCheck = (clientId: string, message: RequestCheckMessage): void => {
    if (pc === null) {
      notice("Kein Charakter importiert. Bitte zuerst den PC importieren.", clientId);
      return;
    }

    const dc = clampDc(message.dc ?? defaultDc);
    const skill: SkillKey | null = message.kind === "skill" ? (message.skill ?? null) : null;
    const ability: AbilityKey | null =
      message.kind === "ability" ? (message.ability ?? null) : null;

    if (skill === null && ability === null) {
      notice("Check ohne Skill oder Attribut angefordert.", clientId);
      return;
    }

    const label =
      skill !== null ? SKILL_LABELS_DE[skill] : ABILITY_LABELS_DE[ability as AbilityKey];
    const customReason = message.reason?.trim() ?? "";
    const reason = customReason.length > 0 ? customReason : `${label} gegen SG ${dc}`;
    const requestId = `chk_${randomId()}`;

    const timer = setTimeout(() => {
      pending.delete(requestId);
      logger.warn(`Check ${requestId} timed out after ${timeoutMs} ms`);
      notice(`Wurfergebnis für ${label} nicht erhalten (Zeitüberschreitung).`, clientId);
    }, timeoutMs);
    timer.unref?.();

    pending.set(requestId, {
      clientId,
      dc,
      label,
      note: customReason.length > 0 ? customReason : null,
      timer,
    });

    const delivered = transport.sendTo(clientId, {
      type: "rollCheck",
      requestId,
      actorId: pc.foundryActorId,
      kind: skill !== null ? "skill" : "ability",
      skill,
      ability,
      dc,
      reason,
    });

    if (!delivered) {
      clearTimeout(timer);
      pending.delete(requestId);
      notice("Foundry ist nicht mehr verbunden, Check abgebrochen.", clientId);
      return;
    }

    logger.info(`Requested ${label} check (DC ${dc}) from ${clientId}`);
  };

  const handleCheckResult = (clientId: string, message: CheckResultMessage): void => {
    const check = pending.get(message.requestId);
    if (check === undefined) {
      logger.warn(`Ignoring check result for unknown request ${message.requestId}`);
      return;
    }
    if (check.clientId !== clientId) {
      logger.warn(`Ignoring check result for ${message.requestId} from the wrong client`);
      return;
    }

    clearTimeout(check.timer);
    pending.delete(message.requestId);

    const success = message.total >= check.dc;
    const outcome = success ? "Erfolg" : "Misserfolg";
    logger.info(`Check ${check.label}: ${message.total} vs DC ${check.dc} -> ${outcome}`);

    transport.broadcast({
      type: "postChat",
      messages: [
        {
          speaker: { alias: DM_ALIAS, actorId: null, img: null },
          content:
            `<p><strong>${check.label}</strong>: ${message.total} gegen SG ${check.dc} – ` +
            `<strong>${outcome}</strong>.</p>` +
            (check.note !== null ? `<p>${escapeHtml(check.note)}</p>` : ""),
        },
      ],
    });
  };

  const handleCheckError = (clientId: string, message: CheckErrorMessage): void => {
    const check = pending.get(message.requestId);
    if (check === undefined || check.clientId !== clientId) {
      logger.warn(`Ignoring check error for unknown request ${message.requestId}`);
      return;
    }

    clearTimeout(check.timer);
    pending.delete(message.requestId);

    logger.warn(`Check ${check.label} failed in Foundry: ${message.message}`);
    notice(`Wurf für ${check.label} fehlgeschlagen: ${message.message}`, clientId);
  };

  return {
    handle(clientId, message) {
      switch (message.type) {
        case "actorImport":
          pc = {
            foundryActorId: message.actorId,
            importedAt: now().toISOString(),
            sheet: message.sheet,
            raw: message.raw ?? null,
          };
          logger.info(
            `Imported PC "${message.sheet.name}" from actor ${message.actorId} (level ${message.sheet.level})`,
          );
          notice(
            `PC importiert: ${message.sheet.name} (Stufe ${message.sheet.level}, ` +
              `TP ${message.sheet.hp.value}/${message.sheet.hp.max}, RK ${message.sheet.ac})`,
            clientId,
          );
          return;

        case "requestCheck":
          handleRequestCheck(clientId, message);
          return;

        case "checkResult":
          handleCheckResult(clientId, message);
          return;

        case "checkError":
          handleCheckError(clientId, message);
          return;

        case "hello":
        case "ping":
          // Handled by the hub itself.
          return;
      }
    },

    onDisconnect(clientId) {
      for (const [requestId, check] of pending) {
        if (check.clientId === clientId) {
          clearTimeout(check.timer);
          pending.delete(requestId);
          logger.warn(`Dropped pending check ${requestId}: client disconnected`);
        }
      }
    },

    get pc() {
      return pc;
    },

    get pendingChecks() {
      return pending.size;
    },
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
