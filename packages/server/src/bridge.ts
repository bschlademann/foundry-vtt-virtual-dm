import {
  ABILITY_LABELS_DE,
  SKILL_LABELS_DE,
  clampDc,
  type AbilityKey,
  type CheckErrorMessage,
  type CheckKind,
  type CheckResultMessage,
  type ClientMessage,
  type PcSheet,
  type RequestCheckMessage,
  type RollMode,
  type ServerMessage,
  type SkillKey,
} from "@virtual-dm/shared";

import { silentLogger, type Logger } from "./logger";
import { buildCheckDelivery } from "./roll-format";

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

/** A dice request from the orchestrator. The bridge clamps the DC. */
export interface RollRequest {
  kind: CheckKind;
  skill?: SkillKey | null;
  ability?: AbilityKey | null;
  dc: number;
  reason?: string;
  mode: RollMode;
}

/** What Foundry actually rolled, plus the server-derived verdict. */
export interface RollOutcome {
  requestId: string;
  dc: number;
  label: string;
  mode: RollMode;
  total: number;
  die: number | null;
  /** Every d20 face; two entries for advantage/disadvantage. */
  dice: number[];
  modifier: number | null;
  formula: string;
  messageId: string | null;
  success: boolean;
}

export type RollFailure = "timeout" | "disconnected" | "delivery" | "foundry";

/** Raised when a requested roll cannot be completed. */
export class RollError extends Error {
  readonly kind: RollFailure;

  constructor(kind: RollFailure, message: string) {
    super(message);
    this.name = "RollError";
    this.kind = kind;
  }
}

export interface Bridge {
  handle(clientId: string, message: ClientMessage): void;
  onDisconnect(clientId: string): void;
  /** Ask Foundry to roll and resolve with the server's verdict. */
  requestRoll(clientId: string, request: RollRequest): Promise<RollOutcome>;
  readonly pc: ImportedPc | null;
  readonly pendingChecks: number;
}

const DEFAULT_CHECK_TIMEOUT_MS = 20_000;
const DEFAULT_DC = 12;

interface PendingSettlement {
  resolve(outcome: RollOutcome): void;
  reject(error: RollError): void;
}

interface PendingCheck {
  clientId: string;
  dc: number;
  label: string;
  note: string | null;
  mode: RollMode;
  timer: ReturnType<typeof setTimeout>;
  /** Set when the orchestrator awaits the result; null for the M2 dev trigger. */
  settle: PendingSettlement | null;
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

  /**
   * Shared path for both the M2 dev trigger and the orchestrator's awaited
   * rolls. The bridge sends `rollCheck`, arms the timeout and either broadcasts
   * the verdict (dev trigger) or resolves the caller's promise (orchestrator).
   */
  const beginCheck = (
    clientId: string,
    spec: {
      actorId: string;
      kind: CheckKind;
      skill: SkillKey | null;
      ability: AbilityKey | null;
      dc: number;
      reason?: string | undefined;
      mode: RollMode;
    },
    settle: PendingSettlement | null,
  ): PendingCheck | null => {
    const dc = clampDc(spec.dc);
    const label =
      spec.skill !== null
        ? SKILL_LABELS_DE[spec.skill]
        : ABILITY_LABELS_DE[spec.ability as AbilityKey];
    const customReason = spec.reason?.trim() ?? "";
    const reason = customReason.length > 0 ? customReason : `${label} gegen SG ${dc}`;
    const requestId = `chk_${randomId()}`;

    const fail = (kind: RollFailure, text: string): void => {
      if (settle !== null) {
        settle.reject(new RollError(kind, text));
      } else {
        notice(text, clientId);
      }
    };

    const timer = setTimeout(() => {
      pending.delete(requestId);
      logger.warn(`Check ${requestId} timed out after ${timeoutMs} ms`);
      fail("timeout", `Wurfergebnis für ${label} nicht erhalten (Zeitüberschreitung).`);
    }, timeoutMs);
    timer.unref?.();

    pending.set(requestId, {
      clientId,
      dc,
      label,
      note: customReason.length > 0 ? customReason : null,
      mode: spec.mode,
      timer,
      settle,
    });

    const delivered = transport.sendTo(clientId, {
      type: "rollCheck",
      requestId,
      actorId: spec.actorId,
      kind: spec.kind,
      skill: spec.skill,
      ability: spec.ability,
      dc,
      reason,
      mode: spec.mode,
    });

    if (!delivered) {
      clearTimeout(timer);
      pending.delete(requestId);
      fail("delivery", "Foundry ist nicht mehr verbunden, Check abgebrochen.");
      return null;
    }

    logger.info(`Requested ${label} check (DC ${dc}) from ${clientId}`);
    return pending.get(requestId) ?? null;
  };

  const handleRequestCheck = (clientId: string, message: RequestCheckMessage): void => {
    if (pc === null) {
      notice("Kein Charakter importiert. Bitte zuerst den PC importieren.", clientId);
      return;
    }

    const skill: SkillKey | null = message.kind === "skill" ? (message.skill ?? null) : null;
    const ability: AbilityKey | null =
      message.kind === "ability" ? (message.ability ?? null) : null;

    if (skill === null && ability === null) {
      notice("Check ohne Skill oder Attribut angefordert.", clientId);
      return;
    }

    beginCheck(
      clientId,
      {
        actorId: pc.foundryActorId,
        kind: message.kind,
        skill,
        ability,
        dc: message.dc ?? defaultDc,
        reason: message.reason,
        mode: "normal",
      },
      null,
    );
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

    if (message.mode !== check.mode) {
      logger.warn(
        `Check ${message.requestId} was asked as ${check.mode} but Foundry reported ${message.mode}`,
      );
    }

    const success = message.total >= check.dc;
    const label = success ? "Erfolg" : "Misserfolg";
    const outcome: RollOutcome = {
      requestId: message.requestId,
      dc: check.dc,
      label: check.label,
      mode: message.mode,
      total: message.total,
      die: message.die,
      dice: message.dice,
      modifier: message.modifier,
      formula: message.formula,
      messageId: message.messageId,
      success,
    };
    logger.info(`Check ${check.label}: ${message.total} vs DC ${check.dc} -> ${label}`);

    if (check.settle !== null) {
      check.settle.resolve(outcome);
      return;
    }

    transport.broadcast({
      type: "postChat",
      messages: [buildCheckDelivery(outcome, check.note)],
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
    if (check.settle !== null) {
      check.settle.reject(new RollError("foundry", message.message));
      return;
    }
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

        case "playerAction":
        case "startScene":
          // Handled by the orchestrator, not the bridge.
          return;

        case "hello":
        case "ping":
          // Handled by the hub itself.
          return;
      }
    },

    requestRoll(clientId, request) {
      if (pc === null) {
        return Promise.reject(
          new RollError("foundry", "Kein Charakter importiert. Bitte zuerst den PC importieren."),
        );
      }

      const skill: SkillKey | null = request.kind === "skill" ? (request.skill ?? null) : null;
      const ability: AbilityKey | null =
        request.kind === "ability" ? (request.ability ?? null) : null;

      if (skill === null && ability === null) {
        return Promise.reject(new RollError("foundry", "Check ohne Skill oder Attribut."));
      }

      const actorId = pc.foundryActorId;
      return new Promise<RollOutcome>((resolve, reject) => {
        beginCheck(
          clientId,
          {
            actorId,
            kind: request.kind,
            skill,
            ability,
            dc: request.dc,
            reason: request.reason,
            mode: request.mode,
          },
          { resolve, reject },
        );
      });
    },

    onDisconnect(clientId) {
      for (const [requestId, check] of pending) {
        if (check.clientId === clientId) {
          clearTimeout(check.timer);
          pending.delete(requestId);
          check.settle?.reject(
            new RollError("disconnected", "Foundry hat die Verbindung getrennt."),
          );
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
