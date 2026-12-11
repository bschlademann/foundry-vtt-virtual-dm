import {
  applyMention,
  findActiveMention,
  isDmAlias,
  listMentionLabels,
  type ActiveMention,
  type CheckOfferMessage,
  type RollChoice,
  type SceneNpc,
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
  sceneNpcs: SceneNpc[];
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
  checkDecision(requestId: string, choice: RollChoice): boolean;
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
  sceneNpcs: [],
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
  #offerTimer: number | null = null;
  #speakerColors = new Map<string, string>();
  #colorIndex = 0;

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
    if (this.#offerTimer !== null) {
      window.clearTimeout(this.#offerTimer);
    }

    this.#offer = offer;
    const remaining = Date.parse(offer.expiresAt) - Date.now();
    this.#offerTimer = window.setTimeout(
      () => {
        this.#offer = null;
        this.#offerTimer = null;
        if (this.rendered) {
          void this.render();
        }
      },
      Math.max(0, Math.min(remaining, 86_400_000)),
    );

    if (this.rendered) {
      void this.render();
    }
  }

  clearCheckOffer(requestId?: string): void {
    if (requestId !== undefined && this.#offer?.requestId !== requestId) {
      return;
    }
    if (this.#offerTimer !== null) {
      window.clearTimeout(this.#offerTimer);
      this.#offerTimer = null;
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

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='check']")
      ?.addEventListener("click", () => this.#handlers.requestCheck?.());

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='scene']")
      ?.addEventListener("click", () => this.#handlers.startScene?.());

    root.querySelectorAll<HTMLButtonElement>("[data-vdm-check-choice]").forEach((button) => {
      button.addEventListener("click", () => {
        const choice = button.dataset.vdmCheckChoice as RollChoice | undefined;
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

  #buildOfferHtml(): string {
    const offer = this.#offer;
    if (offer === null) {
      return "";
    }

    const reason =
      offer.reason.trim().length > 0
        ? `<div class="vdm-offer-reason">${escapeHtml(offer.reason)}</div>`
        : "";

    return `
      <div class="vdm-offer" role="group" aria-label="Check-Angebot">
        <div class="vdm-offer-head">
          <strong>${escapeHtml(offer.label)}</strong>
          <span>gegen SG ${offer.dc}</span>
        </div>
        ${reason}
        <div class="vdm-offer-buttons">
          <button type="button" data-vdm-check-choice="normal">Normal</button>
          <button type="button" data-vdm-check-choice="advantage">Vorteil</button>
          <button type="button" data-vdm-check-choice="disadvantage">Nachteil</button>
          <button type="button" class="vdm-offer-cancel" data-vdm-check-choice="cancel">Abbrechen</button>
        </div>
        <div class="vdm-offer-hint">Würfelwahl – der Wurf startet erst danach.</div>
      </div>
    `;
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
      sceneNpcs,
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
                  : `<span class="vdm-speaker" style="color:${color}">[${escapeHtml(speaker)}]</span> `;
              const style = color === null ? "" : ` style="border-left-color:${color}"`;
              return `<li${style}><time>${time}</time>${label}<span class="vdm-log-text">${escapeHtml(body)}</span></li>`;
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

    const sceneNpcNames = sceneNpcs.map((npc) => escapeHtml(npc.name)).join(" · ");
    const sceneLabel =
      sceneTitle === null
        ? `<span class="vdm-scene-title vdm-scene-title--empty">Keine Szene geladen</span>`
        : `<span class="vdm-scene-title">${escapeHtml(sceneTitle)}</span>${
            sceneNpcNames.length > 0 ? `<span class="vdm-scene-npcs">${sceneNpcNames}</span>` : ""
          }`;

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
        <ol class="vdm-log">${logItems}</ol>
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

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
