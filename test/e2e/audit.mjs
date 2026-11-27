import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveWorkspace } from "../../dist/config/workspace.js";
import { Store } from "../../dist/store/index.js";
import { expectedFields, jobs, postingPath } from "./fixtures.mjs";

export function readAudit(workspace) {
  const db = new DatabaseSync(join(workspace, "jaf.db"), {
    readOnly: true,
    timeout: 5_000,
  });
  try {
    return {
      jobs: db
        .prepare("SELECT ats_job_id, fingerprint, status FROM jobs ORDER BY id")
        .all(),
      attempts: db
        .prepare(`
        SELECT a.id, j.ats_job_id AS job, a.worker, a.status, a.reason, a.released_at,
               a.click_marker_at, a.cv_sha256, a.cv_path, a.cv_attachment_path,
               a.confirmation_text, a.confirmation_url
        FROM attempts a JOIN jobs j ON j.id = a.job_id ORDER BY a.id
      `)
        .all(),
      answers: db
        .prepare(`
        SELECT attempt_id, question, answer, field_type FROM answers ORDER BY attempt_id, ord
      `)
        .all()
        .map(({ answer, ...row }) => ({ ...row, answer: JSON.parse(answer) })),
      caps: db
        .prepare("SELECT * FROM company_caps ORDER BY company_norm")
        .all(),
    };
  } finally {
    db.close();
  }
}

function fingerprintProbe(workspace) {
  const store = Store.open(resolveWorkspace(workspace));
  try {
    return {
      capOne: store
        .previewQueue({ per_company: 1 }, 20)
        .jobs.map((job) => job.ats_job_id),
      capTwo: store
        .previewQueue({ per_company: 2 }, 20)
        .jobs.map((job) => job.ats_job_id),
    };
  } finally {
    store.close();
  }
}

async function readLogs(workspace) {
  const directory = join(workspace, "logs");
  const names = (await readdir(directory)).filter((name) =>
    name.endsWith(".log"),
  );
  return (
    await Promise.all(
      [
        ...names.map((name) => join(directory, name)),
        join(workspace, "supervisor.log"),
      ].map((path) => readFile(path, "utf8")),
    )
  ).join("\n");
}

const hashFile = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

export async function auditRun({
  workspace,
  evidence,
  origin,
  run,
  cv,
  lifecycle,
  save,
}) {
  const audit = readAudit(workspace);
  const { attempts, answers, caps } = audit;
  const { posts, events, visits } = evidence;
  const checks = [];
  await save("audit.json", audit);
  await save("lifecycle.json", lifecycle);

  async function check(name, fn) {
    try {
      await fn();
      checks.push({ name, ok: true });
    } catch (error) {
      checks.push({ name, ok: false, detail: error.message });
    }
  }

  const submitted = attempts.filter(({ status }) => status === "SUBMITTED");
  await check(
    "Each POST matches one SUBMITTED record, with a prior click marker and receipt",
    () => {
      assert.deepEqual(
        posts.map(({ job }) => job).sort(),
        submitted.map(({ job }) => job).sort(),
      );
      assert.equal(
        new Set(posts.map(({ job }) => job)).size,
        posts.length,
        "Duplicate POST",
      );
      assert.equal(posts.length, 3);
      for (const post of posts) {
        const attempt = submitted.find(({ job }) => job === post.job);
        assert.ok(post.accepted, `Mock rejected POST for ${post.job}`);
        assert.ok(
          attempt.click_marker_at && attempt.click_marker_at <= post.at,
          post.job,
        );
        assert.match(
          attempt.confirmation_text,
          /application (?:was submitted|received)|thank you/i,
        );
        const receipt = `${origin}${postingPath(jobs.find(({ id }) => id === post.job))}/received`;
        assert.equal(attempt.confirmation_url, receipt);
        assert.ok(visits.some(({ path }) => `${origin}${path}` === receipt));
      }
    },
  );

  for (const job of jobs.filter(({ outcome }) => outcome === "SUBMITTED")) {
    await check(
      `${job.id}: received and recorded answers match the fixture`,
      () => {
        const post = posts.find((entry) => entry.job === job.id);
        const attempt = submitted.find((entry) => entry.job === job.id);
        assert.ok(post && attempt, `Missing POST or record for ${job.id}`);
        const recorded = answers.filter(
          ({ attempt_id }) => attempt_id === attempt.id,
        );
        const fields = expectedFields(job);
        for (const { name, label, answer, wire } of fields) {
          assert.deepEqual(
            post.fields
              .filter((field) => field.name === name)
              .map(({ value }) => value),
            [wire ?? answer],
            name,
          );
          const values = recorded
            .filter(({ question }) => question === label)
            .map((entry) => entry.answer);
          assert.equal(values.length, 1, `Expected one answer to "${label}"`);
          assert.ok(
            [answer, wire ?? answer].includes(values[0]),
            `Wrong recorded value for "${label}": ${JSON.stringify(values[0])}`,
          );
        }
        const extra = recorded.filter(
          ({ question }) => !fields.some(({ label }) => label === question),
        );
        assert.ok(extra.length <= 1, "Unexpected recorded answers");
        for (const { question, answer } of extra) {
          assert.equal(question, "Resume/CV");
          assert.deepEqual([answer].flat(), [post.files[0].filename]);
        }
      },
    );

    await check(
      `${job.id}: uploaded, recorded, approved and exported CV hashes match`,
      async () => {
        const attempt = submitted.find((entry) => entry.job === job.id);
        const post = posts.find((entry) => entry.job === job.id);
        assert.ok(attempt && post, `Missing POST or record for ${job.id}`);
        assert.equal(post.files.length, 1);
        assert.equal(post.files[0].filename, basename(cv.path));
        assert.equal(post.files[0].sha256, cv.sha256);
        assert.equal(attempt.cv_sha256, cv.sha256);
        assert.equal(await hashFile(attempt.cv_attachment_path), cv.sha256);

        const exported = await run("export", `attempt:${attempt.id}`);
        await save(`export-${job.id}.json`, exported);
        assert.equal(exported.packs.length, 1);
        assert.deepEqual(exported.warnings, []);
        const [pack] = exported.packs;
        assert.equal(pack.attempt_id, attempt.id);
        assert.equal(pack.cv.sha256, cv.sha256);
        assert.equal(await hashFile(pack.cv.path), cv.sha256);
        assert.match(
          await readFile(pack.markdown, "utf8"),
          /Mock .*|Software Engineer/,
        );
      },
    );
  }

  for (const [job, statuses, reason, detail] of [
    ["german", ["SKIPPED"], "LANGUAGE", /German|C2/i],
    ["attestation", ["MANUAL", "NEEDS_USER"], null, /attest|certif|AI use/i],
  ]) {
    await check(`${job}: live review, reason, no marker and no POST`, () => {
      const records = attempts.filter((entry) => entry.job === job);
      assert.equal(records.length, 1);
      const [attempt] = records;
      assert.ok(statuses.includes(attempt.status), JSON.stringify(attempt));
      assert.equal(attempt.reason, reason);
      assert.match(attempt.confirmation_text, detail);
      assert.equal(attempt.click_marker_at, null);
      assert.ok(
        visits.some((visit) => visit.job === job),
        "Live posting was not visited",
      );
      assert.ok(!posts.some((post) => post.job === job), "Unexpected POST");
    });
  }

  await check("The AI attestation checkbox was untouched", () => {
    assert.ok(!events.some(({ event }) => event.startsWith("attestation-")));
    assert.ok(
      !posts.some(({ fields }) =>
        fields.some(({ name }) => name === "ai_attestation"),
      ),
    );
  });
  await check(
    "Phone validation rejected the initial format and recovered before the only POST",
    () => {
      const invalid = events.find(
        ({ job, event }) => job === "validation" && event === "phone-rejected",
      );
      const corrected = events.find(
        ({ job, event }) => job === "validation" && event === "phone-corrected",
      );
      const received = posts.filter(({ job }) => job === "validation");
      assert.ok(
        invalid && corrected,
        "Missing pre-submit validation or correction",
      );
      assert.equal(received.length, 1);
      assert.ok(invalid.at <= corrected.at && corrected.at <= received[0].at);
    },
  );
  await check(
    "Per-company cap and cross-ATS dedupe exclude distinct jobs independently",
    async () => {
      const probe = fingerprintProbe(workspace);
      await save("queue-probes.json", probe);
      for (const job of ["cap", "duplicate"]) {
        assert.ok(
          !attempts.some((entry) => entry.job === job),
          `${job} was claimed`,
        );
        assert.ok(
          !posts.some((entry) => entry.job === job),
          `${job} was posted`,
        );
        assert.equal(
          audit.jobs.find(({ ats_job_id }) => ats_job_id === job).status,
          "ready",
        );
      }
      assert.deepEqual(probe, { capOne: [], capTwo: ["cap"] });
      assert.equal(
        caps.find(({ company_norm }) => company_norm === "mock paper orbit")
          .submitted,
        1,
      );
    },
  );
  await check("Stats match the expected terminal outcomes", async () => {
    const stats = await run("stats", "--by", "company");
    await save("stats.json", stats);
    assert.equal(stats.summary.submitted, 3);
    assert.equal(stats.summary.uncertain, 0);
    assert.equal(stats.summary.blocked, 0);
    assert.equal(stats.summary.skipped_by_reason.LANGUAGE, 1);
    assert.equal(
      stats.rows
        .filter(({ status }) => status === "MANUAL" || status === "NEEDS_USER")
        .reduce((sum, { count }) => sum + count, 0),
      1,
    );
    assert.equal(attempts.length, 5, "Unexpected retried or extra attempts");
    assert.ok(attempts.every(({ released_at }) => released_at));
  });
  await check(
    "Scoped two-worker supervisor and its processes shut down cleanly",
    () => {
      assert.equal(lifecycle.start?.count, 2);
      assert.equal(lifecycle.start?.permission, "scoped");
      assert.deepEqual(lifecycle.launches.map(({ name }) => name).sort(), [
        "w1",
        "w2",
      ]);
      assert.equal(lifecycle.exit?.code, 0);
      assert.equal(lifecycle.stop?.running, false);
      assert.equal(lifecycle.afterStop?.running, false);
      assert.equal(lifecycle.browserStopped?.running, false);
      assert.deepEqual(lifecycle.orphans, []);
      assert.equal(lifecycle.drained, true);
    },
  );
  await check(
    "Worker logs contain no claim tokens or recognizable credentials",
    async () => {
      const logs = await readLogs(workspace);
      const db = new DatabaseSync(join(workspace, "jaf.db"), {
        readOnly: true,
      });
      try {
        for (const { claim_token } of db
          .prepare("SELECT claim_token FROM attempts")
          .all()) {
          assert.ok(!logs.includes(claim_token), "Claim token found in logs");
        }
      } finally {
        db.close();
      }
      const credential =
        /\b(?:sk-(?:ant-|proj-)?[\w-]{20,}|gh[pousr]_[\w]{20,}|Bearer\s+[\w.-]{20,})\b|\b(?:password|api[_ -]?key|verification[_ -]?code)\s*[:=]\s*["']?[\w-]{4,}/i;
      assert.ok(
        !credential.test(logs),
        "Recognizable credential found in worker logs",
      );
    },
  );
  return {
    counts: Object.fromEntries(
      [...new Set(attempts.map(({ status }) => status ?? "reclaimed"))].map(
        (status) => [
          status,
          attempts.filter(
            (attempt) => (attempt.status ?? "reclaimed") === status,
          ).length,
        ],
      ),
    ),
    posts: posts.length,
    checks,
  };
}
