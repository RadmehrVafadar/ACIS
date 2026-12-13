# Interview chat

The assistant uses two fixed local replies.

## Why

The learner works independently without hints, execution details, or advice.

## How it works

Standalone greetings, thanks, and acknowledgments receive “Noted.”
Every other message receives “Let’s keep our focus on the task.”
Chat uses no model, credentials, files, or test output.
Conversations are saved with the attempt and do not affect grading.

## Key files

- `server/interview-chat.mjs` limits replies and filters saved conversations.
- `server/attempts.mjs` saves chat and returns filtered history for practice and review.

## Decisions and gotchas

Older free-form assistant messages remain on disk and appear as the fixed refusal in the interface.

Hosted chat retains the existing hourly limits of 20 messages per learner and 600 per studio.

## Inactive provider configuration

Interview chat bypasses all provider adapters, including configured hosted Gemini instances.

## Adapter configuration for standalone tests

| Provider | Host configuration |
| --- | --- |
| Codex CLI | Install a recent Codex CLI with non-interactive mode, run `codex login`, and verify with `codex login status`. |
| OpenAI | Set `OPENAI_API_KEY` and optionally `OPENAI_MODEL`. |
| Gemini with an API key | Set `GEMINI_API_KEY` and optionally `GEMINI_MODEL`. |
| Hosted Gemini with Vertex AI | Configure the project, location and model on the controller using the steps below. |

For API keys, set the host environment variables or copy the example into the ignored local file:

```powershell
Copy-Item .env.example .env.local
```

Edit the file and restart the launcher.
The host controls the model for each provider and keeps the API keys.
Codex uses the model from its login unless the operator sets `CODEX_MODEL`.

## Configure Vertex AI

Use the ACIS billing project and the service account already attached to the studio VM with the `cloud-platform` scope.
Run these commands as a project administrator, substituting the project ID and VM service account email.
The custom role adds the one permission Gemini generation requires. [Vertex AI inference permissions](https://cloud.google.com/vertex-ai/generative-ai/docs/access-control)

```sh
PROJECT=your-project-id
STUDIO_SA=your-studio-service-account-email
gcloud services enable aiplatform.googleapis.com --project="$PROJECT"
gcloud iam roles create AcisVertexCoach --project="$PROJECT" --title="ACIS Vertex AI coach" \
  --permissions=aiplatform.endpoints.predict --stage=GA
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$STUDIO_SA" \
  --role="projects/$PROJECT/roles/AcisVertexCoach" --condition=None
```

Set these values in `/etc/acis/studio.env` and apply them with the next controller restart.
Choose a Gemini model that supports the configured location. [Model locations](https://cloud.google.com/vertex-ai/generative-ai/docs/learn/locations)

```dotenv
ACIS_VERTEX_PROJECT=your-project-id
ACIS_VERTEX_LOCATION=global
ACIS_VERTEX_MODEL=gemini-3.5-flash-lite
ACIS_VERTEX_REQUESTS_PER_MINUTE=10
ACIS_VERTEX_MAX_OUTPUT_TOKENS=1400
```

The first three settings select Vertex AI and its model for hosted Gemini.
With all Vertex settings unset, the existing Gemini API-key connection is available.
While running as `acis`, the controller obtains short-lived credentials from the attached identity through Application Default Credentials.
A `GOOGLE_APPLICATION_CREDENTIALS` override or a local ADC file takes precedence over the VM identity, so keep the service user's credential lookup clear of both. [ADC search order](https://cloud.google.com/docs/authentication/application-default-credentials)
The studio firewall blocks learner containers from reaching the metadata service. [Attached service accounts](https://cloud.google.com/docs/authentication/set-up-adc-attached-service-account)

The last two settings are optional positive integers with the defaults shown above.
The Vertex connection also enforces a rolling 60-second request limit across the studio.
The token cap applies to each generation.

## Hosted coaching limits

Each signed-in learner can send 20 coach requests per rolling hour, and the whole studio can send 600.
A rate-limited request shows how long to wait before retrying.

## Verify a hosted connection and its usage

On the VM, run this smoke test from the installed checkout as the systemd service user.
It sends one synthetic question using the service environment and prints the model and its reply.

```sh
cd /opt/acis
sudo systemd-run --wait --pipe --collect --uid=acis --property=EnvironmentFile=/etc/acis/studio.env \
  "$(command -v node)" --test "$PWD/test/vertex.live.mjs"
```

In **Billing → Reports**, filter to the ACIS project, service **Vertex AI** and request label `acis_feature=coach`, then group by **SKU**.
For standard pay-as-you-go text requests with the example model and location, the input SKU is `255D-4FF7-8DB3` and the output SKU is `EF3E-6ED9-3CD1`. [Google Cloud Gemini SKU catalog](https://cloud.google.com/skus/sku-groups/gen-ai-gemini-models)
Billing data typically appears within a day and can arrive later. [Request labels and Cloud Billing](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/add-labels-to-api-calls) · [Billing reports](https://cloud.google.com/billing/docs/how-to/reports) · [Reporting latency](https://cloud.google.com/billing/docs/how-to/export-data-bigquery-tables/standard-usage)
For earlier confirmation, use Metrics Explorer in the same project and select `aiplatform.googleapis.com/publisher/online_serving/token_count` for the model, grouped by token `type`. [Vertex AI metrics](https://cloud.google.com/monitoring/api/metrics_gcp_a_b)

## Monthly Vertex AI cost alert

In **Billing > Budgets & alerts**, look for **ACIS Vertex AI monthly alert** on the studio project.
The billing account's administrators and billing account users receive email when reported monthly Vertex AI costs reach 100 in the account currency. [Cloud Billing budget alerts](https://docs.cloud.google.com/billing/docs/how-to/budgets)
To set this up for a new studio, set `PROJECT` to its project ID and run the following once with billing budget permissions. [Google Cloud CLI budget options](https://docs.cloud.google.com/sdk/gcloud/reference/billing/budgets/create)

```sh
gcloud services enable billingbudgets.googleapis.com --project="$PROJECT"
BILLING_ACCOUNT=$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)')
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" --billing-project="$PROJECT" \
  --display-name="ACIS Vertex AI monthly alert" --budget-amount=100 --calendar-period=month \
  --filter-projects="projects/$PROJECT_NUMBER" --filter-services=services/C7E2-9256-1C43 \
  --threshold-rule=percent=1.0,basis=current-spend
```
