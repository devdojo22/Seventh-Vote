#!/usr/bin/env bash
# End-to-end check of a running Seventh Vote, through the gateway as the browser uses it: sign in, the emailed code
# (MFA), then the API (e2e/seventh-vote.postman_collection.json lists every step) and sign out.
#
#   E2E_EMAIL=you@example.com bash e2e/run.sh                                    # local: http://localhost:8080
#   E2E_EMAIL=you@example.com bash e2e/run.sh https://platform.seventhvote.com
#   E2E_EMAIL=you@example.com E2E_MEMBER=jerri-green bash e2e/run.sh            # the member to run the session for
#
# Needs Postman CLI and Node. It asks for the password and the emailed code; neither is saved. The account needs the
# runRehearsals permission. The session asks Claude about one member, so a run costs about two cents, and it is saved
# in the workspace's history under the title "End-to-end check: ...".
set -euo pipefail

base_url="${1:-http://localhost:8080}"
: "${E2E_EMAIL:?Set E2E_EMAIL to the account to sign in with}"
read -rsp "Password for $E2E_EMAIL: " E2E_PASSWORD
echo
export E2E_EMAIL E2E_PASSWORD

# Node builds the JSON, so a password with quotes in it is sent as typed.
body=$(node -e 'console.log(JSON.stringify({email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD}))')
mfa_token=$(curl -sS -X POST "$base_url/auth/login" -H 'Content-Type: application/json' --data "$body" | node -e '
  let text = "";
  process.stdin.on("data", (part) => (text += part)).on("end", () => {
    const answer = JSON.parse(text || "{}");
    if (!answer.mfaToken) {
      console.error(`Sign-in failed: ${text}`);
      process.exit(1);
    }
    console.log(answer.mfaToken);
  });')
unset E2E_PASSWORD body

read -rp "Code from the email to $E2E_EMAIL: " code

postman collection run "$(dirname "$0")/seventh-vote.postman_collection.json" \
  --env-var "baseUrl=$base_url" --env-var "mfaToken=$mfa_token" --env-var "code=$code" \
  --env-var "member=${E2E_MEMBER:-}" --timeout-request 300000 \
  --no-report-events  # the results (tokens, council data) stay on this machine, never sent to Postman's cloud
