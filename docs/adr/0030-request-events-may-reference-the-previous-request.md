# Request events may reference the previous request

Status: accepted. Readers shipped in 0.5.14; the writer is on by default from 0.5.15.

ADR-0003 stores each message once, as a `block`, and each `request` event as its body with every message replaced by
a reference, `{ "$block": id }`. That stops the record repeating message text, but not references: request n holds n
of them, about 29 bytes each, so the record still grows with the square of the requests. On real records request
events were 45–68% of large records (30.6 MB of a 45 MB one); the average request event was 35 KB, of which about
0.5 KB was new. A simulation of the form below took that record from 45.0 MB to 15.2 MB.

## Decisions

- **A list may continue an earlier request.** In a `request` event with `encoding: "refs"`, `messages` (or the
  Responses `input`) may be `{ "$prev": n, "keep": k, "add": [refs…] }` in place of the whole list: the first `k`
  references of request `n`'s list, itself resolved the same way, followed by `add`. Everything else in the body
  (`system`, `tools`, `instructions`, the other fields, the key order) is stored as before.
- **Chains are bounded.** A chain of continuations spans at most `REQUEST_CHAIN_LIMIT` (50) requests, the full list
  it starts from included, so the writer starts a new full list at least every 50 requests and a reader resolves
  any request from at most 50 events. A chain that is longer, names a request that is not earlier in the record,
  names one not stored as references, keeps more than it had, or is in any other form, is damage: `qm request`,
  the rebuild check and every other reader report it with the reason, as they report a missing block today.
- **The hash check is unchanged.** `hash` is still the SHA-256 of the bytes sent, and is checked against the body
  rebuilt with every continuation resolved. A record with continuations rebuilds to exactly the bytes a record
  without them does.
- **The writer continues only the request it wrote last**, and only when its list starts with that request's
  references. A request written raw breaks the chain, as does a reopened record (a continued session): the next
  request holds its lists whole. Reading a record to continue keeps the request bodies back to the newest full
  list, since the newest request needs them.
- **Two releases.** Every reader (`rebuildRequest`, `RequestRebuilder`, the rebuild check, `qm request`, the
  session index, replay, the Inspector, evals) understands the form from this release. The writer uses it only when
  asked: the setting `record.requestDeltas` (false by default), or `QM_RECORD_DELTA=1` (and `=0` to force it off)
  for tests. Records written by default are byte for byte what they were, so an older version reads them. A later
  release turns the writer on by default, once versions that read the form are what people run; that release
  changes only the default.

## Why it was not on at first

An older version given a record with continuations writes each continuation object back out where the list was,
so the body it rebuilds does not match the hash: it reports nearly every request as `VERIFICATION FAILED`, and
`qm request`, the Inspector, replay and evals would fail on records that are fine. Records are shared and kept, so the version that
reads one is often not the version that wrote it. Readers ship first; the default changes when they are deployed.

**Turned on in 0.5.15.** 0.5.14 shipped every reader, so 0.5.15 writes continuations by default. That release
changes only the default: `record.requestDeltas: false` (or `QM_RECORD_DELTA=0`) still writes records byte for byte
as before, for a record that must be read by a version older than 0.5.14.

## Considered Options

- **Store each request's new messages only, keyed by message count.** Rejected: the cache marker moves from message
  to message and an earlier message can change (a mask, a summary, ADR-0020, ADR-0028), so a request is not always
  the one before plus new messages. `keep` and `add` say exactly what is kept.
- **Compress the record.** Rejected: JSONL stays greppable (ADR-0003), and compression would hide the growth
  rather than remove it.
- **No bound on chains.** Rejected: one request at the end of a long session would need every request before it,
  and one damaged event would make every later request fail to rebuild.

## Consequences

- **New record form:** a `request` body's `messages`/`input` may be a continuation; nothing else changes.
- **New setting:** `record.requestDeltas`, off by default in 0.5.14 and on by default from 0.5.15;
  `QM_RECORD_DELTA` overrides it.
- **Records written by default need qm 0.5.14 or later to read** from 0.5.15 on. An older version reports their
  requests as `VERIFICATION FAILED`; set `record.requestDeltas` to `false` to write records it can read.
- **A body that sends a `messages` or `input` object with a `$prev` key is kept raw**, so it can never be read
  back as a continuation.
