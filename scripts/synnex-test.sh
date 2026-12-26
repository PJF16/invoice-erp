#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export DATABASE_URL="postgresql://synnex:local_test_only@127.0.0.1:55439/synnex_test"
export AUTH_URL=http://127.0.0.1:3109 AUTH_SECRET="$(openssl rand -hex 32)" AUTH_TRUST_HOST=true
export PORTAL_BASE_URL="$AUTH_URL" SMTP_JSON=1 DISABLE_RECURRING_SCHEDULER=1 SYNNEX_DEMO=1
export SYNNEX_ACCESS_TOKEN="" SYNNEX_ACCOUNT_ID="" OPEN_BANKING_CREDENTIALS=""
export SEED_ADMIN_EMAIL=admin@synnex.test SEED_ADMIN_PASSWORD=Demo-Synnex-3109
docker compose -f compose.synnex.yml up -d --wait
node_modules/.bin/prisma generate
node_modules/.bin/prisma migrate deploy
node_modules/.bin/tsx prisma/seed.ts
node_modules/.bin/tsx prisma/synnex-test.ts
exec node_modules/.bin/next dev --hostname 127.0.0.1 --port 3109
