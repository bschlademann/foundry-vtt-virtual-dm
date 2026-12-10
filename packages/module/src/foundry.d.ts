/**
 * Minimal ambient declarations for the Foundry globals used so far.
 *
 * Only what the module actually touches is declared here. The real Foundry API
 * types can be adopted later once we depend on them more heavily (M1/M2).
 */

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

declare const game: {
  version: string;
  system: { id: string; version: string };
  modules: Map<string, { active: boolean }>;
  settings: {
    register(moduleId: string, key: string, config: Record<string, unknown>): void;
    get(moduleId: string, key: string): unknown;
    set(moduleId: string, key: string, value: unknown): Promise<unknown>;
  };
  keybindings: {
    register(moduleId: string, key: string, config: Record<string, unknown>): void;
  };
};
