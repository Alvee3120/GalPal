# Database backups

Dumps in this folder are PostgreSQL **custom-format** archives (`pg_dump -Fc`, compressed,
`--no-owner --no-privileges`). Custom format restores fast, supports selective restore, and does
not carry the original Neon role/ownership, so it imports into any Postgres 14+ (make the target
DB and role first).

| File | Source | Server |
| --- | --- | --- |
| `galpal_<date>.dump` | `DATABASE_URL_UNPOOLED` from `backend/.env` | Neon `neondb` |

Create a new backup from the configured database:

```bash
cd backend
DBURL=$(grep -E '^DATABASE_URL_UNPOOLED=' .env | cut -d= -f2- | tr -d '"')
pg_dump --dbname="$DBURL" --format=custom --no-owner --no-privileges \
  --compress=9 --file="backups/galpal_$(date +%Y-%m-%d_%H%M).dump"
```

Inspect a dump without restoring it:

```bash
pg_restore --list backups/galpal_2026-12-03_1104.dump
```

## Restore into a fresh database

The dump contains schema **and** data (71 tables). Point `TARGET` at the empty database you want
to fill; it must exist already.

```bash
TARGET="postgresql://user:pass@host:5432/galpal"

# 1. Create the database (skip if it exists)
psql "${TARGET%/*}/postgres" -c 'CREATE DATABASE galpal;'

# 2. Restore. --exit-on-error so a partial restore fails loudly.
pg_restore --dbname="$TARGET" --no-owner --no-privileges --exit-on-error \
  backups/galpal_2026-12-03_1104.dump
```

Then in the deployment, run Django against the restored DB (usually a no-op, since the dump is
already migrated):

```bash
cd backend
python manage.py migrate --check     # verify the dump's schema matches the code
python manage.py collectstatic --noinput
```

## Notes

- **Do not restore over a live database.** `pg_restore` adds rows next to existing ones and will
  fail on duplicate keys. Restore into an empty database only.
- `migrate` is *not* included as a substitute for the dump: the archive already carries
  `django_migrations`, so a fresh deployment just needs the matching code version.
- The dump holds real customer data (users, orders, addresses). Treat it as confidential and keep
  it out of public repos.
