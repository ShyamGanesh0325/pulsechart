// Tiny typed event emitter returning an unsubscribe function.

export type Unsubscribe = () => void;
export type Listener<T> = (payload: T) => void;

export class Emitter<Events extends Record<string, unknown>> {
  #listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(event: K, cb: Listener<Events[K]>): Unsubscribe {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    const typedSet = set as Set<Listener<Events[K]>>;
    typedSet.add(cb);
    return () => {
      typedSet.delete(cb);
      if (typedSet.size === 0) {
        this.#listeners.delete(event);
      }
    };
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.#listeners.get(event);
    if (!set || set.size === 0) return;
    const snapshot = Array.from(set) as Listener<Events[K]>[];
    for (let i = 0; i < snapshot.length; i++) {
      snapshot[i](payload);
    }
  }

  clear(): void {
    this.#listeners.clear();
  }

  listenerCount<K extends keyof Events>(event?: K): number {
    if (event !== undefined) {
      return this.#listeners.get(event)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.#listeners.values()) {
      total += set.size;
    }
    return total;
  }
}
