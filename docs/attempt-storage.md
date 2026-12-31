# Hosted attempt storage

PostgreSQL stores each hosted learner's attempt history, deadlines, results and workspace assignment.
A retained data disk holds the editable repositories, exercise contracts, reset archives and submitted source snapshots.

## How it works

The controller reserves the learner's account and checks studio capacity in one database transaction.
It copies the starter and launches Docker after the transaction commits.
All controllers use the same database and workspace limit.
A reservation stays occupied through grading or stopping until Docker cleanup succeeds.
If the controller exits between the reservation and starter creation, its replacement closes the unstarted attempt and releases the slot.

Each workspace host has a stable `ACIS_WORKER_ID` and an exclusively attached data volume.
PostgreSQL records the current VM hostname alongside that assignment.
A PostgreSQL session lock permits one running controller for that host ID.
The database records the volume identity from `$ACIS_DATA_DIR/attempts/.acis-volume.json` so a replacement can detect an empty or incorrect disk before serving.
Any controller can read the signed-in learner's catalog and completed reviews.
The library reads studio-wide capacity and the signed-in learner's history in one query, so both reflect the same PostgreSQL snapshot.
Live editor requests and Docker operations belong to the assigned host.

The editor saves directly to files on the retained volume.
The controller writes attempt metadata to an atomic `state.json` journal, then synchronizes it to PostgreSQL.
Mutation requests wait for that synchronization before reporting success.
On restart the controller replays outstanding writes, restores missing or older journals from SQL, and resumes its own unfinished attempts.
The journal also supplies the existing VM idle timer.

## Enable on an existing studio

1. Provision a dedicated PostgreSQL database outside the workspace VM and enable database backups.
   Give the studio service account a database role that can create and update tables and indexes in its own schema.
   Use a direct or session-pooled connection so the host lock stays on the same database session.
   On Google Cloud, the Cloud SQL Auth Proxy can provide an encrypted connection through a loopback listener. [Cloud SQL connection guide](https://docs.cloud.google.com/sql/docs/postgres/connect-auth-proxy)
2. Keep `ACIS_DATA_DIR` on a separate persistent disk and turn off its automatic deletion with the VM.
   Keep Docker's data root on retained storage as well to recover live exercise databases.
   Mount these disks before Docker and ACIS start, at the same absolute paths on the replacement VM. [Compute Engine disk retention](https://docs.cloud.google.com/compute/docs/disks/modify-persistent-disk)
3. Deploy the updated code in file mode first.
   For cutover, stop the existing controller, back up its attempt directory and Docker volumes, and keep all older controllers stopped during the import.
   Add both settings to the service environment with the connection details for the dedicated database.

   ```dotenv
   ACIS_DATABASE_URL=postgresql://acis:URL_ENCODED_PASSWORD@127.0.0.1:5432/acis
   ACIS_WORKER_ID=studio-a
   ```

4. Start the updated controller.
   It creates the schema, registers the retained disk and imports hosted attempts from that disk.
   Local CLI attempts stay private to the local store.
   Previously saved attempts keep their IDs, variants, owners, deadlines and results.
   If an older installation has several unfinished attempts for one person, that person's reservation lasts until all of them finish.
5. Compare the imported counts with the hosted journals, sign in with an existing account, and reopen a saved review.
   Verify that preparing a second workspace with an unfinished attempt returns HTTP 409.

   ```sql
   SELECT worker_id, summary->>'status' AS status, count(*)
   FROM acis_attempts
   GROUP BY worker_id, summary->>'status'
   ORDER BY worker_id, status;
   ```

## Recovery and rollback

To replace a VM, stop the old instance, attach its retained disks to the replacement, and use the same checkout path, data path, worker ID and database.
Sign in again and reopen an attempt from the library.
The original interview deadline still applies.
On loss of its database session the hosted service exits, and systemd restarts it to reacquire ownership and replay its journal.

For a single-host rollback, stop the SQL-backed controller, keep the disk and database backups, and run the previous file-backed release on the same volume.
Its existing journal format includes the state of attempts created after the migration.
To re-enable SQL, stop the older release and restart the updated one with both settings and the original volume identity file intact.
The import picks up changes made during rollback and reconciles reservations.
Legacy hosted installations can continue in file mode until cutover, and `npm run mock` uses the local file store.

## Verification

Set `ACIS_TEST_DATABASE_URL` to a dedicated PostgreSQL test database whose role can create schemas.
Run `node --test test/attempt-storage.test.mjs` for concurrent reservations, VM replacement, import, rollback and interrupted writes.
The failed-write regression deliberately triggers the PostgreSQL constraint `simulate_write_failure` and verifies that a restarted controller recovers the attempt.
Run `npm run test:e2e -- e2e/hosted.spec.ts` with the same variable for the browser and Docker flows.
Each test fixture creates and removes its own schema.

The implementation lives in `server/attempt-store.mjs` and `server/attempt-schema.sql`.
See [hosted practice](hosted-practice.md) for the deployment and [practice sessions](practice-sessions.md) for learner behavior.
