# Eligibility

Use the live posting's explicit requirements and the candidate's profile. If a requirement remains ambiguous and the answer could affect eligibility, record `NEEDS_USER` and describe the decision needed.

- Match authorization and sponsorship questions to the jurisdiction and exact wording. A right to work now and a possible future sponsorship need can coexist.
- Check mandatory language level, residency, clearance, location, and years of experience against documented facts. Treat qualifications described as preferred as preferences.
- Use a specific skip reason when an explicit eligibility requirement fails.
  Use `LANGUAGE` for a mandatory language or proficiency level, `LOCATION` for
  an incompatible work location, `RESIDENCY` for a residency requirement,
  `CLEARANCE` for a required clearance, and `SPONSORSHIP` for a work
  authorization or sponsorship mismatch. State the requirement and the
  relevant candidate fact in the note.
- Skip explicitly closed roles with `CLOSED`, known duplicate postings with `DUPLICATE`, and unrelated destinations with `NOT_APPLICATION`. Record `ALREADY` when the site confirms a prior application for the candidate and role.
- Use `FIT` for a general role or experience mismatch and `AI_POLICY` when the employer prohibits AI assistance. If the form requires an AI-policy attestation, leave it untouched and record `MANUAL`.
- Leave optional sensitive fields blank or use the configured decline answer when available. Follow the candidate's current-salary policy. Use `SALARY_HISTORY` when an incompatible mandatory salary-history question prevents applying.
