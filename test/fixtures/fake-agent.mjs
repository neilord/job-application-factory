import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const input = [];
for await (const chunk of process.stdin) input.push(chunk);
const invocation = {
  args,
  prompt: Buffer.concat(input).toString(),
  cwd: process.cwd(),
  name: process.env.JAF_WORKER,
  home: process.env.JAF_HOME,
  cdp: process.env.JAF_CDP_URL,
};
if (process.env.JAF_TEST_AGENT_LOG)
  appendFileSync(
    process.env.JAF_TEST_AGENT_LOG,
    `${JSON.stringify(invocation)}\n`,
  );

if (process.env.JAF_TEST_AGENT_MODE === "limit") {
  const [first, second] =
    args[0] === "exec"
      ? ["You've hit your us", "age limit. Try again later."]
      : ["You've hit your ", "limit · resets in 1 hour"];
  process.stderr.write(first);
  await new Promise((resolve) => setTimeout(resolve, 10));
  console.error(second);
  process.exitCode = 1;
} else if (process.env.JAF_TEST_AGENT_MODE === "scout-error") {
  console.log("Fictional stdout should stay private");
  console.error("x".repeat(6 * 1024 * 1024));
  for (let i = 1; i <= 24; i++) console.error(`Fictional diagnostic ${i}`);
  console.error("verification code: 123456");
  console.error("OPENAI_API_KEY=fictional-api-secret");
  console.error("Authorization: Bearer fictional-bearer-secret");
  console.error("Failed to start the fictional agent sandbox");
  process.exitCode = 17;
} else if (process.env.JAF_TEST_AGENT_MODE === "stdout-error") {
  console.log(
    JSON.stringify({
      type: "result",
      is_error: true,
      result: "Not logged in · Please run /login. token=fictional-secret",
    }),
  );
  process.exitCode = 1;
} else if (process.env.JAF_TEST_AGENT_MODE === "secrets") {
  process.stdout.write("123");
  process.stderr.write("Verification link: https://example.com/ver");
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.stdout.write("456 is your verification code\n");
  process.stderr.write("ify?token=secret-example");
} else if (args.includes("--output-schema") || args.includes("--json-schema")) {
  const codex = args.includes("--output-schema");
  const schema = JSON.parse(
    codex
      ? readFileSync(args[args.indexOf("--output-schema") + 1], "utf8")
      : args[args.indexOf("--json-schema") + 1],
  );
  let proposal;
  if (schema.properties.jobs) {
    const postings = JSON.parse(invocation.prompt.split("\nPostings:\n")[1]);
    const findings = JSON.parse(process.env.JAF_TEST_SCREEN_FINDINGS ?? "[]");
    // A fit review schema also asks for a verdict, which defaults to apply.
    const verdict = schema.properties.jobs.items?.properties?.fit
      ? {
          fit: "apply",
          reason: null,
          quotes: [],
          ...JSON.parse(process.env.JAF_TEST_SCREEN_VERDICT ?? "{}"),
        }
      : {};
    proposal = {
      jobs: postings.map(({ job_id }) => ({ job_id, ...verdict, findings })),
    };
    if (process.env.JAF_TEST_AGENT_MODE === "screen-incomplete")
      proposal.jobs.pop();
    // A posting whose title contains this marker makes the fake agent drop
    // its result, as a model might for one confusing posting.
    const drop = process.env.JAF_TEST_SCREEN_DROP_TITLE;
    if (drop)
      proposal.jobs = proposal.jobs.filter(
        ({ job_id }) =>
          !postings
            .find((posting) => posting.job_id === job_id)
            ?.title?.includes(drop),
      );
  } else if (schema.properties.candidates) {
    proposal = JSON.parse(process.env.JAF_TEST_POSTING_SEARCH ?? "{}");
  } else if (schema.properties.pages) {
    proposal = JSON.parse(process.env.JAF_TEST_POSTING_EXTRACTION ?? "{}");
  } else if (schema.properties.boards) {
    proposal = {
      boards: [
        {
          ats: "ashby",
          slug: "example",
          company: "Example",
          region: null,
          evidence_url:
            process.env.JAF_TEST_SCOUT_EVIDENCE ??
            "https://example.com/careers",
        },
      ],
    };
    if (process.env.JAF_TEST_AGENT_MODE === "scout-partial") {
      proposal.boards.push({
        ats: "ashby",
        slug: "fictional-books",
        company: "Fictional Books",
        region: null,
        evidence_url: "https://fictional.example.test/careers",
      });
    }
  } else {
    throw new Error("Unexpected structured output schema");
  }
  if (codex) {
    writeFileSync(
      args[args.indexOf("--output-last-message") + 1],
      JSON.stringify(proposal),
    );
  } else {
    console.log(JSON.stringify({ structured_output: proposal }));
    console.error("Diagnostic from fake Claude");
  }
} else {
  console.log(JSON.stringify(invocation));
  if (process.env.JAF_TEST_AGENT_MODE === "hold") setInterval(() => {}, 1_000);
}
