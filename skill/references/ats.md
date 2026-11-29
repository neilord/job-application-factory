# Application surfaces

Use the canonical posting or application URL from the claim. Review the live posting's company, title, location, and form before entering answers.

- **Ashby.** Check the application link from discovery. Use the live form's labels and check for required eligibility and consent fields after entering the initial answers. Yes/No questions drawn as plain buttons are button groups (`kind: "buttons"`): answer each with a choice edit by its full question label or by its `selector` from `inspect` (`input[name="<field id>"]`, the group's hidden checkbox). Every Yes/No question has the same option labels, so never answer them with `jaf browser click --text`. The helper makes their untyped buttons `type="button"` before clicking (only in groups with Ashby's hidden answer checkbox, `data-option`, or `aria-pressed`) and checks `aria-pressed` and the hidden checkbox afterwards. Some answers reveal follow-up questions (Motorway's right-to-work Yes asks whether it is time-limited): `form fill` waits for the page to settle, so read its `required_unanswered` after each answer. "When can you start a new role?" is a react-datepicker text field (`kind: "date"`): pass an ISO date such as `"2026-12-15"`; it shows as `12/15/2026`. Ashby marks required questions with a `_required_` class on the label (the asterisk is CSS), so read `required_unanswered` from `form check`, which includes them. Run it on the `/application` page: the posting overview has no form and changes nothing. The location field is a combobox: pass `search` with the city and the full option label, such as `London, Greater London, England, United Kingdom`. The unlabeled file input at the top is Ashby's autofill uploader; attach the CV to `#_systemfield_resume`.
- **Greenhouse.** Fill the form at the claim's `apply_url`, Greenhouse's hosted form (`job-boards.greenhouse.io/embed/job_app?for=<board>&token=<id>`, or `job-boards.eu.greenhouse.io`). It shows the posting and the whole form, and `form` commands accept it as the claimed URL. Do not apply on the employer careers page in `url`: it loads the form in a frame that `form inspect` cannot see, and its URL is not the claimed application URL. If `apply_url` is an employer page (a job stored before discovery was refreshed), record `MANUAL` and use `--reason` to tell the operator to run `jaf discover` again; never type a Greenhouse URL yourself. Its dropdowns (country, location, Yes/No questions such as work authorization, sponsorship, or "previously worked for") are react-select comboboxes: `form inspect` lists them with empty `options` until opened, and choice edits open them by click and pick the option. Pass the full option label; the error lists the options when none matches. The `Country` combobox beside the phone field is the dialing-code picker: choose the full option (such as `Belgium +32`) by its `selector`, and expect its value to read back as the code (`+32`). Several countries share a code (`United States +1`, `Canada +1`), so `form check` in a later command cannot tell them apart: set it with `form fill`, which reopens the picker and chooses the named country every time.
  Greenhouse's hosted resume uploader can remove `#resume` and display
  the uploaded filename instead. Look for `verified: true` and
  `mode: "uploaded"` from `form attach`, then confirm the site's upload
  status. The filename must show in the resume uploader itself; a cover
  letter showing the same name does not count. Some questions mark every checkbox required. Choose the
  applicable options for the question and check any separate required
  consent box.
- **Lever.** Prefer the application URL returned by discovery. Confirm that the tab corresponds to the claimed job and that the CV picker shows the selected file.
- **Personio.** Open the employer's hosted posting and follow its Apply link. Use the generic form helpers and fall back to the browser UI for unsupported controls.
- **Recruitee.** Recheck the form after completing initial fields. Verify any conditional questions and required consent controls in the browser.
- **Teamtailor.** Open the posting linked by the feed and follow its Apply link. Use the generic form helpers and fall back to the browser UI for unsupported controls.
- **Workable.** Follow the posting's own application link. Stop when the site rate-limits access or requires account, challenge, or verification steps.
- **Other ATSs and employer forms.** For Workday, SmartRecruiters, JOIN, or an
  unfamiliar site, start with the claim's verified posting or application URL.
  Confirm the employer, title, and location before following a visible Apply
  control. Use `jaf form inspect`, `fill`, and `check` on supported forms.
  If account creation, login, a challenge, an unverified destination, or a
  URL the application guards cannot match prevents completion, record
  `MANUAL` and describe the specific blocker in `--reason`. Never bypass a site
  or CLI guard.
