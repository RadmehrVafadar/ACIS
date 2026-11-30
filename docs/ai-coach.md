# AI coach

The coach selects **Gemini** by default when it is configured, and otherwise uses the first available provider.
Open **Assistant settings** from the attempt dashboard or the Help menu to choose another provider.
Hosted Gemini can use the studio VM’s Google Cloud identity. [Hosted practice](hosted-practice.md)

## Connect a provider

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
The browser remembers an explicit provider selection.
The host controls the model for each provider and keeps the API keys.
Codex uses the model from its login unless the operator sets `CODEX_MODEL`.
For API providers, **Assistant settings** shows whether the corresponding key is configured.
The first request verifies the key and model with the provider.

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
All hosted providers, attempts and chats share these limits.
The controller saves each reservation to the private attempt data directory before contacting the provider, so restarting the studio preserves the counts.
Provider errors count toward the limits.
A rate-limited request shows how long to wait before retrying.

## Verify a hosted connection and its usage

On the VM, run this smoke test from the installed checkout as the systemd service user.
It sends one synthetic question using the service environment and prints the model and its reply.

```sh
cd /opt/acis
sudo systemd-run --wait --pipe --collect --uid=acis --property=EnvironmentFile=/etc/acis/studio.env \
  "$(command -v node)" --test "$PWD/test/vertex.live.mjs"
```

Sign in with an invited account, begin an attempt, and send a question with **Gemini**.
A permission error points the operator to the VM identity, API enablement and project role.
A Vertex quota or capacity error asks the learner to retry later, while the studio’s own limit shows the retry interval.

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

## During practice

Ask about a requirement, an assertion, syntax, or the next diagnostic step.
Use **Add Context** to select up to four text files and optionally include the latest test output.
The provider receives the public question, recent conversation, your message, and selected context.
Instructor files stay outside the learner workspace and the coaching request.

The Codex adapter runs in a temporary working directory with a read-only sandbox and shell, app, and browser tools disabled.
Hosted adapters send text-only requests.
The coach is instructed to guide the investigation and withhold complete repairs.
Chat history is stored locally with the attempt and has no effect on the grade.
The IDE, preview, timer, and grader operate independently of any model connection.

## Provider references

The local adapter uses the CLI's non-interactive JSON event output. [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)

The controller uses OpenAI Responses, Gemini Interactions for API keys, and Vertex AI `generateContent` for the VM identity. [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Gemini text generation](https://ai.google.dev/gemini-api/docs/text-generation) · [Vertex AI inference](https://cloud.google.com/vertex-ai/generative-ai/docs/model-reference/inference)
