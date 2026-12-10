// The project's "shared", replacing the user's of the same name.
export default function shared(qm: any) {
  qm.registerCommand("shared", { description: "The project's shared extension", run: () => "project's shared" });
}
