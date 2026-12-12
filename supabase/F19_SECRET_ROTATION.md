# F-19 support secret — generation and rotation

The Q2 support draft/send path uses a dedicated secret, separate from
`CREDIT_FULFILL_SECRET`.

| Item | Location |
|---|---|
| Database value | `public.support_config.support_secret` (single row, id = 1) |
| Server value | Render environment variable `SUPPORT_FULFILL_SECRET` |
| Check function | `public.support_secret_ok(text)` — execute revoked from clients |
| Send function | `public.admin_send_support_reply(uuid, text, text)` — requires owner email + secret |

## Initial generation

1. Apply `supabase/f18_q2_lockdown.sql` (or run `support_setup.sql`, which now
   creates the same table/function idempotently).
2. The F-18 migration prints the generated secret once for the owner.
3. Copy it directly into Render as `SUPPORT_FULFILL_SECRET` and into the
   owner's password manager.
4. Clear the Supabase SQL editor query history/clipboard after copying.
5. Never put the value in Git, chat, a report, a ticket or a screenshot.

The generated value is 32 random bytes rendered as 64 hex characters. The
migration contains no literal secret.

## Rotation

Use a maintenance window. Either ordering fails closed, but the server and
database will disagree until both are updated.

1. Generate a new value without printing it in a shared session:
   `select encode(gen_random_bytes(32), 'hex');`
2. Update `public.support_config` and Render `SUPPORT_FULFILL_SECRET` together.
3. Redeploy/restart the server only with owner approval.
4. Verify:
   - a support message saves but no draft is written with the old secret;
   - the admin send route returns `503` if the Render secret is missing;
   - an old secret is rejected by `admin_send_support_reply`;
   - the new secret can save a private draft and send one owner-approved reply.
5. Clear the SQL editor history and any temporary clipboard/notes.
6. Revoke/delete old password-manager entries after the new path is verified.

## Payment / credit secret

`CREDIT_FULFILL_SECRET` is a separate server-only secret. The old value was
published in the public repository and must never be reused.

1. Confirm Render `CREDIT_FULFILL_SECRET` equals
   `public.agent_config.money_secret` (read-only comparison; never paste either
   value into a report).
2. Rotate both together in a maintenance window: update `agent_config`, update
   Render, redeploy with owner approval.
3. Verify one manual credit and one failed-scan refund. The refund wrapper
   (`refund_scan_secure`) checks the same `agent_config` secret, so a mismatch
   fails closed instead of minting credits.
4. Revoke old keys/notes and clear SQL editor history.
5. Do not restore the retired `whop_setup.sql`; it is intentionally absent from
   this branch. Do not re-run historical copies of `referrals.sql` or
   `weekly_recap.sql` as-is; use the current branch versions. The current
   `credits_setup.sql` is the source of truth and contains no literal secret.

## Refund and charge-log secrets

`refund_scan_secure`, `mark_scan_charge_completed` and
`recover_orphaned_scan_charges` use the same `agent_config.money_secret` /
`CREDIT_FULFILL_SECRET` pair. A mismatch makes failed-scan refunds fail closed;
the server receives a 503/exception and logs it. The billing SQL test must pass
with the real staging secret before any deploy.

## Rollback rule

Never restore the old `admin_reply_support_message` or the old
`system_set_ai_reply` body. Keep the F-18/F-19 functions installed. Never
restore the retired Whop webhook, checkout links or `whop_credit_by_email`
function. If a migration must be replaced, replace it with another
suggestion-only, owner-email + secret-gated version.
