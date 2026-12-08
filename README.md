# Quartermaster

A coding-agent harness for the command line: `qm`.

## Build and install

Building needs [Bun](https://bun.sh) 1.4 or later and git. Running the result needs neither.

```
bun install
bun run build
```

This writes one file, `dist/qm.exe` (about 115 MB; it carries the Bun runtime). `qm --version` prints the version and the commit it was built from; a build from a working tree with uncommitted changes is marked `-dirty`.

To install, copy `qm.exe` to any folder on the target Windows machine and add that folder to `PATH`. There is nothing else to install. Credentials and session records are kept under `%USERPROFILE%\.quartermaster` (set `QM_HOME` to move them).

To run the test suite against the executable instead of the source:

```
bun run test:exe
```

This rebuilds and then runs `bun test` with `QM_CLI` pointing at `dist/qm.exe`. Set `QM_CLI` yourself to test any other copy.
