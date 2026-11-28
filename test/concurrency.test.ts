import { describe, expect, it, vi } from "vitest";
import { limiterKey } from "../src/discovery/adapters.js";
import { PublicHttp } from "../src/discovery/http.js";
import { createLimiter } from "../src/discovery/limiter.js";
import { JafError } from "../src/errors.js";
import { runBoards } from "../src/registry/index.js";
import type { Ats } from "../src/registry/schema.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("concurrency limiter", () => {
  it("caps tasks per host and globally, letting other hosts pass a saturated one", async () => {
    const limiter = createLimiter({ global: 3, perHost: 2 });
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const started: string[] = [];
    const task = (host: string, id: string) =>
      limiter.run(host, async () => {
        started.push(id);
        const gate = deferred();
        gates.set(id, gate);
        await gate.promise;
        return id;
      });
    const results = Promise.all([
      task("a", "a1"),
      task("a", "a2"),
      task("a", "a3"),
      task("b", "b1"),
      task("b", "b2"),
    ]);
    await tick();
    // a3 waits for host a; b1 takes the last global slot ahead of it.
    expect(started).toEqual(["a1", "a2", "b1"]);
    gates.get("b1")?.resolve();
    await tick();
    expect(started).toEqual(["a1", "a2", "b1", "b2"]);
    gates.get("a1")?.resolve();
    await tick();
    expect(started).toEqual(["a1", "a2", "b1", "b2", "a3"]);
    for (const id of ["a2", "a3", "b2"]) gates.get(id)?.resolve();
    await expect(results).resolves.toEqual(["a1", "a2", "a3", "b1", "b2"]);
  });

  it("frees the slot when a task fails", async () => {
    const limiter = createLimiter({ global: 1, perHost: 1 });
    const failing = limiter.run("a", async () => {
      throw new Error("boom");
    });
    const next = limiter.run("a", async () => "next");
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBe("next");
  });

  it("rejects limits below one", () => {
    expect(() => createLimiter({ global: 0, perHost: 1 })).toThrow(RangeError);
  });
});

describe("runBoards", () => {
  const boards = ["one", "two", "three", "four"].map((slug) => ({
    ats: "recruitee",
    slug,
  }));

  it("runs boards concurrently, keeps input order, and collects board failures", async () => {
    let active = 0;
    let peak = 0;
    const progress = vi.fn();
    const result = await runBoards(
      boards,
      async ({ slug }) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) =>
          setTimeout(resolve, slug === "one" ? 20 : 5),
        );
        active--;
        if (slug === "three")
          throw new JafError("DISCOVERY", "Public feed returned HTTP 404.");
        return { postings: slug.length };
      },
      {
        limits: { global: 4, perHost: 4 },
        host: ({ slug }) => `${slug}.recruitee.com`,
        onProgress: progress,
      },
    );
    expect(peak).toBe(4);
    expect(result.results.map(({ slug }) => slug)).toEqual([
      "one",
      "two",
      "four",
    ]);
    expect(result.failures).toEqual([
      {
        ats: "recruitee",
        slug: "three",
        code: "DISCOVERY",
        message: "Public feed returned HTTP 404.",
        details: undefined,
      },
    ]);
    expect(progress).toHaveBeenCalledTimes(4);
    expect(progress).toHaveBeenLastCalledWith({
      done: 4,
      total: 4,
      failed: 1,
    });
  });

  it("stays sequential without limits", async () => {
    let active = 0;
    let peak = 0;
    await runBoards(boards, async () => {
      active++;
      peak = Math.max(peak, active);
      await tick();
      active--;
      return {};
    });
    expect(peak).toBe(1);
  });

  it("stops starting boards after an unexpected error and rethrows it", async () => {
    const seen: string[] = [];
    await expect(
      runBoards(
        boards,
        async ({ slug }) => {
          seen.push(slug);
          if (slug === "one") throw new TypeError("bug");
          return {};
        },
        { limits: { global: 1, perHost: 1 } },
      ),
    ).rejects.toThrow("bug");
    expect(seen).toEqual(["one"]);
  });
});

describe("public feed spacing under concurrency", () => {
  it("never starts two requests to one origin inside the interval", async () => {
    const interval = 40;
    const starts: number[] = [];
    const request = vi.fn<typeof fetch>(async (raw) => {
      if (new URL(String(raw)).pathname === "/robots.txt") {
        // A slow robots.txt lets the interval lapse before both feeds go.
        await new Promise((resolve) => setTimeout(resolve, interval * 2));
        return new Response(null, { status: 404 });
      }
      starts.push(performance.now());
      return Response.json({ jobs: [] });
    });
    const http = new PublicHttp(request, interval);
    await Promise.all([
      http.json("https://feeds.example/one"),
      http.json("https://feeds.example/two"),
      http.json("https://feeds.example/three"),
    ]);
    expect(starts).toHaveLength(3);
    for (let index = 1; index < starts.length; index++)
      expect(
        (starts[index] as number) - (starts[index - 1] as number),
      ).toBeGreaterThanOrEqual(interval - 2);
  });
});

describe("limiter keys", () => {
  const key = (ats: Ats, slug: string, region?: "eu") =>
    limiterKey({ ats, slug, company: "Example", ...(region && { region }) });

  it("counts every Recruitee subdomain as one host", () => {
    expect(key("recruitee", "alpha")).toBe(key("recruitee", "bravo"));
  });

  it("uses the feed host for providers with a shared API host", () => {
    expect(key("greenhouse", "alpha")).toBe("boards-api.greenhouse.io");
    expect(key("lever", "alpha")).toBe("api.lever.co");
    expect(key("lever", "alpha", "eu")).toBe("api.eu.lever.co");
    expect(key("ashby", "alpha")).toBe("api.ashbyhq.com");
  });
});
