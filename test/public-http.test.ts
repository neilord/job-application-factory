import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PublicHttp } from "../src/discovery/http.js";
import { temporaryWorkspace } from "./workspace.js";

const origin = "https://public.example";
const listings = new URL("/jobs", origin);

function fakeFetch(responses: Response[]) {
  return vi.fn<typeof fetch>(async () => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    return response;
  });
}

describe("public feed HTTP policy", () => {
  it("treats an unavailable robots.txt as absent for public feeds", async () => {
    const request = fakeFetch([
      new Response(null, { status: 401 }),
      Response.json({ jobs: [] }),
    ]);
    await expect(new PublicHttp(request, 0).json(listings)).resolves.toEqual({
      jobs: [],
    });
  });

  it("defers a long Retry-After and avoids further calls to the origin", async () => {
    const request = fakeFetch([
      new Response("Slow down", {
        status: 429,
        headers: { "retry-after": "3600" },
      }),
    ]);
    const http = new PublicHttp(request, 0);
    await expect(http.json(listings)).rejects.toMatchObject({
      code: "DISCOVERY",
      message: expect.stringContaining("429"),
    });
    await expect(http.json(listings)).rejects.toMatchObject({
      code: "DISCOVERY",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("blocks redirects to a different origin", async () => {
    const external = fakeFetch([
      new Response(null, { status: 404 }),
      Response.redirect("https://other.example/jobs"),
    ]);
    await expect(
      new PublicHttp(external, 0).json(listings),
    ).rejects.toMatchObject({
      code: "DISCOVERY",
      message: expect.stringContaining("outside"),
    });
    expect(external).toHaveBeenCalledTimes(2);
  });
});

describe("Workable's public jobs endpoint", () => {
  const documented =
    "https://www.workable.com/api/accounts/example?details=true";
  const widget =
    "https://apply.workable.com/api/v1/widget/accounts/example?details=true";

  it("allows the documented redirect and checks destination robots before fetching", async () => {
    const request = fakeFetch([
      new Response(null, { status: 404 }),
      Response.redirect(widget),
      new Response(null, { status: 404 }),
      Response.json({ jobs: [] }),
    ]);
    await expect(new PublicHttp(request, 0).json(documented)).resolves.toEqual({
      jobs: [],
    });
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      "https://www.workable.com/robots.txt",
      documented,
      "https://apply.workable.com/robots.txt",
      widget,
    ]);
  });

  it("honors destination robots disallow rules", async () => {
    const request = fakeFetch([
      new Response(null, { status: 404 }),
      Response.redirect(widget),
      new Response("User-agent: *\nDisallow: /api/"),
    ]);
    await expect(new PublicHttp(request, 0).json(documented)).rejects.toThrow(
      "disallows redirect target",
    );
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("persists a Retry-After from destination robots across invocations", async () => {
    const temp = temporaryWorkspace();
    try {
      const cache = join(temp.workspace.root, "cache");
      const redirect = [
        new Response(null, { status: 404 }),
        Response.redirect(widget),
      ];
      const first = fakeFetch([
        ...redirect,
        new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      ]);
      await expect(
        new PublicHttp(first, 0, cache).json(documented),
      ).rejects.toThrow("HTTP 429");
      const second = fakeFetch([
        new Response(null, { status: 404 }),
        Response.redirect(widget),
      ]);
      await expect(
        new PublicHttp(second, 0, cache).json(documented),
      ).rejects.toThrow("Try again later");
      expect(second).toHaveBeenCalledTimes(2);
    } finally {
      temp.cleanup();
    }
  });

  it("rejects a cross-origin redirect that changes the board slug", async () => {
    const request = fakeFetch([
      new Response(null, { status: 404 }),
      Response.redirect(widget.replace("/example?", "/other?")),
    ]);
    await expect(new PublicHttp(request, 0).json(documented)).rejects.toThrow(
      "outside",
    );
    expect(request).toHaveBeenCalledTimes(2);
  });
});
