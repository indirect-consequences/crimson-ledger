# api

The API component of Crimson Ledger. The HTTP behavior lives in `internal/apiserver`; this directory holds the contract, the three executables that host it, and the AWS deployment.

| Path | What |
|---|---|
| `openapi.yaml` | OpenAPI 3.1 contract (bearer auth; `/v1/health` is the only `security: []` route). Frozen wire names. |
| `doc.go` | package marker only |
| `cmd/crimson-api` | local server, key CLI, self-signed TLS helper, container healthcheck (see `cmd/README.md`) |
| `cmd/crimson-api-lambda` | public API on AWS Lambda behind an API Gateway HTTP API |
| `cmd/crimson-api-admin` | IAM-only Lambda for key management (no URL) |
| `deploy/` | CloudFormation `template.yaml`, `deploy.sh`, the existing `README.md`, and `NOTES.md` (see there) |

## Endpoints

`GET /v1/health` (open), `POST /v1/pings` (ingest key), `GET /v1/sweep`, `/v1/players`, `/v1/players/{guid}/trail`, `/v1/bounty`, `/v1/charts` (view key). Details, errors and caching are in `internal/apiserver/README.md`.

## Auth

`Authorization: Bearer clk_<i|v>_<id>_<secret>`. Scope `i` (ingest) is held by the logger/scout, `v` (view) by the viewer. Secrets are stored only as HMAC-SHA256 with a pepper (local: secret file in the Crimson home via `config.LoadOrCreatePepper`; AWS: SSM SecureString `/crimson-ledger/pepper`).

## Request flow across deployments

- Local: `crimson-api serve` -> `net.Listen` (optional TLS) -> `apiserver.New` -> `sqlitestore`.
- AWS: client -> API Gateway HTTP API (`$default` route, stage throttle 20 rps / burst 40) -> `PublicFn` (`crimson-api-lambda` via `awswire.Public`) -> `apiserver` -> DynamoDB. The Lambda uses `DynamoLimiter` for the shared rate counter.
- Keys on AWS: `AdminFn` (`awswire.Admin`) invoked with `aws lambda invoke`, commands `keys.create|list|revoke|rotate`.

## Invariants

- One handler for both hosts; do not add business logic to `cmd/*`.
- Non-loopback plain HTTP is refused unless TLS, `--insecure-lan`, or the container env marker is set.
- Tokens are shown once and never stored; losing the pepper invalidates all keys.
- Data retention is 24 h on AWS (`dynamostore.Retention`) and `retention_days` locally (prune loop).

## Gotchas

- `internal/awswire` implements the Lambda adapters; it is outside this review's scope.
- `deploy/` has never been run against real AWS (its README says so); use a scratch stack first.
- `openapi.yaml` `servers` points at `http://127.0.0.1:8443`, the local default.

## Tests

`go test ./api/...`: command tests in `cmd/crimson-api`, and `deploy/template_test.go` which parses the template and drives `deploy.sh --dry-run`.
