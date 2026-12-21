/**
 * Minimal ambient declarations for the Foundry globals used so far.
 *
 * Only what the module actually touches is declared here. The real Foundry API
 * types can be adopted later once we depend on them more heavily.
 */

interface FoundryItem {
  readonly id?: string;
  readonly name?: string;
  readonly type?: string;
  readonly system?: Record<string, unknown>;
}

interface FoundryActor {
  readonly id: string;
  readonly name: string;
  readonly img?: string;
  readonly type: string;
  readonly system?: Record<string, unknown>;
  readonly items?: FoundryItem[] | { contents: FoundryItem[] };
  toObject(): Record<string, unknown>;
  rollSkill?(...args: unknown[]): Promise<unknown>;
  rollAbility?(...args: unknown[]): Promise<unknown>;
  rollAbilityCheck?(...args: unknown[]): Promise<unknown>;
}

interface FoundryRoll {
  readonly total: number;
  readonly formula: string;
  readonly dice?: Array<{
    results?: Array<{
      result?: number;
      discarded?: boolean;
      active?: boolean;
    }>;
  }>;
  evaluate(options?: Record<string, unknown>): Promise<FoundryRoll>;
  toMessage(
    data?: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<{ id?: string } & Record<string, unknown>>;
}

interface FoundryChatMessage {
  readonly id?: string;
  readonly rolls?: FoundryRoll[];
}

declare const Hooks: {
  once(hook: string, callback: (...args: unknown[]) => void): void;
  on(hook: string, callback: (...args: unknown[]) => void): void;
};

declare namespace foundry {
  namespace applications {
    namespace api {
      interface ApplicationV2Options {
        id?: string;
        classes?: string[];
        window?: {
          title?: string;
          icon?: string;
          resizable?: boolean;
        };
        position?: {
          width?: number;
          height?: number;
        };
      }

      class ApplicationV2 {
        constructor(options?: ApplicationV2Options);
        static DEFAULT_OPTIONS: ApplicationV2Options;
        render(force?: boolean): Promise<this>;
        close(): Promise<this>;
        readonly rendered: boolean;
        readonly element: HTMLElement;
        protected _renderHTML(context: unknown, options: unknown): Promise<unknown> | unknown;
        protected _replaceHTML(result: unknown, content: HTMLElement, options: unknown): void;
        protected _prepareContext(
          options: unknown,
        ): Promise<Record<string, unknown>> | Record<string, unknown>;
        protected _onRender(context: unknown, options: unknown): Promise<void> | void;
      }
    }
  }
}

declare class Roll implements FoundryRoll {
  constructor(formula: string, data?: Record<string, unknown>);
  readonly total: number;
  readonly formula: string;
  readonly dice?: Array<{
    results?: Array<{
      result?: number;
      discarded?: boolean;
      active?: boolean;
    }>;
  }>;
  evaluate(options?: Record<string, unknown>): Promise<FoundryRoll>;
  toMessage(
    data?: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<{ id?: string } & Record<string, unknown>>;
}

declare class ChatMessage {
  readonly id?: string;
  static create(data: Record<string, unknown>): Promise<{ id?: string } & Record<string, unknown>>;
  static getSpeaker(options: Record<string, unknown>): Record<string, unknown>;
}

declare const game: {
  version: string;
  system: { id: string; version: string };
  modules: Map<string, { active: boolean }>;
  actors: {
    readonly contents: FoundryActor[];
    get(id: string): FoundryActor | undefined;
  };
  messages: {
    readonly contents: FoundryChatMessage[];
  };
  user: {
    readonly id: string;
    readonly name: string;
    readonly isGM: boolean;
    readonly character: FoundryActor | null;
  };
  settings: {
    register(moduleId: string, key: string, config: Record<string, unknown>): void;
    get(moduleId: string, key: string): unknown;
    set(moduleId: string, key: string, value: unknown): Promise<unknown>;
  };
  keybindings: {
    register(moduleId: string, key: string, config: Record<string, unknown>): void;
  };
};
