import {useRef, useState} from "preact/hooks";
import {took} from "../format.ts";
import {api} from "../api.ts";
import type {BrowserActionFields} from "../../src/browser/tool.ts";
import type {VisualEvidence} from "../../src/browser/visual.ts";

function Capture({id, digest, label}: {id:string; digest:string; label:string}) {
  const [src, setSrc] = useState<string>();
  const [problem, setProblem] = useState(false);
  const loading = useRef(false);
  return <details class="capture" onToggle={e=>{
    if (!e.currentTarget.open || src || loading.current) return;
    loading.current = true;
    setProblem(false);
    api<{png:string}>("/api/sessions/" + encodeURIComponent(id) + "/screenshot/" + digest)
      .then(r=>setSrc("data:image/png;base64,"+r.png),()=>setProblem(true))
      .finally(() => { loading.current = false; });
  }}>
    <summary>{label}</summary>
    {src ? <img alt={label} src={src}/> : <p role="status">{problem ? "Screenshot unavailable. Close and reopen to retry." : "Loading screenshot…"}</p>}
  </details>;
}

export function BrowserEvidence({id, action}:{id:string; action:BrowserActionFields}) {
  const target = action.evidence;
  const label = target?.kind === "criterion" ? "Criterion " + target.number + " · " + target.text : target?.name;
  return <div class="browser-evidence">
    {label && <strong>{label}</strong>}
    {action.refused && <p>Blocked navigation outside approved origins.</p>}
    {action.screenshot && <Capture key={id + action.screenshot.sha256} id={id} digest={action.screenshot.sha256} label="Screenshot" />}
    {action.console && <details><summary>Browser console · {action.console.errors} errors</summary>
      <pre>{action.console.entries.map(e=>e.type + " · " + e.text).join("\n") || "No warnings or errors."}</pre>
    </details>}
  </div>;
}

export function CheckEvidence({id, visual}:{id:string; visual:VisualEvidence}) {
  return <div class="browser-evidence">
    <span class="muted">{visual.steps} {visual.steps === 1 ? "step" : "steps"} completed{visual.difference !== undefined && " · " + (visual.difference*100).toFixed(3) + "% of pixels changed"}</span>
    {visual.cleanupMs !== undefined && visual.cleanupMs >= 1000 &&
      <div class="muted">Browser cleanup took {took(visual.cleanupMs)} of the total time.</div>}
    {visual.expected && <Capture key={"expected:" + id + visual.expected.sha256} id={id} digest={visual.expected.sha256} label="Expected layout" />}
    {visual.actual && <Capture key={"actual:" + id + visual.actual.sha256} id={id} digest={visual.actual.sha256} label="Actual layout" />}
    {visual.console.length>0 && <details><summary>Browser console ({visual.console.length})</summary>
      <pre>{visual.console.map(e=>e.type+" · "+e.text).join("\n")}</pre>
    </details>}
  </div>;
}
