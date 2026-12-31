# AI Development Workspace

A browser-based coding workspace with an editor, an approval-gated agent, and a PostgreSQL job queue. Run the full workflow locally with zero API keys.

**[Try the live demo](https://ai-development-workspace.onrender.com/)**

If clicking from GitHub shows “Cross-site requests are disabled,” paste `https://ai-development-workspace.onrender.com/` into your browser’s address bar and press Enter.

![Animated walkthrough showing task submission, review and approval of a code diff, and two passing simulated checks](docs/images/workspace-walkthrough.gif)

<details>
<summary>Static screenshot</summary>

![AI Development Workspace showing an approved code diff, a completed sample task, and two passing simulated checks](docs/images/workspace.png)

</details>

## Start the demo

Requires Node.js 22.12+ and pnpm 8.

```sh
pnpm install --frozen-lockfile
pnpm db:embedded
```

In a second terminal, in this directory:

```sh
pnpm dev
```

Open [the development workspace](http://127.0.0.1:5173). The API runs on port 4000. The development database listens on loopback port 5435 and stores files in the ignored `.local-db` directory. Use `EMBEDDED_DB_DIR` and `EMBEDDED_DB_PORT` for independent databases. This PGlite option serializes database work on one PostgreSQL engine and is intended for local demos. Its socket is loopback-only and trusts local clients.

For full PostgreSQL, start the database using `docker compose up -d --wait postgres` in place of `pnpm db:embedded`. The URL in [.env.example](.env.example) matches either local setup. If port 5435 is already in use, set `WORKSPACE_POSTGRES_PORT` for Compose and use the corresponding port in `DATABASE_URL`. The API and worker apply migrations automatically. Use `pnpm migrate` to run migrations on demand. Existing PostgreSQL installations work with a supplied `DATABASE_URL`.

### Walkthrough

1. Open **Ledger Toolkit** and select `src/ledger.ts`. Browse the test file or edit and save the README.
2. Click **Run task**. The deterministic provider inspects the files and proposes a one-line change to handle an empty ledger.
3. Review the highlighted diff. Click **Approve** to apply it or **Reject** to finish the run without applying it.
4. Watch the **Output** and **Timeline** tabs. In demo mode, verification compares the approved snapshot with the known sample and labels every check as simulated.
5. Open **Dashboard** to see job metrics and reopen the run. Try **Text Utilities** for the Python task or create a JavaScript project from the template picker.

Use **Demo walkthrough** in the app at any time. If you already fixed a template, create a fresh sample project to replay it.

## Local trusted mode

Copy `.env.example` to `.env` and set `APP_MODE=local`. This mode opens a single workspace on loopback. For Docker verification, pre-pull the fixed runner images and set `EXECUTION_MODE=docker` before restarting the API and worker.

```sh
docker pull node:22-alpine
docker pull python:3.12-alpine
```

Use this mode only for trusted local sample code. The worker stages an immutable snapshot in a temporary directory and mounts that directory read-only. It uses fixed test commands, a non-root UID, no network, no socket mount, a read-only root filesystem, dropped capabilities, and bounded CPU, memory, processes, runtime, and output. Cancellation stops the Docker client and requests container removal. A container started before an abrupt worker crash has an in-container deadline. A forced crash can leave a stopped container or temporary snapshot behind until operator cleanup. Docker shares its kernel with the host or Docker VM. Keep the daemon local and use its default security profiles. [Docker runtime and resource controls](https://docs.docker.com/engine/containers/run/)

### Optional model

Set `AGENT_ENDPOINT` to an OpenAI-compatible base URL, such as `http://127.0.0.1:11434/v1`, and `AGENT_MODEL` to an installed model ID. Set `AGENT_API_KEY` only if the endpoint needs it. All configuration stays server-side. The provider posts repository text to the configured endpoint, so use a destination authorized to receive it. With a model enabled, edit the task instruction to request a general code change. The built-in sample button continues to use the deterministic provider in either mode.

If Docker verification fails on a general model task, the agent can produce one corrective proposal using the latest project files and the previous test result. The correction requires a new approval. Failed or cancelled verification keeps the edits already approved and applied.

## Architecture and guarantees

```text
React / Monaco → Fastify API → PostgreSQL ← separate worker process
                 ↑ SSE          tasks, files, jobs, events
                 └───────────── replay by persisted event ID
```

- **API.** Validates requests, checks workspace ownership, saves revisions, queues tasks, records decisions, and serves SSE. Session cookies are random, HTTP-only, and same-site. The demo isolates sample projects by browser session. The repository uses small text files stored in PostgreSQL, with no upload or command API.
- **Worker.** Claims jobs in transactions using `FOR UPDATE SKIP LOCKED`. A unique token fences each attempt. A 12-second lease renews once per second up to a 65-second deadline. Expired jobs requeue after two or four seconds, up to three attempts per job. Exhausted jobs are retained with status `dead`. Worker concurrency is per process. [PostgreSQL locking clauses](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)
- **Delivery.** Jobs are processed at least once under recoverable worker failures. Provider calls and test invocations may repeat. Outcome writes require the current lease token, including after process recovery. Project revisions and locked task rows make approval safe against duplicate requests and edits during review. Request IDs deduplicate submissions per project. The approval transaction writes changes, saves the approved snapshot, and enqueues verification together.
- **States.** Proposal processing follows `QUEUED → RUNNING → PROPOSAL_READY → AWAITING_APPROVAL`. `PROPOSAL_READY` is recorded in the timeline in the same transaction that exposes `AWAITING_APPROVAL`. Approval moves to `TESTING`. Final states are `COMPLETED`, `FAILED`, `CANCELLED`, and `REJECTED`. A retry returns proposal jobs to `QUEUED` and retains `TESTING` for test jobs. A corrective pass restarts at `QUEUED`.
- **Observability.** Every task's events are written under its row lock. SSE uses `Last-Event-ID` to replay missed events after disconnects. The dashboard shows worker heartbeats, workspace queue depth and running jobs, retry counts, verification durations, and filterable task history. `/health` reports API liveness and `/ready` checks the migration and database.
- **Editor extension point.** The editor consumes file snapshots and persists through a revision-checked API. A future collaborative adapter can maintain a shared document per project and file, then flush snapshots via that boundary. Collaboration and Git remotes are outside this release.

## Verification

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Use an **isolated** database for integration and browser tests. The tests seed workspaces, alter job leases, and expect an otherwise idle queue.

```sh
# Supply a separate PostgreSQL database URL, or start an isolated embedded DB
# in another terminal with EMBEDDED_DB_PORT=5436 EMBEDDED_DB_DIR=.local-db/test pnpm db:embedded.
export DATABASE_URL=postgres://workspace:workspace@127.0.0.1:5436/workspace
pnpm test:integration

pnpm exec playwright install chromium
pnpm test:e2e
```

Playwright starts its own API and worker and serves the production build. Its test covers source editing, review, approval, live results, and history reopening. The integration tests cover migrations, persistence, session ownership, concurrent submission and claim requests, lease recovery, retry exhaustion, cancellation, stale approvals, snapshot isolation, and SSE replay.

### Native PostgreSQL and Docker verification

With Docker running, use a separate Compose project and port for test data:

```sh
export WORKSPACE_POSTGRES_PORT=55435
docker compose -p ai-dev-verification up -d --wait postgres
export DATABASE_URL=postgres://workspace:workspace@127.0.0.1:55435/workspace
APP_MODE=demo EXECUTION_MODE=simulated NATIVE_POSTGRES=1 pnpm test:integration

docker pull node:22-alpine
docker pull python:3.12-alpine
APP_MODE=local EXECUTION_MODE=docker pnpm test:docker

# Use a fresh browser-test database on the same PostgreSQL server.
docker compose -p ai-dev-verification exec -T postgres createdb -U workspace workspace_browser_docker
pnpm build
DATABASE_URL=postgres://workspace:workspace@127.0.0.1:55435/workspace_browser_docker E2E_DOCKER=1 pnpm test:e2e
```

`E2E_DOCKER=1` starts the API and worker in trusted local mode. The browser test creates a project, edits and saves a file, approves the proposed change, checks the container output, and reopens that output from task history.

`NATIVE_POSTGRES=1` adds a test that holds a row lock on one PostgreSQL backend and checks that the scheduler skips it on another. The Docker suite submits and approves all three sample tasks, verifies the recorded container output, and checks that an unpatched sample fails. Run these suites sequentially against the isolated database. Use `docker compose -p ai-dev-verification stop postgres` to stop it while keeping the test data.

### Verification in this workspace

The type check, lint, production build, unit suite, and Chromium browser workflow passed. PostgreSQL 17.12 ran all eight integration tests, including the lock-contention case. Docker Desktop on Apple silicon ran all four Docker tests. The Chromium browser workflow passed in both modes against PostgreSQL 17.12. The local-mode browser showed real TAP output with two passing tests and reopened the verified run from history. The deployment stack passed a browser smoke test through a local HTTPS proxy with live events and a secure session cookie. The Chromium suite used `E2E_SINGLE_PROCESS=1` because the host denied the browser’s normal multiprocess startup.

## Deploy a portfolio demo

No model, container runner, paid service, or cloud account is required to run locally. Public hosting requires a Node.js runtime that permits persistent background processes and SSE, a PostgreSQL database, and an HTTPS origin. An existing VM or a free-tier host with always-on processes is sufficient for light traffic. Check current quotas and sleeping behavior before choosing a provider. Static hosting alone cannot run the worker.

1. Provision an empty PostgreSQL database with production credentials. Supply `DATABASE_URL` as a secret to the API and worker. Keep this database dedicated to the demo.
2. Set `APP_MODE=demo`, `EXECUTION_MODE=simulated`, and `APP_ORIGIN` to the public HTTPS origin. Leave model settings unset.
3. Run `pnpm install --frozen-lockfile && pnpm build` and `pnpm migrate`. Run `pnpm start` and `pnpm worker` as independently supervised processes using the same environment. The API serves the frontend build. Start with one worker and consider `WORKER_CONCURRENCY=1` on small hosts.
4. Proxy the API port through HTTPS. Use `BIND_HOST=0.0.0.0` only where a platform needs it, then restrict ingress to the HTTPS proxy. Forward streaming responses without buffering and allow SSE connections to stay open for at least 60 seconds.
5. Verify `/ready`, load the workspace, and run a sample through approval and completion.

The included [Dockerfile](Dockerfile) builds an unprivileged demo image. For the worker service, use the same image and override the command with `node --import tsx apps/server/src/worker.ts`. Neither service needs a Docker socket or elevated container privileges.

### Deploy with Docker Compose

Provision a dedicated PostgreSQL database reachable from the deployment host. Build the image on the target architecture or set `WORKSPACE_IMAGE` to a registry image pinned by tag or digest. Fill in [.env.deploy.example](.env.deploy.example) with the deployment settings in a private file. Use the public HTTPS URL for `APP_ORIGIN`, with no path. The database URL should use the TLS settings required by your PostgreSQL provider.

```sh
docker build -t ai-development-workspace:release .
cp .env.deploy.example .env.deploy
chmod 600 .env.deploy
# Set WORKSPACE_IMAGE, DATABASE_URL, and APP_ORIGIN before starting.
docker compose --env-file .env.deploy -f compose.deploy.yaml up -d --wait
curl -fsS http://127.0.0.1:4000/ready
```

The [deployment Compose file](compose.deploy.yaml) runs an API and a separate worker in demo mode, with read-only root filesystems and a temporary writable directory. It binds the API to host loopback. Point the HTTPS reverse proxy at the published port and verify that it forwards SSE without buffering. If you change `WORKSPACE_API_PORT`, use that port for both the proxy and the readiness check. After deployment, open the public URL, confirm the dashboard shows a worker online, and complete a sample task. Back up PostgreSQL before upgrading the image.

### Deploy a free Render preview

Create a Free PostgreSQL project in Neon near the Render region. Connect the repository to Render as a Blueprint using [render.yaml](render.yaml), then set `DATABASE_URL` to the direct Neon connection URL with `sslmode=verify-full`. Enter it as a service secret in Render. For an existing Blueprint, update the secret in the service's Environment panel and deploy the service so the new value takes effect.

The Blueprint provisions one Free web service. Render provides the HTTPS URL, and the container runs both the API and simulated worker. The web service can sleep when idle, and the database is subject to Neon's Free plan limits. [Render free instance limits](https://render.com/docs/free) · [Neon Free plan](https://neon.com/docs/introduction/plans)

To migrate an existing deployment, pause writes, take a PostgreSQL backup, and restore it to an empty Neon database using a direct connection. Verify the restored tables and sequences before switching the service secret. Retain the original database and the backup until the live smoke test passes. [Neon Render migration guide](https://neon.com/docs/import/migrate-from-render)

Once the deploy is ready, check `/ready` and run the browser suite against the public origin. The suite creates and uses its own demo session.

```sh
E2E_BASE_URL=https://YOUR-SERVICE.onrender.com pnpm test:e2e
```

### Public demo limits

The public demo accepts predefined tasks and matches approved snapshots as text. The worker only claims jobs belonging to its configured mode. The demo has no arbitrary command or repository-upload endpoints. Each workspace has project and task limits, and demo sessions expire after seven days. The API limits request sizes, IP request rates, and concurrent SSE connections. Behind a shared reverse proxy, rate limiting may apply to the proxy's aggregate traffic. Use ingress limits for public exposure. The demo is anonymous and intended for sample data. Production identity, tenant administration, distributed rate limiting, and abuse operations are outside this release.

Docker Compose and the image do not provision external services. Local PostgreSQL and embedded PostgreSQL have no ongoing service charge.
