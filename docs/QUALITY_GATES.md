# Quality and security gates

Every change goes through the same gates, in GitHub Actions (`.github/workflows/ci.yml`) and in Azure DevOps (`azure-pipelines.yml`). A gate that fails stops the pipeline before images are published.

| Gate | Tool | What fails the build |
|---|---|---|
| Unit tests | Jest | Any failing test (28 tests, including the partner signature contract vectors) |
| Integration tests | Jest + Supertest against PostgreSQL 16 | Any failing test (45 tests: concurrency, idempotency, refunds, HMAC, roles) |
| Contract tests | Shared vectors in `backend/test/contracts/` | The TypeScript API or the Java client signs any vector differently |
| Java client | JUnit 4, Maven | Any failing test (8 tests, including a local HTTP server that verifies signatures) |
| Sale events consumer | pytest, ruff | Any failing test (18 tests: exactly-once ledger, duplicates, poison messages, partial batch failures, validation) |
| End-to-end acceptance | Playwright, Chromium | Any Given / When / Then scenario of the cashier or administrator fails (6 scenarios) |
| Performance | k6 | Errors ≥ 1%, sale latency p95 ≥ 500 ms or p99 ≥ 1 s, any check below 99%, any duplicate sale from concurrent retries |
| Code quality | SonarQube (`sonar-project.properties`) | The quality gate fails (bugs, vulnerabilities, unreviewed hotspots, coverage or duplication on new code) |
| SAST | CodeQL | A security alert |
| Secrets | Gitleaks | A secret anywhere in the git history |
| Dependencies | `npm audit` | A high or critical advisory in production dependencies |
| Images | Trivy | A fixable critical or high vulnerability |
| DAST | OWASP ZAP baseline | A warning not accepted, with its reason, in `.zap/rules.tsv` |
| Infrastructure as code | cfn-lint, Checkov | An invalid template or a misconfiguration (encryption, key rotation, open queue policy) |
| Supply chain | BuildKit, cosign | Published images always carry an SBOM, SLSA provenance and a keyless signature |

## Acceptance tests (`e2e/`)

Written as acceptance criteria and run in a real browser against the whole stack (React, nginx, NestJS, PostgreSQL):

- A cashier with valid credentials signs in and sees the point of sale and its balance.
- A wrong password is refused and no session starts.
- A top-up the carrier confirms lowers the balance by its value and shows as confirmed.
- A top-up the carrier rejects shows as failed and the money is refunded.
- An administrator credits a point of sale and the cashier sees the new balance.
- A cashier's token cannot open an administrator endpoint (403).

## Performance test (`perf/k6/sales-load.js`)

Two scenarios at once for 30 seconds: 20 new sales per second, and bursts of 10 concurrent requests that share one idempotency key. The thresholds above are the pass criteria; after the load, the test also checks that the balance is never negative and still equals the newest ledger entry.

## Sale events on AWS (`infra/cloudformation/sale-events.yaml`)

A design for publishing confirmed and refunded sales to other systems: an EventBridge bus, a rule that sends `SaleConfirmed` and `SaleRefunded` to an SQS queue with a dead-letter queue, a customer managed KMS key with yearly rotation that encrypts both queues, a queue policy that only accepts that rule and TLS, and a managed policy that lets the API publish to the bus and nothing else. Like the Terraform design in OpsCircuit, it is validated in CI and has never been deployed, to avoid costs.

## Sale events consumer (`consumers/sale_events`)

A Python 3.13 Lambda that reads `SaleConfirmed` and `SaleRefunded` events from the SQS queue and keeps daily totals per point of sale in DynamoDB. SQS delivers at least once, so each event is applied in one DynamoDB transaction that records its id with `attribute_not_exists` and adds its amount to the day: a redelivered event cancels the transaction on that condition and is skipped as a duplicate, never counted twice. Malformed events and real errors are returned in `batchItemFailures`, so SQS retries only those records and moves them to the dead-letter queue after five attempts. The function, table and event source mapping are in the CloudFormation template; like the rest of it, never deployed.

## SonarQube setup

The `sonarqube` job runs when the repository has a `SONAR_TOKEN` secret. It analyses with SonarCloud by default; set the `SONAR_HOST_URL` repository variable to use a self-hosted SonarQube. In Azure DevOps, create a SonarQube service connection named `SonarQube`.
