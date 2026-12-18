/** A plan's fields: the model, counts, workers' assignments and a workflow's stages (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { Icon } from "../studio-icon.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { step, type Assignment, type Step } from "../../../src/studio.ts";
import { catalogue, loadCatalogue } from "../../state/model-menu.ts";

export function Model({ value, onPick, label = "Model" }: { value?: string; onPick: (s: string) => void; label?: string }) {
  useEffect(() => {
    void loadCatalogue();
  }, []);
  const options = (catalogue.value ?? []).flatMap((p) => p.models.map((m) => p.provider + "/" + m.id));
  return (
    <label>
      {label}
      <select value={value || ""} onFocus={() => void loadCatalogue()} onChange={(e) => onPick(e.currentTarget.value)}>
        <option value="">Use session model</option>
        {value && !options.includes(value) && <option value={value}>{value}</option>}
        {options.map((o) => (
          <option value={o}>{o}</option>
        ))}
        {catalogue.value
          ?.filter((g) => g.problem)
          .map((g) => (
            <option disabled>{g.provider} unavailable</option>
          ))}
      </select>
    </label>
  );
}

export function Count({
  name,
  value,
  min = 1,
  max,
  onPick,
}: {
  name: string;
  value: number;
  min?: number;
  max: number;
  onPick: (n: number) => void;
}) {
  return (
    <label>
      {name}
      <input
        type="number"
        min={min}
        max={max}
        value={value || value === 0 ? value : ""}
        onInput={(e) => onPick(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}
export function Assignments({ jobs, change }: { jobs: Assignment[]; change: (j: Assignment[]) => void }) {
  const update = (i: number, patch: Partial<Assignment>) => change(jobs.map((j, n) => (n === i ? { ...j, ...patch } : j)));
  return (
    <div class="assignments">
      {jobs.map((j, i) => (
        <div class="assignment">
          <div class="studio-between">
            <strong>Worker {i + 1}</strong>
            <button type="button" onClick={() => change(jobs.filter((_, n) => n !== i))}>
              Remove
            </button>
          </div>
          <label>
            Brief
            <textarea
              rows={2}
              placeholder="What should this worker deliver?"
              value={j.brief}
              onInput={(e) => update(i, { brief: e.currentTarget.value })}
            />
          </label>
          <div class="studio-fields">
            <Model label="Worker model" value={j.model} onPick={(model) => update(i, { model })} />
            <label>
              Access
              <select value={j.access} onChange={(e) => update(i, { access: e.currentTarget.value as Assignment["access"] })}>
                <option value="read">Read only</option>
                <option value="write">Write in Git worktree</option>
              </select>
            </label>
          </div>
          {j.access === "write" && <p>Starts from Git HEAD. Review and accept the patch in Workers.</p>}
          <details>
            <summary>Scope and limits</summary>
            <label>
              Files in brief
              <input
                placeholder="src/app.ts, test/app.ts"
                value={j.files?.join(",") ?? ""}
                onInput={(e) => update(i, { files: e.currentTarget.value.split(",") })}
              />
            </label>
            <div class="studio-fields">
              <Count
                name="Worker minutes"
                value={j.timeLimitMinutes ?? 30}
                max={1440}
                onPick={(timeLimitMinutes) => update(i, { timeLimitMinutes })}
              />
              <label>
                Token limit
                <input
                  type="number"
                  min={1}
                  placeholder="Optional"
                  value={j.tokenLimit ?? ""}
                  onInput={(e) => update(i, { tokenLimit: e.currentTarget.valueAsNumber || undefined })}
                />
              </label>
            </div>
          </details>
        </div>
      ))}
      {jobs.length < 4 && (
        <button class="outline-add" type="button" onClick={() => change([...jobs, { brief: "", access: "read" }])}>
          <Icon name="add" />
          Add worker
        </button>
      )}
    </div>
  );
}
export function Editor({ steps, change, skills }: { steps: Step[]; change: (s: Step[]) => void; skills: string[] }) {
  const [index, setIndex] = useState(0);
  const drag = useRef(-1);
  const current = steps[index]!;
  const patch = (data: Partial<Step>) => change(steps.map((s, i) => (i === index ? { ...s, ...data } : s)));
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= steps.length || from === to) return;
    const next = steps.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
    setIndex(to);
  }
  return (
    <div class="stage-editor">
      <div class="studio-between">
        <strong>Stages</strong>
        <span>Drag to reorder</span>
      </div>
      <ol class="stage-list">
        {steps.map((s, i) => (
          <li
            draggable
            onDragStart={(e) => {
              drag.current = i;
              e.dataTransfer?.setData("text/plain", String(i));
            }}
            onDragEnd={() => (drag.current = -1)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              move(drag.current, i);
              drag.current = -1;
            }}
            class={i === index ? "current" : ""}
          >
            <button type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
              <Icon name="grip" />
              <b>{i + 1}</b>
              <span>{s.name || "Untitled"}</span>
              {s.gate && <small>Approval</small>}
              {!!s.jobs.length && (
                <small>
                  {s.jobs.length} {s.jobs.length === 1 ? "worker" : "workers"}
                </small>
              )}
            </button>
            <button type="button" disabled={!i} aria-label={"Move " + s.name + " up"} onClick={() => move(i, i - 1)}>
              <Icon name="up" />
            </button>
            <button
              type="button"
              disabled={i === steps.length - 1}
              aria-label={"Move " + s.name + " down"}
              onClick={() => move(i, i + 1)}
            >
              <Icon name="down" />
            </button>
          </li>
        ))}
      </ol>
      {steps.length < 20 && (
        <button
          type="button"
          class="outline-add"
          onClick={() => {
            change([...steps, step("Stage " + (steps.length + 1))]);
            setIndex(steps.length);
          }}
        >
          <Icon name="add" />
          Add stage
        </button>
      )}
      <div class="edit-stage" key={index}>
        <div class="studio-between">
          <strong>Stage {index + 1}</strong>
          {steps.length > 1 && (
            <button
              type="button"
              onClick={() => {
                change(steps.filter((_, i) => i !== index));
                setIndex(Math.max(0, index - 1));
              }}
            >
              Remove stage
            </button>
          )}
        </div>
        <label>
          Stage name
          <input value={current.name} onInput={(e) => patch({ name: e.currentTarget.value })} />
        </label>
        <label>
          Instructions
          <textarea rows={3} value={current.instructions} onInput={(e) => patch({ instructions: e.currentTarget.value })} />
        </label>
        <div class="studio-fields">
          <Model label="Stage model" value={current.model} onPick={(model) => patch({ model })} />
          <label>
            Skill
            <input
              list="studio-skills"
              placeholder="Optional"
              value={current.skill || ""}
              onInput={(e) => patch({ skill: e.currentTarget.value })}
            />
          </label>
          <datalist id="studio-skills">
            {skills.map((s) => (
              <option value={s} />
            ))}
          </datalist>
          <label>
            Checks
            <input
              placeholder="all, names or blank"
              value={current.checks === "all" ? "all" : current.checks.join(",")}
              onInput={(e) => {
                const v = e.currentTarget.value;
                patch({ checks: v === "all" ? "all" : v ? v.split(",") : [] });
              }}
            />
          </label>
          <Count name="Retries" value={current.retries} min={0} max={5} onPick={(retries) => patch({ retries })} />
        </div>
        <label class="gate-switch">
          <input type="checkbox" checked={current.gate} onChange={(e) => patch({ gate: e.currentTarget.checked })} />
          Require my approval after this stage
        </label>
        <Assignments jobs={current.jobs} change={(jobs) => patch({ jobs })} />
      </div>
    </div>
  );
}
