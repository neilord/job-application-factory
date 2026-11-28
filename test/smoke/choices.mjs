// Smoke test for choice controls: ARIA comboboxes with portal listboxes,
// select-like comboboxes, custom radio groups, conditional questions,
// Ashby-style Yes/No button groups, and Greenhouse/Lever native selects,
// radios, and checkboxes. Runs headless
// Chrome against local fixtures with fictional data.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { withBrowser } from "../../dist/browser/index.js";
import { resolveWorkspace } from "../../dist/config/workspace.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "jaf choices smoke "));
const env = {
  ...process.env,
  JAF_HOME: workspace,
  JAF_WORKER: "smoke",
  JAF_CLAIM_TOKEN: undefined,
};
const paths = resolveWorkspace(workspace);
const submissions = [];
const uploads = [];
const confirmation = "Fictional application received";

const server = createServer(async (request, response) => {
  response.setHeader("Content-Type", "text/html");
  if (request.method === "POST") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (request.url === "/upload") {
      uploads.push(body);
      await setTimeout(200);
      response.writeHead(201).end();
      return;
    }
    submissions.push(body);
    response.end(
      `<!doctype html><title>${confirmation}</title>${confirmation}`,
    );
    return;
  }
  const path = new URL(request.url, "http://fixture").pathname;
  const page =
    path === "/greenhouse"
      ? "greenhouse"
      : path === "/buttons"
        ? "buttons"
        : path === "/yesno"
          ? "yesno"
          : path === "/react-select"
            ? "react-select"
            : "ashby";
  response.end(await readFile(join(fixtures, `${page}.html`)));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const ashby = `${origin}/ashby`;
const greenhouse = `${origin}/greenhouse`;
const buttons = `${origin}/buttons`;
const yesno = `${origin}/yesno`;
const reactSelect = `${origin}/react-select`;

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
  assert.ok([expected].flat().includes(code), diagnostic ?? stdout);
  return JSON.parse(stdout);
}

async function waitForTitle(targetId, title, overrides) {
  const deadline = performance.now() + 15_000;
  do {
    const { tabs } = await run(["browser", "tabs"], 0, overrides);
    if (tabs.some((tab) => tab.targetId === targetId && tab.title === title))
      return;
    await setTimeout(100);
  } while (performance.now() < deadline);
  assert.fail(`Tab did not display ${title}.`);
}

async function inPage(targetId, expression) {
  return withBrowser(paths, async (cdp) => {
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const { result, exceptionDetails } = await cdp.send(
      "Runtime.evaluate",
      { expression, returnByValue: true },
      sessionId,
    );
    assert.equal(exceptionDetails, undefined);
    return result.value;
  });
}

async function editsFile(name, edits) {
  const file = join(workspace, `${name}.json`);
  await writeFile(file, JSON.stringify(edits));
  return file;
}

const byLabel = (choices, label) => {
  const found = choices.filter((choice) => choice.label.startsWith(label));
  assert.equal(found.length, 1, `${label}: ${JSON.stringify(choices)}`);
  return found[0];
};

try {
  await run(["init"]);
  const profile = await readFile(paths.profile, "utf8");
  await writeFile(
    paths.profile,
    profile.replace("alex@example.com", "fixture@example.test"),
  );
  await writeFile(
    join(workspace, "fixture-cv.pdf"),
    "%PDF-1.7\nFictional CV for smoke testing.\n",
  );
  await writeFile(
    join(workspace, "cv.yaml"),
    "variants:\n  engineering:\n    file: fixture-cv.pdf\n",
  );
  await run(["cv", "build"]);
  // JAF_SMOKE_HEADFUL=1 runs the minimized headful window that workers use.
  await run([
    "browser",
    "start",
    ...(process.env.JAF_SMOKE_HEADFUL ? [] : ["--headless"]),
  ]);
  const { origin: browserOrigin } = await run(["browser", "status"]);
  assert.ok(![9222, 9333, 9334].includes(Number(new URL(browserOrigin).port)));

  // Ashby-style form.
  const { targetId: ashbyTab } = await run(["browser", "open", ashby]);
  await waitForTitle(ashbyTab, "Ashby-style application");
  const ashbyTarget = ["--tab", ashbyTab, "--url", ashby];
  // Workers fill background tabs. Bring another tab to the front.
  const { targetId: front } = await run(["browser", "open", `${origin}/front`]);
  await waitForTitle(front, "Ashby-style application");
  await withBrowser(paths, (cdp) =>
    cdp.send("Target.activateTarget", { targetId: front }),
  );

  const inspected = await run(["form", "inspect", ...ashbyTarget]);
  assert.deepEqual(
    inspected.fields.map((field) => field.id),
    ["name", "location", "school", null, null, null],
  );
  const { choices } = inspected;
  assert.deepEqual(byLabel(choices, "Where are you currently located?"), {
    kind: "combobox",
    label: "Where are you currently located?*",
    selector: "#location",
    value: "",
    required: true,
    disabled: false,
    options: [],
    editable: true,
    expanded: false,
  });
  const office = byLabel(choices, "Which location are you applying for?");
  assert.equal(office.kind, "combobox");
  assert.equal(office.editable, false);
  assert.equal(office.value, "Select...");
  assert.deepEqual(byLabel(choices, "Are you legally allowed to work"), {
    kind: "radio",
    label: "Are you legally allowed to work in Exampleland?",
    selector: "#work",
    value: "",
    required: false,
    disabled: false,
    options: ["Yes", "No"],
  });
  assert.equal(
    choices.some((choice) => choice.label.includes("right to work")),
    false,
    "The conditional question starts hidden.",
  );
  const languages = byLabel(choices, "Which languages do you speak?");
  assert.equal(languages.kind, "checkbox");
  assert.deepEqual(languages.options, ["English", "Spanish", "French"]);
  assert.deepEqual(languages.value, ["French"]);

  // Errors report what the agent can pass instead.
  const unknown = await run(
    [
      "form",
      "fill",
      ...ashbyTarget,
      "--fields",
      await editsFile("unknown", [
        { label: "Favourite colour", choose: "Blue" },
      ]),
    ],
    7,
  );
  assert.match(unknown.error.message, /No combobox/);
  assert.ok(
    unknown.error.details.candidates.includes("Which languages do you speak?"),
  );
  const noMatch = await run(
    [
      "form",
      "fill",
      ...ashbyTarget,
      "--fields",
      await editsFile("no-match", [
        {
          label: "Where are you currently located?",
          choose: "Ogdenville, Exampleland",
          search: "Spr",
        },
      ]),
    ],
    7,
  );
  assert.match(noMatch.error.message, /No option matches/);
  assert.deepEqual(noMatch.error.details.options, [
    "Springfield, Exampleland",
    "Springfield Heights, Fictionland",
  ]);
  assert.equal(noMatch.error.details.index, 0);
  const ambiguous = await run(
    [
      "form",
      "fill",
      ...ashbyTarget,
      "--fields",
      await editsFile("ambiguous", [
        { label: "Where are you currently located?", choose: "Springfield" },
      ]),
    ],
    7,
  );
  assert.match(ambiguous.error.message, /More than one option/);
  assert.equal(
    await inPage(ashbyTab, "document.querySelector('#location-value').value"),
    "",
  );

  const ashbyEdits = await editsFile("ashby", [
    { selector: "#name", value: "Alex Example" },
    {
      label: "Where are you currently located?",
      choose: "Springfield, Exampleland",
      search: "Spring",
    },
    { label: "Which university did you attend?", choose: "Example University" },
    { label: "Which location are you applying for?", choose: "south office" },
    { label: "Are you legally allowed to work in Exampleland?", choose: "Yes" },
    {
      label: "What is the nature of your right to work?",
      choose: "Permanent residence permit",
    },
    { label: "Which languages do you speak?", choose: ["English", "Spanish"] },
  ]);
  const filled = await run([
    "form",
    "fill",
    ...ashbyTarget,
    "--fields",
    ashbyEdits,
  ]);
  assert.equal(filled.verified, true, JSON.stringify(filled));
  assert.deepEqual(filled.fields[0], {
    selector: "#name",
    matches: true,
    valid: true,
  });
  assert.deepEqual(filled.fields[1], {
    label: "Where are you currently located?",
    matches: true,
    valid: true,
    value: "Springfield, Exampleland",
  });
  assert.deepEqual(filled.fields[6].value, ["English", "Spanish"]);
  // The fixture commits only on trusted pointer selection.
  assert.deepEqual(
    await inPage(
      ashbyTab,
      `[
        document.querySelector('#location-value').value,
        document.querySelector('#school-value').value,
        document.querySelector('#office-value').value,
        document.querySelector('#work [role=radio]').getAttribute('aria-checked'),
        document.querySelector('input[name=rtw]:checked')?.value,
        [...document.querySelectorAll('input[name=lang]:checked')].map((box) => box.value),
        document.querySelectorAll('[role=listbox]').length,
      ]`,
    ),
    [
      "Springfield, Exampleland",
      "Example University",
      "South Office",
      "true",
      "permanent",
      ["en", "es"],
      0,
    ],
  );
  const after = await run(["form", "inspect", ...ashbyTarget]);
  assert.equal(
    byLabel(after.choices, "What is the nature of your right to work?").value,
    "Permanent residence permit",
  );
  assert.equal(
    byLabel(after.choices, "Which location are you applying for?").value,
    "South Office",
  );

  assert.equal(
    (await run(["form", "check", ...ashbyTarget, "--fields", ashbyEdits]))
      .verified,
    true,
  );
  const bySelector = await editsFile("by-selector", [
    { selector: "#work", choose: "yes" },
    { selector: "#rtw-permanent", choose: "Permanent residence permit" },
    { selector: "#location", choose: "Springfield, Exampleland" },
    { selector: "#languages", choose: ["Spanish", "English"] },
  ]);
  assert.equal(
    (await run(["form", "check", ...ashbyTarget, "--fields", bySelector]))
      .verified,
    true,
  );
  // Filling again leaves already chosen options alone.
  await inPage(
    ashbyTab,
    `document.querySelector('#location').addEventListener('input', () => {
      window.retyped = true;
    })`,
  );
  assert.equal(
    (await run(["form", "fill", ...ashbyTarget, "--fields", ashbyEdits]))
      .verified,
    true,
  );
  assert.equal(await inPage(ashbyTab, "window.retyped ?? false"), false);
  await inPage(
    ashbyTab,
    "document.querySelector('#office').textContent = 'North Office'",
  );
  const stale = await run([
    "form",
    "check",
    ...ashbyTarget,
    "--fields",
    ashbyEdits,
  ]);
  assert.equal(stale.verified, false);
  assert.deepEqual(
    stale.fields.filter(({ matches }) => !matches).map(({ label }) => label),
    ["Which location are you applying for?"],
  );

  // A committed value that only contains the wanted label does not match.
  await run([
    "form",
    "fill",
    ...ashbyTarget,
    "--fields",
    await editsFile("heights", [
      {
        label: "Where are you currently located?",
        choose: "Springfield Heights, Fictionland",
      },
    ]),
  ]);
  const partial = await editsFile("partial", [
    { label: "Where are you currently located?", choose: "Springfield" },
  ]);
  const partialCheck = await run([
    "form",
    "check",
    ...ashbyTarget,
    "--fields",
    partial,
  ]);
  assert.equal(partialCheck.verified, false);
  assert.equal(
    partialCheck.fields[0].value,
    "Springfield Heights, Fictionland",
  );
  // Fill does not leave it alone either: it searches and finds two options.
  const partialFill = await run(
    ["form", "fill", ...ashbyTarget, "--fields", partial],
    7,
  );
  assert.match(partialFill.error.message, /More than one option/);

  // Buttons that would submit their form are never clicked by choice edits.
  const { targetId: buttonsTab } = await run(["browser", "open", buttons]);
  await waitForTitle(buttonsTab, "Button-based application");
  const buttonsTarget = ["--tab", buttonsTab, "--url", buttons];
  for (const edit of [
    { label: "Pick an office", choose: "South Office" },
    {
      label: "Are you legally allowed to work in Exampleland?",
      choose: "Yes",
    },
  ]) {
    const refusedClick = await run(
      [
        "form",
        "fill",
        ...buttonsTarget,
        "--fields",
        await editsFile("submit-trap", [edit]),
      ],
      7,
    );
    assert.match(refusedClick.error.message, /submit button/);
  }
  const buttonEdits = await editsFile("buttons", [
    { label: "Which office do you prefer?", choose: "South Office" },
    { label: "Will you require visa sponsorship?", choose: "No" },
  ]);
  const buttonFill = await run([
    "form",
    "fill",
    ...buttonsTarget,
    "--fields",
    buttonEdits,
  ]);
  assert.equal(buttonFill.verified, true, JSON.stringify(buttonFill));
  assert.deepEqual(
    await inPage(
      buttonsTab,
      `[
        document.title,
        document.querySelector('#trap-office').textContent,
        document.querySelector('#trap-work [aria-checked=true]'),
        document.querySelector('#office').textContent,
        document.querySelector('#visa [aria-checked=true]')?.textContent,
      ]`,
    ),
    ["Button-based application", "Select...", null, "South Office", "No"],
  );
  assert.equal(submissions.length, 0);

  // Ashby-style Yes/No questions drawn as plain buttons with repeated labels.
  const { targetId: yesnoTab } = await run(["browser", "open", yesno]);
  await waitForTitle(yesnoTab, "Yes/No button application");
  const yesnoTarget = ["--tab", yesnoTab, "--url", yesno];
  const yesnoInspect = await run(["form", "inspect", ...yesnoTarget]);
  const buttonGroups = yesnoInspect.choices.filter(
    (choice) => choice.kind === "buttons",
  );
  assert.deepEqual(
    buttonGroups.map(({ label, options, value }) => [label, options, value]),
    [
      ["Are you authorized to work in Exampleland?*", ["Yes", "No"], ""],
      ["Will you require visa sponsorship?*", ["Yes", "No"], ""],
      ["Are you open to relocating?", ["Yes", "No"], ""],
      ["Do you hold a driving licence?", ["Yes", "No"], ""],
      // A resting class is not an answer, and aria-pressed="false" on every
      // button means none is chosen.
      ["Do you consent to background checks?", ["Yes", "No"], ""],
      ["Do you have a portfolio?", ["Yes", "No"], ""],
      ["Willing to travel?", ["Yes", "No"], ""],
      // Links and Back/Continue navigation are not listed.
    ],
    JSON.stringify(yesnoInspect.choices),
  );
  assert.equal(buttonGroups[0].selector, "#work");
  const yesnoAnswers = [
    { label: "Are you authorized to work in Exampleland?", choose: "Yes" },
    { label: "Will you require visa sponsorship?", choose: "No" },
  ];
  const yesnoEdits = await editsFile("yesno", yesnoAnswers);
  const pressedState = `[
    Array.from(document.querySelectorAll('#work button'), (b) => b.classList.contains('_active_k3x9_51')),
    Array.from(document.querySelectorAll('#visa button'), (b) => b.getAttribute('aria-pressed')),
  ]`;
  for (let pass = 0; pass < 2; pass++) {
    // The second pass finds the answers committed and clicks nothing, so a
    // toggle button is not cleared again.
    const filled = await run([
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      yesnoEdits,
    ]);
    assert.equal(filled.verified, true, JSON.stringify(filled));
    assert.deepEqual(
      filled.fields.map(({ value }) => value),
      ["Yes", "No"],
    );
    assert.deepEqual(await inPage(yesnoTab, pressedState), [
      [true, false],
      ["false", "true"],
    ]);
  }
  const switched = await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("yesno-switch", [
      { label: "Are you authorized to work in Exampleland?", choose: "No" },
      { label: "Will you require visa sponsorship?", choose: "Yes" },
    ]),
  ]);
  assert.equal(switched.verified, true, JSON.stringify(switched));
  assert.deepEqual(await inPage(yesnoTab, pressedState), [
    [false, true],
    ["true", "false"],
  ]);
  // Resting styling never passes for an answer: each edit clicks, and a
  // negated marker class does not count as selected.
  const resting = await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("yesno-resting", [
      { label: "Do you consent to background checks?", choose: "Yes" },
      { label: "Do you have a portfolio?", choose: "Yes" },
      { label: "Willing to travel?", choose: "No" },
    ]),
  ]);
  assert.equal(resting.verified, true, JSON.stringify(resting));
  assert.deepEqual(
    resting.fields.map(({ value }) => value),
    ["Yes", "Yes", "No"],
  );
  assert.deepEqual(
    await inPage(
      yesnoTab,
      `[
        Array.from(document.querySelectorAll('#consent button'), (b) => b.getAttribute('aria-pressed')),
        Array.from(document.querySelectorAll('#portfolio button'), (b) => b.hasAttribute('data-picked')),
        Array.from(document.querySelectorAll('#travel button'), (b) => b.classList.contains('selected')),
      ]`,
    ),
    [
      ["true", "false"],
      [true, false],
      [false, true],
    ],
  );
  const navigation = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-links", [
        { label: "Next steps", choose: "Continue" },
      ]),
    ],
    7,
  );
  assert.equal(navigation.error.code, "BROWSER");
  const checkedYesno = await run([
    "form",
    "check",
    ...yesnoTarget,
    "--fields",
    yesnoEdits,
  ]);
  assert.equal(checkedYesno.verified, false);
  // A click without an observable selected state is an error, not a success.
  const unverified = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-none", [
        { label: "Are you open to relocating?", choose: "Yes" },
      ]),
    ],
    7,
  );
  assert.equal(unverified.error.code, "BROWSER");
  assert.match(unverified.error.message, /could not be verified/);
  const trapped = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-trap", [
        { label: "Do you hold a driving licence?", choose: "Yes" },
      ]),
    ],
    7,
  );
  assert.match(trapped.error.message, /submit button/);
  assert.equal(
    await inPage(yesnoTab, "document.title"),
    "Yes/No button application",
  );
  assert.equal(submissions.length, 0);

  // Greenhouse/Lever-style native controls, then a guarded submit.
  const job = join(workspace, "job.json");
  await writeFile(
    job,
    JSON.stringify({
      company: "Example Co",
      title: "Software Engineer",
      url: greenhouse,
      description: "Build a library catalog.",
    }),
  );
  await run(["jobs", "add", "--json", job]);
  await run(["screen", "--no-agent"]);
  await run(["rank"]);
  const { attempt_id, claim_token } = await run([
    "next",
    "--claim",
    "--worker",
    "smoke",
  ]);
  assert.ok(attempt_id);

  const { targetId: ghTab } = await run(["browser", "open", greenhouse]);
  await waitForTitle(ghTab, "Greenhouse-style application");
  const ghTarget = ["--tab", ghTab, "--url", greenhouse];
  const ghInspect = await run(["form", "inspect", ...ghTarget]);
  const sponsorship = byLabel(
    ghInspect.choices,
    "Will you now or in the future",
  );
  assert.equal(sponsorship.kind, "select");
  assert.equal(
    sponsorship.selector,
    "#job_application_answers_attributes_0_text_value",
  );
  assert.deepEqual(sponsorship.options, ["--", "Yes", "No"]);
  const authorized = byLabel(ghInspect.choices, "Are you authorized to work");
  assert.equal(authorized.kind, "radio");
  assert.equal(authorized.required, true);
  assert.deepEqual(authorized.options, ["Yes", "No"]);
  assert.deepEqual(
    byLabel(ghInspect.choices, "How did you hear about this job?").options,
    ["Job board", "Friend or colleague", "Company website"],
  );
  assert.equal(byLabel(ghInspect.choices, "I consent").kind, "checkbox");
  assert.deepEqual(
    byLabel(ghInspect.choices, "Which tools have you used?").options,
    ["Catalogs", "Archives"],
  );
  // A checked box of the same name in another form cannot satisfy this group.
  assert.equal(
    ghInspect.fields.find(({ id }) => id === "archives").valid,
    false,
  );
  const unchecked = await editsFile("unchecked", [
    { selector: "#archives", value: false },
  ]);
  assert.equal(
    (await run(["form", "check", ...ghTarget, "--fields", unchecked])).verified,
    false,
  );

  const cvName = "Alex Example.pdf";
  const cv = join(workspace, cvName);
  const cvContent = "%PDF-1.7\nFictional CV for smoke testing.\n";
  await writeFile(cv, cvContent);
  const attach = [
    "form",
    "attach",
    ...ghTarget,
    "--selector",
    "#resume",
    "--file",
    cv,
  ];
  await inPage(
    ghTab,
    `document.querySelector('#upload-status').textContent = ${JSON.stringify(cvName)}`,
  );
  const staleUpload = await run(attach);
  assert.equal(staleUpload.verified, false);
  assert.equal(staleUpload.mode, null);
  assert.equal(staleUpload.sha256, null);
  await inPage(ghTab, "document.title = 'Reloading'; location.reload()");
  await waitForTitle(ghTab, "Greenhouse-style application");
  const attached = await run(attach);
  assert.equal(attached.verified, true);
  assert.equal(attached.mode, "uploaded");
  assert.equal(attached.attempt_id, attempt_id);
  assert.deepEqual(attached.files, [cvName]);
  assert.equal(
    attached.sha256,
    createHash("sha256").update(cvContent).digest("hex"),
  );
  assert.equal(uploads.at(-1), cvContent);
  assert.equal(await inPage(ghTab, "!document.querySelector('#resume')"), true);

  const ghChoices = [
    {
      label: "Will you now or in the future require visa sponsorship?",
      choose: "No",
    },
    {
      label: "Are you authorized to work in the country of this role?",
      choose: "Yes",
    },
    { label: "How did you hear about this job?", choose: "company website" },
    { label: "I consent to the processing", choose: true },
    { label: "Which tools have you used?", choose: ["Catalogs"] },
    { label: "Which shifts can you work?", choose: ["Mornings"] },
  ];
  const ghEdits = await editsFile("greenhouse", [
    { selector: "#first_name", value: "Sam Example" },
    ...ghChoices,
  ]);
  const ghFilled = await run([
    "form",
    "fill",
    ...ghTarget,
    "--fields",
    ghEdits,
  ]);
  assert.equal(ghFilled.verified, true, JSON.stringify(ghFilled));
  assert.equal(
    (await run(["form", "check", ...ghTarget, "--fields", ghEdits])).verified,
    true,
  );
  assert.equal(
    (await run(["form", "fill", ...ghTarget, "--fields", unchecked])).verified,
    true,
  );
  assert.equal(
    await inPage(
      ghTab,
      "document.querySelector('#archives').validity.valueMissing",
    ),
    true,
  );
  assert.equal(
    (await run(["form", "inspect", ...ghTarget])).fields.find(
      ({ id }) => id === "archives",
    ).valid,
    true,
  );
  assert.deepEqual(
    await inPage(
      ghTab,
      `[
        document.querySelector('select').value,
        document.querySelector('input[name="cards[0][field0]"]:checked')?.value,
        document.querySelector('input[name=source]:checked')?.value,
        document.querySelector('#consent').checked,
      ]`,
    ),
    ["0", "Yes", "site", true],
  );

  const submit = [
    "form",
    "submit",
    String(attempt_id),
    ...ghTarget,
    "--selector",
    "#submit_app",
    "--claim-token",
    claim_token,
  ];
  for (const [mutate, restore] of [
    [
      "document.querySelector('#consent').checked = false",
      "document.querySelector('#consent').checked = true",
    ],
    [
      "document.querySelector('#catalogs').checked = false",
      "document.querySelector('#catalogs').checked = true",
    ],
    [
      "document.querySelector('#archives').setCustomValidity('Unavailable')",
      "document.querySelector('#archives').setCustomValidity('')",
    ],
  ]) {
    await inPage(ghTab, mutate);
    assert.match((await run(submit, 7)).error.message, /native validation/);
    await inPage(ghTab, restore);
  }
  for (const [mutate, restore] of [
    [
      "document.querySelector('#upload-status').hidden = true",
      "document.querySelector('#upload-status').hidden = false",
    ],
    [
      "document.querySelector('#other_form').append(document.querySelector('#upload-status'))",
      "document.querySelector('#application_form').append(document.querySelector('#upload-status'))",
    ],
  ]) {
    await inPage(ghTab, mutate);
    assert.match(
      (await run(submit, 7)).error.message,
      /does not show the CV uploaded/,
    );
    await inPage(ghTab, restore);
  }
  const mismatched = await editsFile("mismatched", [
    {
      label: "Will you now or in the future require visa sponsorship?",
      choose: "Yes",
    },
    { label: "How did you hear about this job?", choose: "Company website" },
  ]);
  const refused = await run([...submit, "--fields", mismatched], 7);
  assert.deepEqual(refused.error.details.mismatches, [
    "Will you now or in the future require visa sponsorship?",
  ]);
  assert.equal(submissions.length, 0);

  const submitted = await run([...submit, "--fields", ghEdits]);
  assert.equal(submitted.clicked, true);
  assert.equal(submitted.attempt.cv_attachment_mode, "uploaded");
  assert.equal(submitted.attempt.cv_sha256, attached.sha256);
  assert.equal(
    await readFile(submitted.attempt.cv_attachment_path, "utf8"),
    cvContent,
  );
  await waitForTitle(ghTab, confirmation);
  assert.equal(submissions.length, 1);
  const body = new URLSearchParams(submissions[0]);
  assert.equal(body.get("first_name"), "Sam Example");
  assert.equal(body.get("answers[0]"), "0");
  assert.equal(body.get("cards[0][field0]"), "Yes");
  assert.equal(body.get("source"), "site");
  assert.equal(body.get("consent"), "on");
  assert.deepEqual(body.getAll("tools"), ["catalogs"]);
  assert.equal(body.get("mornings"), "on");
  assert.equal(body.has("evenings"), false);
  assert.equal(body.get("uploaded_resume"), "fixture-upload-id");

  // Greenhouse's hosted form: react-select comboboxes, reached through the
  // job's apply_url while its url is the employer's posting page.
  const second = { JAF_WORKER: "smoke2" };
  const run2 = (args, expected = 0) => run(args, expected, second);
  const rsJob = join(workspace, "react-select-job.json");
  await writeFile(
    rsJob,
    JSON.stringify({
      company: "Sample Co",
      title: "Software Engineer",
      url: `${origin}/careers/software-engineer`,
      apply_url: reactSelect,
      description: "Build a library catalog.",
    }),
  );
  const {
    jobs: [{ job_id: rsJobId }],
  } = await run(["jobs", "add", "--json", rsJob]);
  await run(["screen", "--no-agent"]);
  await run(["rank"]);
  const rsClaim = await run2(["next", "--claim", "--job", String(rsJobId)]);
  assert.equal(rsClaim.job.apply_url, reactSelect);

  const { targetId: rsTab } = await run2(["browser", "open", reactSelect]);
  await waitForTitle(rsTab, "React-select application", second);
  const rsTarget = ["--tab", rsTab, "--url", reactSelect];
  const rsInspect = await run2(["form", "inspect", ...rsTarget]);
  assert.deepEqual(
    rsInspect.choices.map(({ kind, label, selector, value, options }) => [
      kind,
      label,
      selector,
      value,
      options,
    ]),
    [
      [
        "combobox",
        "Are you legally authorized to work in Exampleland?*",
        "#authorized",
        "",
        [],
      ],
      [
        "combobox",
        "Will you now or in the future require sponsorship?*",
        "#sponsorship",
        "",
        [],
      ],
      [
        "combobox",
        "Have you previously worked for Example Co?*",
        "#previous",
        "",
        [],
      ],
      ["combobox", "Country of residence", "#country", "", []],
      ["combobox", "Location (City)", "#location", "", []],
      ["combobox", "Country", "#phone-country", "", []],
    ],
    JSON.stringify(rsInspect.choices),
  );
  assert.equal(byLabel(rsInspect.choices, "Will you now").required, true);

  // An option the list lacks reports the options that opening showed.
  const rsMissing = await run2(
    [
      "form",
      "fill",
      ...rsTarget,
      "--fields",
      await editsFile("react-select-missing", [
        {
          label: "Have you previously worked for Example Co?",
          choose: "Maybe",
        },
      ]),
    ],
    7,
  );
  assert.match(rsMissing.error.message, /No option matches/);
  assert.deepEqual(rsMissing.error.details.options, ["Yes", "No"]);

  const rsChoices = [
    // The menu filters by case-sensitive prefix, so typing this lists nothing.
    {
      label: "Are you legally authorized to work in Exampleland?",
      choose: "yes, i am authorized to work in exampleland",
    },
    {
      label: "Will you now or in the future require sponsorship?",
      choose: "No",
    },
    { label: "Have you previously worked for Example Co?", choose: "No" },
    // Below the menu's scroll fold.
    { label: "Country of residence", choose: "Specimenia" },
    // Options load only after typing.
    { label: "Location (City)", choose: "Springfield, Exampleland" },
    // Shows "+32" once chosen.
    { selector: "#phone-country", choose: "Fictionland +32" },
  ];
  const rsEdits = await editsFile("react-select", [
    { selector: "#first_name", value: "Sam Example" },
    ...rsChoices,
  ]);
  const rsFilled = await run2([
    "form",
    "fill",
    ...rsTarget,
    "--fields",
    rsEdits,
  ]);
  assert.equal(rsFilled.verified, true, JSON.stringify(rsFilled));
  const rsValues = [
    "Yes, I am authorized to work in Exampleland",
    "No",
    "No",
    "Specimenia",
    "Springfield, Exampleland",
    "+32",
  ];
  assert.deepEqual(
    rsFilled.fields.slice(1).map(({ value }) => value),
    rsValues,
  );
  // Each value was committed by a pointer click, the text boxes are empty,
  // and every menu closed.
  const rsState = `[
    [...document.querySelectorAll('input[type=hidden]')].map((input) => input.value),
    [...document.querySelectorAll('.select__input')].map((input) => input.value),
    document.querySelectorAll('[role=listbox]').length,
  ]`;
  assert.deepEqual(await inPage(rsTab, rsState), [
    [...rsValues.slice(0, -1), "Fictionland +32"],
    ["", "", "", "", "", ""],
    0,
  ]);
  assert.deepEqual(
    (await run2(["form", "inspect", ...rsTarget])).choices.map(
      ({ value }) => value,
    ),
    rsValues,
  );

  // Filling again leaves the committed answers alone, even while a chosen
  // control keeps focus with its transparent text box. Only the dialing-code
  // picker is opened again: "+32" alone does not say which country holds it.
  await inPage(
    rsTab,
    `window.reopened = [];
    document.querySelector('#previous').focus();
    for (const control of document.querySelectorAll('.select__control'))
      control.addEventListener('mousedown', () =>
        window.reopened.push(control.querySelector('input').id));`,
  );
  assert.equal(
    await inPage(rsTab, "document.querySelector('#previous').style.opacity"),
    "0",
  );
  const rsAgain = await run2([
    "form",
    "fill",
    ...rsTarget,
    "--fields",
    rsEdits,
  ]);
  assert.equal(rsAgain.verified, true, JSON.stringify(rsAgain));
  assert.deepEqual(await inPage(rsTab, "window.reopened"), ["phone-country"]);
  // Another country with the same dialing code is a different answer.
  const rsSameCode = await run2([
    "form",
    "fill",
    ...rsTarget,
    "--fields",
    await editsFile("react-select-same-code", [
      { selector: "#phone-country", choose: "Mockland +32" },
    ]),
  ]);
  assert.equal(rsSameCode.verified, true, JSON.stringify(rsSameCode));
  assert.equal(
    await inPage(rsTab, "document.querySelector('[name=phone-country]').value"),
    "Mockland +32",
  );
  // Changing an answer reopens the control and replaces the value.
  const rsChanged = await run2([
    "form",
    "fill",
    ...rsTarget,
    "--fields",
    await editsFile("react-select-change", [
      { label: "Have you previously worked for Example Co?", choose: "Yes" },
    ]),
  ]);
  assert.equal(rsChanged.verified, true, JSON.stringify(rsChanged));
  const rsMismatch = await run2([
    "form",
    "check",
    ...rsTarget,
    "--fields",
    rsEdits,
  ]);
  assert.equal(rsMismatch.verified, false);
  assert.deepEqual(
    rsMismatch.fields
      .filter(({ matches }) => !matches)
      .map(({ value }) => value),
    ["Yes"],
  );
  await run2(["form", "fill", ...rsTarget, "--fields", rsEdits]);

  // The CV attaches on the hosted form because it is the job's apply_url,
  // but not on another URL of the same site.
  const cvFile = join(workspace, "fixture-cv.pdf");
  const embed = `${reactSelect}?for=other&token=1`;
  const { targetId: embedTab } = await run2(["browser", "open", embed]);
  await waitForTitle(embedTab, "React-select application", second);
  const refusedAttach = await run2(
    [
      "form",
      "attach",
      "--tab",
      embedTab,
      "--url",
      embed,
      "--selector",
      "#resume",
      "--file",
      cvFile,
    ],
    3,
  );
  assert.match(refusedAttach.error.message, /matching the tab URL/);
  const rsAttached = await run2([
    "form",
    "attach",
    ...rsTarget,
    "--selector",
    "#resume",
    "--file",
    cvFile,
  ]);
  assert.equal(rsAttached.attempt_id, rsClaim.attempt_id);
  assert.equal(rsAttached.verified, true);

  // Submit verifies the react-select answers before clicking.
  const rsSubmit = [
    "form",
    "submit",
    String(rsClaim.attempt_id),
    ...rsTarget,
    "--selector",
    "#submit_app",
    "--claim-token",
    rsClaim.claim_token,
  ];
  const rsRefused = await run2(
    [
      ...rsSubmit,
      "--fields",
      await editsFile("react-select-wrong", [
        {
          label: "Will you now or in the future require sponsorship?",
          choose: "Yes",
        },
      ]),
    ],
    7,
  );
  assert.deepEqual(rsRefused.error.details.mismatches, [
    "Will you now or in the future require sponsorship?",
  ]);
  assert.equal(submissions.length, 1);
  const rsSubmitted = await run2([...rsSubmit, "--fields", rsEdits]);
  assert.equal(rsSubmitted.clicked, true);
  await waitForTitle(rsTab, confirmation, second);
  assert.equal(submissions.length, 2);
  const rsBody = new URLSearchParams(submissions[1]);
  assert.equal(rsBody.get("first_name"), "Sam Example");
  assert.equal(rsBody.get("sponsorship"), "No");
  assert.equal(rsBody.get("previous"), "No");
  assert.equal(rsBody.get("location"), "Springfield, Exampleland");

  console.log(
    "Comboboxes, react-select comboboxes, custom and native radio groups, checkbox groups, button groups, native selects, and guarded choice submission passed.",
  );
} finally {
  try {
    await run(["browser", "stop"]);
  } finally {
    server.close();
    await rm(workspace, { recursive: true, force: true, maxRetries: 10 });
  }
}
