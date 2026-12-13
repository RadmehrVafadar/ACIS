# Studio wake-up

A learner with access can open `https://studio.radmehr.ca` after idle shutdown, sign in with Google, and open the workspace or bookmark in a separate Studio window.

## How it works

The studio hostname reaches a Cloud Run service that can scale to zero.
It proxies HTTPS to Caddy at the VM's reserved IP using the studio hostname for TLS verification and the HTTP Host header.
The workspace wildcard continues to reach Caddy directly, including editor WebSockets.
When the VM is offline the gateway serves the bundled sign-in screen, including for bookmarked attempts.
Only a same-origin JSON `POST /api/wake` with a fresh, verified Google ID token from an account allowed by the gateway can start the configured VM.
Anonymous visits, health checks and workspace traffic never start it.
Concurrent starts reuse a Compute Engine request ID for the same stopped boot.
The browser waits for the controller's `/api/health` and exchanges the same ID token for its usual studio cookie.
Choosing an exercise or opening recent attempts from the sleeping library opens a Studio window with a workspace preparation screen.
For a bookmark, a renewed Google sign-in, or a blocked window, choose **Open Studio** when the controller is ready.
If readiness times out, the learner can retry sign-in.
The VM's existing `acis-idle-stop.timer` still powers it off after two hours of inactivity and protects timed interviews.
An invited sign-in can also start a VM that an operator or budget automation powered off.
For a stop that must stay in effect, temporarily remove the wake service account's VM-start binding and restore it when the studio reopens.

## Before the first prod release

Run the shell examples in Bash from an ACIS checkout with operator access to the GCP project and the GitHub production environment.
Use the existing Firebase web key, the deployed VM's service account, and its reserved IP.
Leave the GitHub production variable `ACIS_WAKE_IMAGE` unset while bootstrapping the first release.
When that variable is set, the workflow expects the Cloud Run service to exist.

```sh
PROJECT=$(gh variable get ACIS_GCP_PROJECT --env production)
ZONE=$(gh variable get ACIS_GCP_ZONE --env production)
VM=$(gh variable get ACIS_GCP_VM --env production)
REGION=${ZONE%-*}
STUDIO=https://studio.radmehr.ca
WAKE_SA="acis-wake@$PROJECT.iam.gserviceaccount.com"
VM_SA=$(gcloud compute instances describe "$VM" --project="$PROJECT" --zone="$ZONE" --format='value(serviceAccounts[0].email)')
VM_IP=$(gcloud compute instances describe "$VM" --project="$PROJECT" --zone="$ZONE" --format='value(networkInterfaces[0].accessConfigs[0].natIP)')
gcloud services enable run.googleapis.com compute.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com certificatemanager.googleapis.com --project="$PROJECT"
gcloud iam service-accounts create acis-wake --project="$PROJECT"
gcloud iam roles create acisWakeVm --project="$PROJECT" --title='Start studio VM' --permissions=compute.instances.get,compute.instances.start
gcloud compute instances add-iam-policy-binding "$VM" --zone="$ZONE" --project="$PROJECT" --member="serviceAccount:$WAKE_SA" --role="projects/$PROJECT/roles/acisWakeVm"
gcloud iam roles create acisWakeFirebase --project="$PROJECT" --title='Check invited Google sign-in' --permissions=firebaseauth.users.get
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$WAKE_SA" --role="projects/$PROJECT/roles/acisWakeFirebase"
```

Confirm `$VM_IP` is listed by `gcloud compute addresses list --project="$PROJECT"` as a reserved regional address attached to this VM.
Promote an ephemeral address before cutover so the next boot keeps the address used by the gateway and workspace DNS. [Reserve an external IP](https://docs.cloud.google.com/compute/docs/ip-addresses/reserve-static-external-ip-address)

Seed a private Secret Manager secret from the current invite file, one Google email per line.
Run the create command with operator credentials and the path to a private copy of the VM's `/etc/acis/invited-emails`.

```sh
gcloud secrets create acis-invites --project="$PROJECT" --replication-policy=automatic --data-file=/etc/acis/invited-emails
for account in "$WAKE_SA" "$VM_SA"; do
  gcloud secrets add-iam-policy-binding acis-invites --project="$PROJECT" --member="serviceAccount:$account" --role=roles/secretmanager.secretAccessor
done
```

For a new load balancer, create the regional Docker repository, reserve a separate global IP for the studio entry point, and request its TLS certificate.
Reuse existing resources where applicable.

```sh
gcloud artifacts repositories create acis --repository-format=docker --location="$REGION" --project="$PROJECT"
gcloud compute addresses create acis-studio-edge --global --ip-version=IPV4 --project="$PROJECT"
EDGE_IP=$(gcloud compute addresses describe acis-studio-edge --global --project="$PROJECT" --format='value(address)')
gcloud certificate-manager dns-authorizations create acis-studio --domain=studio.radmehr.ca --type=per-project-record --project="$PROJECT"
gcloud certificate-manager dns-authorizations describe acis-studio --project="$PROJECT" --format='yaml(dnsResourceRecord)'
gcloud certificate-manager certificates create acis-studio --domains=studio.radmehr.ca --dns-authorizations=acis-studio --project="$PROJECT"
```

Publish the returned validation CNAME at the authoritative DNS provider and wait for the certificate to reach `ACTIVE`.
The studio A record continues serving the VM during validation. [Certificate Manager DNS authorization](https://docs.cloud.google.com/certificate-manager/docs/deploy-google-managed-dns-auth)

## Publish the controller release

Merge the PR into `prod`, tag its current head and publish that tag as a GitHub release.
Ensure the VM is running during deployment and use a gap between interviews because the deploy restarts ACIS.
Wait for **Deploy ACIS** to pass, including its public HTTPS check. [Hosted release workflow](hosted-practice.md#deploy-from-github-actions)

## After the first prod release

Set `ACIS_INVITES_SECRET` in `/etc/acis/studio.env` on the VM to the full `projects/PROJECT/secrets/acis-invites` resource name, then run `sudo systemctl restart acis` between interviews.
Sign in once at the existing studio URL to verify that the controller can read the shared invitations.
Both services read the latest version of that secret and deny access if it is unavailable.
Manage invitations with `gcloud secrets versions add acis-invites --project="$PROJECT" --data-file=invited-emails` using the complete updated list.
New sign-ins and wakes always read the current version.
The controller shares reads for up to five seconds during existing sessions.

If the controller has `ACIS_PUBLIC_SIGNUP=true`, enable public wake-up with `gcloud run services update acis-wake --project="$PROJECT" --region="$REGION" --update-env-vars=ACIS_PUBLIC_SIGNUP=true`.
Any verified Google account can then start the VM, including after an operator or budget automation stops it.
To restore invite-only wake-up, run the same command with `--remove-env-vars=ACIS_PUBLIC_SIGNUP` in place of `--update-env-vars=ACIS_PUBLIC_SIGNUP=true`.

Check out the exact published release tag in a clean checkout before building the gateway.
In the shell below, set `FIREBASE_KEY` and `FIREBASE_PROJECT` from the existing `ACIS_FIREBASE_API_KEY` and `ACIS_FIREBASE_PROJECT_ID` settings in the VM's `studio.env`.

```sh
IMAGE="$REGION-docker.pkg.dev/$PROJECT/acis/studio-wake"
TAG=$(git rev-parse HEAD)
gcloud auth configure-docker "$REGION-docker.pkg.dev" --quiet
docker build --platform linux/amd64 -f deploy/wake.Dockerfile -t "$IMAGE:$TAG" .
docker push "$IMAGE:$TAG"
gcloud run deploy acis-wake --project="$PROJECT" --region="$REGION" --image="$IMAGE:$TAG" \
  --service-account="$WAKE_SA" --allow-unauthenticated --ingress=internal-and-cloud-load-balancing \
  --min=0 --timeout=3600 --set-env-vars="ACIS_APP_ORIGIN=$STUDIO,ACIS_FIREBASE_PROJECT_ID=$FIREBASE_PROJECT,ACIS_FIREBASE_API_KEY=$FIREBASE_KEY,ACIS_INVITES_SECRET=projects/$PROJECT/secrets/acis-invites,ACIS_GCP_PROJECT=$PROJECT,ACIS_GCP_ZONE=$ZONE,ACIS_GCP_VM=$VM,ACIS_VM_IP=$VM_IP"
```

Connect the Cloud Run service to the global HTTPS load balancer with a regional serverless network endpoint group.
These commands create a dedicated HTTPS entry point that preserves the studio Host header and uses the certificate issued above.
Caddy also needs its existing valid studio certificate for the gateway-to-VM connection.
The load balancer incurs charges while the VM is off. [Load balancer setup](https://docs.cloud.google.com/load-balancing/docs/https/setup-global-ext-https-serverless) · [Pricing](https://cloud.google.com/load-balancing/pricing)

```sh
gcloud compute network-endpoint-groups create acis-wake --network-endpoint-type=serverless --cloud-run-service=acis-wake --region="$REGION" --project="$PROJECT"
gcloud compute backend-services create acis-wake --load-balancing-scheme=EXTERNAL_MANAGED --global --project="$PROJECT"
gcloud compute backend-services add-backend acis-wake --network-endpoint-group=acis-wake --network-endpoint-group-region="$REGION" --global --project="$PROJECT"
gcloud compute url-maps create acis-studio --default-service=acis-wake --global --project="$PROJECT"
gcloud certificate-manager maps create acis-studio --project="$PROJECT"
gcloud certificate-manager maps entries create studio --map=acis-studio --hostname=studio.radmehr.ca --certificates=acis-studio --project="$PROJECT"
gcloud compute target-https-proxies create acis-studio --url-map=acis-studio --certificate-map=acis-studio --global --project="$PROJECT"
gcloud compute forwarding-rules create acis-studio-https --load-balancing-scheme=EXTERNAL_MANAGED --address=acis-studio-edge --target-https-proxy=acis-studio --ports=443 --global --project="$PROJECT"
curl --fail --resolve "studio.radmehr.ca:443:$EDGE_IP" "$STUDIO/api/health"
```

With the VM running, confirm the health response contains `"app":"acis"` before changing the studio A record to `$EDGE_IP`.
Route any published studio AAAA record through the same edge and keep the workspace wildcard DNS on the VM's reserved address.
Grant the release identity permission to update this service, then set the untagged image path for subsequent releases.

```sh
DEPLOY_SA=$(gh variable get ACIS_DEPLOY_SERVICE_ACCOUNT --env production)
gcloud artifacts repositories add-iam-policy-binding acis --location="$REGION" --member="serviceAccount:$DEPLOY_SA" --role=roles/artifactregistry.writer --project="$PROJECT"
gcloud run services add-iam-policy-binding acis-wake --region="$REGION" --member="serviceAccount:$DEPLOY_SA" --role=roles/run.developer --project="$PROJECT"
gcloud iam service-accounts add-iam-policy-binding "$WAKE_SA" --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser --project="$PROJECT"
gh variable set ACIS_WAKE_IMAGE --env production --body "$IMAGE"
```

## Size the VM at startup

Set `ACIS_DEMAND_SCALING=true` on both the controller and wake service after deploying a release that supports it.
Remove any explicit `ACIS_MAX_WORKBENCHES` from the controller environment.
Grant the wake service account `compute.instances.setMachineType` on this VM in addition to its existing start permissions.
Configure the gateway with one Cloud Run instance so simultaneous requests are counted together.
The gateway waits five seconds for distinct authenticated workspace selections while the VM is stopped.
Three or more selections start an e2-standard-8 with eight workspace slots.
A quieter boot selects e2-medium with two slots.
A running VM is never resized, and extra learners can read briefs while waiting.
The next quiet boot returns to e2-medium.
Sizing is best effort and depends on VM quota and availability.
Browsing the signed-in library does not start the VM.
Opening a saved attempt or recent history starts it.

## Verify and roll back

After a natural idle shutdown, a signed-out visit should show Google sign-in and a health probe should return HTTP 503 while the VM stays stopped.
In invite-only mode, an uninvited sign-in must be denied.
A sign-in allowed by the configured mode should show **Preparing your workspace** during startup and offer **Open Studio** after the healthy controller creates its cookie.
Check that the new window opens the original URL and a choice from the sleeping library opens the selected workspace.
Verify an editor WebSocket on its workspace hostname and confirm `systemctl is-active acis-idle-stop.timer` on the VM.
For rollback, point the studio DNS record back at the reserved VM address and clear `ACIS_WAKE_IMAGE` to stop updating the gateway on releases.
If reverting to a controller that only supports file-based invitations, restore the current invite list to its private file first.
