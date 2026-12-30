import { update, type UpdateState } from "../state/update.ts";

/** How this copy was installed, for the version's tooltip. */
const INSTALLED: Record<UpdateState["install"], string> = {
  npm: "installed with npm",
  npx: "run through npx",
  "npm-local": "a project's npm copy",
  other: "installed from a release file, or built from source",
};

/** The version running, in Settings; its commit and install in the tooltip. */
export function Version() {
  const state = update.value;
  if (!state) return null;
  // "updates itself" only when it can: an npm install missing its launcher's details cannot.
  const how = `${INSTALLED[state.install]}${state.canUpdate ? ", updates itself" : ""}`;
  return (
    <p id="app-version" class="sidebar-version" title={`commit ${state.commit}, ${how}`}>
      Quartermaster {state.current}
    </p>
  );
}
