# api/deploy technical notes

Complements the existing `README.md` (user-facing: costs, custom domain, key use). This file covers how the pieces fit and what the tests pin.

## Files

- `template.yaml` - SAM/CloudFormation template.
- `deploy.sh` - one-command deploy and destroy.
- `template_test.go` - Go tests that parse the template and run the script.

## Template (`template.yaml`)

Parameters: `ReservedConcurrency` (5), `TableBilling` (PROVISIONED), `TableWcu/Rcu` (15), `GsiWcu/Rcu` (10), `PepperParameterName` (`/crimson-ledger/pepper`), `BudgetEmail`, `DomainName`, `CertificateArn`, `HostedZoneId`, `ApiRateLimit` (20), `ApiBurstLimit` (40). Rules require a certificate with a domain and vice versa.

Resources: `Table` (PK/SK + GSI1, TTL attribute `ttl`, no PITR, AWS-owned key), `PublicFn` and `AdminFn` (arm64, `provided.al2023`, handler `bootstrap`, 128 MB, 10 s, env `TABLE` and `PEPPER_PARAM`; Public has reserved concurrency 5, Admin 1, no Function URL), their log groups (14 days) and roles, `HttpApi` (HTTP API, single `$default` route, AWS_PROXY payload v2, integration timeout 12 s, `DisableExecuteApiEndpoint` only when a domain is set), `ApiStage` (auto deploy plus throttle), `ApiInvokePermission` (this API only), optional `ApiDomain`/`ApiMapping`/`ApiRecord`, `Budget` (5 USD). Outputs: `ApiUrl`, `DnsTarget`, `AdminFunctionName`, `TableName`.

IAM: Public role gets DynamoDB item and Query actions on the table and GSI1, `ssm:GetParameter` on the pepper, and log writes. Admin role is limited to key items.

## deploy.sh flow

`deploy`: require `--budget-email`, validate domain flags (lower-case host, ACM ARN must be in the stack region) -> confirm by typing the AWS account id -> `ensure_pepper` (create SecureString once from 32 random bytes; never rotated) -> `ensure_bucket` (artifacts bucket: public access blocked, SSE-S3, 30-day expiry) -> `docker compose --profile build run --rm lambda-package` (builds arm64 zips into `api/build/`) -> `aws cloudformation package` -> `deploy --capabilities CAPABILITY_IAM` -> read stack outputs -> if `keys.list` shows zero keys, create an `ingest` ("scout") and a `view` ("viewer") key via the admin function, printed once to the terminal only -> print `server_url`.

`destroy`: confirm by typing the stack name; delete the stack, empty and delete the bucket, delete the pepper. All keys die.

Flags: `--stack`, `--dry-run` (prints every command through `run`/`query`, executes nothing), `--yes`, `--remove-domain` (sends empty domain overrides), `--help`. Domain overrides are only passed when a domain flag is given, so re-deploys keep existing settings.

## Invariants

- Throttles and concurrency are the cost ceiling; cost-lint (`scripts/cost-lint.sh`) forbids VPC, NAT, KMS key, REST API, CloudFront, ALB, X-Ray, PITR, streams.
- No function URLs; the admin function is reachable only through IAM.
- Tokens never go to logs or files that outlive the call (temp files are chmod 600 and removed).
- Pepper is created outside CloudFormation so stack deletion order cannot drop it silently, and is deleted only by `--destroy`.
- Retention is fixed at 24 h in code (no template parameter).

## Gotchas

- Needs AWS CLI v2, Docker, `jq`. Region comes from `AWS_REGION`, `AWS_DEFAULT_REGION` or `aws configure`.
- With `--domain`, the default execute-api address is switched off; until DNS resolves the API is unreachable.
- `TableBilling=PAY_PER_REQUEST` removes the provisioned settings but is not free tier.
- First deploy on real AWS has not been exercised; use `--stack crimson-ledger-test`.
- `--yes` skips the safety prompts.

## Tests (`go test ./api/deploy/`)

Template: cheap functions, no function URLs, log retention, least-privilege IAM, admin limited to key items, table is free-tier shaped, no unused parameters and all described, only expected resource types, HTTP API with one catch-all route, only this API may invoke the function, custom domain optional, default address off only with a custom name. Script: dry-run prints and touches nothing, destroy dry-run, refuses without a budget email, bad domain flags rejected, shellcheck when installed, cost-lint passes.
