# `qm serve` accepts only the app

`qm serve` can run shell commands and write files, so it must refuse anyone but the app that started it. It listens on `127.0.0.1` only. At each launch it makes a random token and hands it to the window it serves; every request and stream must carry that token. Requests whose `Host` or `Origin` is not the app's own are refused, which also defeats DNS rebinding from a web page in the user's browser.

## Considered Options

- **A named pipe instead of TCP.** Rejected for now: WebView2 cannot open a pipe, so the Rust layer would have to relay every request and stream. Revisit if TCP proves a problem.
- **No token, relying on localhost.** Rejected: any web page can send requests to `127.0.0.1`.

## Consequences

The token is never written to a session record or to a log, like every other credential. Closing the window stops the core, so the token never outlives the app. Tests start `qm serve` with a known token and also check that a request without it, or with a foreign `Origin`, is refused.
