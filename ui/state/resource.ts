/**
 * Data read from the core and kept in signals, by key: `resource(key, version)`
 * reads it once for each version asked for, and keeps what it last read while
 * the next read is on its way, so a view shown again (or reloaded after the
 * session changed) shows its figures at once and replaces them when the new
 * ones arrive, without being drawn afresh. Only the latest read of a key is
 * kept: an earlier one that answers late is dropped.
 */
import { batch, signal, type Signal } from "@preact/signals";
import { api } from "../api.ts";

export type Resource<T> = {
  /** What was last read; undefined until the first read answers. */
  readonly data: Signal<T | undefined>;
  /** Why the last read failed, until a read succeeds. */
  readonly error: Signal<unknown>;
  /** The version last asked for. */
  version: string | number | undefined;
  /** Set what is shown, as an answer to a change made here would. */
  set(data: T): void;
  /** Read again, whatever the version. */
  reload(): void;
};

type Entry<T> = Resource<T> & { load: () => Promise<T>; asked: number };

const cache = new Map<string, Entry<any>>();

/** The resource `key`, read again if `version` is not the one last read; `load` reads it (the core's `GET key` by default). */
export function resource<T>(key: string, version: string | number = 0, load: () => Promise<T> = () => api(key)): Resource<T> {
  let entry = cache.get(key) as Entry<T> | undefined;
  if (!entry) {
    const created: Entry<T> = {
      data: signal<T | undefined>(undefined),
      error: signal<unknown>(undefined),
      version: undefined,
      load,
      asked: 0,
      set: (data) => batch(() => {
        created.asked++;
        created.data.value = data;
        created.error.value = undefined;
      }),
      reload: () => {
        const mine = ++created.asked;
        created.load().then(
          (data) => mine === created.asked && batch(() => {
            created.data.value = data;
            created.error.value = undefined;
          }),
          (error) => { if (mine === created.asked) created.error.value = error ?? new Error("the read failed"); },
        );
      },
    };
    cache.set(key, (entry = created));
  }
  entry.load = load;
  if (entry.version !== version) {
    entry.version = version;
    entry.reload();
  }
  return entry;
}

/** Forget `key`: a view that read it for itself alone has gone. */
export function forget(key: string): void {
  const entry = cache.get(key);
  if (entry) entry.asked++;
  cache.delete(key);
}
