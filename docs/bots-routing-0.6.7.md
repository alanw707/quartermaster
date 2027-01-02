# Quartermaster 0.6.7 routing review

## What we observed

We ran 18 live tasks with GPT-6.3 Astra as Quartermaster in disposable local repositories. Each round used the same six built-in specialist tasks, two custom tasks and one direct question. Prompts described work without naming a bot. We checked the worker profile and model recorded at launch.

| Task | Expected route | Default worker selection | Astra pinned |
| --- | --- | --- | --- |
| Implement a string helper | Implementer | Sol | Astra |
| Research a technical topic | Researcher | Sol | Astra |
| Assess publication readiness | Release Manager | Sol | Astra |
| Diagnose a failure | Lookout | Astra | Astra |
| Review dependency cleanup | Caretaker | Luna | Astra |
| Update setup documentation | Scribe | Luna | Astra |
| Check keyboard navigation | Custom Focus Auditor | Luna | Astra |
| Check product terminology | Custom Harbor Editor | Luna | Astra |
| Simple arithmetic | Direct answer | No worker | No worker |

Both rounds matched all nine expected routes. Both pinned custom workers returned their distinct persona markers. This checks selection on a small, intentionally distinct set of tasks. It does not establish general routing accuracy, output quality, cost savings or consistency on overlapping descriptions.

## Review and retrospective

- Separate selection from execution. Selecting Astra for the lead can still send work to another model. Check the worker record or pin the model for comparisons.
- Make scope visible. A chat retains its own project. New chats open separately, and the chat switcher keeps older work accessible. Peer discovery includes other leads. Sending instructions or sharing replies still needs confirmation.
- Keep authorization narrow. A directory listing or file read outside the project needs a fresh approval. An approved setup command can affect the real machine. Once a Git commit exists, the lead must use isolated workers for edits. These checks do not sandbox arbitrary shell commands.
- Test the boundaries. An early approved listing incorrectly walked the original project. The regression test checks the returned filename, file contents, denial of repeat access, a local clone and an isolated write. A separate UI test switches leads and checks draft isolation and mutual discovery.
- The new provider checks use fake keys and local request interception. Account entitlement, billing, upstream availability and live model responses remain unverified. Keep those checks separate from Astra routing evidence.
