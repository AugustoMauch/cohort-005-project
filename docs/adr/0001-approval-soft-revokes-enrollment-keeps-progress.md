# Approving a Refund Request soft-revokes the Enrollment and keeps Progress

When a Refund Request is approved, we end the learner's course access at that instant by **soft-revoking** their Enrollment — stamping `revokedAt`/`revokedByUserId` on the `enrollments` row and making `isUserEnrolled` require `revokedAt IS NULL` — rather than deleting the row. We keep the learner's Progress (`lesson_progress`, `video_watch_events`) untouched. Declining changes nothing.

## Status

accepted

## Considered Options

- **When access ends — on approval vs. when money is sent.** We tie access loss to the *approval decision*, not to money being issued. Issuing money is out of scope and unbuilt, and a Failed Refund keeps the Request approved, so an issuance-based trigger would never fire in the current system. The accepted trade-off is that a learner can lose access before the cash is confirmed.
- **Soft-revoke vs. hard-delete the Enrollment.** Hard-delete is simpler but erases the fact the learner was ever enrolled — awkward beside keeping their Progress — and is irreversible. Soft-revoke preserves history and an audit trail (who revoked, when) and is reversible.
- **Keep vs. delete Progress.** Deleting is irreversible and destroys the watch-time evidence the refund decision rested on. Once the Enrollment is revoked the Progress is unreachable anyway, so keeping it costs nothing.

## Consequences

- Progress is keyed by `userId + lessonId`, not by Enrollment or Purchase, so a later re-purchase would resurface a learner's old Progress automatically. Special-casing re-purchase is out of scope for now.
- A future reader will find `revokedAt` columns and Progress rows belonging to learners who can no longer open the course. That is deliberate, not leftover data.
