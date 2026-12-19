/** Minimal synthesis contract used by the relay; easy to fake in tests. */
export interface Synthesizer {
  readonly name: string;
  /** Returns WAV bytes, or null when there is nothing to speak. */
  synthesize(text: string, speaker: string): Promise<Buffer | null>;
  close(): Promise<void>;
}
