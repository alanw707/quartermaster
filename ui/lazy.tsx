/**
 * A view loaded the first time it is drawn: its code is a chunk of its own
 * (`import()`, split by the bundler; src/serve/bundle-ui.ts), so the page's
 * first load does not carry views most visits never open. Nothing is drawn
 * until it has arrived; a chunk that cannot be fetched is told as the page's error.
 */
import { signal } from "@preact/signals";
import type { ComponentType, FunctionComponent } from "preact";
import { fail } from "./state/route.ts";

export function lazy<P extends object>(load: () => Promise<ComponentType<P>>): FunctionComponent<P> & { preload: () => Promise<unknown> } {
  const loaded = signal<ComponentType<P> | undefined>(undefined);
  let loading: Promise<unknown> | undefined;
  const preload = () => (loading ??= load().then(
    (component) => { loaded.value = component; },
    (error) => { loading = undefined; fail(error); },
  ));
  function Lazy(props: P) {
    const View = loaded.value;
    if (!View) {
      void preload();
      return null;
    }
    return <View {...props} />;
  }
  return Object.assign(Lazy, { preload });
}
