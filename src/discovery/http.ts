import { join } from "node:path";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import { publicWebRequest } from "./public-web.js";
import { readRetryAfter, saveRetryAfter } from "./retry-cache.js";
import { robotsPolicy } from "./robots.js";

const product = "job-application-factory";
const maxBackoff = 15_000;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function retryDelay(header: string | null, attempt: number): number {
  if (header && /^\d+$/u.test(header))
    return Math.min(Number(header) * 1000, 8_640_000_000_000_000 - Date.now());
  const date = header ? Date.parse(header) : Number.NaN;
  return Number.isFinite(date)
    ? Math.max(0, date - Date.now())
    : 1000 * 2 ** attempt;
}

function workableRedirect(from: URL, to: URL): boolean {
  // Workable documents the public www endpoint, which redirects to this widget path.
  const slug = /^\/api\/accounts\/([a-z0-9][a-z0-9_-]{0,98})$/u.exec(
    from.pathname,
  )?.[1];
  return (
    from.origin === "https://www.workable.com" &&
    slug !== undefined &&
    to.origin === "https://apply.workable.com" &&
    to.pathname === `/api/v1/widget/accounts/${slug}` &&
    from.search === "?details=true" &&
    to.search === from.search
  );
}

function recruiteeNotHosted(origin: string, to: URL): boolean {
  // Recruitee answers every unknown subdomain with this redirect.
  return (
    /^https:\/\/[a-z0-9-]+\.recruitee\.com$/u.test(origin) &&
    to.origin === "https://recruitee.com" &&
    to.pathname === "/careers_not_hosted"
  );
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read().catch(() => {
      throw new JafError(
        "DISCOVERY",
        "Unable to finish reading the public response.",
      );
    });
    if (done) return text + decoder.decode();
    bytes += value.length;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new JafError(
        "DISCOVERY",
        "Public response exceeded the size limit.",
      );
    }
    text += decoder.decode(value, { stream: true });
  }
}

export class PublicPageError extends JafError {
  constructor(
    readonly status: number,
    readonly url: URL,
  ) {
    super("DISCOVERY", `Posting page returned HTTP ${status}.`);
  }
}

type PostingRequest = {
  check(url: URL): void;
  run<T>(host: string, task: () => Promise<T>): Promise<T>;
};

export class PublicHttp {
  private readonly robots = new Map<string, Promise<string>>();
  private readonly lastRequest = new Map<string, number>();
  private readonly retryAfter = new Map<string, number>();

  constructor(
    private readonly request: typeof fetch = fetch,
    private readonly intervalMs = 1000,
    private readonly cacheDir?: string,
    private readonly postingRequest: typeof fetch = request,
  ) {}

  static forWorkspace({ root }: Pick<WorkspacePaths, "root">): PublicHttp {
    return new PublicHttp(fetch, 1000, join(root, "cache"), publicWebRequest);
  }

  async json(value: URL | string): Promise<unknown> {
    const text = await this.read(value, "application/json", 32 * 1024 * 1024);
    try {
      return JSON.parse(text);
    } catch {
      throw new JafError("DISCOVERY", "Public feed returned invalid JSON.");
    }
  }

  html(value: URL | string): Promise<string> {
    return this.read(value, "text/html", 2 * 1024 * 1024);
  }

  async postingHtml(value: URL, policy: PostingRequest) {
    let url = value;
    for (let redirects = 0; redirects <= 3; redirects++) {
      policy.check(url);
      const current = url;
      const page = await policy.run(url.hostname, async () => {
        const response = await this.allowedGet(
          current,
          "text/html",
          redirects,
          true,
        );
        const location = response.headers.get("location");
        if (redirectStatuses.has(response.status) && location) {
          await response.body?.cancel();
          const target = URL.parse(location, current);
          if (
            target?.protocol !== "https:" ||
            target.username ||
            target.password ||
            target.port
          )
            throw new JafError(
              "DISCOVERY",
              "Expected a public HTTPS posting redirect.",
            );
          return { target };
        }
        if (response.status !== 200 || response.headers.has("content-range")) {
          await response.body?.cancel();
          if (!response.headers.has("content-range"))
            throw new PublicPageError(response.status, current);
          throw new JafError(
            "DISCOVERY",
            "Posting returned a partial response.",
          );
        }
        return { html: await readBody(response, 2 * 1024 * 1024) };
      });
      if (page.html !== undefined) return { url: current, html: page.html };
      url = page.target;
    }
    throw new JafError("DISCOVERY", "Posting exceeded the redirect limit.");
  }

  xml(value: URL | string): Promise<string> {
    return this.read(
      value,
      "application/rss+xml, application/xml, text/xml",
      32 * 1024 * 1024,
    );
  }

  private async read(
    value: URL | string,
    accept: string,
    maxBytes: number,
  ): Promise<string> {
    let url = new URL(value);
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (url.protocol !== "https:" || url.username || url.password || url.port)
        throw new JafError("DISCOVERY", "Expected a public HTTPS feed.");
      const response = await this.allowedGet(url, accept, redirects);
      const location = response.headers.get("location");
      if (redirectStatuses.has(response.status) && location) {
        await response.body?.cancel();
        const target = URL.parse(location, url);
        if (
          !target ||
          target.username ||
          target.password ||
          (target.origin !== url.origin && !workableRedirect(url, target))
        )
          throw new JafError(
            "DISCOVERY",
            "Public feed redirected outside its provider origin.",
          );
        url = target;
        continue;
      }
      if (response.status !== 200 || response.headers.has("content-range")) {
        await response.body?.cancel();
        throw new JafError(
          "DISCOVERY",
          `Public feed returned HTTP ${response.status}${response.headers.has("content-range") ? " with Content-Range" : ""}.`,
        );
      }
      return readBody(response, maxBytes);
    }
    throw new JafError("DISCOVERY", "Public feed exceeded the redirect limit.");
  }

  private async allowedGet(
    url: URL,
    accept: string,
    redirects: number,
    posting = false,
  ) {
    const policy = robotsPolicy(
      await this.policy(url.origin, posting),
      url,
      product,
    );
    if (!policy.allowed) {
      throw new JafError(
        "DISCOVERY",
        `robots.txt disallows ${redirects > 0 ? "redirect target " : ""}${url.pathname}.`,
      );
    }
    return this.get(url, accept, policy.delay, posting);
  }

  private policy(origin: string, posting: boolean): Promise<string> {
    const key = posting ? `posting:${origin}` : origin;
    const cached = this.robots.get(key);
    if (cached) return cached;
    const pending = this.fetchPolicy(origin, posting).catch((error) => {
      this.robots.delete(key);
      throw error;
    });
    this.robots.set(key, pending);
    return pending;
  }

  private async fetchPolicy(origin: string, posting: boolean): Promise<string> {
    let url = new URL("/robots.txt", origin);
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await this.get(url, "text/plain", 0, posting);
      const { status } = response;
      if (status === 200 && !response.headers.has("content-range"))
        return readBody(response, 512 * 1024);
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (redirectStatuses.has(status) && location) {
        const target = URL.parse(location, url);
        if (target && recruiteeNotHosted(origin, target))
          throw new JafError(
            "DISCOVERY",
            "Recruitee does not host a careers site for this slug.",
            { origin },
          );
        if (target?.origin !== origin || target.username || target.password)
          throw new JafError(
            "DISCOVERY",
            "robots.txt redirected outside its provider origin.",
            { origin, ...(target ? { target: target.origin } : {}) },
          );
        url = target;
        continue;
      }
      // RFC 9309 allows access when robots.txt is unavailable (4xx).
      if (status >= 400 && status < 500 && status !== 429) return "";
      throw new JafError(
        "DISCOVERY",
        `Unable to read robots.txt (HTTP ${status}).`,
      );
    }
    throw new JafError("DISCOVERY", "robots.txt exceeded the redirect limit.");
  }

  private async get(
    url: URL,
    accept: string,
    crawlDelay = 0,
    posting = false,
  ): Promise<Response> {
    if (url.protocol !== "https:" || url.username || url.password)
      throw new JafError("DISCOVERY", "Expected a credential-free HTTPS feed.");

    const interval = Math.max(this.intervalMs, crawlDelay);
    for (let attempt = 0; ; attempt++) {
      for (;;) {
        const persisted = this.cacheDir
          ? await readRetryAfter(this.cacheDir, url.origin)
          : 0;
        // Check and claim the origin's slot without awaiting in between, so
        // concurrent callers never start two requests inside one interval.
        const wait =
          Math.max(
            persisted,
            (this.lastRequest.get(url.origin) ?? 0) + interval,
            this.retryAfter.get(url.origin) ?? 0,
          ) - Date.now();
        if (wait <= 0) break;
        if (wait > maxBackoff)
          throw new JafError(
            "DISCOVERY",
            "Provider requested a longer request interval. Try again later.",
          );
        await new Promise<void>((resolve) => setTimeout(resolve, wait));
      }
      this.lastRequest.set(url.origin, Date.now());
      let response: Response;
      try {
        const request = posting ? this.postingRequest : this.request;
        response = await request(url, {
          headers: {
            accept,
            "user-agent": `${product}/0.1`,
            "cache-control": "no-cache",
          },
          credentials: "omit",
          redirect: "manual",
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        if (attempt >= 2)
          throw new JafError("DISCOVERY", `Unable to reach ${url.hostname}.`);
        this.retryAfter.set(url.origin, Date.now() + retryDelay(null, attempt));
        continue;
      }
      if (response.status !== 429 && response.status < 500) return response;
      const retryAfter = response.headers.get("retry-after");
      const backoff = retryDelay(retryAfter, attempt);
      const until = Date.now() + backoff;
      if (this.cacheDir && (response.status === 429 || retryAfter)) {
        await saveRetryAfter(this.cacheDir, url.origin, until).catch(
          async (error) => {
            await response.body?.cancel();
            throw error;
          },
        );
      }
      this.retryAfter.set(
        url.origin,
        Math.max(this.retryAfter.get(url.origin) ?? 0, until),
      );
      if (attempt >= 2 || backoff > maxBackoff) return response;
      await response.body?.cancel();
    }
  }
}
