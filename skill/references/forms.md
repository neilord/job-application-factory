# Form helpers

Find your tab's `targetId` and exact current URL with `jaf browser tabs --json`. Set `JAF_WORKER` or pass `--worker <name>` to every form command. Quote URLs and CSS selectors when passing them to a shell.

```sh
jaf form inspect --tab '<target-id>' --url '<current-url>'
jaf form fill --tab '<target-id>' --url '<current-url>' --fields '<edits.json>'
jaf form check --tab '<target-id>' --url '<current-url>' --fields '<edits.json>'
jaf form attach --tab '<target-id>' --url '<current-url>' --selector '#resume' --file '<cv-path>'
```

An edits file maps unique CSS selectors to explicit values. Use the option's recorded value for a native select and use an array of option values for a multiple select. Use a boolean for a checkbox and `true` for the chosen radio button.

```json
[
  { "selector": "#first-name", "value": "Alex" },
  { "selector": "#region", "value": "jp" },
  { "selector": "#relocation-no", "value": true }
]
```

Check `verified` and inspect again after filling. Conditional fields can appear after an answer, and a site may perform additional validation after the helper returns. Verify the visible upload status in addition to the filename. CSS selectors operate on the main document. Use the browser UI for controls inside frames, custom widgets, or uploaders that require interaction. Avoid generic selectors that match multiple controls.

For `jaf form submit`, the current URL must match the claimed posting or application URL apart from its fragment. Choose a visible and enabled native submit control from `form inspect` → `submit_controls`. Pass `--claim-token <token>` or set `JAF_CLAIM_TOKEN` from the current claim. Check posting identity, all values, attachments, and authorization before using it. The helper persists the same marker as `jaf mark-click` and rechecks the reviewed form, submit control, destination, and native field values, including attachments, in the same browser operation as the click. A successful helper call confirms the click. The resulting page provides the evidence for recording the outcome.

Pass the reviewed edits with `--fields <edits.json>` to verify those values and their form association immediately before marking and again before clicking. Use `form check` for a read-only check after changes.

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
record `MANUAL` with the discrepancy. If the helper already marked the attempt,
inspect for confirmation and record one of the [allowed post-click outcomes](safety.md).
