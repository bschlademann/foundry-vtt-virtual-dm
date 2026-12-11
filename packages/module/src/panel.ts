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
}

export interface PanelHandlers {
  connect(): void;
  disconnect(): void;
  send(text: string): void;
  importActor(actorId: string): void;
  requestCheck(): void;
  startScene(): void;
}

const STATE_LABELS: Record<ConnectionState, string> = {
  disconnected: "Getrennt",
  connecting: "Verbinde …",
  reconnecting: "Neuverbindung …",
  connected: "Verbunden",
};

const MAX_LOG_ENTRIES = 100;

interface LogEntry {
  time: string;
  text: string;
}

const EMPTY_VIEW: PanelView = {
  state: "disconnected",
  url: "",
  latencyMs: null,
  actors: [],
  selectedActorId: "",
  pcLabel: null,
};

/**
 * The in-Foundry chat panel for the virtual DM.
 *
 * Connection status, PC import, scene start, a server-triggered test check and
 * the event log. Free-form player actions go to the orchestrator as
 * `playerAction` messages.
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
      height: 580,
    },
  };

  #view: PanelView = EMPTY_VIEW;
  #log: LogEntry[] = [];
  #handlers: Partial<PanelHandlers> = {};

  setHandlers(handlers: Partial<PanelHandlers>): void {
    this.#handlers = handlers;
  }

  update(view: PanelView): void {
    this.#view = view;
    if (this.rendered) {
      void this.render();
    }
  }

  appendLog(text: string): void {
    const time = new Date().toLocaleTimeString("de-DE", { hour12: false });
    this.#log = [...this.#log.slice(-(MAX_LOG_ENTRIES - 1)), { time, text }];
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

    root.querySelector<HTMLFormElement>("form.vdm-input")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = root.querySelector<HTMLInputElement>("input[name='action']");
      const text = input?.value.trim() ?? "";
      if (text.length === 0) {
        return;
      }
      this.#handlers.send?.(text);
      if (input) {
        input.value = "";
      }
    });

    const log = root.querySelector<HTMLElement>(".vdm-log");
    if (log) {
      log.scrollTop = log.scrollHeight;
    }
  }

  #buildHtml(): string {
    const { state, detail, url, latencyMs, actors, selectedActorId, pcLabel } = this.#view;
    const active = state !== "disconnected";
    const connected = state === "connected";
    const latency = connected && latencyMs !== null ? `${latencyMs} ms` : "";

    const logItems =
      this.#log.length > 0
        ? this.#log
            .map(({ time, text }) => `<li><time>${time}</time>${escapeHtml(text)}</li>`)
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
          }>Check testen</button>
        </div>
        <ol class="vdm-log">${logItems}</ol>
        <form class="vdm-input">
          <input
            type="text"
            name="action"
            placeholder="${connected ? "Was tust du?" : "Erst verbinden …"}"
            autocomplete="off"
            ${connected ? "" : "disabled"}
          />
          <button type="submit" ${connected ? "" : "disabled"}>Senden</button>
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
