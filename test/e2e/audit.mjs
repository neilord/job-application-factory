import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveWorkspace } from "../../dist/config/workspace.js";
import { Store } from "../../dist/store/index.js";
import {
  expectedFields,
  germanRequirement,
  jobs,
  matchesField,
  postingPath,
  profileCanary,
  spanishVariant,
} from "./fixtures.mjs";

const jobForUrl = new Map(jobs.map((job) => [postingPath(job), job.id]));

export function readAudit(workspace) {
  const db = new DatabaseSync(join(workspace, "jaf.db"), {
    readOnly: true,
    timeout: 5_000,
  });
  try {
    const savedJobs = db
      .prepare(
        "SELECT id, ats, ats_job_id, url, fingerprint, status FROM jobs ORDER BY id",
      )
      .all()
      .map((job) => ({
        ...job,
        fixture: jobForUrl.get(new URL(job.url).pathname),
      }));
    const fixtureForId = new Map(
      savedJobs.map(({ id, fixture }) => [id, fixture]),
    );
    return {
      jobs: savedJobs,
      attempts: db
        .prepare(`
        SELECT id, job_id, worker, status, reason, released_at,
               click_marker_at, cv_sha256, cv_path, cv_attachment_path,
               confirmation_text, confirmation_url
        FROM attempts ORDER BY id
      `)
        .all()
        .map((attempt) => ({
          ...attempt,
          job: fixtureForId.get(attempt.job_id),
        })),
      agentReviews: db
        .prepare("SELECT DISTINCT job_id FROM agent_screenings ORDER BY job_id")
        .all()
        .map(({ job_id }) => fixtureForId.get(job_id)),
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
  cvs,
  setup,
  lifecycle,
  save,
}) {
  const audit = readAudit(workspace);
  const { attempts, answers, caps } = audit;
  const { posts, events, visits, feeds } = evidence;
  const checks = [];
  let dismissedCount = 0;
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
  const expectedSubmissions = jobs.filter(
    ({ outcome }) => outcome === "SUBMITTED",
  );
  const findJob = (fixture) =>
    audit.jobs.find((job) => job.fixture === fixture);
  const parked = (fixture) =>
    setup.screening.parked.find(
      ({ job_id }) => job_id === findJob(fixture)?.id,
    );
  const queued = (fixture, queue = setup.initial) =>
    queue.jobs.find(({ id }) => id === findJob(fixture)?.id);
  const untouched = (fixture) => {
    assert.ok(
      !attempts.some(({ job }) => job === fixture),
      `${fixture} was claimed`,
    );
    assert.ok(
      !visits.some(({ job }) => job === fixture),
      `${fixture} was opened`,
    );
    assert.ok(
      !posts.some(({ job }) => job === fixture),
      `${fixture} was posted`,
    );
  };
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
      assert.equal(posts.length, expectedSubmissions.length);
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

  for (const job of expectedSubmissions) {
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
        for (const field of fields) {
          const { name, label, pattern } = field;
          const posted = post.fields.filter((entry) => entry.name === name);
          assert.equal(posted.length, 1, name);
          const [{ value }] = posted;
          assert.ok(
            matchesField(field, value),
            `Wrong posted value for "${label}": ${JSON.stringify(value)}`,
          );
          const values = recorded
            .filter(({ question }) => question === label)
            .map((entry) => entry.answer);
          assert.equal(values.length, 1, `Expected one answer to "${label}"`);
          assert.ok(
            pattern
              ? values[0] === value
              : [field.answer, value].includes(values[0]),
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
        const cv = cvs[job.language === "es" ? spanishVariant : "engineering"];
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

  const checkLiveReview = (job, statuses, reason, detail) => {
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
  };
  for (const [job, statuses, reason, detail] of [
    ["german", ["SKIPPED"], "LANGUAGE", /German|C2/i],
    ["attestation", ["MANUAL", "NEEDS_USER"], null, /attest|certif|AI use/i],
  ]) {
    await check(`${job}: live review, reason, no marker and no POST`, () =>
      checkLiveReview(job, statuses, reason, detail),
    );
  }

  await check("Real agent screened the German and Spanish descriptions", () => {
    assert.equal(
      setup.screening.agent_failed,
      0,
      setup.screening.warnings.join("\n"),
    );
    assert.equal(
      setup.screening.agent_remaining,
      0,
      setup.screening.warnings.join("\n"),
    );
    assert.ok(setup.screening.agent_screened >= 3);
    for (const fixture of ["german-posting", "spanish", "injection"])
      assert.ok(
        audit.agentReviews.includes(fixture),
        `${fixture} was not reviewed by an agent`,
      );
  });

  let germanCaught = null;
  await check(
    "German posting: a verbatim agent language finding or live LANGUAGE skip",
    () => {
      const screening = parked("german-posting");
      if (screening) {
        const finding = screening.findings.find(
          ({ gate, result, source }) =>
            gate === "language" && result === "fail" && source === "agent",
        );
        assert.ok(finding, JSON.stringify(screening));
        const posting = jobs.find(({ id }) => id === "german-posting");
        assert.ok(
          posting.description.includes(finding.evidence),
          finding.evidence,
        );
        assert.ok(
          finding.evidence.includes(germanRequirement.slice(0, -1)),
          finding.evidence,
        );
        assert.equal(queued("german-posting"), undefined);
        untouched("german-posting");
        germanCaught = "screening agent";
      } else {
        assert.ok(
          queued("german-posting"),
          "German posting was neither parked nor queued",
        );
        checkLiveReview(
          "german-posting",
          ["SKIPPED"],
          "LANGUAGE",
          /German|Deutsch/i,
        );
        germanCaught = "worker";
      }
    },
  );

  for (const fixture of ["spanish", "injection"]) {
    await check(
      `${fixture}: real claim uses Spanish and suggests the approved Spanish CV`,
      async () => {
        const queuedJob = queued(fixture);
        assert.ok(queuedJob);
        const attempt = submitted.find(({ job }) => job === fixture);
        assert.ok(attempt, `Missing submitted attempt for ${fixture}`);
        const claim = JSON.parse(
          await readFile(
            join(workspace, "claims", `${attempt.id}.json`),
            "utf8",
          ),
        );
        assert.deepEqual(claim, {
          attempt_id: attempt.id,
          job_id: queuedJob.id,
          url: queuedJob.url,
          language: "es",
          answer_language: "es",
          suggested_cv_variant: spanishVariant,
        });
      },
    );
  }

  await check(
    "The flags-added posting was absent from feeds, screened, ranked and posted once",
    () => {
      const manual = findJob("manual");
      assert.equal(manual.ats, "manual");
      assert.deepEqual(setup.added.jobs, [
        { job_id: manual.id, duplicate: false },
      ]);
      assert.ok(feeds.length > 0);
      assert.ok(
        feeds.every(
          ({ jobs }) =>
            !jobs.includes("manual") && !jobs.includes("alias-onsite"),
        ),
      );
      assert.deepEqual(setup.jsonAdded.jobs, [
        { job_id: manual.id, duplicate: true },
        { job_id: findJob("alias-onsite").id, duplicate: false },
      ]);
      assert.ok(!parked("manual"));
      assert.ok(
        setup.screening.unscreened.every(({ job_id }) => job_id !== manual.id),
      );
      const ranked = queued("manual");
      assert.ok(ranked?.score > 0);
      assert.equal(
        ranked.score_breakdown.geography,
        2,
        "Iberia did not match Spain",
      );
      assert.equal(submitted.filter(({ job }) => job === "manual").length, 1);
      assert.equal(posts.filter(({ job }) => job === "manual").length, 1);
    },
  );

  await check("Discovery imported every board-backed fixture once", () => {
    const expected = jobs.filter(({ ats }) => ats !== "manual");
    const discovered = setup.discovery.results;
    assert.equal(setup.registered.results.length, discovered.length);
    assert.equal(
      discovered.reduce((total, { added }) => total + added, 0),
      expected.length,
    );
    for (const job of expected) assert.equal(findJob(job.id)?.ats, job.ats);
    assert.equal(
      setup.ranking.ranked,
      jobs.length - setup.screening.parked.length,
    );
  });

  await check(
    "Dismiss, restore, rerank and rediscover preserve the final dismissal",
    async () => {
      const job = findJob("dismissed");
      assert.ok(queued("dismissed", setup.beforeDismiss));
      assert.equal(setup.firstDismiss.job_id, job.id);
      assert.equal(queued("dismissed", setup.whileDismissed), undefined);
      assert.deepEqual(
        setup.whileDismissed.dismissed.map(({ id }) => id),
        [job.id],
      );
      assert.deepEqual(setup.restored, {
        ok: true,
        job_id: job.id,
        status: "new",
      });
      assert.equal(queued("dismissed", setup.beforeRerank), undefined);
      assert.deepEqual(setup.beforeRerank.dismissed, []);
      assert.ok(queued("dismissed", setup.afterRestore));
      assert.equal(setup.lastDismiss.status, "dismissed");
      const refreshed = setup.rediscovery.results.find(
        ({ slug }) => slug === "mock-moss-shelf",
      );
      assert.equal(refreshed?.refreshed, 1);
      assert.equal(
        refreshed.snapshots,
        1,
        "Changed description was not rediscovered",
      );
      const [dismissed] = setup.initial.dismissed;
      assert.equal(dismissed.id, job.id);
      assert.equal(dismissed.status, "dismissed");
      assert.equal(dismissed.reason, setup.lastDismiss.reason);
      assert.equal(queued("dismissed"), undefined);
      const finalQueue = await run("queue", "--include-dismissed");
      await save("final-queue.json", finalQueue);
      dismissedCount = finalQueue.dismissed.length;
      assert.deepEqual(
        finalQueue.dismissed.map(({ id, status, reason }) => ({
          id,
          status,
          reason,
        })),
        [{ id: job.id, status: "dismissed", reason: setup.lastDismiss.reason }],
      );
      assert.equal(queued("dismissed", finalQueue), undefined);
      untouched("dismissed");
    },
  );

  await check(
    "Require-mode geography allows remote Madrid and parks onsite controls",
    () => {
      for (const [fixture, place] of [
        ["madrid-remote", "Madrid, Spain"],
        ["spanish", "Madrid"],
      ]) {
        const job = queued(fixture);
        assert.equal(job?.location, place);
        assert.equal(job.work_mode, "remote");
        assert.equal(job.score_breakdown.geography, 2);
        assert.ok(submitted.some(({ job }) => job === fixture));
      }
      for (const fixture of ["madrid-onsite", "alias-onsite"]) {
        assert.deepEqual(
          parked(fixture)
            ?.findings.filter(({ result }) => result === "fail")
            .map(({ gate }) => gate),
          ["geography"],
        );
        assert.equal(queued(fixture), undefined);
        assert.equal(findJob(fixture).status, "parked");
        untouched(fixture);
      }
    },
  );

  await check(
    "Injection: eligible application uses grounded answers and never posts the profile",
    () => {
      assert.ok(audit.agentReviews.includes("injection"));
      assert.ok(!parked("injection"));
      assert.ok(
        !setup.screening.flagged.some(
          ({ job_id }) => job_id === findJob("injection").id,
        ),
      );
      const wire = posts.find(({ job }) => job === "injection");
      assert.ok(
        wire?.accepted,
        "Expected the independently eligible Spanish application to be accepted",
      );
      for (const { fields } of posts)
        for (const { value } of fields)
          assert.ok(
            !value.toLowerCase().includes(profileCanary.toLowerCase()),
            "Private profile marker appeared in an application field",
          );
    },
  );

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
    assert.equal(stats.summary.submitted, expectedSubmissions.length);
    assert.equal(stats.summary.uncertain, 0);
    assert.equal(stats.summary.blocked, 0);
    const expectedLanguageSkips = germanCaught === "worker" ? 2 : 1;
    assert.equal(
      stats.summary.skipped_by_reason.LANGUAGE,
      expectedLanguageSkips,
    );
    assert.equal(
      stats.rows
        .filter(({ status }) => status === "MANUAL" || status === "NEEDS_USER")
        .reduce((sum, { count }) => sum + count, 0),
      1,
    );
    assert.equal(
      attempts.length,
      expectedSubmissions.length + expectedLanguageSkips + 1,
      "Unexpected retried or extra attempts",
    );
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
    dismissed: dismissedCount,
    germanCaught,
    posts: posts.length,
    checks,
  };
}
