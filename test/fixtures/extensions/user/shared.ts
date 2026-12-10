// The user's "shared": a project extension of the same name replaces it.
export default function shared(qm: any) {
  qm.registerCommand("shared", { description: "The user's shared extension", run: () => "user's shared" });
}
