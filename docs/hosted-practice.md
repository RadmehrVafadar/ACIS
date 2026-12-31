# Hosted practice on Compute Engine

One Linux VM serves the studio over HTTPS and runs a separate Docker Compose project for each learner's attempt.
Learners open the studio URL and choose **Sign in with Google**.

## Prepare the VM

1. Use a dedicated IPv4 Compute Engine VM with Docker Engine 28 or newer, the Compose plugin, Node.js 22.16 or newer, Git, Caddy, iptables and the Debian/Ubuntu `acl` package.
   The sample service expects the Node binary at `/usr/bin/node`.
2. Mount a persistent disk that supports POSIX ACLs at `/srv/acis` and configure the mount by UUID at boot.
   Create the Linux service user and group with `sudo useradd --system --user-group --no-create-home acis`.
   Create its private directory with `sudo install -d -o acis -g acis -m 0700 /srv/acis/attempt-data`.
   For a replacement VM to retain live exercise databases, also place Docker's data root on persistent storage.
   Back up the attempt directory and Docker volumes.
   For shared history, database-backed reservations and VM replacement, follow [hosted attempt storage](attempt-storage.md).
3. For direct VM hosting, point `studio.example.com` and `*.work.example.com` at the VM's reserved address.
   For automatic startup, route the studio hostname through [studio wake-up](studio-wake.md) and keep workspace DNS on the VM.
   Replace these names throughout with two sibling names under a registrable domain you control.
   Provision and renew a certificate covering the studio and the workspace wildcard, for example using a DNS challenge.
   Allow public HTTPS to the reverse proxy.
   For SSH, allow TCP 22 from the IAP range `35.235.240.0/20` to the studio VM's service account.
   With your administrator identity, run `gcloud compute ssh VM --project=PROJECT --zone=ZONE --tunnel-through-iap --command=hostname` and verify the studio hostname.
   Once that login succeeds, disable the default public SSH and RDP rules on the dedicated network and repeat the command in a fresh session. [IAP TCP forwarding](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding)
4. Add Firebase to the GCP project, register a web app and record its project ID and public web API key.
   In **Authentication > Sign-in method**, enable Google and set the support email.
   In **Authentication > Settings > Authorized domains**, add the studio hostname.
   Keep the project's default Firebase auth handler domain enabled. [Firebase Google sign-in](https://firebase.google.com/docs/auth/web/google-signin)
5. Attach a dedicated Google service account with the `cloud-platform` access scope and a project role granting `firebaseauth.users.get` and `firebaseauth.users.createSession`.
   The controller uses Application Default Credentials.
   The systemd pre-start script blocks Docker bridge access to the metadata API and new connections from containers to the host, while allowing the VM's DNS resolver. [Compute Engine internal DNS](https://docs.cloud.google.com/compute/docs/internal-dns)
   Use Docker's iptables backend with IPv4 bridge networks on this VM. [Identity Platform IAM](https://docs.cloud.google.com/identity-platform/docs/access-control) · [Docker firewall chains](https://docs.docker.com/engine/network/firewall-iptables/)

## Configure and start

Install a root-owned checkout at `/opt/acis`, run `npm ci` and `npm run build` there, and keep the deployed checkout at that path across upgrades.
Create `/etc/acis/studio.env` for systemd, substituting the settings from your Firebase web app.

```dotenv
ACIS_APP_ORIGIN=https://studio.example.com
ACIS_WORKSPACE_DOMAIN=work.example.com
ACIS_FIREBASE_PROJECT_ID=your-project-id
ACIS_FIREBASE_API_KEY=your-public-web-api-key
ACIS_ALLOWED_EMAILS_FILE=/etc/acis/invited-emails
ACIS_DATA_DIR=/srv/acis/attempt-data
ACIS_MAX_WORKBENCHES=2
ACIS_PORT=4177
```

For file-based invitations, create `/etc/acis/invited-emails` as a root-owned file readable by `acis`, with one Google email per line.
Add an email to invite someone or remove its line to withdraw access.
Addresses are case-insensitive and edits take effect on the next protected request.
An empty file denies everyone.
Existing workbench streams are checked every five seconds.
With automatic startup, both services use the same Secret Manager invite list as described in [studio wake-up](studio-wake.md).

To admit any verified Google account, set `ACIS_PUBLIC_SIGNUP=true` in `/etc/acis/studio.env` and restart `acis` between interviews.
Keep your invite source configured so you can restore invite-only access by removing the flag and restarting `acis`.
If you use automatic startup, set the same flag on the wake service to open cold starts to the same users.

Install the certificate and key at the paths in the Caddyfile, readable by Caddy.
Edit its two DNS names and upstream port to match the environment file.
On a dedicated VM, install the two supplied configurations and start the services.

```sh
sudo install -m 0644 /opt/acis/deploy/acis.service /etc/systemd/system/acis.service
sudo install -m 0644 /opt/acis/deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --now acis caddy
sudo systemctl reload caddy
```

The Node listener and all published workbench ports bind to loopback.
Caddy preserves the public Host header and proxies both HTTPS and WebSockets.
One controller runs Docker for its assigned workspaces.
In shared storage mode, PostgreSQL records deadlines, reservations and host assignments.
The sample requires the mounted disk before it starts.
Use `journalctl -u acis` for setup failures.

### Idle shutdown

For a studio that powers off between practice sessions, install the idle timer alongside the controller.
Both services read `ACIS_DATA_DIR` from `/etc/acis/studio.env`.
The timer checks `$ACIS_DATA_DIR/attempts` every minute and keeps the VM running during a timed interview.
Otherwise the two-hour idle window starts at the latest of boot, an attempt state write, or an expired interview deadline.
A missing or unreadable store makes the check fail and leaves the VM running.

```sh
sudo install -D -m 0644 deploy/acis_idle_stop.py /usr/local/libexec/acis-idle-stop.py
sudo install -m 0644 deploy/acis-idle-stop.service deploy/acis-idle-stop.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemd-run --wait --pipe --collect -p EnvironmentFile=/etc/acis/studio.env \
  /usr/bin/python3 -I -B /usr/local/libexec/acis-idle-stop.py --dry-run
sudo systemctl enable --now acis-idle-stop.timer
```

If HTTPS times out before a TCP connection is established, check the VM state and Compute Engine system events.
After starting a stopped VM, use `sudo journalctl -b -1 -u acis-idle-stop.service --utc` to check the previous boot's shutdown decision.
Verify recovery with a fresh browser session and an HTTPS GET to `/api/health`.
With the wake service configured, an invited learner can start the VM by signing in at the usual studio URL.

## Deploy from GitHub Actions

Keep the [published release workflow](../.github/workflows/release.yml) and [Deploy ACIS workflow](../.github/workflows/deploy-acis.yml) on `prod`, the repository's default branch.
In the `production` GitHub environment, restrict deployments to `prod` and set `ACIS_GCP_PROJECT`, `ACIS_GCP_ZONE`, `ACIS_GCP_VM`, `ACIS_STUDIO_URL`, `ACIS_WIF_PROVIDER`, and `ACIS_DEPLOY_SERVICE_ACCOUNT` as environment variables.
The first four identify the Compute Engine project, zone, VM, and HTTPS studio URL.
The last two identify the full Workload Identity Federation provider resource and the dedicated deployment service account email.

Limit the federation trust to this repository, the `prod` branch, and the deployment workflow.
Use a dedicated OS Login identity with IAP access to TCP 22 on the target VM and only the instance and project read permissions required by `gcloud compute ssh`.
Verify administrative access before enabling OS Login on an existing VM, since it changes how SSH users are authorized. [GitHub federation setup](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) · [OS Login setup](https://docs.cloud.google.com/compute/docs/oslogin/set-up-oslogin)

Install the [deployment script](../deploy/acis-deploy.sh) as a root-owned executable at `/usr/local/sbin/acis-deploy` and grant the deploy identity passwordless `sudo` for that command only.
Keep a clean `prod` checkout of the trusted repository at `/opt/acis` and make Node 22 and npm available on the system PATH.
The script's local TLS check uses `studio.radmehr.ca`, so adjust that hostname when installing on another studio.
Reinstall the root-owned helper explicitly when changing it.

To deploy, publish a GitHub release with a tag pointing to the current `prod` commit.
Publishing a prerelease also triggers deployment, including when you publish a saved draft.
The release workflow starts **Deploy ACIS** on `prod` and passes the tagged commit.
If the dispatched commit differs from the tag, the deploy run fails before checking out code or authenticating to Google Cloud.
To deploy manually, open **Actions → Deploy ACIS → Run workflow**, select `prod` and leave `release_sha` empty.
Pull requests to `prod` and production deployments run the interview, hosted and studio wake-up Playwright suites with Chromium and Docker Compose on the GitHub runner.
The verification job supplies a disposable PostgreSQL service for the shared storage and hosted browser tests.
The interview and hosted workspace tests must pass before the deployment job can authenticate to Google Cloud.
If an interview test fails, open the `interview-test-results` artifact for its Playwright trace and screenshots.
The workflow checks the commit, fails if the VM is stopped, and deploys only if that exact commit is still at the head of `origin/prod`.
The VM rebuilds the checkout and restarts ACIS, then checks it through Caddy and attempts to restore the prior commit if deployment fails.
`npm run build` publishes the new `index.html` after its assets are in place and keeps earlier content-hashed files in `dist/assets`.
This lets a library tab opened before a release load its matching workbench when the learner selects **Begin** or **Resume**.
Each distinct asset stays on disk so tabs can span multiple releases.
Deploy between practice sessions because restarting ACIS disconnects learners.

## Access and capacity

The controller exchanges a recent Firebase Google credential with a verified email for an eight-hour, host-only browser session.
Signing out invalidates the session and its workspace grants.
Restarting the controller requires signing in again.
Firebase account revocation is rechecked every minute during use.
In invite-only mode, every protected request checks the invite list, with shared secret reads cached for up to five seconds during an existing session. [Firebase session cookies](https://firebase.google.com/docs/auth/admin/manage-cookies)

The editor, frontend and API each have an HTTPS origin unique to their attempt and service.
The studio posts a single-use launch ticket into the iframe, and the gateway checks the session, owner and editing tab on HTTP and WebSocket access.
The gateway removes its own cookies before contacting a container.
Only hosted attempts owned by the signed-in UID appear in the library.
The local CLI continues to serve ownerless attempts on loopback.
On Linux, fresh workspaces and disposable grading copies grant the controller and workbench UID 1000 access to existing files and future saves.
The grader stores pytest's cache in the container's `/tmp` so the controller can remove the grading copy after each run.
After resolving a grading error on an expired or submitted attempt, choose **Retry setup** on its dashboard to grade the saved submission.

Each signed-in learner can prepare a workspace only after their previous attempts have finished.
The studio accepts two unfinished attempts by default.
Setup, grading and failed cleanup continue to occupy both the learner's slot and a studio slot until cleanup succeeds.
If a learner tries to prepare another workspace, the controller returns HTTP 409 and directs them to **Recent attempts**.
With no slots left, the library shows the learner-facing briefs and checks availability every ten seconds while visible.
Opening an attempt skips the catalog request for studio capacity and attempt history.
Returning to the library refreshes both immediately.
Each preparation request still checks the limit and ownership, so two learners cannot claim the last slot.
A request that loses that race returns HTTP 503 with `Retry-After: 10`.
The controller loads validated catalog descriptions once per release and verifies the pack again on launch.

For a single VM, replace `ACIS_MAX_WORKBENCHES=2` with `ACIS_DEMAND_SCALING=true` to allow eight slots with at least eight logical CPUs and 30 GiB of RAM, and two otherwise.
An explicit `ACIS_MAX_WORKBENCHES` takes precedence.
Use this setting with [demand-based startup](studio-wake.md#size-the-vm-at-startup) to keep ordinary boots small.
For a shared database with multiple controllers, keep the same explicit numeric limit across hosts.
Persistent disks remain billable while the VM is stopped.
Check both the Docker filesystem and the learner volume before an event with `df -h /var/lib/docker /srv/acis`.

Learners have 15 minutes from first readiness to select **Begin** or they can choose **Stop** to release the workspace sooner.
Setup that stalls or fails before reaching readiness also expires 15 minutes after creation.
Reopening the page or restarting the controller preserves the cutoff.
For ready workspaces saved before this cutoff was recorded, the controller counts from creation.
At the cutoff the controller stops the attempt without grading, retains its history, and removes its containers and volumes.
If automatic cleanup fails, the controller retries after one minute.
Submission and active interview expiry also release their containers and database volumes after saving results.
Each workbench or grader is capped at 1 GiB of RAM, and each application or database at 512 MiB.
Each container gets one CPU, 256 processes and two rotating 5 MiB logs.
Size the host for simultaneous graders and monitor free space on the persistent disk as saved work accumulates.
Interview chat uses fixed replies.
The standalone Gemini adapter can use the studio VM’s identity with an invocation-only Vertex AI role.
Configure its controller limits, run a live smoke test, and find its token usage in project billing using the [AI coach setup](ai-coach.md#configure-vertex-ai).

## Verify with two staging accounts

1. Invite two verified Google accounts and open the studio in separate browser profiles.
   In a third signed-out profile, open an attempt URL and confirm the studio requests sign-in.
   Try an uninvited Google account and confirm access is denied.
2. Start and begin a Django publishing attempt in each invited profile.
   Check that each library lists only its own attempt and that preparing another exercise in either profile directs the learner back to **Recent attempts**.
   Paste the other learner's attempt URL into each profile and confirm it cannot open.
3. Edit and save a file, use the terminal to check `git status`, then choose **Run**.
   In **Blog 8000**, log in to the sample blog and open **API 8080**.
   Verify the editor WebSocket connects and the editor and two previews have three distinct HTTPS workspace hostnames.
   Open each hostname in the other profile and confirm it is denied.
4. Run tests, reset the project, make another edit and run tests again.
   Submit one attempt, reopen its review after signing in again, and start another attempt in the released slot.
   For the other active attempt, remove its email and check that catalog access, new connections and the open editor are denied.
5. Reinvite the learner, sign in, stop the remaining attempts and check `docker compose ls` for released projects.
   Restart the controller and confirm that only the owner can reopen the saved review.
