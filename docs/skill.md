# Application skill

The repository has two skills. The [setup skill](../skill/setup/SKILL.md)
guides the operator, the agent talking to the user, through setup and daily
operation, driven by `jaf setup status`. The
[application skill](../skill/SKILL.md) guides workers through reviewing,
filling, and recording a claimed job. Its [form guide](../skill/references/forms.md)
covers the guarded submit helper and verified ATS redirects. Its
[email guide](../skill/references/email.md) covers opt-in mail access,
security codes, verified links, and email-only drafts.

## CV character coverage

`jaf cv build` embeds DejaVu Sans in regular and bold. The fonts cover Latin,
Greek, and Cyrillic. If the selected CV contains characters absent from the
font used to render them, the build fails and lists the characters and their
Unicode code points. For text the fonts cannot cover, use the candidate's own
PDF as a `file:` variant in `cv.yaml`, or a candidate-approved spelling that
the fonts support. `jaf cv build` validates and hashes file variants without
rendering them. See the [configuration reference](configuration.md).

## Dedicated browser status

`jaf browser stop` checks that the dedicated Chrome process has exited.
When DevTools is unreachable and process exit cannot be confirmed, the
command returns a browser error. `jaf browser status` reports
`state: "unreachable"` for that condition and `state: "stopped"` when
the tracked process is gone.

## Worker browser commands

Start the workspace browser with `jaf browser start`. Set `JAF_WORKER` to
an unused name in an interactive shell. The supervisor sets it automatically
for background workers. Pass `--worker <name>` to use a name explicitly.

```sh
jaf browser close-tabs --worker "$JAF_WORKER"
jaf browser open 'https://example.com/jobs/1' --worker "$JAF_WORKER"
jaf browser tabs --worker "$JAF_WORKER"
jaf browser text --tab '<tab-id>'
jaf browser click --tab '<tab-id>' --url '<current-url>' --text 'Apply'
jaf form inspect --tab '<tab-id>' --url '<current-url>'
jaf form fill --tab '<tab-id>' --url '<current-url>' --fields '<edits.json>'
jaf browser screenshot --tab '<tab-id>' --out '<workspace>/screenshots/application.png'
```

Use `--selector <css>` in place of `--text` for CSS matching. Text matching
requires a unique visible link or button label. Text output includes the page
URL, title, and up to 20,000 characters. A screenshot creates a new PNG file.
Omit `--tab` from browser text, click, or screenshot when you have one tab.
The tab commands respect STOP and scope access to the named worker's tabs.
Close your tabs after recording the outcome, except during a pre-click code
wait. Close them before the next claim.

`form inspect` returns native `fields`, `choices` (comboboxes, selects,
radio groups, and checkbox groups with their option labels), and
`submit_controls`. An edits file can set native fields by selector and pick
choice options by question label. See the
[form guide](../skill/references/forms.md#form-helpers).

Use the `submit_controls` selectors returned by `form inspect` with
`jaf form submit`. Pass `--claim-token <token>` or set `JAF_CLAIM_TOKEN` from
`jaf next --claim`. These commands need only a shell. An agent that also
has its own CDP browser tool can optionally connect via `JAF_CDP_URL` and use
its own tagged tabs. In an interactive session, find
the endpoint with `jaf browser status --json`.

On Linux, Chrome startup errors include the exit cause and recent stderr.
If no display is available, use `jaf browser start --headless`. Chrome keeps
its sandbox enabled by default. In an isolated container that cannot run the
Chrome sandbox, `jaf browser start --headless --no-sandbox` explicitly disables it.
