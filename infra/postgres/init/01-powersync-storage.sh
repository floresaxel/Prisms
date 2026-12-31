#!/bin/bash
# PowerSync bucket storage lives in its own database on the same instance. Owned by whoever
# POSTGRES_USER is (V-22: this named `prisms`, and a deployment that called it something
# else failed its first boot); packages/db/src/roles.ts hands it to the sync service's role.
#
# The image sources this file when it is not executable, so no `set -e` of our own: psql
# stops at the first error and says so.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v owner="$POSTGRES_USER" <<'SQL'
CREATE DATABASE powersync_storage OWNER :"owner";
SQL
