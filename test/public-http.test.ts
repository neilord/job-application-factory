import { describe, expect, it, vi } from "vitest";
import { PublicHttp } from "../src/discovery/http.js";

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
