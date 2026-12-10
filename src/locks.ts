/** Per-key async mutex (models SELECT ... FOR UPDATE row locks). Keys are acquired in sorted order => no deadlocks. */
export class KeyedMutex {
  private tails = new Map<string, Promise<void>>();

  async runExclusive<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
    const releases: Array<() => void> = [];
    for (const k of [...new Set(keys)].sort()) releases.push(await this.acquire(k));
    try {
      return await fn();
    } finally {
      releases.reverse().forEach((r) => r());
    }
  }

  private async acquire(key: string): Promise<() => void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = prev.then(() => mine);
    this.tails.set(key, tail);
    await prev;
    return () => {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    };
  }
}
