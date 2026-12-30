"""A local copy of the live database for tests: Postgres 16, the Stock app's real SQL, the Snacks bill SQL, the
Main Stores item list, then this app's SQL. Set STOCK_REPO and SNACKS_REPO to clones of those repositories."""
import json, os, pathlib, subprocess, sys
HERE = pathlib.Path(__file__).resolve().parent
STOCK = pathlib.Path(os.environ.get("STOCK_REPO", "/home/claude/ref/monis-stock")); SNACKS = pathlib.Path(os.environ.get("SNACKS_REPO", "/home/claude/ref/monis-snacks"))
PG = ["psql", "-h", "/tmp/pg", "-p", "54329", "-U", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1"]
SECRET = "f" * 64

def start_pg():
    if subprocess.run(["pg_isready", "-h", "/tmp/pg", "-p", "54329"], capture_output=True).returncode == 0: return
    b = "/usr/lib/postgresql/16/bin/"
    subprocess.run("mkdir -p /tmp/pg && chown postgres /tmp/pg && rm -rf /tmp/pgdata && install -d -o postgres /tmp/pgdata", shell=True, check=True)
    subprocess.run(["su", "postgres", "-c", f"{b}initdb -D /tmp/pgdata -E UTF8 --locale=C.UTF-8 >/dev/null && {b}pg_ctl -w -D /tmp/pgdata -o '-k /tmp/pg -p 54329 -c listen_addresses=' -l /tmp/pgdata/log start >/dev/null"], check=True)

def run(db, sql=None, file=None):
    r = subprocess.run(PG + ["-d", db] + (["-f", str(file)] if file else []), input=sql, capture_output=True, text=True)
    if r.returncode: raise RuntimeError(f"{file or sql[:80]}: {r.stderr[-1500:]}")
    return r.stdout

def fresh(db, ours=True):
    start_pg(); run("postgres", f"drop database if exists {db} with (force)"); run("postgres", f"create database {db}")
    run(db, file=STOCK / "project/test/supabase_stub.sql"); run(db, "alter table auth.users add column raw_app_meta_data jsonb default '{}'"); run(db, file=STOCK / "project/supabase_setup.sql"); run(db, file=STOCK / "project/update_12_delete_staff.sql")
    stub = "\n".join(l for l in (SNACKS / "project/test/stub.sql").read_text().splitlines() if "auth.uid()" not in l or "create or replace function auth" not in l)
    run(db, stub)
    for f in ("2026-12-22-store-requests-changelog", "2026-12-22-main-store-bridge", "2026-12-24-stock-adjustment", "2026-12-30-store-item-list", "2026-12-30-store-names-prices", "2026-12-30-store-trace"):
        try: run(db, file=SNACKS / f"project/{f}.sql")
        except RuntimeError as e:
            if "stock-adjustment" in f: continue     # not needed for bills
            if "changelog" in f: run(db, "create table if not exists snacks_private.production_edits(rkey text, edit jsonb)"); run(db, file=SNACKS / f"project/{f}.sql")
            else: raise
    run(db, f"""create or replace function snacks_private.bridge_ok(bridge_secret text) returns boolean language sql stable security definer set search_path to '' as $$ select bridge_secret = '{SECRET}' $$;""")
    items = json.loads((HERE / "items.json").read_text())
    vals = ",".join("(" + ",".join("'" + str(x).replace("'", "''") + "'" for x in (i[0], i[2], i[1], i[3])) + ")" for i in items)
    run(db, f"insert into recipe_private.store_items (item_id,en,si,unit) values {vals}")
    if ours: run(db, file=HERE.parent / "supabase_setup.sql"); run(db, "update storebill.meta set email_base='owner@gmail.com'")
