import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunnerContext } from "./runner-contract.ts";
import { readConfig, userConfigPath, valueAt } from "./settings.ts";
import { DESKTOP_GRACE_MS, WINDOWS_DESKTOP, describeDesktopAction, windowsDesktopTool, type DesktopBackend } from "./tools/windows-desktop.ts";
import { runWindowsDesktop } from "./tools/windows-desktop-native.ts";

export function desktopForSession(session: RunnerContext, run: DesktopBackend = runWindowsDesktop, platform = process.platform, grace = DESKTOP_GRACE_MS) {
  const { options } = session;
  const readAnswer = options.readDesktopAnswer;
  const unavailable = () => {
    if (platform !== "win32") return "Windows desktop control is available only on Windows.";
    if (!readAnswer || (session.bot && !(session.bot.name === "quartermaster" && options.coordinate)) || session.access || session.chatOnly || options.workerCancelled || options.reviewFolder || options.startedFrom?.kind === "brief") {
      return "Windows desktop control requires an interactive local qm run terminal or the native desktop app and is unavailable to workers and other bots.";
    }
    const { settings, sources } = session.settings;
    try {
      if (!settings.desktop.control || sources["desktop.control"] !== "user" || valueAt(readConfig(userConfigPath()), "desktop.control") !== true) {
        return "Windows desktop control is disabled. Only desktop.control in your user config can enable it.";
      }
    } catch {
      return "Cannot verify Windows desktop control opt-in in your user config.";
    }
  };
  const tool = windowsDesktopTool({
    unavailable,
    run,
    async approve(toolCallId, action, signal) {
      const answerText = `yes ${randomBytes(4).toString("hex")}`;
      const deadline = AbortSignal.timeout(30000);
      const waiting = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const name = WINDOWS_DESKTOP;
      session.interruptPhase = { during: "permission", toolCallId };
      try {
        const decision = await session.decideGated({
          level: "ask", // Deliberately no rule book, session level, or read-only exemption.
          signal: waiting,
          question: toolCallId,
          readAnswer: async (signal, id) => {
            const answer = await readAnswer?.(signal, id);
            return answer === undefined ? undefined : answer.trim() === answerText ? "yes" : "no";
          },
          ask: () => session.emit({
            type: "permission_asked", name, toolCallId, arguments: action, once: true,
            description: `${describeDesktopAction(action)}\nType ${answerText} within 30 seconds to allow this call only. After approval, you have ${DESKTOP_GRACE_MS / 1000} seconds to arrange the screen or focus.`,
          }),
        }, name, action);
        session.record.append("permission", { toolCallId, name, ...decision });
        session.emit({ type: "permission_decided", toolCallId, name, ...decision });
        if (decision.decision !== "allowed") return false;
      } finally {
        session.interruptPhase = { during: "tool", toolCallId };
      }
      await sleep(grace, undefined, { signal });
      return true;
    },
  });
  return { tool, enabled: () => unavailable() === undefined };
}
