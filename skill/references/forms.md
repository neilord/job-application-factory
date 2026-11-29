# Form helpers

Find your tab's `targetId` and exact current URL with `jaf browser tabs --json`. Set `JAF_WORKER` or pass `--worker <name>` to every form command. Quote URLs and CSS selectors when passing them to a shell.

Save edit and answer JSON in the worker's scratch directory (`JAF_WORKER_TMP`
when supervised, or `<workspace>/workers/<your-worker-name>/tmp/` when
interactive). Use their absolute paths for `--fields` and `--answers`.

```sh
jaf form inspect --tab '<target-id>' --url '<current-url>'
jaf form fill --tab '<target-id>' --url '<current-url>' --fields '<edits.json>'
jaf form check --tab '<target-id>' --url '<current-url>' [--fields '<edits.json>']
jaf form attach --tab '<target-id>' --url '<current-url>' --selector '#resume' --file '<cv-path>'
```

An edits file is a JSON array of edits, applied in order. Each edit is one of two kinds.

- **Value edit:** `{ "selector": "<css>", "value": ... }` sets a native field. Use text for text fields, the option's recorded `value` for a native select, an array of option values for a multiple select, a boolean for a checkbox, and `true` for the chosen radio button.
- **Choice edit:** `{ "label": "<question>", "choose": ... }`, or `"selector"` in place of `"label"`, picks options by their visible labels. It works for autocomplete and select-like ARIA comboboxes (common on Ashby, and the react-select dropdowns of Greenhouse's hosted form), native selects, radio groups (native, `role=radiogroup`, or custom `role=radio` elements), checkbox groups, button groups (Yes/No questions drawn as plain buttons under a question label, common on Ashby), and date fields. Use one option label for a combobox, select, radio group, or button group. For a checkbox group, pass the array of labels that should end up checked; the helper unchecks the others. Use `true` or `false` for a single checkbox. For a date field, pass an ISO date (`"2026-12-15"`, `YYYY-MM-DD`); the helper types it in the picker's own display format. For an autocomplete, add `"search"` when the text to type differs from the option label.

```json
[
  { "selector": "#first-name", "value": "Alex" },
  { "selector": "#region", "value": "jp" },
  {
    "label": "Where are you currently located?",
    "choose": "Springfield, Exampleland",
    "search": "Spring"
  },
  { "label": "Which location are you applying for?", "choose": "North Office" },
  {
    "label": "Are you legally allowed to work in Exampleland?",
    "choose": "Yes"
  },
  {
    "label": "What is the nature of your right to work?",
    "choose": "Citizen"
  },
  {
    "label": "Which languages do you speak?",
    "choose": ["English", "Spanish"]
  },
  { "label": "When can you start a new role?", "choose": "2026-12-15" },
  {
    "selector": "input[name=\"790b5934-74f5-46f5-897a-675b7f37f2f3\"]",
    "choose": "No"
  }
]
```

`form inspect` lists these controls under `choices`, separate from `fields`. Each entry has `kind` (`combobox`, `select`, `radio`, `checkbox`, `buttons`, or `date`), `label`, `selector`, current `value`, `required`, `disabled`, and `options` (visible option labels). `selector` is unique to that control even without an id: an Ashby Yes/No group's selector is its hidden checkbox (`input[name="<field id>"]`), and other controls get a short path such as `div[data-field-path="…"] > div > div > input`. Several questions share the option labels Yes and No, so address a question by its full label or its `selector`, never by clicking text. `required` also counts visual markers: Ashby's `_required_` class on the question label (its asterisk is drawn by CSS) and a label ending in `*`. A date field's `value` is the ISO date it shows. A combobox also reports `editable` and `expanded`. Its `options` stay empty until its list is open, because sites mount them only when the list opens or load them as you type. Its `value` is the chosen option, also for react-select controls that empty their text box and show the choice beside it. Copy `label` and option labels from `inspect`. Never invent an answer to fit the options.

Labels and options match in this order: exact text after collapsing whitespace, then case-insensitive equality, then a unique case-insensitive substring. So `"Where are you currently located?"` matches a label shown as `Where are you currently located?*`. If more than one control or option matches, the helper fails without choosing. Pass the full label, or a `selector` from `inspect`.

The helper uses real pointer clicks and typing from Chrome. For a combobox it first clicks the control to open its list and picks the option there, so short Yes/No lists work even where typing would filter them to nothing. When the open list shows no match, or the edit has `"search"`, it clears the text box and types the search text (the option label by default), as location lookups need. It waits up to five seconds for `role=option` items, including lists rendered elsewhere on the page. It clicks the matching option, leaves the field, and checks that the field still shows the option and its list has closed. A combobox's committed value must equal `choose` apart from case and spacing to verify, so pass the full option label (a unique partial label can pick the option, but `verified` stays false). Ashby's Yes/No buttons have no `type`, so by default they would submit a form. In a button group that is clearly an answer group (a hidden answer input beside the buttons, or `data-option` or `aria-pressed` on every button, as on Ashby) the helper sets `type="button"` on the option before clicking, so the click can never submit. Otherwise choice edits never click a control that would submit its form, such as an explicit `type="submit"` button or any other untyped `<button>` in a form, and never click a button whose label contains "submit" or "send". They fail with a `BROWSER` error instead. Use the browser UI for such a control only after checking that the click will not submit. For radio and checkbox options it clicks the option, or its label when the input is hidden, and checks the checked state. Choice edits never follow a link. For a button group it clicks the option button unless it is already marked selected, then requires a visible selected state: `aria-pressed`, `aria-checked`, or `aria-selected` when the group uses them, otherwise a `data-state` or a class such as `active` or `selected`, or a styling change on the clicked button caused by that click. A resting style such as `btn-primary` never counts as an answer, so a group marked only by styling reads as unanswered in later `inspect`, `check`, and `submit --fields` runs. Links and Back/Continue navigation buttons are never listed as button groups. When the page shows no selected state, the edit fails with a `BROWSER` error saying the choice could not be verified; check the page and ask the candidate rather than assuming the click worked. A failure is a `BROWSER` error naming the edit's `index`. When no option matched, `details.options` lists the options seen. When no control matched the label, `details.candidates` lists the labels found. Pick from these lists, or ask the candidate when none fits. Never pick the nearest option.

For a date field the helper sets a native date input directly. For a text date picker such as Ashby's "When can you start a new role?" (react-datepicker) it clicks the field, types the date in a candidate display format (the placeholder's format if it spells one, otherwise `MM/dd/yyyy`, `dd/MM/yyyy`, then `yyyy-MM-dd`), and keeps the format only when the open calendar marks exactly the requested day, or, with no calendar, when the text can mean no other date. It then closes the calendar with Escape and leaves the field. A date the picker already shows is left alone. If no format works, the edit fails with a `BROWSER` error listing the text it tried; set the date in the browser UI and check `value` with `inspect`.

Check `verified` and inspect again after filling. Each choice result reports `matches`, `valid`, and the committed `value`. Conditional questions often appear after an answer. List the edit that reveals a question before the edit that answers it. A site may perform additional validation after the helper returns. CSS selectors operate on the main document. Use the browser UI for controls inside frames, uploaders that require interaction, and widgets that `inspect` does not list. Do not answer a listed button group with `jaf browser click --text`, since its option labels repeat across questions. Avoid generic selectors that match multiple controls.

## Required questions

`form inspect`, `form fill`, and `form check` return `required_unanswered`: each required question that still has no answer, as `{ kind, label, selector }`. It covers text, email, phone, number, textarea, and file fields, selects, comboboxes, radio and checkbox groups, button groups, and date fields, and treats Ashby's `_required_` label class and a trailing `*` as required. These commands wait for the page to settle first, so questions that an answer reveals are counted. Before recording `DRAFTED` in a rehearsal, run `jaf form check` (no `--fields` needed) on the application page and confirm the list is empty. Jaf keeps the latest list of each page of your claimed posting or application URL on your attempt; a page without form fields, or a URL that is not the claim's, changes nothing and refuses `DRAFTED` with `CONFLICT` while it is not empty (`details.required_unanswered`).

Jaf reports comboboxes as unanswered when it cannot verify a committed
selection. A manual Ashby selection can stay on the list until the field
loses focus. Use `jaf form fill` to answer the listed fields or re-select
their choices, then check again. For a question only the candidate can
answer, record `NEEDS_USER` with a `--reason` naming the question and what
the candidate needs to provide. Read the whole form
for required questions that the site marks in ways jaf does not recognize.

For a required native checkbox group, check at least one required option. Jaf
groups only checkboxes that share a name in the same form. Differently named
required boxes, such as privacy and terms in one fieldset, must each be
checked, as must a standalone required checkbox such as consent.

`form attach` reports `verified: true` with mode `input` when the picker
keeps the staged file. Mode `uploaded` means the page removed the picker
and showed a new label with the exact filename inside that uploader's own
container (not another uploader's, such as the cover letter). The filename
is the only evidence of the upload. If verification
fails, check the site's upload status before proceeding. Review the visible
upload status before submitting in either mode.

For `jaf form submit`, the current URL must match the claimed posting or application URL apart from its fragment. Choose a visible and enabled native submit control from `form inspect` → `submit_controls`. Pass `--claim-token <token>` or set `JAF_CLAIM_TOKEN` from the current claim. Check posting identity, all values, attachments, and authorization before using it. The helper persists the same marker as `jaf mark-click` and rechecks the reviewed form, submit control, destination, and native field values, including attachments, in the same browser operation as the click. For mode `uploaded`, the helper checks that the resume uploader's container still shows the filename. An upload recorded by an older jaf must be attached again. A successful helper call confirms the click. The resulting page provides the evidence for recording the outcome.

Pass the reviewed edits with `--fields <edits.json>` to verify those values and their form association immediately before marking and again before clicking. Choice edits are checked against the committed values of their controls, without the form-association check. The pinned native state covers native selects, radios, checkboxes, and inputs that a widget writes its answer to. Custom `role=radio`, button group state, and combobox display text are checked again just before the click. Use `form check` for a read-only check after changes. It never clicks or types.

## Verified ATS redirects

If the helper rejects the URL after a redirect, trace the link from the
claimed posting or the employer’s official careers site. Verify the ATS
hostname, company, and requisition ID or other matching posting details.
Review the application again at the final URL, including the submit
destination, consent, answers, and attachments.

For a verified, candidate-authorized application with an unmarked attempt,
use the browser UI. Run `jaf mark-click <attempt> --claim-token <token>` immediately before clicking
once and proceed only if it succeeds and the reviewed form is still present
at the verified URL. Record the final posting URL and verification evidence
with the outcome, omitting any private URL tokens.
If the redirect or destination cannot be verified, stop before marking and
record `MANUAL` with a `--reason` explaining the discrepancy. If the helper already marked the attempt,
inspect for confirmation and record one of the [allowed post-click outcomes](safety.md).
