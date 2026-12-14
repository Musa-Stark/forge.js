export interface TestResponse<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  /** Send without the cookie jar (e.g. to test a public route). */
  noCookies?: boolean;
  /** Pass `FormData` for multipart uploads. */
  form?: FormData;
}

interface StoredCookie {
  name: string;
  value: string;
  path: string;
}

/** RFC 6265, 5.1.4: the cookie path is the request path, or a parent of it that ends at a "/". */
const pathMatches = (cookiePath: string, requestPath: string): boolean =>
  requestPath === cookiePath || (requestPath.startsWith(cookiePath) && (cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/"));

/**
 * A tiny `fetch` wrapper with a cookie jar, so session flows read like a browser's. Like a browser, it keeps a cookie per name
 * and path and sends it only to the routes under its `Path`, so a refresh cookie that is limited to the refresh route is not
 * sent anywhere else.
 */
export class TestClient {
  private jar: StoredCookie[] = [];

  constructor(private readonly baseUrl: string) {}

  /** The cookies by name. When one name is held for several paths, the value of the most specific path is shown. */
  get cookies(): Record<string, string> {
    const byName = new Map<string, StoredCookie>();
    for (const cookie of this.jar) {
      const held = byName.get(cookie.name);
      if (!held || cookie.path.length > held.path.length) byName.set(cookie.name, cookie);
    }
    return Object.fromEntries([...byName].map(([name, cookie]) => [name, cookie.value]));
  }

  /** Replaces every cookie of this name with one for the whole API, so it is sent to every route. */
  setCookie(name: string, value: string): void {
    this.jar = this.jar.filter((cookie) => cookie.name !== name);
    this.jar.push({ name, value, path: "/" });
  }

  clearCookies(): void {
    this.jar = [];
  }

  get<T = any>(path: string, options?: RequestOptions) {
    return this.request<T>("GET", path, undefined, options);
  }
  post<T = any>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>("POST", path, body, options);
  }
  put<T = any>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>("PUT", path, body, options);
  }
  patch<T = any>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>("PATCH", path, body, options);
  }
  delete<T = any>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>("DELETE", path, body, options);
  }

  async request<T = any>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<TestResponse<T>> {
    const headers: Record<string, string> = { ...options.headers };
    const requestPath = new URL(`${this.baseUrl}${path}`).pathname;
    const matching = options.noCookies ? [] : this.jar.filter((cookie) => pathMatches(cookie.path, requestPath));
    if (matching.length > 0) {
      // The most specific path first, as a browser sends them.
      headers.cookie = [...matching].sort((a, b) => b.path.length - a.path.length).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
    }

    let payload: string | FormData | undefined;
    if (options.form) payload = options.form;
    else if (body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      headers["content-type"] ??= "application/json";
    }

    // Redirects are returned, not followed: tests assert on the 302 and its Location header.
    const res = await fetch(`${this.baseUrl}${path}`, { method, headers, redirect: "manual", ...(payload !== undefined ? { body: payload } : {}) });
    this.absorbCookies(res);

    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  private absorbCookies(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair = "", ...attrs] = line.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const attribute = (wanted: string) => attrs.map((a) => a.trim()).find((a) => a.toLowerCase().startsWith(`${wanted}=`))?.slice(wanted.length + 1);
      const path = attribute("path") ?? "/";
      const maxAge = attribute("max-age");
      const expires = attribute("expires");
      const expired = (maxAge !== undefined && Number(maxAge) <= 0) || (expires !== undefined && new Date(expires).getTime() < Date.now());
      // A cookie is identified by its name and path, so a clear with another path leaves the cookie alone, as in a browser.
      this.jar = this.jar.filter((cookie) => !(cookie.name === name && cookie.path === path));
      if (value && !expired) this.jar.push({ name, value, path });
    }
  }
}
