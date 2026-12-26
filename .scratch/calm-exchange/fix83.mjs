import {sub} from './sub.mjs';
sub('src/inspect.ts','} else if (event.type === "request_retry") {','} else if (event.type === "request_retry" && event.waitFrom !== "renewed-token") {');
sub('src/serve/history-work.ts','import { outputProfile }','import { DamagedRecordError } from "../record.ts";\nimport { outputProfile }');
sub('src/serve/history-work.ts',`  if (index.revision !== revision) return;
  if (mode === "output-profile") {
    // Keep both the indexed scan and the legacy reader inside the report worker.
    if (!index.strict) return outputProfile(readSession(path).events);
    return project(path, index, "request-list", outputProfile);
  }`,`  if (mode === "output-profile") {
    // This view is not pinned to a particular request. Use the latest index when
    // dequeued. If the file grows during projection, take one snapshot on this
    // worker rather than waiting for a live session to become idle.
    try {
      return project(path, index, "request-list", outputProfile) ?? outputProfile(readSession(path).events);
    } catch (error) {
      if (error instanceof DamagedRecordError) return { damagedLine: error.line };
      throw error;
    }
  }
  if (index.revision !== revision) return;`);
sub('src/serve/inspector-api.ts','    return json(data);\n  });\n\n  router.get("/api/sessions/:id/requests",',`    if (typeof data === "object" && "damagedLine" in data) {
      throw new ApiError(422, "Damaged session record at line " + data.damagedLine, { line: data.damagedLine });
    }
    return json(data);
  });

  router.get("/api/sessions/:id/requests",`);
sub('ui/components/output-details.tsx','import { api }','import { api, ApiProblem }');
sub('ui/components/output-details.tsx','.catch(() => null)',`.catch(error =>
    error instanceof ApiProblem && error.status === 422 ? error.message : null)`);
sub('ui/components/output-details.tsx','  if (!data) return','  if (typeof data === "string") return <p role="status">{data}</p>;\n  if (!data) return');
