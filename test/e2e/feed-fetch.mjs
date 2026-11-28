// Preloaded only for boards import and discover. Keep the CLI's HTTPS and
// provider checks intact, then route its actual feed I/O to the fixture server.
import assert from "node:assert/strict";

const origin = process.env.JAF_E2E_ORIGIN;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const request = globalThis.fetch;

globalThis.fetch = (input, options) => {
  const url = new URL(input);
  const provider = {
    "https://api.ashbyhq.com": [
      "ashby",
      /^\/posting-api\/job-board\/([\w-]+)$/,
    ],
    "https://boards-api.greenhouse.io": [
      "greenhouse",
      /^\/v1\/boards\/([\w-]+)\/jobs$/,
    ],
  }[url.origin];
  assert.ok(provider, `Unexpected fixture feed origin: ${url.origin}`);
  const [ats, pattern] = provider;
  if (url.pathname === "/robots.txt") {
    return request(`${origin}/robots.txt`, options);
  }
  const slug = pattern.exec(url.pathname)?.[1];
  assert.ok(slug, `Unexpected fixture feed path: ${url.pathname}`);
  return request(`${origin}/feeds/${ats}/${slug}`, options);
};
