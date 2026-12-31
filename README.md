# AI Development Workspace

A browser-based coding workspace where you submit a task, review the proposed diff, and approve changes before the worker applies them and runs checks.

**[Try the live demo](https://ai-development-workspace.onrender.com/)**

**Live demo** uses sample projects, a built-in agent, and simulated checks. Open **Ledger Toolkit** and click **Run task** to try it.

**Local mode** supports an OpenAI-compatible model, applies code edits you approve, and runs supported JavaScript and Python tests in Docker.

![Submitting a task, approving its diff, and viewing test results](docs/images/workspace-walkthrough.gif)

<details>
<summary>Screenshot</summary>

![Workspace showing an approved diff and verification results](docs/images/workspace.png)

</details>

## Run locally

Requires Node.js 22.12+ and pnpm 8. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm db:embedded
```

In a second terminal, run `pnpm dev` and open [localhost:5173](http://127.0.0.1:5173). The embedded database and built-in agent are enough to run the demo without API keys.

### Verify task changes in Docker

With Docker running, stop the dev process and restart it in local mode to run tests for trusted sample projects in containers. Keep the database running.

```sh
docker pull node:22-alpine
docker pull python:3.12-alpine
APP_MODE=local EXECUTION_MODE=docker pnpm dev
```

For native PostgreSQL, use `docker compose up -d --wait postgres` in place of `pnpm db:embedded`. To connect an existing PostgreSQL instance or configure an OpenAI-compatible model in local mode, use [.env.example](.env.example).

## How it works

The React frontend uses Monaco for editing and diff review. The Fastify API stores files, tasks, and approval decisions in PostgreSQL. A separate worker claims jobs from the database and runs verification against the approved snapshot. The API streams progress via server-sent events and can replay missed events after a reconnect.

## Project checks

```sh
pnpm lint
pnpm test
pnpm build
```

Set `DATABASE_URL` to an isolated test database for integration and browser tests. On native PostgreSQL, `NATIVE_POSTGRES=1 pnpm test:integration` includes the lock-contention test. For browser tests, build the app, run `pnpm exec playwright install chromium`, then run `pnpm test:e2e`.
