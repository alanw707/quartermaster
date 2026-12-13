# 04: Search a stored output

**What to build:** SQLite index behind the Output Store; the resident `result_search` tool; scoped retrieval and retention.

**Blocked by:** milestone seven's Output Store

**Covers stories:** 4

**Status:** Implemented in #32 and #35 with narrower access than the original proposal. Enable tools.result_search to search the current session only. The index shares the session output folder’s lifetime.
