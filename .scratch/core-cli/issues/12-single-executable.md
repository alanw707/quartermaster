# 12: Ship `qm` as a single Windows executable

**What to build:** A teammate can copy one executable to a Windows machine and run `qm` without installing Bun, Node or any other toolchain.

**Blocked by:** 01

**Status:** ready-for-agent

**Covers stories:** 38

- [ ] One build command produces a single `qm.exe` with `bun build --compile`.
- [ ] The executable runs on a Windows machine that has neither Bun nor Node installed.
- [ ] The price tables and any other bundled data are inside the executable, and a file beside it or in the user's config folder can override them.
- [ ] `qm --version` prints the version and the commit it was built from.
- [ ] The test suite can run against the compiled executable as well as from source.
- [ ] A short README section says how to build and how to install.
