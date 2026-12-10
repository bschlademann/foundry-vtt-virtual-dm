/** The adapter boundary the orchestrator talks to. Providers stay swappable. */
export type LlmRole = "user" | "assistant";

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmRequest {
  /** Role, rules, output schema and language policy — never player input. */
  system: string;
  messages: LlmMessage[];
  temperature?: number;
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface LlmCompletion {
  text: string;
  model: string;
  usage: LlmUsage | null;
}

export interface LlmAdapter {
  /** Stable name for logs and tests, e.g. "opencode" or "mock". */
  readonly name: string;
  complete(request: LlmRequest): Promise<LlmCompletion>;
  /** Release provider-side resources (for example a temporary session). */
  close?(): Promise<void>;
}
