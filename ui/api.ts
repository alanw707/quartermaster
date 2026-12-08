/** The core's API, with the token held in memory only. */

let token = "";

/** Read the token from the address's fragment and remove it from the address bar. True when there was one. */
export function takeToken(): boolean {
  const found = new URLSearchParams(location.hash.slice(1)).get("token");
  if (found) {
    token = found;
    history.replaceState(null, "", location.pathname + location.search);
  }
  return token.length > 0;
}

/** GET a resource as text, with its response headers. An error response throws with the core's message. */
export async function apiText(path: string): Promise<{ text: string; headers: Headers }> {
  const response = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  }
  return { text: await response.text(), headers: response.headers };
}

/** GET a resource as JSON. An error response throws with the core's message. */
export async function api(path: string, init: RequestInit = {}): Promise<any> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  return body;
}
