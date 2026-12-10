// A factory that throws: the session must not start.
export default function broken() {
  throw new Error("the broken extension refuses to load");
}
