# The app starts the shells

Windows holds up the first start of the Microsoft Store's PowerShell in each process, and not the later ones. Measured on Windows 11 with a test program of each size: about 13.5 ms for every megabyte of the programs above it. `qm.exe` is about 160 MB, as it carries the Bun runtime, and there were two in the chain: the core, and the second `qm.exe` that starts shells without blocking it (`src/shell-host.ts`). The first command waited about 5 s from the command line and 13 to 15 s in the app's window.

So `quartermaster.exe`, about 12 MB, starts them. `quartermaster.exe --shell-helper <pipe>` is the same program with no window and nothing of the app loaded (`app/src-tauri/src/shell_helper.rs`). The app starts one before the core, so the core is not above it at all, and tells the core its named pipe in `QM_SHELL_PIPE`. Without the app, `qm.exe` starts it. In the window the first command then takes under half a second.

- **Not a program of its own.** A 0.3 MB helper was built and would be a little faster. But a small unsigned program that starts PowerShell without a window is what endpoint security (Cortex XDR) is quick to stop, and it would be one more file to install, update and sign. The app was there already, and starts terminals.
- **Nothing new is asked of PowerShell.** The same arguments as before (`-Command -`), with the source on stdin, never on the command line or encoded (see `src/shell-invocation.ts`). Nothing is hidden: the helper is a child of the app, under its own name.
- **It can always do without.** With no `quartermaster.exe` beside `qm.exe`, or a helper that cannot start, does not answer within 5 s, or is stopped, `shell-host.ts` is used, and no helper is tried again in that run.
- **The pipe** has a random 128-bit name, refuses other computers, and takes one connection, after which nobody else can join. The helper ends with that connection, and after a minute if none comes. The core takes `QM_SHELL_PIPE` out of its environment before any command runs.
- **One hidden console, in UTF-8.** The first shell brings it and the helper and the later ones share it. PowerShell reads its commands in the console's code page, so on a computer set to code page 437 an accented letter in a command would arrive as two others.
- **The sandbox** (ADR-0035) has a helper of its own, which lowers itself before it starts anything.

Not tested against Cortex XDR itself: nobody here has it.
