/**
 * A fake npm registry for the self-update tests: answers the package document
 * for `@alanw707/quartermaster` with a `dist-tags.latest` the test sets, and
 * keeps each request's path and `Accept` header.
 */
export type FakeRegistry = {
  /** The registry's address, with a trailing slash, as npm config gives one. */
  url: string;
  /** The dist-tag `latest`; change it to publish a "new" version. */
  latest: string;
  /** When set, every request is answered with this status and no document. */
  failWith?: number;
  requests: { path: string; accept: string | null }[];
  stop(): Promise<void>;
};

export function startFakeRegistry(options: { latest: string }): FakeRegistry {
  const fake: FakeRegistry = {
    url: "",
    latest: options.latest,
    requests: [],
    stop: async () => {
      await server.stop(true);
    },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      fake.requests.push({ path: url.pathname, accept: request.headers.get("accept") });
      if (fake.failWith) return new Response("no", { status: fake.failWith });
      if (url.pathname.toLowerCase() !== "/@alanw707%2fquartermaster") return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json(
        {
          name: "@alanw707/quartermaster",
          "dist-tags": { latest: fake.latest, next: "9.9.9-rc.1" },
          versions: { [fake.latest]: { name: "@alanw707/quartermaster", version: fake.latest } },
        },
        { headers: { "content-type": "application/vnd.npm.install-v1+json" } },
      );
    },
  });
  fake.url = `http://127.0.0.1:${server.port}/`;
  return fake;
}
