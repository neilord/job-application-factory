# Email and verification

Use `AWAITING_CODE` when the site explicitly requires an email code and the candidate needs to provide it. Record the visible request and leave the application tab available for review. Use `NEEDS_USER` for other manual verification. Codes, verification links, and account credentials stay out of application records and screenshots.

Email access is a later milestone. For postings that accept applications only by email, record `MANUAL` and the employer's published instructions for the candidate.

The worker supervisor can re-queue a pre-click `AWAITING_CODE` job after the
configured delay. The next worker gets a fresh claim and may need to open a
new application tab.
