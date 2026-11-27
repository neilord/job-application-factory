---

name: jaf-apply
description: Use Job Application Factory to review, complete, and audit a claimed job application in its dedicated Chrome profile with the candidate's authorization.
---

# Apply through Job Application Factory

Use one claim and one application tab at a time. Use the same `JAF_HOME` for all commands. The commands below use `jaf`. From a checkout, substitute `node dist/cli/index.js` after building.

1. Run `jaf next --claim --worker <name> --json`. Stop if the queue is empty or the workspace is stopped. Keep the attempt ID and the returned job, description snapshot, and suggested CV variant.
2. Read the candidate's profile, standing answers, and preferences in the workspace. Compare the live posting against the claimed job and pinned description. Review [eligibility](references/eligibility.md) and [safety](references/safety.md) before entering information. Use `jaf skip <attempt> --reason <code> --note <evidence>` when a skip reason is supported by the posting.
3. Run `jaf browser start` and `jaf browser open <apply-url>`. Prefer the claim's `apply_url` and use its `url` when no application link was recorded. Get the current tab URL and target ID from `jaf browser tabs --json`. Locate the application and review the relevant [ATS notes](references/ats.md).
4. Inspect the fields. Use the [form helper guide](references/forms.md) to fill and verify supported controls or attach a candidate-approved CV. Read the entire visible application again before submission, including conditional fields, consent, and disclosures. Use the [writing guide](references/writing.md) for open questions. Record the actual questions and final answers in a workspace file outside the repository.
5. Confirm that the candidate authorized submission of this application. Run `jaf form submit <attempt> --tab <target-id> --url <current-url> --selector <submit-css>` for a supported form. Include `--fields <edits.json>` when you have reviewed edits for that form. For an authorized manual submission, run `jaf mark-click <attempt>` immediately before the single click. A marked attempt must never be clicked again. Pause on verification or challenges as described in [email and verification](references/email.md).
6. Inspect the resulting page for explicit confirmation. Record `SUBMITTED` with the confirmation text, URL where appropriate, CV path and variant, and the final answers file. If the click was marked and the result cannot be confirmed, record `SUBMIT_UNCERTAIN`. Capture a screenshot only when useful and free of unrelated private data. If a claim is blocked before submission, record the applicable status with the observed blocker and any answers entered.

```sh
jaf record <attempt> --status SUBMITTED --answers <answers.json> \
  --evidence '<confirmation text>' --confirmation-url '<confirmation URL>' \
  --cv-path '<file>' --cv-variant '<variant>'
```

The answers file contains an array of objects with `question`, `answer`, and `field_type`. Record the question as displayed and the value the form accepted. Use an empty array for an attempt with no answers. Keep transient edit and answer files in the workspace and remove them after recording.

If the candidate uses CV generation, run `jaf cv build --variant <suggested_cv_variant> --json` before attaching the PDF. Use `default` for the full CV if the candidate has approved it for this role. Review the returned file and keep its path and variant for `jaf record`.
