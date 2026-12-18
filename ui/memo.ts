/**
 * A component redrawn only when one of its props changed (compared by
 * identity), as preact/compat's `memo` does. Written here rather than imported:
 * preact/compat changes how every element's events and props behave.
 */
import { createElement, type FunctionComponent } from "preact";

export function memo<P extends object>(render: FunctionComponent<P>): FunctionComponent<P> {
  function changed(this: { props: P }, next: P): boolean {
    const props = this.props as Record<string, unknown>;
    const now = next as Record<string, unknown>;
    for (const key in props) if (key !== "__source" && !(key in now)) return true;
    for (const key in now) if (key !== "__source" && props[key] !== now[key]) return true;
    return false;
  }
  function Memo(this: { shouldComponentUpdate?: (next: P) => boolean }, props: P) {
    this.shouldComponentUpdate = changed;
    return createElement(render as FunctionComponent<any>, props);
  }
  Memo.displayName = `Memo(${render.displayName ?? render.name})`;
  return Memo as unknown as FunctionComponent<P>;
}
