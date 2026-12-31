import { runMigrations } from '../migrate';
import { applyRoles } from '../roles';
import { resolveDatabaseUrl } from '../url';

const url = resolveDatabaseUrl();
await runMigrations(url);
console.log(`migrations applied: ${url.replace(/:[^:@/]+@/, ':***@')}`);

// V-22: a deployment that gives the API and the sync service passwords of their own
// (docker-compose.prod.yml) gets the roles that go with them. The dev stack does not.
const { PRISMS_APP_DB_PASSWORD: appPassword, PRISMS_REPL_DB_PASSWORD: replicationPassword } = process.env;
if (appPassword && replicationPassword) {
  await applyRoles(url, { appPassword, replicationPassword });
  console.log('database roles applied: prisms_app, powersync_repl');
}
