/**
 * A problem's text, and when the core's answer names a login to run (its 409
 * "not logged in … Run: qm login <provider>"), a link to the Providers
 * screen to log in there instead of a terminal.
 */
import { go } from "../state/route.ts";
import { Link } from "./common.tsx";

/** The provider a "Run: qm login <provider>" message names, if any. */
export function loginNamed(message: string): string | undefined {
  return /Run: qm login (\S+?)[.,;]?(?:\s|$)/.exec(message)?.[1];
}

export function ProblemText({ message }: { message: string }) {
  const provider = loginNamed(message);
  return (
    <>
      {message}
      {provider && (
        <>
          {" "}
          <span class="login-link">
            <Link action={() => go({ view: "providers", provider })}>Log in to {provider} on the Providers screen</Link>
          </span>
        </>
      )}
    </>
  );
}
