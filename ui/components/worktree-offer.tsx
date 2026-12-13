/**
 * What an ended session started in a worktree offers for it (milestone eight, ticket 07):
 * "Remove the worktree" when nothing is left in it, otherwise what is left (commits on its
 * branch, uncommitted files), and the worktree is kept. Nothing is removed but on the click.
 */
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";
import { ProblemLine } from "./common.tsx";

type Worktree = { path: string; branch: string; exists: boolean; leftovers: { commits: number; uncommitted: number } | null; left: string | null };

export function WorktreeOffer({ id }: { id: string }) {
  const worktree = useSignal<Worktree | null | undefined>(undefined);
  const removed = useSignal<{ removed: string; branchRemoved: boolean } | undefined>(undefined);
  const problem = useSignal<string | undefined>(undefined);
  useEffect(() => {
    let current = true;
    api(`/api/sessions/${encodeURIComponent(id)}/worktree`).then(
      (body) => current && (worktree.value = body.worktree),
      () => current && (worktree.value = null),
    );
    return () => {
      current = false;
    };
  }, [id]);
  const w = worktree.value;
  if (!w) return null;
  if (removed.value) {
    return (
      <p class="worktree-offer" id="worktree-offer" role="status">
        {`Removed the worktree ${removed.value.removed}${removed.value.branchRemoved ? ` and its branch ${w.branch}` : `; its branch ${w.branch} is kept`}.`}
      </p>
    );
  }
  if (!w.exists || !w.leftovers) {
    return (
      <p class="worktree-offer muted" id="worktree-offer">
        {`Its worktree ${w.path} is no longer there.`}
      </p>
    );
  }
  if (w.leftovers.commits > 0 || w.leftovers.uncommitted > 0) {
    return (
      <p class="worktree-offer" id="worktree-offer">
        {`Its worktree ${w.path} is kept: ${w.left} left in it.`}
      </p>
    );
  }
  return (
    <div class="worktree-offer" id="worktree-offer">
      <p>
        <button
          type="button"
          onClick={async () => {
            problem.value = undefined;
            try {
              removed.value = await post(`/api/sessions/${encodeURIComponent(id)}/worktree/remove`, {});
            } catch (error) {
              problem.value = messageOf(error);
            }
          }}
        >
          Remove the worktree
        </button>{" "}
        <span class="muted">{`${w.path} has nothing left in it: no commits on ${w.branch} and no uncommitted files.`}</span>
      </p>
      <ProblemLine problem={problem} />
    </div>
  );
}
