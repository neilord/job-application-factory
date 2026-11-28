import { expect, it } from "vitest";
import { stdoutTail } from "../src/agents/structured.js";

const redacted = "[redacted verification data]";
const secret = "S3cretValueXYZ0123456789abcdef";

// Each secret straddles the 500-character cut, so its closing quote falls
// past the cut.
const boundaryCases: [string, string][] = [
  ["password=", `${"x".repeat(480)} password="${secret}" done`],
  ["api_key:", `${"x".repeat(480)} api_key: '${secret}abcdefghij'`],
  ['"token":', `${"x".repeat(470)} "token": "${secret}"`],
];

it.each(boundaryCases)(
  "redacts a %s secret that crosses the 500-character cut",
  (_, line) => {
    const tail = stdoutTail(line);
    expect(tail).not.toMatch(/S3cret/u);
    expect(tail).toContain("[redacted");
    expect(tail.endsWith("…")).toBe(true);
  },
);

it.each(boundaryCases)(
  "redacts a %s secret in a JSON result that crosses the cut",
  (_, line) => {
    const tail = stdoutTail(
      `${JSON.stringify({ type: "result", result: line })}\n`,
    );
    expect(tail).not.toMatch(/S3cret/u);
    expect(tail.startsWith("xxxx")).toBe(true);
  },
);

it("does not split a redaction marker at the cut", () => {
  const line = `${"x".repeat(470)} "token": "${secret}" and more`;
  expect(stdoutTail(line)).toBe(`${"x".repeat(470)} "token": ${redacted}…`);
});

it("redacts an unterminated quoted secret left at the end of a cut line", () => {
  // No closing quote at all, so the full-line scrub cannot match the value.
  const line = `${"x".repeat(470)} password="S3cret value with spaces ${"y".repeat(60)}`;
  expect(stdoutTail(line)).toBe(`${"x".repeat(470)} password="${redacted}…`);
});

it("keeps short lines whole and cuts long lines", () => {
  expect(stdoutTail("Not logged in")).toBe("Not logged in");
  expect(stdoutTail("y".repeat(600))).toBe(`${"y".repeat(500)}…`);
});
