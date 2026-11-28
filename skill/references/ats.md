# Application surfaces

Use the canonical posting or application URL from the claim. Review the live posting's company, title, location, and form before entering answers.

- **Ashby.** Check the application link from discovery. Use the live form's labels and check for required eligibility and consent fields after entering the initial answers. Yes/No questions drawn as plain buttons are button groups: answer them with choice edits by question label.
- **Greenhouse.** Fill the form at the claim's `apply_url`, Greenhouse's hosted form (`job-boards.greenhouse.io/embed/job_app?for=<board>&token=<id>`, or `job-boards.eu.greenhouse.io`). It shows the posting and the whole form, and `form` commands accept it as the claimed URL. Do not apply on the employer careers page in `url`: it loads the form in a frame that `form inspect` cannot see, and its URL is not the claimed application URL. If `apply_url` is an employer page (a job stored before discovery was refreshed), record `MANUAL` and mention that `jaf discover` must run again; never type a Greenhouse URL yourself. Its dropdowns (country, location, Yes/No questions such as work authorization, sponsorship, or "previously worked for") are react-select comboboxes: `form inspect` lists them with empty `options` until opened, and choice edits open them by click and pick the option. Pass the full option label; the error lists the options when none matches. The `Country` combobox beside the phone field is the dialing-code picker: choose the full option (such as `Belgium +32`) by its `selector`, and expect its value to read back as the code (`+32`). Several countries share a code (`United States +1`, `Canada +1`), so `form check` in a later command cannot tell them apart: set it with `form fill`, which reopens the picker and chooses the named country every time.
  Greenhouse's hosted resume uploader can remove `#resume` and display
  the uploaded filename instead. Look for `verified: true` and
  `mode: "uploaded"` from `form attach`, then confirm the site's upload
  status. Some questions mark every checkbox required. Choose the
  applicable options for the question and check any separate required
  consent box.
- **Lever.** Prefer the application URL returned by discovery. Confirm that the tab corresponds to the claimed job and that the CV picker shows the selected file.
- **Recruitee.** Recheck the form after completing initial fields. Verify any conditional questions and required consent controls in the browser.
- **Workable.** Follow the posting's own application link. Stop when the site rate-limits access or requires account, challenge, or verification steps.
