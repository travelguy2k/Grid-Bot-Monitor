/**
 * Guards against double taps: while an action for a key is running, the same promise is returned,
 * and for `cooldownMs` after it settles further calls are refused.
 */
export class IdempotencyGuard {
  private inflight = new Map<string, Promise<unknown>>();
  private settledAt = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    private readonly cooldownMs = 2_000,
  ) {}

  isBusy(key: string): boolean {
    if (this.inflight.has(key)) return true;
    const t = this.settledAt.get(key);
    return t !== undefined && this.now() - t < this.cooldownMs;
  }

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    const t = this.settledAt.get(key);
    if (t !== undefined && this.now() - t < this.cooldownMs) {
      return Promise.reject(new DuplicateActionError(key));
    }
    const p = fn().finally(() => {
      this.inflight.delete(key);
      this.settledAt.set(key, this.now());
    });
    this.inflight.set(key, p);
    return p;
  }
}

export class DuplicateActionError extends Error {
  constructor(key: string) {
    super(`Ignored a repeated tap for ${key}.`);
    this.name = 'DuplicateActionError';
  }
}
