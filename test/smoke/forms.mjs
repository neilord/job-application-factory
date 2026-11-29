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
import {
  closeWorkerTabs,
  listPages,
  withBrowser,
} from "../../dist/browser/index.js";
import { resolveWorkspace } from "../../dist/config/workspace.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "jaf form smoke "));
const env = {
  ...process.env,
  JAF_HOME: workspace,
  JAF_WORKER: "smoke",
  JAF_CLAIM_TOKEN: undefined,
};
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
  const db = new DatabaseSync(join(workspace, "jaf.db"), {
    readOnly: true,
    timeout: 5_000,
  });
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
  if (request.url === "/failed") {
    request.socket.destroy();
    return;
  }
  response.setHeader("Content-Type", "text/html");
  if (request.url === "/posting") {
    response.end(`<!doctype html><title>Test posting</title>
      <h1>Test role</h1><a href="/job">Apply now</a>
      <a id="invalid" href="data:text/html,Fixture">Unsupported link</a>
      <p hidden>Hidden fixture text</p><p>${"x".repeat(21_000)}</p>`);
    return;
  }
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
      <button id="submit"><span>Submit test</span></button>
      <button type="submit" disabled>Other submit</button>
      <input type="submit" value="Hidden submit" hidden>
      <button id="show-help" type="button" onclick="document.querySelector('#help').hidden = false">Show help</button>
      <div id="custom-submit" role="button" onclick="document.title = 'Custom submit clicked'">Submit application</div>
      <p id="help" hidden>Fixture application help</p>
    </form>
    <a href="/job?popup" target="_blank" rel="noopener">Open reference</a>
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
const origin = `http://127.0.0.1:${server.address().port}`;
const url = `${origin}/job`;
const posting = `${origin}/posting`;

async function run(args, expected = 0, overrides) {
  let stdout;
  let code = 0;
  let diagnostic;
  try {
    ({ stdout } = await exec(process.execPath, [cli, "--json", ...args], {
      env: { ...env, ...overrides },
      encoding: "utf8",
      timeout: 25_000,
    }));
  } catch (error) {
    code = error.code;
    stdout = error.stdout;
    diagnostic = [error.message, error.stderr, stdout]
      .filter(Boolean)
      .join("\n");
  }
  assert.ok([expected].flat().includes(code), diagnostic);
  return JSON.parse(stdout);
}

async function waitForTab(matches, description, overrides) {
  const deadline = performance.now() + 15_000;
  do {
    const { tabs } = await run(["browser", "tabs"], 0, overrides);
    const tab = tabs.find(matches);
    if (tab) return tab;
    await setTimeout(100);
  } while (performance.now() < deadline);
  assert.fail(`Tab did not display ${description}.`);
}

function waitForTitle(targetId, title, overrides) {
  return waitForTab(
    (tab) => tab.targetId === targetId && tab.title === title,
    title,
    overrides,
  );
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
  const preferences = await readFile(paths.preferences, "utf8");
  await writeFile(
    paths.preferences,
    preferences.replace("fit_review: agent", "fit_review: off"),
  );
  const profile = await readFile(paths.profile, "utf8");
  await writeFile(
    paths.profile,
    profile.replace("alex@example.com", "fixture@example.test"),
  );
  const supplied = join(workspace, "fixture-cv.pdf");
  const cvContent = "%PDF-1.7\nFictional CV for smoke testing.\n";
  await writeFile(supplied, cvContent);
  await writeFile(
    join(workspace, "cv.yaml"),
    "variants:\n  engineering:\n    file: fixture-cv.pdf\n",
  );
  const {
    builds: [{ path: cv, sha256: expectedHash }],
  } = await run(["cv", "build"]);
  assert.equal(cv, supplied);
  assert.equal(
    expectedHash,
    createHash("sha256").update(cvContent).digest("hex"),
  );
  await run(["browser", "start", "--headless"]);
  const { origin: browserOrigin } = await run(["browser", "status"]);
  const port = Number(new URL(browserOrigin).port);
  assert.ok(![9222, 9333, 9334].includes(port));
  assert.equal(
    (await run(["browser", "open", "file:///ignored"], 2)).error.code,
    "INVALID_INPUT",
  );
  const { targetId } = await run([
    "browser",
    "open",
    posting,
    "--worker",
    "smoke",
  ]);
  const tab = ["--tab", targetId];
  const target = [...tab, "--url", url];
  await waitForTitle(targetId, "Test posting");

  const failedEnv = { JAF_WORKER: "failed" };
  const failedUrl = `${origin}/failed`;
  const { targetId: failedId } = await run(
    ["browser", "open", failedUrl],
    0,
    failedEnv,
  );
  const failedTab = ["--tab", failedId];
  await waitForTab(
    ({ targetId, url, title }) =>
      targetId === failedId && url === failedUrl && Boolean(title),
    "the Chrome network error",
    failedEnv,
  );
  for (const command of [
    ["browser", "text", ...failedTab],
    ["form", "inspect", ...failedTab, "--url", failedUrl],
  ]) {
    assert.equal(
      (await run(command, 7, failedEnv)).error.message,
      "The page failed to load.",
    );
  }
  await run(["browser", "close-tabs"], 0, failedEnv);

  const otherEnv = { JAF_WORKER: "other" };
  const { targetId: otherId } = await run(
    ["browser", "open", url],
    0,
    otherEnv,
  );
  assert.deepEqual(
    (await run(["browser", "tabs", "--worker", "smoke"])).tabs.map(
      ({ targetId }) => targetId,
    ),
    [targetId],
  );
  assert.equal(
    (await run(["browser", "tabs", "--worker", "other"], 3)).error.code,
    "CONFLICT",
  );
  assert.equal(
    (await run(["browser", "text", ...tab], 7, otherEnv)).error.code,
    "BROWSER",
  );
  assert.equal(
    (await run(["form", "inspect", "--tab", otherId, "--url", url], 7)).error
      .code,
    "BROWSER",
  );

  await waitForTitle(otherId, "Test application", otherEnv);
  await run(
    ["browser", "click", "--tab", otherId, "--text", "Open reference"],
    0,
    otherEnv,
  );
  const popup = await waitForTab(
    ({ url: pageUrl }) => pageUrl === `${url}?popup`,
    "the reference popup opened by the other worker",
    otherEnv,
  );
  assert.equal(
    (await run(["browser", "text"], 2, otherEnv)).error.code,
    "USAGE",
  );
  assert.equal(
    (await run(["browser", "text", "--tab", popup.targetId], 7)).error.code,
    "BROWSER",
  );

  const page = await run(["browser", "text"]);
  assert.equal(page.url, posting);
  assert.equal(page.title, "Test posting");
  assert.match(page.text, /Test role/);
  assert.doesNotMatch(page.text, /Hidden fixture text/);
  assert.equal(page.text.length, 20_000);
  assert.equal(page.truncated, true);
  assert.match(
    (await run(["browser", "click", ...tab, "--selector", "#invalid"], 7)).error
      .message,
    /HTTP or HTTPS/,
  );
  await run([
    "browser",
    "click",
    ...tab,
    "--url",
    posting,
    "--text",
    "Apply now",
  ]);
  await waitForTitle(targetId, "Test application");
  await run(["browser", "click", ...target, "--selector", "#show-help"]);
  assert.match(
    (await run(["browser", "text", ...tab])).text,
    /Fixture application help/,
  );
  assert.match(
    (await run(["browser", "click", ...tab, "--selector", "#submit span"], 7))
      .error.message,
    /form submit/,
  );
  await run(["rehearse", "on"]);
  assert.match(
    (await run(["browser", "click", ...tab, "--text", "Submit application"], 7))
      .error.message,
    /Rehearsal mode/,
  );
  await run(["rehearse", "off"]);
  assert.equal(submissions.length, 0);

  const job = join(workspace, "job.json");
  await writeFile(
    job,
    JSON.stringify({
      company: "Example Co",
      title: "Software Engineer",
      url,
      description: "Build a library catalog.",
    }),
  );
  await run(["jobs", "add", "--json", job]);
  await run(["screen", "--no-agent"]);
  await run(["rank"]);
  const { attempt_id, claim_token, suggested_cv_variant } = await run([
    "next",
    "--claim",
    "--worker",
    "smoke",
  ]);
  attempt = attempt_id;
  assert.ok(attempt);
  assert.ok(claim_token);
  assert.equal(suggested_cv_variant, "engineering");
  const submit = [
    "form",
    "submit",
    String(attempt),
    ...target,
    "--selector",
    "#submit",
  ];
  assert.equal((await run(submit, 2)).error.code, "USAGE");
  assert.equal(
    (await run([...submit, "--claim-token", "wrong"], 3)).error.code,
    "CONFLICT",
  );
  assert.match(
    (await run(submit, 7, { JAF_CLAIM_TOKEN: claim_token })).error.message,
    /validation/,
  );
  submit.push("--claim-token", claim_token);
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
  const { fields, submit_controls } = await run(["form", "inspect", ...target]);
  assert.equal(submit_controls.length, 2);
  assert.deepEqual(submit_controls[0], {
    selector: "#submit",
    label: "Submit test",
    disabled: false,
  });
  assert.equal(submit_controls[1].label, "Other submit");
  assert.equal(submit_controls[1].disabled, true);
  assert.equal(
    await inPage(
      targetId,
      `document.querySelector(${JSON.stringify(submit_controls[1].selector)}).textContent`,
    ),
    "Other submit",
  );
  assert.deepEqual(
    (await run(["form", "inspect", ...target])).submit_controls,
    submit_controls,
  );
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

  await beforeCommand(
    (method) => method === "DOM.setFileInputFiles",
    "history.replaceState(null, '', '?review-changed')",
    async () => {
      await assert.rejects(
        attachFile(paths, targetId, url, "#cv", cv, "smoke"),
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
        attachFile(paths, targetId, url, "#cv", cv, "smoke"),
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
  assert.deepEqual(substituted.files, ["fixture-cv.pdf"]);
  assert.equal(substituted.verified, false);
  assert.equal(substituted.sha256, null);
  assert.equal(substituted.mode, null);
  assert.equal(stagedCv(), null);

  const upload = await run(attach);
  assert.deepEqual(upload.files, ["fixture-cv.pdf"]);
  assert.equal(upload.verified, true);
  assert.equal(upload.mode, "input");
  assert.equal(upload.attempt_id, attempt);
  assert.equal(upload.sha256, expectedHash);
  assert.equal(await inPage(targetId, "window.uploadedFile"), "fixture-cv.pdf");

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
            { path: stagedCv(), mode: "input" },
            "smoke",
          ),
          /Submit was marked/,
        );
      },
    );
    assert.equal(await inPage(targetId, "window.submitClicks"), 0, mutation);
    await inPage(targetId, "document.title = 'Reloading'; location.reload()");
    await waitForTitle(targetId, "Test application");
    await run(["form", "fill", ...target, "--fields", edits]);
    await run(attach);
  }

  await inPage(
    targetId,
    "document.querySelector('#submit').formAction = 'data:text/html,Test'",
  );
  assert.match(
    (await run(submit, 7)).error.message,
    /destination must use HTTP or HTTPS/,
  );
  assert.equal(clickMarker(), null);
  await inPage(
    targetId,
    "document.querySelector('#submit').removeAttribute('formaction')",
  );

  const finalStagedCv = stagedCv();
  await writeFile(cv, "Changed after attachment and before submit.");
  await run(["stop"]);
  for (const command of [
    ["browser", "start", "--headless"],
    ["browser", "open", url],
    ["browser", "tabs"],
    ["browser", "close-tabs"],
    ["browser", "text", ...tab],
    ["browser", "click", ...target, "--selector", "#show-help"],
    ["browser", "screenshot", ...tab, "--out", join(workspace, "stopped.png")],
    ["form", "inspect", ...target],
    submit,
  ]) {
    assert.equal((await run(command, 4)).error.code, "STOPPED");
  }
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
  assert.equal(successes[0].attempt.cv_sha256, expectedHash);
  assert.equal(duplicate.find(({ ok }) => !ok).error.code, "CONFLICT");
  assert.equal((await run(submit, 3)).error.code, "CONFLICT");
  await waitForTitle(targetId, confirmation);
  const confirmedTab = await run(["browser", "text", ...tab]);
  assert.equal(confirmedTab.text, confirmation);
  // Start the capture with the confirmation tab in the background.
  await withBrowser(paths, (cdp) =>
    cdp.send("Target.activateTarget", { targetId: otherId }),
  );
  const screenshot = join(workspace, "screenshots", "confirmation.png");
  const captured = await run([
    "browser",
    "screenshot",
    ...tab,
    "--out",
    screenshot,
  ]);
  assert.equal(captured.path, screenshot);
  assert.equal(
    (await readFile(screenshot)).subarray(0, 8).toString("hex"),
    "89504e470d0a1a0a",
  );
  assert.equal(submissions.length, 1);
  assert.ok(submissions[0].marker);
  assert.match(submissions[0].body, /Alex Example/);
  assert.match(submissions[0].body, /received:Alex Example/);
  assert.match(submissions[0].body, /name="region"\r\n\r\nau\r\n/);
  assert.match(submissions[0].body, /name="terms"\r\n\r\non\r\n/);
  assert.match(submissions[0].body, /filename="fixture-cv\.pdf"/);
  assert.ok(submissions[0].body.includes(cvContent));

  await writeFile(cv, "Edited after the upload.");
  const answers = [
    { question: "Name", answer: "Alex Example", field_type: "text" },
    { question: "Region", answer: "Australia", field_type: "select" },
    { question: "Test checkbox", answer: true, field_type: "checkbox" },
  ];
  const answersFile = join(workspace, "answers.json");
  await writeFile(answersFile, JSON.stringify(answers));
  const { attempt: recorded, warnings } = await run(
    [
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
      "--screenshot",
      screenshot,
      "--cv-path",
      cv,
      "--cv-variant",
      "engineering",
    ],
    0,
    { JAF_CLAIM_TOKEN: claim_token },
  );
  assert.equal(recorded.status, "SUBMITTED");
  assert.equal(recorded.confirmation_text, confirmation);
  assert.equal(recorded.confirmation_url, url);
  assert.equal(recorded.screenshot_path, screenshot);
  assert.equal(recorded.cv_variant, "engineering");
  assert.equal(recorded.cv_path, cv);
  assert.equal(recorded.cv_sha256, expectedHash);
  assert.equal(recorded.cv_attachment_path, finalStagedCv);
  assert.equal(recorded.cv_attachment_mode, "input");
  assert.equal(await readFile(finalStagedCv, "utf8"), cvContent);
  assert.match(warnings?.[0] ?? "", /changed/i);
  const {
    packs: [{ cv: exported }],
  } = await run(["export", String(attempt)]);
  assert.equal(exported.sha256, expectedHash);
  assert.equal(await readFile(exported.path, "utf8"), cvContent);

  const db = new DatabaseSync(join(workspace, "jaf.db"), {
    readOnly: true,
    timeout: 5_000,
  });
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
  assert.deepEqual(
    (await run(["browser", "close-tabs", "--worker", "smoke"])).closed,
    [targetId],
  );
  assert.deepEqual((await run(["browser", "tabs"])).tabs, []);
  const survivingTabs = (await run(["browser", "tabs"], 0, otherEnv)).tabs;
  assert.deepEqual(
    new Set(survivingTabs.map(({ targetId }) => targetId)),
    new Set([otherId, popup.targetId]),
  );
  assert.deepEqual(
    new Set((await closeWorkerTabs(port, "other", paths)).closed),
    new Set([otherId, popup.targetId]),
  );
  assert.ok(
    (await withBrowser(paths, listPages)).some(
      ({ url }) => url === "about:blank",
    ),
  );
  console.log(
    "Worker browser isolation, navigation, screenshot, guarded form submission, and audit recording passed.",
  );
} finally {
  try {
    await run(["browser", "stop"]);
  } finally {
    server.close();
    await rm(workspace, { recursive: true, force: true, maxRetries: 10 });
  }
}
