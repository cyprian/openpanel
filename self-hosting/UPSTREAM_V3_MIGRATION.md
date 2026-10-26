# Fork upgrade to upstream v3

Prepared 2026-10-26 from production `d3e5d12e566d1066608d7dacdacd5cdcb997e687`
and upstream `10d8437b` (v3.16.1). This is a major architecture migration:
Fastify/pnpm and the separate worker become Elysia/Bun and a shared API/worker
image; event ingestion moves from GroupMQ to Kafka/Redpanda. Production has
not been changed by this implementation or rehearsal.

## Custom behavior retained

- ML projects, runs, metrics, images, evaluations, dashboards, onboarding,
  SDK routes, MCP tools, assistant tools and page context.
- Python package registry endpoints, authentication token and persistent files.
- Authenticated location lookup with the per-project switch.
- Project logos, disk usage display, Slack configuration diagnostics and
  notification value rendering/cache invalidation.
- Existing public `/ml*` and `/packages*` proxy routes, credentials and volumes.

Custom features now use the upstream service graph, route/auth framework,
SQL bindings and job registry. Obsolete implementations were removed after
porting. The recorded `23-drop-old-cohort-summary-mvs.ts` migration filename
is preserved so an already-applied migration is not rerun under a new name.

## Rehearsal results

An isolated Docker stack used copies of production PostgreSQL and ClickHouse.
The rehearsal never connected application processes to production services.

- All pending Prisma and code migrations completed on the copy.
- Permission snapshots: 30 user/project combinations, zero differences in
  read access, write access or organization administration.
- Row counts and complete row digests unchanged for 24 ML projects, 246 ML
  runs, 163,168 images, 50,661 evaluation rows and 21 SDK clients.
- All 3 account password hashes and 9 stored sessions retained their values.
- A legacy session cookie resolved a migrated user and received the new auth
  cookie through the running API.
- The ML SDK HTTP flow created a run, logged metrics, stored an image and
  evaluation, and accepted the legacy `completed` status. The worker flushed
  both metric points into ClickHouse.
- An event sent to the source-built API container passed through Kafka and
  the worker into ClickHouse.
- The upstream session repair produced 224,653 rows, matching the old table's
  positive session groups per day. It retains the old table for inspection.
  Analytics totals can change because this repairs previously collapsed
  session rows; this is expected upstream behavior.
- Core tests: 2,147 passed, 12 skipped, zero failures. Other workspace suites:
  397 passed. Type checks: all 21 workspaces passed. The self-hosted Nitro
  dashboard build passed.
- Both source-built Docker images passed. The API container returned a healthy
  dependency check; the dashboard container rendered `/login` and served its
  JavaScript/CSS assets. Dashboard bundling now uses Node with a 4 GiB heap
  limit after Bun's Docker builds were killed for memory exhaustion.
- Configuration previews generated from the existing production files
  preserved every original environment value and passed Compose validation.

Private rehearsal data and detailed logs are under `/tmp/openpanel-v3-stage`
on the implementation machine. Do not commit or publish that directory.

Local development incident: the first Prisma rehearsal invocation supplied
`DATABASE_URL` but omitted `DATABASE_URL_DIRECT`. Prisma used the checkout's
direct URL and advanced the local PostgreSQL `postgres` database on port 5432.
Production was unaffected. That local development database was not overwritten
to reverse the schema changes. Subsequent rehearsal invocations explicitly
pinned **both** URLs to the isolated database. Check local code-migration status
before using that original development database with v3.

## Deployment requirements

The first production transition is a maintenance-window operation. Do not run
the former unattended update helper to perform it. The new `update` refuses
an active v2 Compose file for this reason.

1. Build the two fork images from the reviewed commit before the maintenance
   window. Keep immutable revision tags and the previous images. The fork uses
   `eyepic/openpanel-api:3` and `eyepic/openpanel-dashboard:3`; official upstream
   images do not contain our custom features. Build on a machine with enough
   memory and disk, or transfer prebuilt images to the server. The server has
   about 7.6 GiB RAM plus swap and only about 18 GiB free disk at review time;
   reassess capacity before adding Redpanda and keeping rollback artifacts.
2. Generate previews without replacing active files:

   ```sh
   python3 self-hosting/prepare-fork-upgrade.py --replicas 2
   ```

   Review `.env.v3`, `docker-compose.v3.yml`, `caddy/Caddyfile.v3` and
   `redpanda/bootstrap.yaml.v3`. Preserve `COOKIE_SECRET`, `ENCRYPTION_KEY`,
   `PACKAGE_REGISTRY_TOKEN`, provider credentials and both PostgreSQL URLs.
   `AUTH_SECRET` defaults to the existing cookie secret. Keep Kafka partition
   settings consistent with the broker bootstrap file. The helper copies
   existing configuration and appends missing defaults; review any existing
   customized paths or Compose overrides explicitly.
3. Retain the Compose project name **self-hosting** and the existing volumes,
   especially `self-hosting_op-ml-storage` and the package storage volume.
   Never use `docker compose down -v`. The ML volume is approximately 99 GiB;
   do not attempt a second full copy on the current disk. Prepare a suitable
   external backup or filesystem snapshot and verify it can be restored.
4. Block new ingestion and mutations at the proxy. Let the old workers drain
   GroupMQ event work and all Redis buffers, including ML metrics. Verify
   active/waiting/retry queues and buffer backlogs rather than waiting an
   arbitrary interval. Do not delete Redis keys to make queues appear empty.
   Preserve delayed/repeatable BullMQ jobs; the v3 compatibility adapters
   accept the retained legacy job formats.
5. Stop the old application containers after the drain. Take coordinated,
   restorable PostgreSQL, ClickHouse and Redis backups, plus active config
   and image references. Capture a fresh `fork-v2` access snapshot with the
   new script while the old PostgreSQL schema still exists. The rehearsal's
   live exports are verification inputs, not production rollback backups.
6. Install the reviewed preview configuration, keeping original files for
   rollback. New API processes run as uid 1000. Grant that user appropriate
   access to the existing ML and package volumes while producers are stopped;
   record the prior ownership/permissions for rollback. Verify read access to
   existing images and write access for new uploads. Do not replace the data
   volumes with empty ones.
7. Start PostgreSQL, Redis, ClickHouse and Redpanda. Start only the new API.
   Its Compose entrypoint synchronously runs Prisma and code migrations and
   exits on migration failure. Wait for successful completion and API health
   before starting dashboard/workers or reopening the proxy. An old image
   must not write to the newly migrated schema.
8. Capture the `current` access snapshot and compare it to the fresh `fork-v2`
   snapshot. Zero unexpected differences are required. Validate existing
   sign-in/session access, project lists, historical reports, ML images and
   package downloads. Start workers and confirm readiness, Kafka lag, legacy
   BullMQ jobs, metric flushing and a new event end to end. Verify an ML
   upload, location lookup and project logo before reopening mutations.
9. Reopen ingestion, monitor errors and queue backlogs, and retain the old
   session table and rollback backups until the retention decision is reviewed.

For isolated rehearsals, invoke Prisma directly with both `DATABASE_URL` and
`DATABASE_URL_DIRECT` explicitly set. Avoid workspace `with-env` wrappers
when a checkout's `.env` points at another database. Code migrations require
the intended `CLICKHOUSE_URL`, `CLICKHOUSE_CLUSTER=false` for this single-node
installation, and `SELF_HOSTED=true`.

## Rollback

The auth/project-access Prisma migration removes the old grant table. A
rollback requires restoring the coordinated databases and configuration,
then the old images; changing an image tag alone is insufficient. Stop new
producers/workers first and account for any events accepted since cutover.
Preserve the original encryption/signing secrets and file volumes throughout.

Future updates within v3 can use `self-hosting/update` after the initial
transition. It source-builds both fork images, starts the API first, waits
for health, then recreates dashboard/workers without recreating dependencies.
