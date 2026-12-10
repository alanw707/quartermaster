/**
 * A fake npm registry for the self-update tests: answers the package document
 * for `@alanw707/quartermaster` with a `dist-tags.latest` the test sets, the
 * platform package's document, and both tarballs (to a `HEAD`), and keeps each
 * request's method, path and `Accept` header.
 */
export type FakeRegistry = {
  /** The registry's address, with a trailing slash, as npm config gives one. */
  url: string;
  /** The dist-tag `latest`; change it to publish a "new" version. */
  latest: string;
  /** When set, every request is answered with this status and no document. */
  failWith?: number;
  /**
   * When true, the platform package's tarball answers 404, as npm's CDN does for
   * the minutes after a publish while the registry already names the version.
   */
  platformTarballMissing?: boolean;
  requests: { method: string; path: string; accept: string | null }[];
  stop(): Promise<void>;
};

const LAUNCHER = "@alanw707/quartermaster";
const PLATFORM = `@alanw707/quartermaster-${process.platform}-${process.arch}`;

export function startFakeRegistry(options: { latest: string }): FakeRegistry {
  const fake: FakeRegistry = {
    url: "",
    latest: options.latest,
    requests: [],
    stop: async () => {
      await server.stop(true);
    },
  };
  const tarball = (name: string) => `${fake.url}${name}/-/${name.split("/")[1]}-${fake.latest}.tgz`;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      fake.requests.push({ method: request.method, path: url.pathname, accept: request.headers.get("accept") });
      if (fake.failWith) return new Response("no", { status: fake.failWith });
      const path = decodeURIComponent(url.pathname).slice(1).toLowerCase();
      for (const name of [LAUNCHER, PLATFORM]) {
        if (path === name) {
          return Response.json(
            {
              name,
              "dist-tags": { latest: fake.latest, next: "9.9.9-rc.1" },
              versions: { [fake.latest]: { name, version: fake.latest, dist: { tarball: tarball(name) } } },
            },
            { headers: { "content-type": "application/vnd.npm.install-v1+json" } },
          );
        }
        if (`${fake.url}${path}` === tarball(name).toLowerCase()) {
          if (name === PLATFORM && fake.platformTarballMissing) return Response.json({ error: "Not found" }, { status: 404 });
          return new Response(request.method === "HEAD" ? null : "tarball", { headers: { "content-type": "application/octet-stream" } });
        }
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });
  fake.url = `http://127.0.0.1:${server.port}/`;
  return fake;
}
