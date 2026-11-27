# Application skill

The [application skill](../skill/SKILL.md) guides workers through reviewing,
filling, and recording a claimed job. Its [form guide](../skill/references/forms.md)
covers the guarded submit helper and verified ATS redirects. Its
[email guide](../skill/references/email.md) covers opt-in mail access,
security codes, verified links, and email-only drafts.

## CV character coverage

`jaf cv build` embeds DejaVu Sans in regular and bold. The fonts cover Latin,
Greek, and Cyrillic. If the selected CV contains characters absent from the
font used to render them, the build fails and lists the characters and their
Unicode code points. For text the fonts cannot cover, use a candidate-approved
PDF or a candidate-approved spelling that the fonts support.

## Dedicated browser status

`jaf browser stop` checks that the dedicated Chrome process has exited.
When DevTools is unreachable and process exit cannot be confirmed, the
command returns a browser error. `jaf browser status` reports
`state: "unreachable"` for that condition and `state: "stopped"` when
the tracked process is gone.
