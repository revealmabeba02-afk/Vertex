# Cloud agent CI — ready to activate

These two files are the prepared, locally verified GitHub Actions upgrade. They
are parked here as `.ready` files because pushing a file under
`.github/workflows/` requires a GitHub credential with the **`workflow`** scope,
which the current local OAuth credential does not have.

- `vertex-cloud-agent.yml.ready` → copy to `.github/workflows/vertex-cloud-agent.yml`
- `run-all-checks.sh.ready` → copy to `scripts/run-all-checks.sh`

## What it fixes
- Removes `continue-on-error: true` and `|| echo FAILED`, so a red suite fails
  the GitHub run (verified locally: 33 passed + 1 intentional failure = gate fail).
- Runs on pushes and PRs to `main` and `fix/**`, plus `workflow_dispatch`.
- Mission agent refuses `main`/`master`, actually runs `opencode run "$MISSION"`,
  re-runs the check gate, and commits only safe paths (never workflows,
  `.env*` or `supabase/*.sql`).
- Skips model execution honestly when no `GEMINI_API_KEY` Actions secret exists.

## Activation (owner only)
1. Create a GitHub classic PAT with `repo` + `workflow` scopes, or re-authorize
   the OAuth app with `workflow` scope.
2. On this PC:
   ```powershell
   cd C:\Users\respo\Documents\Vertex-Reconcile
   Copy-Item docs\cloud-agent\vertex-cloud-agent.yml.ready .github\workflows\vertex-cloud-agent.yml -Force
   Copy-Item docs\cloud-agent\run-all-checks.sh.ready scripts\run-all-checks.sh -Force
   git add .github/workflows/vertex-cloud-agent.yml scripts/run-all-checks.sh
   git commit -m "Enforce real CI check failures and gate cloud agent to safe branches"
   git push origin fix/scanner-session-bounce
   ```
3. Optional: add a free-tier `GEMINI_API_KEY` as a GitHub Actions secret to
   enable real `workflow_dispatch` missions.
