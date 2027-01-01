
// The built-in texts, embedded in the executable as text (as prices/ is), so `qm.exe` needs no file beside it.
import builtinSystem from "../prompts/SYSTEM.md" with { type: "text" };
import builtinLead from "../prompts/LEAD.md" with { type: "text" };
import builtinPersona from "../prompts/PERSONA.md" with { type: "text" };
import builtinSkillsHeading from "../prompts/SKILLS-HEADING.md" with { type: "text" };
// Issue #101: the heading for `skills.catalogue: "names"`, and the one over always-on skills' bodies.
import builtinSkillsHeadingNames from "../prompts/SKILLS-HEADING-NAMES.md" with { type: "text" };
import builtinAlwaysOnHeading from "../prompts/ALWAYS-ON-HEADING.md" with { type: "text" };
import builtinHandoff from "../prompts/HANDOFF.md" with { type: "text" };
import builtinHandoffRules from "../prompts/HANDOFF-RULES.md" with { type: "text" };
import builtinRetro from "../prompts/RETRO.md" with { type: "text" };
import builtinRead from "../prompts/tools/read.md" with { type: "text" };
import builtinWrite from "../prompts/tools/write.md" with { type: "text" };
import builtinEdit from "../prompts/tools/edit.md" with { type: "text" };
import builtinShell from "../prompts/tools/shell.md" with { type: "text" };
import builtinGrep from "../prompts/tools/grep.md" with { type: "text" };
import builtinFind from "../prompts/tools/find.md" with { type: "text" };
import builtinLs from "../prompts/tools/ls.md" with { type: "text" };
import builtinJob from "../prompts/tools/job.md" with { type: "text" };
import builtinResultSearch from "../prompts/tools/result_search.md" with { type: "text" };
import builtinMemorySearch from "../prompts/tools/memory_search.md" with { type: "text" };
import builtinMemoryGet from "../prompts/tools/memory_get.md" with { type: "text" };
import builtinToolSearch from "../prompts/tools/tool_search.md" with { type: "text" };
import builtinUseTool from "../prompts/tools/use_tool.md" with { type: "text" };
// The task list's (ticket 07): the built-in extension reads them through `qm.prompt`.
import builtinTasks from "../prompts/tools/tasks.md" with { type: "text" };
import builtinTasksReminder from "../prompts/TASKS-REMINDER.md" with { type: "text" };
import builtinTasksHandoff from "../prompts/TASKS-HANDOFF.md" with { type: "text" };
// Delegating (milestone ten): the chief's tool, and the framing of a worker's brief.
import builtinDelegate from "../prompts/tools/delegate.md" with { type: "text" };
import compactWorker from "../prompts/WORKER-COMPACT.md" with { type: "text" };
import builtinWorker from "../prompts/WORKER.md" with { type: "text" };
// Code intelligence (milestone eleven): resident where the folder holds TypeScript (ADR-0025).
import builtinDefinition from "../prompts/tools/definition.md" with { type: "text" };
import builtinReferences from "../prompts/tools/references.md" with { type: "text" };
import builtinDiagnostics from "../prompts/tools/diagnostics.md" with { type: "text" };
import builtinRename from "../prompts/tools/rename.md" with { type: "text" };
// The tool-interface comparison (milestone 7B, ticket 05): the `file` tool, and the shortened descriptions (`tools.interface`).
import builtinFile from "../prompts/tools/file.md" with { type: "text" };
import shortRead from "../prompts/tools/short/read.md" with { type: "text" };
import evidenceRead from "../prompts/tools/evidence/read.md" with { type: "text" };
import evidenceEdit from "../prompts/tools/evidence/edit.md" with { type: "text" };
import evidenceWrite from "../prompts/tools/evidence/write.md" with { type: "text" };
import shortWrite from "../prompts/tools/short/write.md" with { type: "text" };
import shortEdit from "../prompts/tools/short/edit.md" with { type: "text" };
import shortShell from "../prompts/tools/short/shell.md" with { type: "text" };
import shortGrep from "../prompts/tools/short/grep.md" with { type: "text" };
import shortFind from "../prompts/tools/short/find.md" with { type: "text" };
import shortLs from "../prompts/tools/short/ls.md" with { type: "text" };
import shortJob from "../prompts/tools/short/job.md" with { type: "text" };
import shortResultSearch from "../prompts/tools/short/result_search.md" with { type: "text" };
import shortMemorySearch from "../prompts/tools/short/memory_search.md" with { type: "text" };
import shortMemoryGet from "../prompts/tools/short/memory_get.md" with { type: "text" };
import shortToolSearch from "../prompts/tools/short/tool_search.md" with { type: "text" };
import shortUseTool from "../prompts/tools/short/use_tool.md" with { type: "text" };
import shortDelegate from "../prompts/tools/short/delegate.md" with { type: "text" };
import shortDefinition from "../prompts/tools/short/definition.md" with { type: "text" };
import shortReferences from "../prompts/tools/short/references.md" with { type: "text" };
import shortDiagnostics from "../prompts/tools/short/diagnostics.md" with { type: "text" };
import shortRename from "../prompts/tools/short/rename.md" with { type: "text" };
// Workflows (milestone thirteen): how the model says a stage is done.
import builtinCoordinate from "../prompts/tools/coordinate.md" with { type: "text" };
import builtinStageDone from "../prompts/tools/stage_done.md" with { type: "text" };
// The session's browser (milestone fourteen, ADR-0029).
import builtinWebSearch from "../prompts/tools/web_search.md" with { type: "text" };
import builtinBrowser from "../prompts/tools/browser.md" with { type: "text" };

/**
 * Prompt files (ADR-0012): every text the model reads comes from a file.
 *
 * The built-in texts live in `prompts/` in the repository and are bundled.
 * A file of the same name in `~/.quartermaster/prompts/` replaces one for the
 * user, and one in the session folder's `.quartermaster/prompts/` replaces it
 * for that project. `APPEND_SYSTEM.md` in `~/.quartermaster/` and then in
 * `.quartermaster/` is added to the end of the system prompt.
 *
 * `SYSTEM.md` (and each `APPEND_SYSTEM.md`) may use placeholders for facts
 * about the session; `{{instructions}}` is the `AGENTS.md` files and
 * `{{skills}}` the skills the model may use (skills.ts). A session's
 * texts are resolved once, when it starts (`sessionPrompts`), and their
 * sources written into its `session_start`.
 */

/** Every built-in prompt file, by name. A tool's description is `tools/<tool name>.md`. */
export const BUILTIN_PROMPTS: Readonly<Record<string, string>> = {
  "SYSTEM.md": builtinSystem,
  "LEAD.md": builtinLead,
  "PERSONA.md": builtinPersona,
  "SKILLS-HEADING.md": builtinSkillsHeading,
  "SKILLS-HEADING-NAMES.md": builtinSkillsHeadingNames,
  "ALWAYS-ON-HEADING.md": builtinAlwaysOnHeading,
  "HANDOFF.md": builtinHandoff,
  "HANDOFF-RULES.md": builtinHandoffRules,
  // The retrospective's instruction (ticket 10), resolved by the built-in retro extension when a session starts.
  "RETRO.md": builtinRetro,
  "tools/read.md": builtinRead,
  "tools/write.md": builtinWrite,
  "tools/edit.md": builtinEdit,
  "tools/shell.md": builtinShell,
  "tools/grep.md": builtinGrep,
  "tools/find.md": builtinFind,
  "tools/ls.md": builtinLs,
  "tools/job.md": builtinJob,
  "tools/result_search.md": builtinResultSearch,
  "tools/memory_search.md": builtinMemorySearch,
  "tools/memory_get.md": builtinMemoryGet,
  "tools/tool_search.md": builtinToolSearch,
  "tools/use_tool.md": builtinUseTool,
  "tools/tasks.md": builtinTasks,
  "TASKS-REMINDER.md": builtinTasksReminder,
  "TASKS-HANDOFF.md": builtinTasksHandoff,
  "tools/delegate.md": builtinDelegate,
  // Resolved when a `delegate` call starts its workers; each worker's `started_from` records its source and hash.
  "WORKER.md": builtinWorker,
  "WORKER-COMPACT.md": compactWorker,
  "tools/definition.md": builtinDefinition,
  "tools/references.md": builtinReferences,
  "tools/diagnostics.md": builtinDiagnostics,
  "tools/rename.md": builtinRename,
  "tools/file.md": builtinFile,
  // `tools.interface: "short"`: a new session's built-in tools described by these instead (`toolPromptName`).
  "tools/short/read.md": shortRead,
  "tools/short/write.md": shortWrite,
  "tools/evidence/read.md": evidenceRead,
  "tools/evidence/edit.md": evidenceEdit,
  "tools/evidence/write.md": evidenceWrite,
  "tools/short/edit.md": shortEdit,
  "tools/short/shell.md": shortShell,
  "tools/short/grep.md": shortGrep,
  "tools/short/find.md": shortFind,
  "tools/short/ls.md": shortLs,
  "tools/short/job.md": shortJob,
  "tools/short/result_search.md": shortResultSearch,
  "tools/short/memory_search.md": shortMemorySearch,
  "tools/short/memory_get.md": shortMemoryGet,
  "tools/short/tool_search.md": shortToolSearch,
  "tools/short/use_tool.md": shortUseTool,
  "tools/short/delegate.md": shortDelegate,
  "tools/short/definition.md": shortDefinition,
  "tools/short/references.md": shortReferences,
  "tools/short/diagnostics.md": shortDiagnostics,
  "tools/short/rename.md": shortRename,
  "tools/coordinate.md": builtinCoordinate,
  "tools/stage_done.md": builtinStageDone,
  "tools/browser.md": builtinBrowser,
  "tools/web_search.md": builtinWebSearch,
};
