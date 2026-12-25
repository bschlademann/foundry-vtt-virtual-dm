import {
  applyMention,
  findActiveMention,
  isDmAlias,
  listMentionLabels,
  type ActiveMention,
  type CheckDecisionChoice,
  type CheckOfferMessage,
  type CombatActionKind,
  type CombatEncounter,
  type KnownNpc,
  type KnownQuestLink,
  type PublicRelationAttitude,
  type SceneNpc,
  type UpdateNpcJournalMessage,
} from "@virtual-dm/shared";

import type { ActorOption } from "./actor";
import type { ConnectionState } from "./socket";

export interface PanelView {
  state: ConnectionState;
  detail?: string;
  url: string;
  latencyMs: number | null;
  actors: ActorOption[];
  selectedActorId: string;
  pcLabel: string | null;
  sceneTitle: string | null;
  sceneLocationName?: string | null;
  sceneDiscoveries?: string[];
  sceneNpcs: SceneNpc[];
  knownNpcs: KnownNpc[];
  questCatalog: KnownQuestLink[];
  combat: CombatEncounter | null;
  myCombatantId: string | null;
}

export interface PanelHandlers {
  connect(): void;
  disconnect(): void;
  /** Returns false when the line was rejected and must stay in the input. */
  send(text: string): boolean;
  importActor(actorId: string): void;
  requestCheck(): void;
  startScene(): void;
  /** Returns false when the decision could not be sent. */
  checkDecision(requestId: string, choice: CheckDecisionChoice): boolean;
  saveNpcNote?(npcId: string, note: string): void;
  saveNpcJournal?(edit: Omit<UpdateNpcJournalMessage, "type">): void;
  combatAction?(action: {
    encounterId: string;
    action: CombatActionKind;
    attackId?: string;
    targetId?: string;
  }): void;
}

const STATE_LABELS: Record<ConnectionState, string> = {
  disconnected: "Getrennt",
  connecting: "Verbinde …",
  reconnecting: "Neuverbindung …",
  connected: "Verbunden",
};

const MAX_LOG_ENTRIES = 100;

/**
 * Speaker palette for the dark log background. Every colour stays above a 4.5:1
 * contrast ratio against `--vdm-log-bg`, so long narration remains readable.
 */
const SPEAKER_COLORS = [
  "#f2b880",
  "#8fc9ff",
  "#93e6a0",
  "#f3a0d0",
  "#c9b3ff",
  "#f5dc7a",
  "#7fe0d2",
  "#ff9b93",
  "#b9c8ff",
  "#e0b98f",
] as const;

const FIXED_SPEAKER_COLORS: Record<string, string> = {
  Spielleiter: "#f5dc7a",
  Du: "#8fc9ff",
};

interface LogEntry {
  time: string;
  text: string;
  speaker?: string;
}

interface MentionOption {
  kind: "npc" | "dm";
  id: string;
  name: string;
  occupation: string;
  img: string | null;
}

const EMPTY_VIEW: PanelView = {
  state: "disconnected",
  url: "",
  latencyMs: null,
  actors: [],
  selectedActorId: "",
  pcLabel: null,
  sceneTitle: null,
  sceneLocationName: null,
  sceneDiscoveries: [],
  sceneNpcs: [],
  knownNpcs: [],
  questCatalog: [],
  combat: null,
  myCombatantId: null,
};

const DM_OPTION: MentionOption = {
  kind: "dm",
  id: "dm",
  name: "Spielleiter (OOC)",
  occupation: "Regel- und Hintergrundfrage",
  img: null,
};

/**
 * The in-Foundry chat panel for the virtual DM.
 *
 * Connection status, PC import, scene start, a server-triggered test check and
 * the event log. The input understands the shared `@` grammar: `@Name` speaks
 * to a present NPC, `@DM` asks an out-of-character question, and a line without
 * a leading mention is a normal action.
 */
export class VirtualDmPanel extends foundry.applications.api.ApplicationV2 {
  static override DEFAULT_OPTIONS = {
    id: "virtual-dm-panel",
    classes: ["virtual-dm"],
    window: {
      title: "Virtual DM",
      icon: "fa-solid fa-dragon",
      resizable: true,
    },
    position: {
      width: 480,
      height: 620,
    },
  };

  #view: PanelView = EMPTY_VIEW;
  #log: LogEntry[] = [];
  #handlers: Partial<PanelHandlers> = {};

  #activeMention: ActiveMention | null = null;
  #mentionOptions: MentionOption[] = [];
  #mentionIndex = 0;

  #offer: CheckOfferMessage | null = null;
  #speakerColors = new Map<string, string>();
  #colorIndex = 0;

  #tab: "log" | "npcs" = "log";
  #selectedNpcId: string | null = null;

  setHandlers(handlers: Partial<PanelHandlers>): void {
    this.#handlers = handlers;
  }

  update(view: PanelView): void {
    this.#view = view;
    if (this.rendered) {
      void this.render();
    }
  }

  setCheckOffer(offer: CheckOfferMessage): void {
    this.#offer = offer;
    if (this.rendered) {
      void this.render();
    }
  }

  clearCheckOffer(requestId?: string): void {
    if (requestId !== undefined && this.#offer?.requestId !== requestId) {
      return;
    }
    this.#offer = null;
    if (this.rendered) {
      void this.render();
    }
  }

  appendLog(text: string, speaker?: string): void {
    const time = new Date().toLocaleTimeString("de-DE", { hour12: false });
    this.#log = [
      ...this.#log.slice(-(MAX_LOG_ENTRIES - 1)),
      speaker === undefined ? { time, text } : { time, text, speaker },
    ];
    if (this.rendered) {
      void this.render();
    }
  }

  protected override async _renderHTML(): Promise<string> {
    return this.#buildHtml();
  }

  protected override _replaceHTML(result: unknown, content: HTMLElement): void {
    const activeElement = content.ownerDocument.activeElement;
    const hadFocus = activeElement instanceof HTMLInputElement && content.contains(activeElement);

    const previousInput =
      content.querySelector<HTMLInputElement>("input[name='action']")?.value ?? "";
    const previousActor = content.querySelector<HTMLSelectElement>("select[name='actor']")?.value;

    content.innerHTML = String(result);
    this.#hideMentions();

    if (previousActor !== undefined && previousActor.length > 0) {
      const select = content.querySelector<HTMLSelectElement>("select[name='actor']");
      if (select) {
        select.value = previousActor;
      }
    }

    const nextInput = content.querySelector<HTMLInputElement>("input[name='action']");
    if (nextInput) {
      nextInput.value = previousInput;
      if (hadFocus) {
        nextInput.focus();
      }
    }
  }

  protected override _onRender(): void {
    const root = this.element;

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='connect']")
      ?.addEventListener("click", () => this.#handlers.connect?.());

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='disconnect']")
      ?.addEventListener("click", () => this.#handlers.disconnect?.());

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='import']")
      ?.addEventListener("click", () => {
        const select = root.querySelector<HTMLSelectElement>("select[name='actor']");
        const actorId = select?.value ?? "";
        if (actorId.length > 0) {
          this.#handlers.importActor?.(actorId);
        }
      });

    root.querySelectorAll<HTMLButtonElement>("[data-vdm-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        const tab = button.dataset.vdmTab;
        if (tab === "log" || tab === "npcs") {
          this.#tab = tab;
          if (this.rendered) {
            void this.render();
          }
        }
      });
    });

    root.querySelectorAll<HTMLElement>("[data-vdm-npc], [data-vdm-npc-name]").forEach((element) => {
      element.addEventListener("click", () => {
        const npcId =
          element.dataset.vdmNpc ??
          this.#view.knownNpcs.find((candidate) => candidate.name === element.dataset.vdmNpcName)?.id ??
          null;
        if (npcId === null) return;
        this.#selectedNpcId = npcId;
        this.#tab = "npcs";
        if (this.rendered) {
          void this.render();
        }
      });
    });

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='journal-back']")
      ?.addEventListener("click", () => {
        this.#selectedNpcId = null;
        if (this.rendered) {
          void this.render();
        }
      });

    root.querySelector<HTMLButtonElement>("[data-vdm-action='save-note']")?.addEventListener("click", (event) => {
      const btn = event.currentTarget as HTMLButtonElement;
      const npcId = btn.dataset.vdmNoteId;
      if (!npcId) return;
      const ta = root.querySelector<HTMLTextAreaElement>(`textarea[data-vdm-note="${CSS.escape(npcId)}"]`);
      this.#handlers.saveNpcNote?.(npcId, ta?.value ?? "");
      this.appendLog("Notiz gespeichert.");
    });

    root.querySelector<HTMLButtonElement>("[data-vdm-action='save-journal']")?.addEventListener("click", (event) => {
      const btn = event.currentTarget as HTMLButtonElement;
      const npcId = btn.dataset.vdmJournalId;
      if (!npcId) return;
      const byName = new Map<string, string>();
      for (const npc of this.#view.knownNpcs) {
        byName.set(npc.name.toLocaleLowerCase("de"), npc.id);
      }
      if (this.#view.pcLabel) {
        byName.set(this.#view.pcLabel.toLocaleLowerCase("de"), "pc");
      }
      const relText = root.querySelector<HTMLTextAreaElement>(`textarea[data-vdm-rel="${CSS.escape(npcId)}"]`)?.value ?? "";
      const relations: Array<{ targetNpcId: string; label: string; attitude: PublicRelationAttitude }> = [];
      const unresolved: string[] = [];
      for (const raw of relText.split("\n")) {
        const line = raw.trim();
        if (line.length === 0) continue;
        const match = /^(.+?):\s*(.+)$/.exec(line);
        if (!match) {
          unresolved.push(line);
          continue;
        }
        const targetNpcId = byName.get(match[1]?.trim().toLocaleLowerCase("de") ?? "");
        if (!targetNpcId) {
          unresolved.push(match[1]?.trim() ?? line);
          continue;
        }
        relations.push({ targetNpcId, label: match[2]?.trim() ?? "", attitude: "unknown" });
      }
      if (unresolved.length > 0) {
        this.appendLog(`Unbekannte Beziehungsziele ignoriert: ${unresolved.join(", ")}`);
      }

      const knowText = root.querySelector<HTMLTextAreaElement>(`textarea[data-vdm-know="${CSS.escape(npcId)}"]`)?.value ?? "";
      const knowledge = knowText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const questIds = Array.from(
        root.querySelectorAll<HTMLInputElement>(`input[data-vdm-quest="${CSS.escape(npcId)}"]:checked`),
      ).map((input) => input.value);

      this.#handlers.saveNpcJournal?.({ npcId, relations, knowledge, questIds });
      this.appendLog("Journal gespeichert.");
    });

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='check']")
      ?.addEventListener("click", () => this.#handlers.requestCheck?.());

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='scene']")
      ?.addEventListener("click", () => this.#handlers.startScene?.());

    root.querySelectorAll<HTMLButtonElement>("[data-vdm-combat]").forEach((button) => {
      button.addEventListener("click", () => {
        const action = button.dataset.vdmCombat as CombatActionKind | undefined;
        const encounter = this.#view.combat;
        if (action === undefined || encounter === null) {
          return;
        }
        const attackId =
          action === "attack"
            ? root.querySelector<HTMLSelectElement>("select[name='combatAttack']")?.value
            : undefined;
        const targetId =
          action === "attack"
            ? root.querySelector<HTMLSelectElement>("select[name='combatTarget']")?.value
            : undefined;
        this.#handlers.combatAction?.({
          encounterId: encounter.id,
          action,
          ...(attackId ? { attackId } : {}),
          ...(targetId ? { targetId } : {}),
        });
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-vdm-check-choice]").forEach((button) => {
      button.addEventListener("click", () => {
        const choice = button.dataset.vdmCheckChoice as CheckDecisionChoice | undefined;
        const offer = this.#offer;
        if (choice === undefined || offer === null) {
          return;
        }
        const sent = this.#handlers.checkDecision?.(offer.requestId, choice) ?? false;
        if (sent) {
          this.clearCheckOffer(offer.requestId);
        }
      });
    });

    const input = root.querySelector<HTMLInputElement>("input[name='action']");
    const mentions = root.querySelector<HTMLElement>(".vdm-mentions");

    input?.addEventListener("input", () => this.#updateMentions());
    input?.addEventListener("click", () => this.#updateMentions());
    input?.addEventListener("keyup", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        this.#updateMentions();
      }
    });
    input?.addEventListener("keydown", (event) => this.#onInputKeyDown(event));

    mentions?.addEventListener("mousedown", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }
      const button = target.closest<HTMLButtonElement>("[data-vdm-mention-index]");
      if (!button) {
        return;
      }
      event.preventDefault();
      const index = Number(button.dataset.vdmMentionIndex ?? "-1");
      this.#chooseMention(index, false);
    });

    root.querySelector<HTMLFormElement>("form.vdm-input")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const field = root.querySelector<HTMLInputElement>("input[name='action']");
      const text = field?.value.trim() ?? "";
      if (text.length === 0) {
        return;
      }

      this.#hideMentions();
      const accepted = this.#handlers.send?.(text) ?? false;
      if (accepted && field) {
        field.value = "";
      }
    });

    const log = root.querySelector<HTMLElement>(".vdm-log");
    if (log) {
      log.scrollTop = log.scrollHeight;
    }
  }

  #onInputKeyDown(event: KeyboardEvent): void {
    const mentions = this.element?.querySelector<HTMLElement>(".vdm-mentions");
    if (!mentions || mentions.hidden) {
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      this.#moveMention(event.key === "ArrowDown" ? 1 : -1);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      this.#hideMentions();
      return;
    }

    if (event.key === "Tab" || event.key === "Enter") {
      if (this.#mentionOptions.length > 0) {
        event.preventDefault();
        this.#chooseMention(this.#mentionIndex, false);
      } else if (event.key === "Tab") {
        this.#hideMentions();
      }
      return;
    }

    if (event.key === "," && this.#mentionOptions.length > 0) {
      event.preventDefault();
      this.#chooseMention(this.#mentionIndex, true);
    }
  }

  #updateMentions(): void {
    const input = this.element?.querySelector<HTMLInputElement>("input[name='action']");
    const mentions = this.element?.querySelector<HTMLElement>(".vdm-mentions");
    if (!input || !mentions) {
      return;
    }

    const active = findActiveMention(input.value, input.selectionStart ?? input.value.length);
    if (active === null) {
      this.#hideMentions();
      return;
    }

    const selected = listMentionLabels(input.value.slice(0, active.start));
    const options = this.#buildMentionOptions(active.query, selected);

    this.#activeMention = active;
    this.#mentionOptions = options;
    this.#mentionIndex = Math.max(0, Math.min(this.#mentionIndex, options.length - 1));
    this.#renderMentions(mentions, options, active);
  }

  #buildMentionOptions(query: string, selected: string[]): MentionOption[] {
    const chosen = new Set(selected.map((label) => label.toLowerCase()));
    const normalized = query.trim().toLowerCase();
    const hasNpcSelected = this.#view.sceneNpcs.some(
      (npc) => chosen.has(npc.name.toLowerCase()) || chosen.has(npc.id.toLowerCase()),
    );
    const dmSelected = selected.some(isDmAlias);

    // `@DM` is exclusive: mixing OOC with NPC speech is rejected.
    const npcs = dmSelected
      ? []
      : this.#view.sceneNpcs
          .filter((npc) => !chosen.has(npc.name.toLowerCase()) && !chosen.has(npc.id.toLowerCase()))
          .filter((npc) => {
            if (normalized.length === 0) {
              return true;
            }
            return `${npc.name} ${npc.id} ${npc.occupation}`.toLowerCase().includes(normalized);
          })
          .map<MentionOption>((npc) => ({
            kind: "npc",
            id: npc.id,
            name: npc.name,
            occupation: npc.occupation,
            img: npc.img,
          }));

    const dmMatches =
      normalized.length === 0 ||
      ["dm", "sl", "spielleiter"].some((alias) => alias.startsWith(normalized));
    if (!dmSelected && !hasNpcSelected && dmMatches) {
      npcs.push(DM_OPTION);
    }

    return npcs;
  }

  #renderMentions(container: HTMLElement, options: MentionOption[], active: ActiveMention): void {
    container.hidden = false;

    if (options.length === 0) {
      const text =
        this.#view.sceneNpcs.length === 0
          ? "Szene eröffnen, um NPCs anzusprechen."
          : active.query.length > 0
            ? "Kein Treffer."
            : "Keine weiteren Adressaten.";
      container.innerHTML = `<div class="vdm-mention-empty">${escapeHtml(text)}</div>`;
      return;
    }

    container.innerHTML = options
      .map((option, index) => {
        const selected = index === this.#mentionIndex ? " is-active" : "";
        const portrait =
          option.kind === "dm"
            ? `<span class="vdm-mention-icon"><i class="fa-solid fa-dice-d20"></i></span>`
            : option.img !== null
              ? `<img class="vdm-mention-img" src="${escapeHtml(option.img)}" alt="" />`
              : `<span class="vdm-mention-icon">${escapeHtml(option.name.slice(0, 1))}</span>`;
        return `<button type="button" class="vdm-mention${selected}" data-vdm-mention-index="${index}">
          ${portrait}
          <span class="vdm-mention-name">${escapeHtml(option.name)}</span>
          <span class="vdm-mention-meta">${escapeHtml(option.occupation)}</span>
        </button>`;
      })
      .join("");
  }

  #chooseMention(index: number, chain: boolean): void {
    const input = this.element?.querySelector<HTMLInputElement>("input[name='action']");
    const active = this.#activeMention;
    const option = this.#mentionOptions[index];
    if (!input || active === null || option === undefined) {
      return;
    }

    const edit = applyMention(input.value, active, option.kind === "dm" ? "DM" : option.name, {
      chain: chain && option.kind === "npc",
    });
    input.value = edit.text;
    input.focus();
    input.setSelectionRange(edit.caret, edit.caret);
    this.#mentionIndex = 0;
    this.#updateMentions();
  }

  #moveMention(delta: number): void {
    if (this.#mentionOptions.length === 0) {
      return;
    }
    this.#mentionIndex =
      (this.#mentionIndex + delta + this.#mentionOptions.length) % this.#mentionOptions.length;
    const mentions = this.element?.querySelector<HTMLElement>(".vdm-mentions");
    if (mentions && this.#activeMention !== null) {
      this.#renderMentions(mentions, this.#mentionOptions, this.#activeMention);
    }
  }

  #hideMentions(): void {
    this.#activeMention = null;
    this.#mentionOptions = [];
    this.#mentionIndex = 0;
    const mentions = this.element?.querySelector<HTMLElement>(".vdm-mentions");
    if (mentions) {
      mentions.hidden = true;
      mentions.innerHTML = "";
    }
  }

  #colorFor(speaker: string): string {
    const existing = this.#speakerColors.get(speaker);
    if (existing !== undefined) {
      return existing;
    }

    const fixed = FIXED_SPEAKER_COLORS[speaker];
    const color = fixed ?? SPEAKER_COLORS[this.#colorIndex++ % SPEAKER_COLORS.length] ?? "#e7e7e7";
    this.#speakerColors.set(speaker, color);
    return color;
  }

  /** Wrap known NPC names inside narration text with hover/click affordances. */
  #linkKnownNames(text: string): string {
    const names = this.#view.knownNpcs
      .map((npc) => ({ id: npc.id, name: npc.name }))
      .filter((entry) => entry.name.length > 1)
      .sort((a, b) => b.name.length - a.name.length);
    if (names.length === 0) return escapeHtml(text);

    const pattern = new RegExp(
      names.map((entry) => entry.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
      "g",
    );
    let result = "";
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      result += escapeHtml(text.slice(last, index));
      const matched = match[0];
      const entry = names.find((candidate) => candidate.name === matched);
      result += entry ? this.#nameSpan(matched, entry.id) : escapeHtml(matched);
      last = index + matched.length;
    }
    return result + escapeHtml(text.slice(last));
  }

  /** Name with a hover tooltip and a click-through to the NPC tab. */
  #nameSpan(name: string, npcId?: string): string {
    const info = this.#npcInfo(name);
    const id = npcId ?? this.#view.knownNpcs.find((candidate) => candidate.name === name)?.id;
    const attrs = [
      "class=\"vdm-name-hover\"",
      id ? `data-vdm-npc="${escapeHtml(id)}"` : "",
      info ? `title="${escapeHtml(info)}"` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `<span ${attrs}>${escapeHtml(name)}</span>`;
  }

  #npcInfo(speaker: string): string | null {
    const npc = this.#view.knownNpcs.find((candidate) => candidate.name === speaker);
    if (!npc) return null;
    const parts: string[] = [];
    if (npc.occupation) parts.push(npc.occupation);
    if (npc.appearance) parts.push(npc.appearance);
    if (npc.isStub) parts.push("(nur erwähnt)");
    const relations = npc.relations.slice(0, 4).map((r) => `${r.label}: ${r.targetName}`);
    if (relations.length > 0) parts.push(`Beziehungen: ${relations.join(", ")}`);
    if (npc.knowledge.length > 0) parts.push(`Bekannt: ${npc.knowledge.slice(-2).map((k) => k.text).join(" | ")}`);
    return parts.join(" — ") || null;
  }

  #buildOfferHtml(): string {
    const offer = this.#offer;
    if (offer === null) {
      return "";
    }

    const reason =
      offer.reason.trim().length > 0
        ? `<div class="vdm-offer-reason">${escapeHtml(offer.reason)}</div>`
        : "";

    const modeLabel =
      offer.mode === "advantage"
        ? "Vorteil (DM)"
        : offer.mode === "disadvantage"
          ? "Nachteil (DM)"
          : "Normal (DM)";

    return `
      <div class="vdm-offer" role="group" aria-label="Check-Angebot">
        <div class="vdm-offer-head">
          <strong>${escapeHtml(offer.label)}</strong>
          <span>gegen SG ${offer.dc} · ${modeLabel}</span>
        </div>
        ${reason}
        <div class="vdm-offer-buttons">
          <button type="button" data-vdm-check-choice="roll">Würfeln</button>
          <button type="button" class="vdm-offer-cancel" data-vdm-check-choice="cancel">Abbrechen</button>
        </div>
        <div class="vdm-offer-hint">Der Modus wird vom Spielleiter festgelegt.</div>
      </div>
    `;
  }

  #buildCombatHtml(): string {
    const combat = this.#view.combat;
    if (combat === null || combat.status !== "active") {
      return "";
    }

    const byId = new Map(combat.combatants.map((combatant) => [combatant.id, combatant]));
    const orderItems = combat.order
      .map((id, index) => {
        const combatant = byId.get(id);
        if (combatant === undefined) return "";
        const active = index === combat.activeIndex ? " vdm-combat-active" : "";
        const down = combatant.hp <= 0 ? " vdm-combat-down" : "";
        const conditions = combatant.conditions.join(", ");
        return `<li class="${active.trim()}${down}"><span>${escapeHtml(combatant.name)}</span><span>TP ${combatant.hp}/${combatant.maxHp}${conditions ? ` · ${escapeHtml(conditions)}` : ""}</span></li>`;
      })
      .join("");

    const active = byId.get(combat.order[combat.activeIndex] ?? "") ?? null;
    const myTurn = active !== null && active.id === this.#view.myCombatantId;
    const targets = combat.combatants
      .filter((combatant) => combatant.side === "enemy" && combatant.hp > 0)
      .map(
        (combatant) =>
          `<option value="${escapeHtml(combatant.id)}">${escapeHtml(combatant.name)} (TP ${combatant.hp}/${combatant.maxHp})</option>`,
      )
      .join("");
    const attacks = (active?.attacks ?? [])
      .map(
        (attack) =>
          `<option value="${escapeHtml(attack.id)}">${escapeHtml(attack.name)} (+${attack.toHit}, ${escapeHtml(attack.damage)})</option>`,
      )
      .join("");

    const controls = myTurn
      ? `<div class="vdm-combat-controls">
           <select name="combatAttack" aria-label="Angriff">${attacks || `<option value="">Kein Angriff</option>`}</select>
           <select name="combatTarget" aria-label="Ziel">${targets || `<option value="">Kein Ziel</option>`}</select>
           <div class="vdm-combat-buttons">
             <button type="button" data-vdm-combat="attack" ${attacks && targets ? "" : "disabled"}>Angreifen</button>
             <button type="button" data-vdm-combat="dodge">Ausweichen</button>
             <button type="button" data-vdm-combat="flee">Fliehen</button>
             <button type="button" data-vdm-combat="endTurn">Zug beenden</button>
           </div>
         </div>`
      : `<div class="vdm-combat-wait">${active ? escapeHtml(active.name) : "Kampf"} ist am Zug …</div>`;

    return `
      <div class="vdm-combat" role="group" aria-label="Kampf">
        <div class="vdm-combat-head"><strong>Kampf · Runde ${combat.round}</strong><span>Server-gewürfelt</span></div>
        <ol class="vdm-combat-order">${orderItems}</ol>
        ${controls}
      </div>
    `;
  }

  #buildJournalHtml(knownNpcs: KnownNpc[]): string {
    const selected = knownNpcs.find((npc) => npc.id === this.#selectedNpcId) ?? null;
    if (selected !== null) {
      const aliases = selected.aliases.length > 0
        ? `<p><strong>Auch genannt:</strong> ${selected.aliases.map((alias) => escapeHtml(alias)).join(", ")}</p>`
        : "";
      const occupation = selected.occupation
        ? `<p class="vdm-journal-meta">${escapeHtml(selected.occupation)}</p>`
        : "";
      const appearance = selected.appearance.length > 0
        ? `<p>${escapeHtml(selected.appearance)}</p>`
        : `<p class="vdm-journal-empty">Noch nicht beschrieben.</p>`;
      const relations = selected.relations.length > 0
        ? selected.relations.map((rel) => `<li>${escapeHtml(rel.label)}: <strong>${escapeHtml(rel.targetName)}</strong> ${sourceBadge(rel.source)} <small>(${escapeHtml(rel.attitude)})</small></li>`).join("")
        : `<li class="vdm-journal-empty">Keine öffentlich bekannten Beziehungen.</li>`;
      const knowledge = selected.knowledge.length > 0
        ? selected.knowledge.map((entry) => `<li>${escapeHtml(entry.text)} ${sourceBadge(entry.source)} <small>${escapeHtml(formatSeen(entry.at, entry.sceneId))}</small></li>`).join("")
        : `<li class="vdm-journal-empty">Noch nichts öffentlich bekannt.</li>`;
      const playerRelations = selected.relations
        .filter((rel) => rel.source === "player")
        .map((rel) => `${rel.targetName}: ${rel.label}`)
        .join("\n");
      const playerKnowledge = selected.knowledge
        .filter((entry) => entry.source === "player")
        .map((entry) => entry.text)
        .join("\n");
      const linkedQuests = new Map(selected.quests.map((quest) => [quest.id, quest.source]));
      const quests = this.#view.questCatalog.length > 0
        ? this.#view.questCatalog.map((quest) => {
            const source = linkedQuests.get(quest.id);
            const locked = source !== undefined && source !== "player";
            return `<li><label><input type="checkbox" data-vdm-quest="${escapeHtml(selected.id)}" value="${escapeHtml(quest.id)}"${source !== undefined ? " checked" : ""}${locked ? " disabled" : ""} /> ${escapeHtml(quest.title)} <small>(${escapeHtml(quest.status)})</small> ${source ? sourceBadge(source) : ""}</label></li>`;
          }).join("")
        : `<li class="vdm-journal-empty">Keine Quests verfügbar.</li>`;
      const stub = selected.isStub ? `<p class="vdm-journal-empty"><em>Nur erwähnt (noch nicht persönlich getroffen).</em></p>` : "";

      return `
        <div class="vdm-journal vdm-journal--detail">
          <div class="vdm-journal-head">
            <button type="button" data-vdm-action="journal-back">← Zurück</button>
            <strong>${escapeHtml(selected.name)}</strong>
          </div>
          ${selected.img ? `<img class="vdm-journal-img" src="${escapeHtml(selected.img)}" alt="" />` : ""}
          ${occupation}
          ${stub}
          ${appearance}
          ${aliases}
          ${selected.isStub ? "" : `<p><strong>Erste Begegnung:</strong> ${escapeHtml(formatSeen(selected.firstSeenAt, selected.firstSeenScene))}</p>`}
          ${selected.isStub ? "" : `<p><strong>Zuletzt gesehen:</strong> ${escapeHtml(formatSeen(selected.lastSeenAt, selected.lastSeenScene))}</p>`}
          <p><strong>Beziehungen (bekannt):</strong></p>
          <ul class="vdm-journal-list">${relations}</ul>
          <textarea class="vdm-journal-edit" data-vdm-rel="${escapeHtml(selected.id)}" rows="2" placeholder="Eigene Beziehung (eine pro Zeile: Name: Beziehung)">${escapeHtml(playerRelations)}</textarea>
          <p><strong>Was ich weiß:</strong></p>
          <ul class="vdm-journal-list">${knowledge}</ul>
          <textarea class="vdm-journal-edit" data-vdm-know="${escapeHtml(selected.id)}" rows="3" placeholder="Eigene Beobachtung (eine pro Zeile)">${escapeHtml(playerKnowledge)}</textarea>
          <p><strong>Quests:</strong></p>
          <ul class="vdm-journal-list">${quests}</ul>
          <div class="vdm-note-actions"><button type="button" data-vdm-action="save-journal" data-vdm-journal-id="${escapeHtml(selected.id)}">Journal speichern</button></div>
          <p><strong>Notizen:</strong></p>
          <textarea class="vdm-note" data-vdm-note="${escapeHtml(selected.id)}" rows="4" placeholder="Private Notiz (nur für dich, kein DM-Wissen)">${escapeHtml(selected.playerNote ?? "")}</textarea>
          <div class="vdm-note-actions"><button type="button" data-vdm-action="save-note" data-vdm-note-id="${escapeHtml(selected.id)}">Notiz speichern</button></div>
        </div>
      `;
    }

    if (knownNpcs.length === 0) {
      return `<div class="vdm-journal vdm-journal--empty">Noch keine NPCs getroffen.</div>`;
    }

    const items = knownNpcs
      .map((npc) =>
        `<button type="button" class="vdm-journal-item" data-vdm-npc="${escapeHtml(npc.id)}">` +
        `<span>${escapeHtml(npc.name)}${npc.isStub ? " <small>(erwähnt)</small>" : ""}</span>` +
        `<small>${escapeHtml(formatSeen(npc.lastSeenAt, npc.lastSeenScene))}</small>` +
        `</button>`,
      )
      .join("");

    return `<div class="vdm-journal"><div class="vdm-journal-list">${items}</div></div>`;
  }

  #buildHtml(): string {
    const {
      state,
      detail,
      url,
      latencyMs,
      actors,
      selectedActorId,
      pcLabel,
      sceneTitle,
      sceneLocationName,
      sceneDiscoveries,
      sceneNpcs,
      knownNpcs,
      combat,
    } = this.#view;
    const active = state !== "disconnected";
    const connected = state === "connected";
    const latency = connected && latencyMs !== null ? `${latencyMs} ms` : "";

    const logItems =
      this.#log.length > 0
        ? this.#log
            .map(({ time, text, speaker }) => {
              const color = speaker === undefined ? null : this.#colorFor(speaker);
              const prefix = speaker === undefined ? "" : `[${speaker}] `;
              const body =
                speaker !== undefined && text.startsWith(prefix) ? text.slice(prefix.length) : text;
              const label =
                speaker === undefined || color === null
                  ? ""
                  : `<span class="vdm-speaker vdm-name-hover" style="color:${color}" data-vdm-npc-name="${escapeHtml(speaker)}">[${escapeHtml(speaker)}]</span> `;
              const style = color === null ? "" : ` style="border-left-color:${color}"`;
              return `<li${style}><time>${time}</time>${label}<span class="vdm-log-text">${this.#linkKnownNames(body)}</span></li>`;
            })
            .join("")
        : `<li class="vdm-empty">Noch keine Ereignisse.</li>`;

    const actionButton = active
      ? `<button type="button" data-vdm-action="disconnect">Trennen</button>`
      : `<button type="button" data-vdm-action="connect">Verbinden</button>`;

    const actorOptions =
      actors.length > 0
        ? actors
            .map(
              (actor) =>
                `<option value="${escapeHtml(actor.id)}"${actor.id === selectedActorId ? " selected" : ""}>${escapeHtml(actor.name)}</option>`,
            )
            .join("")
        : `<option value="">Kein Charakter gefunden</option>`;

    const sceneNpcNames = sceneNpcs
      .map((npc) => this.#nameSpan(npc.name, npc.id))
      .join(" · ");
    const locationLabel =
      sceneLocationName != null && sceneLocationName.length > 0
        ? `<span class="vdm-scene-location">Ort: ${escapeHtml(sceneLocationName)}</span>`
        : "";
    const discoveryItems = (sceneDiscoveries ?? [])
      .slice(0, 20)
      .map((text) => `<li>${escapeHtml(text)}</li>`)
      .join("");
    const discoveriesLabel =
      discoveryItems.length > 0
        ? `<details class="vdm-discoveries"><summary>Entdeckt (${(sceneDiscoveries ?? []).length})</summary><ul>${discoveryItems}</ul></details>`
        : "";
    const sceneLabel =
      sceneTitle === null
        ? `<span class="vdm-scene-title vdm-scene-title--empty">Keine Szene geladen</span>`
        : `<span class="vdm-scene-title">${escapeHtml(sceneTitle)}</span>${locationLabel}${
            sceneNpcNames.length > 0 ? `<span class="vdm-scene-npcs">${sceneNpcNames}</span>` : ""
          }${discoveriesLabel}`;

    return `
      <div class="vdm">
        <div class="vdm-header">
          <span class="vdm-dot vdm-dot--${state}"></span>
          <strong class="vdm-state">${STATE_LABELS[state]}</strong>
          ${detail ? `<span class="vdm-detail">${escapeHtml(detail)}</span>` : ""}
          <span class="vdm-spacer"></span>
          ${actionButton}
        </div>
        <div class="vdm-meta">
          <code>${escapeHtml(url || "keine URL")}</code>
          ${latency ? `<span class="vdm-latency">${latency}</span>` : ""}
        </div>
        <div class="vdm-scene">${sceneLabel}</div>
        <div class="vdm-pc">
          <select name="actor" ${connected ? "" : "disabled"}>${actorOptions}</select>
          <button type="button" data-vdm-action="import" ${
            connected && actors.length > 0 ? "" : "disabled"
          }>PC importieren</button>
        </div>
        <div class="vdm-pc-status">
          <span class="vdm-pc-label">${pcLabel ? escapeHtml(pcLabel) : "Kein PC importiert"}</span>
          <span class="vdm-spacer"></span>
          <button type="button" data-vdm-action="scene" ${
            connected && pcLabel ? "" : "disabled"
          }>Szene eröffnen</button>
          <button type="button" data-vdm-action="check" ${
            connected && pcLabel ? "" : "disabled"
          }>Wurf-Test</button>
        </div>
        ${this.#buildOfferHtml()}
        ${this.#buildCombatHtml()}
        <div class="vdm-tabs">
          <button type="button" class="vdm-tab${this.#tab === "log" ? " vdm-tab--active" : ""}" data-vdm-tab="log">Log</button>
          <button type="button" class="vdm-tab${this.#tab === "npcs" ? " vdm-tab--active" : ""}" data-vdm-tab="npcs">Bekannte NPCs (${knownNpcs.length})</button>
        </div>
        ${this.#tab === "npcs" ? this.#buildJournalHtml(knownNpcs) : `<ol class="vdm-log">${logItems}</ol>`}
        <form class="vdm-input">
          <div class="vdm-input-row">
            <input
              type="text"
              name="action"
              placeholder="${connected ? "Aktion, @Name oder @DM …" : "Erst verbinden …"}"
              autocomplete="off"
              ${connected ? "" : "disabled"}
            />
            <button type="submit" ${connected ? "" : "disabled"}>Senden</button>
          </div>
          <div class="vdm-mentions" hidden></div>
          <div class="vdm-hint">@Name spricht · @DM fragt den Spielleiter (OOC)</div>
        </form>
      </div>
    `;
  }
}

const SOURCE_LABELS: Record<string, string> = {
  adventure: "Abenteuer",
  system: "System",
  dm: "Spielleiter",
  player: "ich",
};

function sourceBadge(source: string): string {
  return `<small class="vdm-journal-source">[${escapeHtml(SOURCE_LABELS[source] ?? source)}]</small>`;
}

function formatSeen(at: string | null, scene: string | null): string {
  if (at === null) {
    return "unbekannt";
  }
  const date = new Date(at);
  const time = Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
  return scene === null ? time : `${time} · ${scene}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
