import {
  parseComposerInput,
  resolveComposerTargets,
  type ChatDelivery,
  type Npc,
  type Scene,
  type SceneNpc,
  type SceneStateMessage,
  type ServerMessage,
} from "@virtual-dm/shared";

import {
  AdventureParseError,
  parseAdventure,
  resolvePcReferences,
  type ParsedAdventure,
} from "../adventure/parser";
import { RollError, type ImportedPc, type RollOutcome, type RollRequest } from "../bridge";
import { LlmError } from "../llm/errors";
import { buildOocPrompt, buildSystemPrompt } from "../llm/prompt";
import { generateTurn, type TurnGeneration } from "../llm/turn";
import type { LlmAdapter, LlmMessage } from "../llm/types";
import { silentLogger, type Logger } from "../logger";
import {
  buildOocBriefing,
  buildTurnBriefing,
  collectSceneFacts,
  type TurnHistoryEntry,
} from "./context";
import {
  acceptTurn,
  buildCheckDelivery,
  buildSpeechDelivery,
  buildTurnDeliveries,
  formatCheckOutcome,
  type AcceptedTurn,
} from "./turn";

const HISTORY_WINDOW = 6;
const CHAT_BATCH_SIZE = 10;

export interface OrchestratorTransport {
  sendTo(clientId: string, message: ServerMessage): boolean;
  broadcast(message: ServerMessage): number;
}

export interface OrchestratorOptions {
  adapter: LlmAdapter;
  transport: OrchestratorTransport;
  /** The imported PC, if any. Read lazily so re-imports are picked up. */
  getPc(): ImportedPc | null;
  /** Ask Foundry to roll. The bridge owns dice and success. */
  requestRoll(clientId: string, request: RollRequest): Promise<RollOutcome>;
  /** Read the campaign's adventure.md. */
  readAdventure(): Promise<string | null>;
  /** Optional JSONL sink for actions and turns. */
  appendLog?(entry: Record<string, unknown>): Promise<unknown>;
  logger?: Logger;
  language?: string;
}

export interface Orchestrator {
  /** Parse the adventure. Never throws; failures become notices on the next turn. */
  load(): Promise<void>;
  startScene(clientId: string): void;
  handleAction(clientId: string, text: string): void;
  /** Send the current scene + present NPCs to one client or to everyone. */
  sendSceneState(clientId?: string): void;
  /** Wait for in-flight turns (tests and graceful shutdown). */
  idle(): Promise<void>;
  readonly loaded: boolean;
}

interface ReadyState {
  status: "ready";
  adventure: ParsedAdventure;
  sceneId: string;
}

interface FailedState {
  status: "missing" | "error";
  detail: string;
}

type LoadState = ReadyState | FailedState;

/**
 * The turn loop: player action -> context -> model -> validate -> chat.
 *
 * M5 deliberately stops before the second model pass. When the model proposes a
 * check, the narration is posted first, Foundry rolls, and the deterministic
 * verdict is appended. M6 replaces that with the two-pass flow and the full
 * context builder.
 */
export function createOrchestrator(options: OrchestratorOptions): Orchestrator {
  const { adapter, transport } = options;
  const logger = options.logger ?? silentLogger;
  const language = options.language ?? "de";

  let state: LoadState = {
    status: "missing",
    detail: "Kein Abenteuer geladen. Lege adventure.md in der Kampagne an.",
  };
  let loadPromise: Promise<void> | null = null;
  let history: TurnHistoryEntry[] = [];
  let historyPcId: string | null = null;

  const running = new Set<Promise<void>>();
  const busy = new Set<string>();

  const notice = (text: string, clientId?: string): void => {
    if (clientId !== undefined) {
      transport.sendTo(clientId, { type: "notice", text });
      return;
    }
    transport.broadcast({ type: "notice", text });
  };

  /** Escape hatch around control-flow narrowing after `load()` mutates state. */
  const readState = (): LoadState => state;

  const postDeliveries = (deliveries: ChatDelivery[]): void => {
    for (let index = 0; index < deliveries.length; index += CHAT_BATCH_SIZE) {
      transport.broadcast({
        type: "postChat",
        messages: deliveries.slice(index, index + CHAT_BATCH_SIZE),
      });
    }
  };

  const appendLog = async (entry: Record<string, unknown>): Promise<void> => {
    if (options.appendLog === undefined) {
      return;
    }
    try {
      await options.appendLog(entry);
    } catch (error) {
      logger.warn("Could not append the campaign log", error);
    }
  };

  const emptySceneState = (): SceneStateMessage => ({
    type: "sceneState",
    sceneId: null,
    title: null,
    presentNpcs: [],
  });

  const buildSceneState = (): SceneStateMessage => {
    const current = state;
    if (current.status !== "ready") {
      return emptySceneState();
    }

    const pc = options.getPc();
    const pcId = pc === null ? "pc-unimported" : pcDomainId(pc.foundryActorId);
    const adventure = resolvePcReferences(current.adventure, pcId);
    const scene = adventure.scenes.find((candidate) => candidate.id === current.sceneId);
    if (scene === undefined) {
      return emptySceneState();
    }

    const npcs: SceneNpc[] = presentNpcs(scene, adventure).map((npc) => ({
      id: npc.id,
      name: npc.name,
      occupation: npc.ogas.occupation,
      img: npc.img,
    }));
    return {
      type: "sceneState",
      sceneId: scene.id,
      title: scene.name,
      presentNpcs: npcs,
    };
  };

  const sendSceneState = (clientId?: string): void => {
    const message = buildSceneState();
    if (clientId === undefined) {
      transport.broadcast(message);
      return;
    }
    transport.sendTo(clientId, message);
  };

  const load = async (): Promise<void> => {
    let markdown: string | null;
    try {
      markdown = await options.readAdventure();
    } catch (error) {
      state = {
        status: "error",
        detail: `adventure.md konnte nicht gelesen werden: ${messageOf(error)}`,
      };
      logger.error(state.detail);
      return;
    }

    if (markdown === null) {
      state = {
        status: "missing",
        detail:
          "Kein Abenteuer geladen. Lege adventure.md in der Kampagne an " +
          "(z. B. campaigns/fluesterwald/adventure.md).",
      };
      logger.warn(state.detail);
      return;
    }

    try {
      const adventure = parseAdventure(markdown);
      if (!adventure.scenes.some((scene) => scene.id === adventure.meta.start)) {
        state = {
          status: "error",
          detail: `Die Startszene "${adventure.meta.start}" fehlt im Abenteuer.`,
        };
        logger.error(state.detail);
        return;
      }

      for (const warning of adventure.warnings) {
        logger.warn(`adventure.md line ${warning.line}: ${warning.message}`);
      }

      state = { status: "ready", adventure, sceneId: adventure.meta.start };
      history = [];
      historyPcId = null;
      logger.info(
        `Loaded adventure "${adventure.meta.title}" ` +
          `(${adventure.scenes.length} scenes, ${adventure.npcs.length} NPCs, ` +
          `${adventure.facts.length} facts, ${adventure.warnings.length} warnings)`,
      );
    } catch (error) {
      state = {
        status: "error",
        detail:
          error instanceof AdventureParseError
            ? `Abenteuer ungültig: ${error.message}`
            : `Abenteuer konnte nicht gelesen werden: ${messageOf(error)}`,
      };
      logger.error(state.detail);
    }
  };

  const ensureLoaded = async (clientId: string): Promise<ReadyState | null> => {
    if (state.status === "ready") {
      return state;
    }

    loadPromise ??= load().finally(() => {
      loadPromise = null;
    });
    await loadPromise;

    // `load()` mutates `state`; read it through the helper so the compiler does
    // not keep the narrow type from before the await.
    const current = readState();
    if (current.status !== "ready") {
      notice(current.detail, clientId);
      return null;
    }
    return current;
  };

  type TurnIntent =
    { kind: "action"; text: string } | { kind: "speech"; text: string; targetLabels: string[] };

  const turn = async (
    clientId: string,
    intent: TurnIntent | null,
    opening: boolean,
  ): Promise<void> => {
    const pc = options.getPc();
    if (pc === null) {
      notice("Kein Charakter importiert. Bitte zuerst den PC importieren.", clientId);
      return;
    }

    const loaded = await ensureLoaded(clientId);
    if (loaded === null) {
      return;
    }

    const pcId = pcDomainId(pc.foundryActorId);
    if (historyPcId !== pcId) {
      history = [];
      historyPcId = pcId;
    }

    const adventure = resolvePcReferences(loaded.adventure, pcId);
    const scene = adventure.scenes.find((candidate) => candidate.id === loaded.sceneId);
    if (scene === undefined) {
      notice(`Szene "${loaded.sceneId}" wurde nicht gefunden.`, clientId);
      return;
    }

    const npcs = presentNpcs(scene, adventure);
    if (opening) {
      sendSceneState();
    }

    let speech: { targets: Npc[]; text: string } | null = null;
    if (!opening && intent !== null && intent.kind === "speech") {
      const resolved = resolveComposerTargets(
        intent.targetLabels,
        npcs.map((npc) => ({ id: npc.id, name: npc.name })),
      );
      if (resolved.kind === "invalid") {
        notice(resolved.message, clientId);
        return;
      }

      const byId = new Map(npcs.map((npc) => [npc.id, npc]));
      const targets = resolved.targets
        .map((target) => byId.get(target.id))
        .filter((npc): npc is Npc => npc !== undefined);
      if (targets.length !== resolved.targets.length) {
        notice("Mindestens ein Adressat ist nicht mehr anwesend.", clientId);
        return;
      }
      speech = { targets, text: intent.text };
    }

    const actionText = opening ? null : (intent?.text ?? null);
    const facts = collectSceneFacts(npcs, adventure.facts);

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts,
      pcId,
      pc: pc.sheet,
      history,
      action: actionText,
      speech:
        speech === null
          ? null
          : { targetNames: speech.targets.map((npc) => npc.name), text: speech.text },
      opening,
    });

    if (opening) {
      await appendLog({ type: "sceneStart", clientId, sceneId: scene.id });
      notice("Der DM eröffnet die Szene …", clientId);
    } else if (speech !== null) {
      await appendLog({
        type: "speech",
        clientId,
        text: speech.text,
        targetNpcIds: speech.targets.map((npc) => npc.id),
      });
      postDeliveries([buildSpeechDelivery(pc.sheet, pc.foundryActorId, speech.text)]);
      notice("Der DM überlegt …", clientId);
    } else {
      await appendLog({ type: "playerAction", clientId, text: actionText ?? "" });
      notice("Der DM überlegt …", clientId);
    }

    const messages: LlmMessage[] = [{ role: "user", content: briefing }];
    const generation = await generateTurn(
      adapter,
      { system: buildSystemPrompt({ language }), messages, temperature: 0.7 },
      { logger },
    );

    if (generation.fallback) {
      logger.warn(`Turn fell back after ${generation.attempts} attempts`);
    }
    for (const error of generation.errors) {
      logger.warn(`Invalid model answer: ${error}`);
    }

    const accepted = acceptTurn(generation.turn, scene, npcs);
    for (const warning of accepted.warnings) {
      logger.warn(warning);
    }
    if (generation.turn.state != null) {
      logger.info("Model proposed state changes; applying them is M7 work.");
    }
    if (generation.turn.scene != null) {
      logger.info("Model proposed scene changes; applying them is M7 work.");
    }

    postDeliveries(buildTurnDeliveries(accepted));

    let outcome: RollOutcome | null = null;
    if (accepted.check !== null) {
      try {
        outcome = await options.requestRoll(clientId, {
          kind: accepted.check.kind,
          skill: accepted.check.skill,
          ability: accepted.check.ability,
          dc: accepted.check.dc,
          reason: accepted.check.reason,
        });
        postDeliveries([buildCheckDelivery(outcome)]);
      } catch (error) {
        logger.warn(`Roll for "${accepted.check.label}" failed`, error);
        notice(rollFailureMessage(error), clientId);
      }
    }

    const historyKind: TurnHistoryEntry["kind"] = opening
      ? "opening"
      : speech !== null
        ? "speech"
        : "action";
    history = [
      ...history,
      {
        kind: historyKind,
        action: speech?.text ?? actionText ?? "(opening)",
        ...(speech === null ? {} : { targets: speech.targets.map((npc) => npc.name) }),
        narration: accepted.narration,
        dialogue: accepted.dialogue.map((line) => ({ name: line.npc.name, text: line.text })),
        outcome: outcome === null ? null : formatCheckOutcome(outcome),
      },
    ].slice(-HISTORY_WINDOW);

    await appendLog({
      type: "turn",
      clientId,
      sceneId: scene.id,
      mode: opening ? "opening" : speech !== null ? "speech" : "action",
      action: actionText,
      speech:
        speech === null
          ? null
          : { text: speech.text, targetNpcIds: speech.targets.map((npc) => npc.id) },
      fallback: generation.fallback,
      attempts: generation.attempts,
      narration: accepted.narration,
      dialogue: accepted.dialogue.map((line) => ({ npcId: line.npc.id, text: line.text })),
      check: accepted.check,
      outcome: outcome === null ? null : formatCheckOutcome(outcome),
      usage: generation.completion.usage,
    });
  };

  /**
   * Out-of-character question: plain text, no turn JSON, no checks, no state,
   * no turn history and no DM-only material in the prompt.
   */
  const answerOoc = async (clientId: string, question: string): Promise<void> => {
    await appendLog({ type: "dmQuestion", clientId, text: question });
    notice("Der DM überlegt …", clientId);

    const pc = options.getPc();
    const current = state;
    let campaignTitle: string | null = null;
    let scene: Scene | null = null;
    let npcs: Npc[] = [];

    if (current.status === "ready") {
      campaignTitle = current.adventure.meta.title;
      const pcId = pc === null ? "pc-unimported" : pcDomainId(pc.foundryActorId);
      const adventure = resolvePcReferences(current.adventure, pcId);
      scene = adventure.scenes.find((candidate) => candidate.id === current.sceneId) ?? null;
      npcs = scene === null ? [] : presentNpcs(scene, adventure);
    }

    const briefing = buildOocBriefing({
      campaignTitle,
      scene,
      npcs,
      pc: pc?.sheet ?? null,
      question,
    });

    const completion = await adapter.complete({
      system: buildOocPrompt({ language }),
      messages: [{ role: "user", content: briefing }],
      temperature: 0.5,
    });

    const answer = completion.text.trim();
    const text =
      answer.length === 0 ? "Der Spielleiter hat gerade keine Antwort." : answer.slice(0, 8000);
    transport.sendTo(clientId, { type: "dmAnswer", text });
    await appendLog({ type: "dmAnswer", clientId, text, usage: completion.usage });
  };

  const start = (clientId: string, task: () => Promise<void>): void => {
    if (busy.has(clientId)) {
      notice("Der DM denkt noch über die letzte Aktion nach.", clientId);
      return;
    }

    busy.add(clientId);
    const runningTask = task()
      .catch((error) => {
        logger.error("Turn failed", error);
        notice(modelFailureMessage(error), clientId);
        void appendLog({ type: "error", clientId, message: messageOf(error) });
      })
      .finally(() => {
        busy.delete(clientId);
        running.delete(runningTask);
      });

    running.add(runningTask);
  };

  return {
    load,

    get loaded() {
      return state.status === "ready";
    },

    startScene(clientId) {
      start(clientId, () => turn(clientId, null, true));
    },

    sendSceneState,

    handleAction(clientId, text) {
      const input = text.trim();
      if (input.length === 0) {
        return;
      }

      const parsed = parseComposerInput(input);
      if (parsed.kind === "invalid") {
        notice(parsed.message, clientId);
        return;
      }
      if (parsed.kind === "dm") {
        start(clientId, () => answerOoc(clientId, parsed.text));
        return;
      }
      if (parsed.kind === "speech") {
        start(clientId, () =>
          turn(
            clientId,
            { kind: "speech", text: parsed.text, targetLabels: parsed.targets },
            false,
          ),
        );
        return;
      }
      start(clientId, () => turn(clientId, { kind: "action", text: parsed.text }, false));
    },

    async idle() {
      await Promise.allSettled([...running]);
    },
  };
}

function presentNpcs(scene: Scene, adventure: ParsedAdventure): Npc[] {
  return scene.presentNpcIds
    .map((id) => adventure.npcs.find((npc) => npc.id === id))
    .filter((npc): npc is Npc => npc !== undefined);
}

/** Stable campaign id for the imported character, used in relationship edges. */
export function pcDomainId(foundryActorId: string): string {
  const safe = foundryActorId.replace(/[^A-Za-z0-9._-]/g, "-");
  return `pc-${safe}`.slice(0, 128);
}

function rollFailureMessage(error: unknown): string {
  if (error instanceof RollError) {
    if (error.kind === "timeout") {
      return "Der Wurf kam nicht rechtzeitig zurück. Bitte erneut versuchen.";
    }
    if (error.kind === "disconnected") {
      return "Foundry hat die Verbindung getrennt, der Wurf wurde abgebrochen.";
    }
    return `Wurf fehlgeschlagen: ${error.message}`;
  }
  return `Wurf fehlgeschlagen: ${messageOf(error)}`;
}

function modelFailureMessage(error: unknown): string {
  if (error instanceof LlmError) {
    switch (error.kind) {
      case "rate_limit":
        return "Das Modell ist gerade ausgelastet. Bitte kurz warten und erneut versuchen.";
      case "auth":
        return "Das Modell verweigert die Anmeldung. Prüfe die OpenCode-Konfiguration.";
      case "model_not_found":
        return `Das Modell ist nicht verfügbar: ${error.message}`;
      case "cancelled":
        return "Die Anfrage an das Modell wurde abgebrochen.";
      default:
        return `Der DM konnte nicht antworten: ${error.message}`;
    }
  }
  return `Der DM konnte nicht antworten: ${messageOf(error)}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Re-exported so tests and the server wiring can build the same summary.
export type { TurnGeneration, AcceptedTurn };
