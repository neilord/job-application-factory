import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Cdp } from "../../dist/browser/cdp.js";
import { attachFile, submitForm } from "../../dist/browser/forms.js";
import { withBrowser } from "../../dist/browser/index.js";
import { resolveWorkspace } from "../../dist/config/workspace.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "jaf form smoke "));
const env = { ...process.env, JAF_HOME: workspace };
const paths = resolveWorkspace(workspace);
const submissions = [];
const confirmation = "Test application received";
const replaceCv = `
  const input = document.querySelector('#cv');
  const original = input.files[0];
  const files = new DataTransfer();
  files.items.add(new File(
    ['x'.repeat(original.size)], original.name,
    { type: original.type, lastModified: original.lastModified },
  ));
  input.files = files.files;
`;
let attempt;

function attemptState() {
  const db = new DatabaseSync(join(workspace, "jaf.db"), { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT click_marker_at, cv_attachment_path FROM attempts WHERE id = ?",
      )
      .get(attempt);
  } finally {
    db.close();
  }
}

const clickMarker = () => attemptState().click_marker_at;
const stagedCv = () => attemptState().cv_attachment_path;

const server = createServer(async (request, response) => {
  if (request.method === "POST") {
    const marker = clickMarker();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    submissions.push({ body: Buffer.concat(chunks).toString(), marker });
    response.setHeader("Content-Type", "text/html");
    response.end(
      `<!doctype html><title>${confirmation}</title>${confirmation}`,
    );
    return;
  }
  response.setHeader("Content-Type", "text/html");
  response.end(`<!doctype html><title>Test application</title>
    <form method="post" enctype="multipart/form-data">
      <label for="name">Name</label>
      <input id="name" name="name" required>
      <input id="proof" name="proof" type="hidden">
      <label for="region">Region</label>
      <select id="region" name="region">
        <option value="jp">Japan</option>
        <option value="au">Australia</option>
      </select>
      <label><input id="terms" name="terms" type="checkbox" required> Test checkbox</label>
      <label for="cv">CV</label>
      <input id="cv" name="cv" type="file" required>
      <button id="submit">Submit test</button>
    </form>
    <script>
      document.querySelector('#name').addEventListener('input', (event) => {
        document.querySelector('#proof').value = 'received:' + event.target.value;
      });
      document.querySelector('#cv').addEventListener('change', (event) => {
        window.uploadedFile = event.target.files[0]?.name;
      });
    </script>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/job`;

async function run(args, expected = 0) {
  let stdout;
  let code = 0;
  try {
    ({ stdout } = await exec(process.execPath, [cli, "--json", ...args], {
      env,
      encoding: "utf8",
      timeout: 25_000,
    }));
  } catch (error) {
    code = error.code;
    stdout = error.stdout;
  }
  assert.ok([expected].flat().includes(code), String(stdout));
  return JSON.parse(stdout);
}

async function waitForTab(targetId, title) {
  for (let index = 0; index < 30; index++) {
    const { tabs } = await run(["browser", "tabs"]);
    const tab = tabs.find(
      (tab) => tab.targetId === targetId && tab.title === title,
    );
    if (tab) return tab;
    await setTimeout(100);
  }
  assert.fail(`Tab did not display ${title}.`);
}

async function evaluatePage(cdp, sessionId, expression) {
  const { result, exceptionDetails } = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true },
    sessionId,
  );
  assert.equal(exceptionDetails, undefined);
  return result.value;
}

async function inPage(targetId, expression) {
  return withBrowser(paths, async (cdp) => {
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    return evaluatePage(cdp, sessionId, expression);
  });
}

async function beforeCommand(matches, expression, runOperation) {
  const send = Cdp.prototype.send;
  let injection;
  Cdp.prototype.send = async function (method, params, sessionId) {
    if (!injection && matches(method)) {
      injection = evaluatePage(
        { send: send.bind(this) },
        sessionId,
        expression,
      );
      await injection;
    }
    return send.call(this, method, params, sessionId);
  };
  try {
    await runOperation();
    assert.ok(injection, "The expected CDP command was not called.");
    await injection;
  } finally {
    Cdp.prototype.send = send;
  }
}

try {
  await run(["init"]);
  const profile = await readFile(paths.profile, "utf8");
  await writeFile(
    paths.profile,
    profile.replace("alex@example.com", "fixture@example.test"),
  );
  await run(["browser", "start", "--headless"]);
  const { targetId } = await run(["browser", "open", url]);
  const target = ["--tab", targetId, "--url", url];
  await waitForTab(targetId, "Test application");

  const job = join(workspace, "job.json");
  await writeFile(
    job,
    JSON.stringify({
      board: { ats: "ashby", slug: "example", company: "Example Co", url },
      job: { ats_job_id: "test-job", title: "Test role", url },
    }),
  );
  await run(["jobs", "add", "--json", job]);
  ({ attempt_id: attempt } = await run([
    "next",
    "--claim",
    "--worker",
    "smoke",
  ]));
  assert.ok(attempt);
  const submit = [
    "form",
    "submit",
    String(attempt),
    ...target,
    "--selector",
    "#submit",
  ];
  assert.match((await run(submit, 7)).error.message, /validation/);
  assert.equal(clickMarker(), null);
  assert.match(
    (
      await run(
        ["form", "inspect", "--tab", targetId, "--url", `${url}?other`],
        7,
      )
    ).error.message,
    /URL changed/,
  );
  const { fields } = await run(["form", "inspect", ...target]);
  assert.deepEqual(
    fields.map((field) => field.id),
    ["name", "region", "terms", "cv"],
  );
  assert.equal(fields[0].label, "Name");
  assert.equal(fields[0].required, true);
  assert.equal(fields[0].selector, "#name");
  assert.equal(fields[0].valid, false);

  const edits = join(workspace, "edits.json");
  const reviewedEdits = [
    { selector: "#name", value: "Alex Example" },
    { selector: "#region", value: "au" },
    { selector: "#terms", value: true },
  ];
  await writeFile(edits, JSON.stringify(reviewedEdits));
  await inPage(
    targetId,
    `
    document.querySelector('#name').addEventListener('input', () => {
      history.replaceState(null, '', '?review-changed');
    }, { once: true });
  `,
  );
  const changed = await run(["form", "fill", ...target, "--fields", edits], 7);
  assert.match(changed.error.message, /URL changed/);
  assert.deepEqual(
    await inPage(
      targetId,
      `[
      document.querySelector('#region').value,
      document.querySelector('#terms').checked,
    ]`,
    ),
    ["jp", false],
  );
  await inPage(
    targetId,
    `history.replaceState(null, '', ${JSON.stringify(url)})`,
  );
  assert.equal(
    (await run(["form", "fill", ...target, "--fields", edits])).verified,
    true,
  );

  const cv = join(workspace, "cv.txt");
  const cvContent = "Fictional CV for smoke testing.";
  await writeFile(cv, cvContent);
  await beforeCommand(
    (method) => method === "DOM.setFileInputFiles",
    "history.replaceState(null, '', '?review-changed')",
    async () => {
      await assert.rejects(
        attachFile(paths, targetId, url, "#cv", cv),
        /URL changed/,
      );
    },
  );
  assert.equal(
    await inPage(targetId, "document.querySelector('#cv').files.length"),
    0,
  );
  await inPage(
    targetId,
    `history.replaceState(null, '', ${JSON.stringify(url)})`,
  );

  await beforeCommand(
    (method) => method === "DOM.setFileInputFiles",
    `
      const input = document.querySelector('#cv');
      window.detachedFileInput = input;
      input.replaceWith(input.cloneNode());
    `,
    async () => {
      await assert.rejects(
        attachFile(paths, targetId, url, "#cv", cv),
        /file input changed/,
      );
    },
  );
  assert.deepEqual(
    await inPage(
      targetId,
      `[
      window.detachedFileInput.files.length,
      document.querySelector('#cv').files.length,
    ]`,
    ),
    [0, 0],
  );
  await inPage(
    targetId,
    "document.querySelector('#cv').replaceWith(window.detachedFileInput)",
  );

  const attach = [
    "form",
    "attach",
    ...target,
    "--selector",
    "#cv",
    "--file",
    cv,
  ];
  await inPage(
    targetId,
    `document.querySelector('#cv').addEventListener('change', () => {
      ${replaceCv}
    }, { once: true })`,
  );
  const substituted = await run(attach);
  assert.deepEqual(substituted.files, ["cv.txt"]);
  assert.equal(substituted.verified, false);
  assert.equal(substituted.sha256, null);
  assert.equal(stagedCv(), null);

  const upload = await run(attach);
  assert.deepEqual(upload.files, ["cv.txt"]);
  assert.equal(upload.verified, true);
  assert.equal(upload.attempt_id, attempt);
  const expectedHash = createHash("sha256").update(cvContent).digest("hex");
  assert.equal(upload.sha256, expectedHash);
  assert.equal(await inPage(targetId, "window.uploadedFile"), "cv.txt");

  assert.equal(
    (await run(["form", "check", ...target, "--fields", edits])).verified,
    true,
  );
  const mismatched = join(workspace, "mismatched.json");
  await writeFile(
    mismatched,
    JSON.stringify([{ selector: "#region", value: "jp" }]),
  );
  const refused = await run([...submit, "--fields", mismatched], 7);
  assert.deepEqual(refused.error.details.mismatches, ["#region"]);
  assert.equal(clickMarker(), null);
  submit.push("--fields", edits);

  await inPage(
    targetId,
    `(() => {
      window.reviewedFiles = document.querySelector('#cv').files;
      ${replaceCv}
    })()`,
  );
  const replaced = await run(submit, 7);
  assert.match(replaced.error.message, /does not contain the CV attached/);
  assert.equal(clickMarker(), null);
  await inPage(
    targetId,
    "document.querySelector('#cv').files = window.reviewedFiles",
  );

  for (const mutation of [
    "const button = document.querySelector('#submit'); button.replaceWith(button.cloneNode(true));",
    `
      const form = document.querySelector('form');
      const controls = [...form.childNodes];
      const replacement = form.cloneNode();
      replacement.append(...controls);
      form.replaceWith(replacement);
    `,
    "document.querySelector('form').action = '/other';",
    "document.querySelector('#submit').setAttribute('formaction', '/other');",
    "document.querySelector('#proof').value = 'changed after review';",
    replaceCv,
  ]) {
    await inPage(
      targetId,
      `
      window.submitClicks = 0;
      document.addEventListener('click', (event) => {
        if (event.target.id === 'submit') {
          window.submitClicks++;
          event.preventDefault();
        }
      }, { once: true });
    `,
    );
    let marked = false;
    await beforeCommand(
      () => marked,
      `(() => { ${mutation} })()`,
      async () => {
        await assert.rejects(
          submitForm(
            paths,
            targetId,
            url,
            "#submit",
            reviewedEdits,
            () => {
              marked = true;
              return { id: attempt, click_marker_at: new Date().toISOString() };
            },
            stagedCv(),
          ),
          /Submit was marked/,
        );
      },
    );
    assert.equal(await inPage(targetId, "window.submitClicks"), 0, mutation);
    await inPage(targetId, "document.title = 'Reloading'; location.reload()");
    await waitForTab(targetId, "Test application");
    await run(["form", "fill", ...target, "--fields", edits]);
    await run(attach);
  }

  const finalStagedCv = stagedCv();
  await writeFile(cv, "Changed after attachment and before submit.");
  await run(["stop"]);
  assert.equal((await run(submit, 4)).error.code, "STOPPED");
  assert.equal(clickMarker(), null);
  await run(["resume"]);
  const duplicate = await Promise.all([
    run(submit, [0, 3]),
    run(submit, [0, 3]),
  ]);
  const successes = duplicate.filter(({ ok }) => ok);
  assert.equal(successes.length, 1, JSON.stringify(duplicate));
  assert.equal(successes[0].clicked, true);
  assert.equal(successes[0].attempt.click_marker_at, clickMarker());
  assert.equal(duplicate.find(({ ok }) => !ok).error.code, "CONFLICT");
  assert.equal((await run(submit, 3)).error.code, "CONFLICT");
  const confirmedTab = await waitForTab(targetId, confirmation);
  assert.equal(submissions.length, 1);
  assert.ok(submissions[0].marker);
  assert.match(submissions[0].body, /Alex Example/);
  assert.match(submissions[0].body, /received:Alex Example/);
  assert.match(submissions[0].body, /name="region"\r\n\r\nau\r\n/);
  assert.match(submissions[0].body, /name="terms"\r\n\r\non\r\n/);
  assert.match(submissions[0].body, /filename="cv.txt"/);
  assert.ok(submissions[0].body.includes(cvContent));

  await writeFile(cv, "Edited after the upload.");
  const answers = [
    { question: "Name", answer: "Alex Example", field_type: "text" },
    { question: "Region", answer: "Australia", field_type: "select" },
    { question: "Test checkbox", answer: true, field_type: "checkbox" },
  ];
  const answersFile = join(workspace, "answers.json");
  await writeFile(answersFile, JSON.stringify(answers));
  const { attempt: recorded, warnings } = await run([
    "record",
    String(attempt),
    "--status",
    "SUBMITTED",
    "--answers",
    answersFile,
    "--evidence",
    confirmedTab.title,
    "--confirmation-url",
    confirmedTab.url,
    "--cv-path",
    cv,
    "--cv-variant",
    "engineering",
  ]);
  assert.equal(recorded.status, "SUBMITTED");
  assert.equal(recorded.confirmation_text, confirmation);
  assert.equal(recorded.confirmation_url, url);
  assert.equal(recorded.cv_variant, "engineering");
  assert.equal(recorded.cv_path, cv);
  assert.equal(recorded.cv_sha256, expectedHash);
  assert.equal(recorded.cv_attachment_path, finalStagedCv);
  assert.equal(await readFile(finalStagedCv, "utf8"), cvContent);
  assert.match(warnings?.[0] ?? "", /changed/i);

  const db = new DatabaseSync(join(workspace, "jaf.db"), { readOnly: true });
  try {
    const recordedAnswers = db
      .prepare(
        "SELECT question, answer, field_type FROM answers WHERE attempt_id = ? ORDER BY ord",
      )
      .all(attempt)
      .map(({ question, answer, field_type }) => ({
        question,
        answer: JSON.parse(answer),
        field_type,
      }));
    assert.deepEqual(recordedAnswers, answers);
  } finally {
    db.close();
  }
  console.log(
    "Form inspection, filling, attachment, at-most-once submission, and audit recording passed.",
  );
} finally {
  try {
    await run(["browser", "stop"]);
  } finally {
    server.close();
    await rm(workspace, { recursive: true, force: true, maxRetries: 10 });
  }
}
