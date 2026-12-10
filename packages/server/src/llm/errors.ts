export type LlmErrorKind =
  | "auth"
  | "rate_limit"
  | "model_not_found"
  | "unavailable"
  | "invalid_response"
  | "transport"
  | "cancelled";

export interface LlmErrorOptions {
  status?: number | null;
  retryAfterMs?: number | null;
  cause?: unknown;
}

/**
 * Provider-independent failure. The orchestrator decides how to react (notice,
 * retry later, switch model), so adapters must map their provider's errors into
 * this shape instead of leaking HTTP details.
 */
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;

  constructor(kind: LlmErrorKind, message: string, options: LlmErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "LlmError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }

  /** True when retrying the same call later is likely to succeed. */
  get retryable(): boolean {
    return this.kind === "rate_limit" || this.kind === "unavailable" || this.kind === "transport";
  }
}
