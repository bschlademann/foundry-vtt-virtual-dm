import type { ConnectionState } from "./socket";

export interface PanelStatus {
  state: ConnectionState;
  detail?: string;
  url: string;
  latencyMs: number | null;
}

export interface PanelHandlers {
  connect(): void;
  disconnect(): void;
  send(text: string): void;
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

/**
 * The in-Foundry chat panel for the virtual DM.
 *
 * M1 scope: connection status, event log and a connect/disconnect toggle. The
 * input is disabled until player actions are wired to the orchestrator (M5).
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
      width: 460,
      height: 520,
    },
  };

  #status: PanelStatus = { state: "disconnected", url: "", latencyMs: null };
  #log: LogEntry[] = [];
  #handlers: Partial<PanelHandlers> = {};

  setHandlers(handlers: Partial<PanelHandlers>): void {
    this.#handlers = handlers;
  }

  updateStatus(status: PanelStatus): void {
    this.#status = status;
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
    const previous = content.querySelector<HTMLInputElement>("input[name='action']");
    const previousValue = previous?.value ?? "";

    content.innerHTML = String(result);

    const next = content.querySelector<HTMLInputElement>("input[name='action']");
    if (next) {
      next.value = previousValue;
    }
  }

  protected override _onRender(): void {
    const root = this.element;

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='connect']")
      ?.addEventListener("click", () => {
        this.#handlers.connect?.();
      });

    root
      .querySelector<HTMLButtonElement>("[data-vdm-action='disconnect']")
      ?.addEventListener("click", () => {
        this.#handlers.disconnect?.();
      });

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
    const { state, detail, url, latencyMs } = this.#status;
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
        <ol class="vdm-log">${logItems}</ol>
        <form class="vdm-input">
          <input
            type="text"
            name="action"
            placeholder="Was tust du?"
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
