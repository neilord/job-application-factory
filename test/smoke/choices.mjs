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
  assert.equal(office.value, "");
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
  await inPage(
    ashbyTab,
    `(() => {
      const input = document.querySelector("#location");
      input.focus();
      input.value = "Spr";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`,
  );
  // Chrome can delay the fixture's debounce in a background tab.
  const menuDeadline = performance.now() + 5_000;
  while (
    !(await inPage(
      ashbyTab,
      `document.querySelector("#location").getAttribute("aria-expanded") === "true"`,
    ))
  ) {
    assert.ok(
      performance.now() < menuDeadline,
      "The Ashby fixture's location menu did not open.",
    );
    await setTimeout(50);
  }
  const ashbyStray = await run(["form", "inspect", ...ashbyTarget]);
  const ashbyLocation = byLabel(
    ashbyStray.choices,
    "Where are you currently located?",
  );
  assert.equal(ashbyLocation.expanded, true);
  assert.equal(ashbyLocation.options[0], "Springfield, Exampleland");
  assert.equal(ashbyLocation.value, "");
  assert.ok(
    ashbyStray.required_unanswered.some(
      ({ selector }) => selector === "#location",
    ),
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
  assert.deepEqual(
    await inPage(
      ashbyTab,
      `[document.querySelector("#location").value,
      document.querySelector("#location").getAttribute("aria-expanded")]`,
    ),
    ["Spr", "false"],
  );
  assert.ok(
    (await run(["form", "check", ...ashbyTarget])).required_unanswered.some(
      ({ selector }) => selector === "#location",
    ),
  );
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
  const afterAmbiguous = await run(["form", "inspect", ...ashbyTarget]);
  assert.equal(
    byLabel(afterAmbiguous.choices, "Where are you currently located?").value,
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
  assert.deepEqual(filled.required_unanswered, []);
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
        document.querySelector('#location').value,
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
    "document.querySelector('#school-value').value = 'Sample College'",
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
    ["Which university did you attend?"],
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
  assert.ok(
    (await run(["form", "check", ...ashbyTarget])).required_unanswered.some(
      ({ selector }) => selector === "#location",
    ),
  );
  await inPage(ashbyTab, "document.querySelector('#location').blur()");
  assert.equal(
    byLabel(
      (await run(["form", "inspect", ...ashbyTarget])).choices,
      "Where are you currently located?",
    ).value,
    "Springfield Heights, Fictionland",
  );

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
  const unselectedOffice = await run(["form", "inspect", ...buttonsTarget]);
  for (const id of ["office", "dismissed", "custom-prompt"]) {
    assert.ok(
      unselectedOffice.required_unanswered.some(
        ({ selector }) => selector === `#${id}`,
      ),
      id,
    );
  }
  assert.equal(
    byLabel(unselectedOffice.choices, "Committed country").value,
    "Exampleland",
  );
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

  const selectedOffice = await run(["form", "inspect", ...buttonsTarget]);
  assert.equal(
    byLabel(selectedOffice.choices, "Which office").value,
    "South Office",
  );
  assert.ok(
    !selectedOffice.required_unanswered.some(
      ({ selector }) => selector === "#office",
    ),
  );
  assert.equal(
    await inPage(buttonsTab, "document.getElementById('office-listbox')"),
    null,
  );

  const prefilledUrl = `${ashby}?prefilled`;
  const { targetId: prefilledTab } = await run([
    "browser",
    "open",
    prefilledUrl,
  ]);
  await waitForTitle(prefilledTab, "Ashby-style application");
  const prefilledTarget = ["--tab", prefilledTab, "--url", prefilledUrl];
  const prefilled = await run(["form", "inspect", ...prefilledTarget]);
  assert.equal(
    byLabel(prefilled.choices, "Where are you currently located?").value,
    "Springfield, Exampleland",
  );
  assert.ok(
    !prefilled.required_unanswered.some(
      ({ selector }) => selector === "#location",
    ),
  );
  const pickedOnMouseDown = await run([
    "form",
    "fill",
    ...prefilledTarget,
    "--fields",
    await editsFile("mousedown-location", [
      {
        selector: "#location",
        choose: "Shelbyville, Exampleland",
        search: "Shel",
      },
    ]),
  ]);
  assert.equal(
    pickedOnMouseDown.verified,
    true,
    JSON.stringify(pickedOnMouseDown),
  );
  assert.deepEqual(
    await inPage(
      prefilledTab,
      `[
      document.querySelector("#location").value,
      document.getElementById("location-listbox"),
    ]`,
    ),
    ["Shelbyville, Exampleland", null],
  );

  // Ashby-style Yes/No questions drawn as plain buttons with repeated labels.
  const { targetId: yesnoTab } = await run(["browser", "open", yesno]);
  await waitForTitle(yesnoTab, "Yes/No button application");
  const yesnoTarget = ["--tab", yesnoTab, "--url", yesno];
  const yesnoInspect = await run(["form", "inspect", ...yesnoTarget]);
  const ashbyOffice =
    "Are you able to work from our Springfield office three days a week?";
  const ashbySponsor =
    "Will you now or in the future require Example Co to sponsor an immigration case in order to employ you?";
  const ashbyWorked = "Have you worked for Example Co before?";
  const startDate = "When can you start a new role?";
  const rightToWork = "Do you currently have the right to work in Exampleland?";
  const timeLimited = "Is your right to work in Exampleland time-limited?";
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
      // Explicit submit buttons ("Do you accept the terms?") are not listed.
      // Ashby's groups take their label from label[for] past the hidden
      // checkbox.
      [ashbyOffice, ["Yes", "No"], ""],
      [ashbySponsor, ["Yes", "No"], ""],
      [ashbyWorked, ["Yes", "No"], ""],
      [rightToWork, ["Yes", "No"], ""],
      // A resting class is not an answer, and aria-pressed="false" on every
      // button means none is chosen.
      ["Do you consent to background checks?", ["Yes", "No"], ""],
      ["Do you have a portfolio?", ["Yes", "No"], ""],
      ["Willing to travel?", ["Yes", "No"], ""],
      // Links, Back/Continue navigation, and a pair with a Submit button
      // ("Ready to send your application?") are not listed.
    ],
    JSON.stringify(yesnoInspect.choices),
  );
  assert.equal(buttonGroups[0].selector, "#work");
  // Each repeated Ashby Yes/No group has its own selector: the hidden
  // checkbox's unique name. A visual _required_ class or a trailing * marks
  // a question required.
  const ashbyGroups = Object.fromEntries(
    buttonGroups.map((group) => [group.label, group]),
  );
  assert.deepEqual(
    [ashbyOffice, ashbySponsor, ashbyWorked].map((label) => [
      ashbyGroups[label].selector,
      ashbyGroups[label].required,
    ]),
    [
      ['input[name="e01a85db-feaa-42b3-a9ad-69b1dcbbab3f"]', true],
      ['input[name="790b5934-74f5-46f5-897a-675b7f37f2f3"]', true],
      ['input[name="3b1e0c55-0d8f-4b52-9f43-2a1c1f0e6a77"]', false],
    ],
  );
  assert.equal(new Set(buttonGroups.map((group) => group.selector)).size, 11);
  assert.equal(
    byLabel(buttonGroups, "Are you authorized to work").required,
    true,
  );
  assert.equal(
    byLabel(buttonGroups, "Are you open to relocating").required,
    false,
  );
  // The hidden checkboxes are neither checkbox questions nor fields.
  assert.equal(
    yesnoInspect.choices.filter((choice) => choice.kind === "checkbox").length,
    0,
  );
  assert.equal(
    yesnoInspect.fields.filter((field) => field.type === "checkbox").length,
    0,
  );
  // The date picker has no id or name: it gets a path selector, its label
  // from the question title, and the required class.
  const dates = yesnoInspect.choices.filter((choice) => choice.kind === "date");
  assert.deepEqual(
    dates.map(({ label, selector, required, value }) => [
      label,
      selector,
      required,
      value,
    ]),
    [
      [
        startDate,
        'div[data-field-path="a2031dfc-d851-4a24-a6c7-29ef9a72fa0d"] > div > div > input',
        true,
        "",
      ],
      ["Earliest interview date", "#interview", false, ""],
    ],
  );
  const fullName = yesnoInspect.fields.find(
    (field) => field.selector === "#_systemfield_name",
  );
  assert.deepEqual([fullName.label, fullName.required], ["Full Name", true]);
  assert.deepEqual(
    yesnoInspect.required_unanswered.map(({ kind, label }) => [kind, label]),
    [
      ["buttons", "Are you authorized to work in Exampleland?*"],
      ["buttons", "Will you require visa sponsorship?*"],
      ["buttons", ashbyOffice],
      ["buttons", ashbySponsor],
      ["date", startDate],
      ["text", "Full Name"],
    ],
  );
  assert.equal(yesnoInspect.attempt_id, null);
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
  // Untyped buttons in a form submit it. Only a group positively known to
  // be an answer group (a hidden answer input, data-option, or aria-pressed
  // on every button, as Ashby has) is made type="button" before a click;
  // these plain buttons stay refused and untouched.
  const untyped = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-untyped", [
        { label: "Do you hold a driving licence?", choose: "Yes" },
      ]),
    ],
    7,
  );
  assert.match(untyped.error.message, /submit button/);
  assert.deepEqual(
    await inPage(
      yesnoTab,
      `Array.from(document.querySelectorAll('#licence button'), (b) => b.getAttribute('type'))`,
    ),
    [null, null],
  );
  // A pair with a Submit button is never an answer group, so no edit can
  // reach it, and its script handlers never run.
  const sendRow = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-send", [
        {
          label: "Ready to send your application?",
          choose: "Submit application",
        },
      ]),
    ],
    7,
  );
  assert.equal(sendRow.error.code, "BROWSER");
  assert.deepEqual(
    await inPage(
      yesnoTab,
      `[window.hits, Array.from(document.querySelectorAll('#send-row button'), (b) => b.getAttribute('type'))]`,
    ),
    [[], [null, null]],
  );
  // Explicit submit buttons are refused, by label and by selector.
  const terms = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-terms", [
        { label: "Do you accept the terms?", choose: "Yes" },
      ]),
    ],
    7,
  );
  assert.equal(terms.error.code, "BROWSER");
  const submitButton = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("yesno-submit", [{ selector: "#submit", choose: "Yes" }]),
    ],
    7,
  );
  assert.equal(submitButton.error.code, "BROWSER");
  assert.equal(
    await inPage(yesnoTab, "document.title"),
    "Yes/No button application",
  );
  assert.equal(submissions.length, 0);

  // Real Ashby markup: repeated Yes/No groups addressed by label or by the
  // selector from inspect, a react-datepicker date, and a native date.
  const realAshbyState = `[
    ...Array.from(document.querySelectorAll('.ashby-application-form-input-yesno'), (group) => [
      ...Array.from(group.querySelectorAll('button'), (b) => b.getAttribute('aria-pressed')),
      group.querySelector('input').checked,
    ]),
    document.querySelector('.ashby-application-form-input-date').value,
    document.querySelector('.react-datepicker-popper').hidden,
    document.querySelector('#interview').value,
  ]`;
  const realAshbyEdits = await editsFile("ashby-yesno", [
    { selector: "#_systemfield_name", value: "Alex Example" },
    { label: ashbyOffice, choose: "Yes" },
    {
      selector: 'input[name="790b5934-74f5-46f5-897a-675b7f37f2f3"]',
      choose: "No",
    },
    { label: ashbyWorked, choose: "No" },
    // 4 March is ambiguous: MM/dd/yyyy would show 3 April on this picker, so
    // the helper must try dd/MM/yyyy and see the calendar mark 4 March.
    { label: startDate, choose: "2026-03-04" },
    { label: "Earliest interview date", choose: "2026-12-01" },
  ]);
  for (let pass = 0; pass < 2; pass++) {
    // The second pass finds every answer committed and clicks nothing.
    const filled = await run([
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      realAshbyEdits,
    ]);
    assert.equal(filled.verified, true, JSON.stringify(filled));
    assert.deepEqual(
      filled.fields.map(({ value }) => value ?? null),
      [null, "Yes", "No", "No", "2026-03-04", "2026-12-01"],
    );
    assert.deepEqual(filled.required_unanswered, []);
    assert.deepEqual(await inPage(yesnoTab, realAshbyState), [
      ["true", "false", true],
      ["false", "true", false],
      ["false", "true", false],
      "04/03/2026",
      true,
      "2026-12-01",
    ]);
  }
  assert.equal(submissions.length, 0);
  // A later read-only check reads the date in the format the fill proved.
  const ashbyChecked = await run([
    "form",
    "check",
    ...yesnoTarget,
    "--fields",
    realAshbyEdits,
  ]);
  assert.equal(ashbyChecked.verified, true, JSON.stringify(ashbyChecked));
  // Changing answers: the wanted option replaces the pressed one.
  const ashbyChanged = await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("ashby-change", [
      { label: ashbyOffice, choose: "No" },
      { label: ashbySponsor, choose: "Yes" },
      { label: startDate, choose: "2026-12-15" },
    ]),
  ]);
  assert.equal(ashbyChanged.verified, true, JSON.stringify(ashbyChanged));
  const changedState = await inPage(yesnoTab, realAshbyState);
  assert.deepEqual(changedState.slice(0, 4), [
    ["false", "true", false],
    ["true", "false", true],
    ["false", "true", false],
    "15/12/2026",
  ]);
  const staleAshby = await run([
    "form",
    "check",
    ...yesnoTarget,
    "--fields",
    realAshbyEdits,
  ]);
  assert.equal(staleAshby.verified, false);
  assert.deepEqual(
    staleAshby.fields.map(({ matches }) => matches),
    [true, false, false, true, false, true],
  );
  // A date edit needs an ISO date that exists.
  const badDate = await run(
    [
      "form",
      "fill",
      ...yesnoTarget,
      "--fields",
      await editsFile("ashby-bad-date", [
        { label: startDate, choose: "15/12/2026" },
      ]),
    ],
    7,
  );
  assert.match(badDate.error.message, /ISO date/);
  const answeredInspect = await run(["form", "inspect", ...yesnoTarget]);
  assert.deepEqual(answeredInspect.required_unanswered, []);
  // check without --fields reports only the required-unanswered list.
  const bareCheck = await run(["form", "check", ...yesnoTarget]);
  assert.deepEqual(
    [bareCheck.verified, bareCheck.fields, bareCheck.required_unanswered],
    [true, [], []],
  );
  // An answer that reveals a required question a moment later: fill waits
  // for the page to settle, so its list names the new question, and a later
  // answer that removes it drops it again.
  const revealed = await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("rtw-yes", [{ label: rightToWork, choose: "Yes" }]),
  ]);
  assert.equal(revealed.verified, true, JSON.stringify(revealed));
  assert.deepEqual(
    revealed.required_unanswered.map(({ kind, label }) => [kind, label]),
    [["buttons", timeLimited]],
  );
  const hidden = await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("rtw-no", [{ label: rightToWork, choose: "No" }]),
  ]);
  assert.deepEqual(hidden.required_unanswered, [], JSON.stringify(hidden));
  // A date picker holding text that is not a date is not an answer.
  const dateSelector = dates[0].selector;
  const notADate = await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("not-a-date", [
      { selector: dateSelector, value: "sometime soon" },
    ]),
  ]);
  assert.deepEqual(
    notADate.required_unanswered.map(({ kind, label }) => [kind, label]),
    [["date", startDate]],
    JSON.stringify(notADate),
  );
  await run([
    "form",
    "fill",
    ...yesnoTarget,
    "--fields",
    await editsFile("date-again", [{ label: startDate, choose: "2026-12-15" }]),
  ]);
  assert.deepEqual(
    (await run(["form", "check", ...yesnoTarget])).required_unanswered,
    [],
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
  assert.ok(
    ghInspect.required_unanswered.some(({ label }) =>
      label.startsWith("Are you authorized to work"),
    ),
    JSON.stringify(ghInspect.required_unanswered),
  );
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
  assert.equal(sponsorship.value, "");
  assert.ok(
    ghInspect.required_unanswered.some(
      ({ selector }) => selector === sponsorship.selector,
    ),
  );
  for (const [index, label, value, disabled] of [
    [0, "No answer recorded", "", false],
    [0, "--", "pending", false],
    [1, "Yes", "1", true],
  ]) {
    await inPage(
      ghTab,
      `{
        const select = document.querySelector(${JSON.stringify(sponsorship.selector)});
        Object.assign(select.options[${index}], ${JSON.stringify({ label, value, disabled })});
        select.selectedIndex = ${index};
      }`,
    );
    const inspect = await run(["form", "inspect", ...ghTarget]);
    assert.equal(
      byLabel(inspect.choices, "Will you now or in the future").value,
      "",
    );
    assert.ok(
      inspect.required_unanswered.some(
        ({ selector }) => selector === sponsorship.selector,
      ),
    );
  }
  await inPage(
    ghTab,
    `{
      const select = document.querySelector(${JSON.stringify(sponsorship.selector)});
      select.options[0].removeAttribute("label");
      select.options[0].value = "";
      select.options[1].removeAttribute("label");
      select.options[1].disabled = false;
      select.selectedIndex = 0;
    }`,
  );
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
  // The same CV given to the cover letter uploader cannot be verified while
  // the resume shows its name, and it leaves the resume's record in place.
  const coverLetter = await run([
    "form",
    "attach",
    ...ghTarget,
    "--selector",
    "#cover_letter",
    "--file",
    cv,
  ]);
  assert.deepEqual(
    [coverLetter.verified, coverLetter.mode, coverLetter.sha256],
    [false, null, null],
  );
  await inPage(
    ghTab,
    "document.querySelector('#cover-status').textContent = ''",
  );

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
    { selector: "#privacy", value: true },
    { selector: "#terms", value: true },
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
  assert.deepEqual(ghFilled.required_unanswered, []);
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
    // Differently named boxes in one fieldset never satisfy each other.
    [
      "document.querySelector('#terms').checked = false",
      "document.querySelector('#terms').checked = true",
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
    // The resume was removed while another uploader in the same form (the
    // cover letter) shows the same filename: only the resume uploader's own
    // container counts.
    [
      `document.querySelector('#upload-status').hidden = true; document.querySelector('#cover-status').textContent = ${JSON.stringify(cvName)}`,
      "document.querySelector('#upload-status').hidden = false; document.querySelector('#cover-status').textContent = ''",
    ],
    [
      "document.querySelector('#other_form').append(document.querySelector('#upload-status'))",
      "document.querySelector('#resume-field').prepend(document.querySelector('#upload-status'))",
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
  assert.deepEqual(body.getAll("shifts[]"), ["mornings"]);
  assert.equal(body.get("privacy"), "on");
  assert.equal(body.get("terms"), "on");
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
  assert.ok(
    rsInspect.required_unanswered.some(({ label }) =>
      label.startsWith("Will you now"),
    ),
    JSON.stringify(rsInspect.required_unanswered),
  );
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
      ["combobox", "Country of residence*", "#country", "", []],
      ["combobox", "Location (City)", "#location", "", []],
      ["combobox", "Country", "#phone-country", "", []],
    ],
    JSON.stringify(rsInspect.choices),
  );
  assert.equal(byLabel(rsInspect.choices, "Will you now").required, true);

  // A focused react-select with an open menu and an uncommitted search.
  const strayUrl = `${reactSelect}?stray`;
  const { targetId: strayTab } = await run2(["browser", "open", strayUrl]);
  await waitForTitle(strayTab, "React-select application", second);
  const strayTarget = ["--tab", strayTab, "--url", strayUrl];
  const strayEdit = await editsFile("react-select-stray", [
    {
      selector: "#country",
      choose: "United Exampleland",
      search: "United Exampleland",
    },
  ]);
  await inPage(
    strayTab,
    `{
      const input = document.querySelector("#csrf-choice");
      const wrapper = input.closest(".select__container");
      const cases = [
        ["own-placeholder", 'placeholder="Browse the directory"', "Browse the directory"],
        ["react-placeholder", "", "Find an office"],
        ["aria-placeholder", 'aria-valuetext="Find an office"', ""],
        ["prompt", "", "Pick one"],
        ["punctuation", "", "—…"],
        ["hidden-id", "", "", '<input type="hidden" name="hidden-id" value="id-match">'],
        ["hidden-name", 'name="answer"', "", '<input type="hidden" name="answer" value="name-match">'],
      ];
      wrapper.parentElement.insertAdjacentHTML(
        "afterend",
        cases.map(([id, attributes, value, hidden = ""]) =>
          '<section class="field"><label for="' + id + '">' + id + '</label>' +
          '<div class="select__container"><div class="select__placeholder">Find an office</div>' +
          '<input id="' + id + '" role="combobox" aria-required="true" aria-expanded="false" readonly ' +
          attributes + ' value="' + value + '">' + hidden + '</div></section>'
        ).join("")
      );
    }`,
  );
  const strayInspect = await run2(["form", "inspect", ...strayTarget]);
  for (const id of [
    "own-placeholder",
    "react-placeholder",
    "aria-placeholder",
    "prompt",
    "punctuation",
  ]) {
    assert.equal(byLabel(strayInspect.choices, id).value, "", id);
    assert.ok(
      strayInspect.required_unanswered.some(
        ({ selector }) => selector === `#${id}`,
      ),
      id,
    );
  }
  assert.equal(byLabel(strayInspect.choices, "hidden-id").value, "id-match");
  assert.equal(
    byLabel(strayInspect.choices, "hidden-name").value,
    "name-match",
  );
  const strayCountry = byLabel(strayInspect.choices, "Country of residence");
  assert.equal(strayCountry.expanded, true);
  assert.equal(strayCountry.value, "");
  assert.equal(
    strayInspect.fields.find(({ id }) => id === "country").value,
    "",
  );
  assert.deepEqual(
    await inPage(
      strayTab,
      `[document.activeElement.id, document.activeElement.value,
      document.querySelector('input[name=country]').value]`,
    ),
    ["country", "United Exampleland", ""],
  );
  assert.deepEqual(
    await inPage(
      strayTab,
      `(() => {
      const highlight = document.getElementById(document.querySelector("#country").getAttribute("aria-activedescendant"));
      return [highlight.textContent, highlight.getAttribute("aria-selected")];
    })()`,
    ),
    ["Exampleland", "true"],
  );
  await inPage(
    strayTab,
    'document.querySelector("#country").removeAttribute("aria-activedescendant")',
  );
  const withoutActiveDescendant = await run2([
    "form",
    "inspect",
    ...strayTarget,
  ]);
  assert.equal(
    byLabel(withoutActiveDescendant.choices, "Country of residence").value,
    "",
  );
  assert.equal(byLabel(strayInspect.choices, "CSRF test choice").value, "");
  assert.ok(
    strayInspect.required_unanswered.some(
      ({ selector }) => selector === "#csrf-choice",
    ),
  );
  assert.equal(
    byLabel(strayInspect.choices, "Unrelated hidden input test").value,
    "",
  );
  assert.equal(
    byLabel(strayInspect.choices, "Linked hidden choice").value,
    "1091",
  );
  assert.equal(
    byLabel(strayInspect.choices, "Preferred offices").required,
    true,
  );
  assert.deepEqual(byLabel(strayInspect.choices, "Preferred offices").value, [
    "East Office",
    "West Office",
  ]);
  assert.deepEqual(
    strayInspect.fields.find(({ id }) => id === "offices").value,
    ["East Office", "West Office"],
  );
  assert.ok(
    !strayInspect.required_unanswered.some(
      ({ selector }) => selector === "#offices",
    ),
  );
  const strayCheck = await run2([
    "form",
    "check",
    ...strayTarget,
    "--fields",
    strayEdit,
  ]);
  const unansweredCountry = {
    kind: "combobox",
    label: "Country of residence*",
    selector: "#country",
  };
  assert.ok(
    strayInspect.required_unanswered.some(
      ({ selector }) => selector === "#country",
    ),
  );
  assert.deepEqual(
    strayCheck.required_unanswered.find(
      ({ selector }) => selector === "#country",
    ),
    unansweredCountry,
  );
  assert.equal(strayCheck.verified, false);
  assert.match(strayCheck.guidance, /jaf form fill.*re-select/);
  assert.equal(strayCheck.fields[0].value, "");
  const strayFailure = await run2(
    ["form", "fill", ...strayTarget, "--fields", strayEdit],
    7,
  );
  assert.match(strayFailure.error.message, /No options appeared/);
  assert.deepEqual(
    await inPage(
      strayTab,
      `(() => {
      const input = document.querySelector("#country");
      return [input.value, input.getAttribute("aria-expanded"),
        input.closest("[data-select]").dataset.escaped];
    })()`,
    ),
    ["United Exampleland", "false", "true"],
  );
  const closedInspect = await run2(["form", "inspect", ...strayTarget]);
  assert.equal(
    byLabel(closedInspect.choices, "Country of residence").value,
    "Selected for review",
  );

  const failedCityEdit = await run2(
    [
      "form",
      "fill",
      ...strayTarget,
      "--fields",
      await editsFile("restored-city-missing", [
        { selector: "#restored-city", choose: "Atlantis", search: "Atlantis" },
      ]),
    ],
    7,
  );
  assert.match(failedCityEdit.error.message, /No options appeared/);
  assert.deepEqual(
    await inPage(
      strayTab,
      `[
      document.querySelector("#restored-city").value,
      document.querySelector("input[name=cityId]").value,
    ]`,
    ),
    ["Springfield", "1091"],
  );

  const failedModalEdit = await run2(
    [
      "form",
      "fill",
      ...strayTarget,
      "--fields",
      await editsFile("modal-choice-missing", [
        { selector: "#modal-choice", choose: "Atlantis", search: "Atlantis" },
      ]),
    ],
    7,
  );
  assert.match(failedModalEdit.error.message, /No options appeared/);
  assert.deepEqual(
    await inPage(
      strayTab,
      `[
      document.querySelector("#modal-choice").getAttribute("aria-expanded"),
      document.querySelector("#unrelated-modal").open,
      document.activeElement.closest("dialog")?.id,
    ]`,
    ),
    ["true", true, "unrelated-modal"],
  );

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
  // The previous field removes its ARIA link before its portal disappears.
  await inPage(
    rsTab,
    `document.querySelector('[data-select=previous]').setAttribute('data-delay-close', '');
    document.querySelector('[data-select=country] .select__control').addEventListener('mousedown', () => {
      window.previousMenuAtNextPress = Boolean(document.getElementById('react-select-previous-listbox'));
    }, { once: true });`,
  );
  const rsFilled = await run2([
    "form",
    "fill",
    ...rsTarget,
    "--fields",
    rsEdits,
  ]);
  assert.equal(rsFilled.verified, true, JSON.stringify(rsFilled));
  assert.deepEqual(rsFilled.required_unanswered, []);
  assert.equal(await inPage(rsTab, "window.previousMenuAtNextPress"), false);
  await inPage(
    rsTab,
    "document.querySelector('[data-select=previous]').removeAttribute('data-delay-close')",
  );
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
  // While the phone picker mounts, an unrelated portal still shows Yes/No.
  await inPage(
    rsTab,
    `const phone = document.querySelector('[data-select=phone-country]');
    phone.dataset.delayOpen = '2300';
    phone.querySelector('.select__control').addEventListener('mousemove', () => {
      phone.insertAdjacentHTML('beforebegin', '<div id="layout-shift" style="height: 120px"></div>');
    }, { once: true });
    document.querySelector('#phone-country').readOnly = true;
    document.body.insertAdjacentHTML('beforeend',
      '<div id="unrelated-list" role="listbox"><div role="option">Yes</div><div role="option">No</div></div>');`,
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
  await inPage(
    rsTab,
    `document.querySelector('#layout-shift').remove();
    document.querySelector('#unrelated-list').remove();
    delete document.querySelector('[data-select=phone-country]').dataset.delayOpen;
    document.querySelector('#phone-country').readOnly = false;`,
  );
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
