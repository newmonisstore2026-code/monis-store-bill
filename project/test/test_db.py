"""Database rules of Store Bill, on a local copy. python3 test_db.py"""
import datetime as D, json, os, subprocess, sys, threading, uuid
import dbsetup as d
DB = "sb_test"; d.fresh(DB); bad = []
def ok(c, m):
    print(("ok   " if c else "FAIL ") + m); bad.append(m) if not c else None
lit = lambda x: "'" + str(x).replace("'", "''") + "'"
def q(sql): return d.run(DB, "\\pset tuples_only on\n\\pset format unaligned\n" + sql).strip()
def user(name, meta): return q(f"insert into auth.users(email, encrypted_password, raw_user_meta_data) values ('owner+{name}@gmail.com', 'x', {lit(json.dumps(meta))}) returning id")
def call(uid, fn, p, role="authenticated"):
    try: r = q(f"begin; set local role {role}; select set_config('request.jwt.claims', {lit(json.dumps({'sub': uid} if uid else {}))}, true) \\g /dev/null\nselect public.{fn}({lit(json.dumps(p))}::jsonb); commit;")
    except RuntimeError as e: return "ERR " + str(e).split("ERROR:")[1].split("\n")[0].strip()
    return json.loads(r) if r else None
def err(r, code): return isinstance(r, str) and code in r
admin = user("admin", {"username": "admin", "full_name": "Thilina"}); stock2 = user("manager", {"username": "manager", "full_name": "Ranga"}); cash = user("kasun", {"store_bill": True, "full_name": "Kasun"}); other = user("rcp.x", {})
new = lambda: str(uuid.uuid4()); today = (D.datetime.utcnow() + D.timedelta(hours=5.5)).date(); ymd = today.strftime("%y%m%d"); n = [0]
def code(): n[0] += 1; return f"SR{ymd}-T{n[0]:03d}"
L = [{"sec": "tea", "sid": "RM-132", "qty": 10}, {"sec": "juice", "sid": "RM-132", "qty": 2.5}, {"sec": "kottu", "sid": "RM-007", "qty": 90}]
bill = lambda **k: {"request_id": new(), "id": code(), "day": str(today), "by": "Nimal", "note": "", "lines": L, **k}

# who gets in
ok(err(call(stock2, "sb_boot", {}), "NO_ACCESS"), "a Stock manager is not let in before the Admin adds them")
ok(err(call(other, "sb_boot", {}), "NO_ACCESS"), "a stranger with a sign-in is not let in")
B = call(admin, "sb_boot", {}); ok(B["me"]["role"] == "ADMIN" and B["linked"] and len(B["items"]) == len(json.loads((d.HERE / "items.json").read_text())) and len(B["sections"]) == 5, "the Stock Admin is the first Admin; all items, 5 sections, Main Stores connected")
ok(call(admin, "sb_boot", {"rev": B["rev"]}).get("same") is True, "nothing changed: short answer")
for fn in ("sb_boot", "sb_save_bill", "sb_reset", "sb_save_user"): ok(err(call(admin, fn, {}, "anon"), "permission denied"), f"{fn}: closed to people who are not signed in")
for r in ("anon", "authenticated"):
    try: q(f"set role {r}; select * from storebill.bills"); ok(False, r + " reads the table")
    except RuntimeError as e: ok("permission denied" in str(e), f"{r} cannot read the tables")
r = call(admin, "sb_save_user", {"username": "manager", "name": "Ranga", "role": "MANAGER", "perms": ["make", "change", "preset", "report", "hack"]}); mu = [u for u in r["boot"]["users"] if u["username"] == "manager"][0]
ok(mu["perms"] == ["change", "make", "preset", "report"] and not mu["own"], "Admin adds the Stock manager; unknown permissions are dropped")
call(admin, "sb_save_user", {"username": "kasun", "name": "Kasun", "role": "CASHIER", "perms": ["make"]})
ok(err(call(admin, "sb_save_user", {"username": "nobody", "name": "x", "role": "CASHIER"}), "NOT_FOUND"), "unknown username refused")
ok(err(call(cash, "sb_save_user", {"username": "x", "name": "x", "role": "ADMIN"}), "FORBIDDEN"), "a cashier cannot manage users"); ok(call(cash, "sb_boot", {}).get("users") is None, "a cashier does not get the user list")

# bills
b1 = bill(); r = call(cash, "sb_save_bill", b1); ok(r["bill"]["user"] == "Kasun" and r["bill"]["by"] == "Nimal" and [x["qty"] for x in r["bill"]["lines"]] == [10, 2.5, 90], "cashier makes a bill for Nimal")
ok(call(cash, "sb_save_bill", b1).get("duplicate") is True and q("select count(*) from storebill.bills") == "1", "the same save twice counts once")
ts = [threading.Thread(target=lambda p=bill(): (call(cash, "sb_save_bill", p), call(cash, "sb_save_bill", p))) for _ in range(1)]; p = bill(); ts += [threading.Thread(target=call, args=(cash, "sb_save_bill", p)) for _ in range(6)]; [t.start() for t in ts]; [t.join() for t in ts]
ok(q(f"select count(*) from storebill.bills where id='{p['id']}'") == "1", "six sends at the same moment make one bill")
ok(err(call(cash, "sb_save_bill", bill(id=b1["id"])), "NUMBER_USED"), "a used bill number is refused")
for m, k, e in (("no name", {"by": " "}, "who is ordering"), ("no items", {"lines": []}, "1 to 200"), ("half an egg", {"lines": [{"sec": "kottu", "sid": "RM-007", "qty": 1.5}]}, "not valid"), ("zero", {"lines": [{"sec": "tea", "sid": "RM-132", "qty": 0}]}, "not valid"), ("text quantity", {"lines": [{"sec": "tea", "sid": "RM-132", "qty": "5"}]}, "not valid"),
                ("unknown item", {"lines": [{"sec": "tea", "sid": "XX", "qty": 1}]}, "not in the Main Stores"), ("unknown section", {"lines": [{"sec": "zz", "sid": "RM-132", "qty": 1}]}, "section"), ("same item twice", {"lines": [L[0], L[0]]}, "twice"), ("old date", {"day": "2020-01-01"}, "too far"), ("bad date", {"day": "2026-13-45"}, "not valid"), ("bad number", {"id": "XX1"}, "not valid")):
    ok(err(call(cash, "sb_save_bill", bill(**k)), e), "refused: " + m)
ok(err(call(cash, "sb_save_bill", {**b1, "request_id": new(), "edit": True, "version": 1}), "FORBIDDEN") and err(call(cash, "sb_delete_bill", {"id": b1["id"], "reason": "x"}), "FORBIDDEN"), "cashier cannot change or delete")
e1 = {**b1, "request_id": new(), "edit": True, "version": 1, "lines": [*L[:2], {"sec": "kottu", "sid": "RM-007", "qty": 60}]}; r = call(stock2, "sb_save_bill", e1)
ok(r["bill"]["version"] == 2 and r["bill"]["editBy"] == "Ranga" and r["bill"]["lines"][2]["qty"] == 60 and r["bill"]["user"] == "Kasun", "manager changes it; maker stays"); ok(call(stock2, "sb_save_bill", e1).get("duplicate") is True, "the same change twice counts once")
ok(err(call(admin, "sb_save_bill", {**e1, "request_id": new()}), "Ranga changed this bill"), "a change on an old copy is refused")
old = (D.datetime.utcnow() - D.timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ"); r = call(cash, "sb_save_bill", bill(offline=True, saved_at=old)); ok(r["bill"]["at"] == (D.datetime.utcnow() + D.timedelta(hours=2.5)).strftime("%Y-%m-%d %H:%M"), "a bill made offline keeps the phone's time")
x = bill(); call(cash, "sb_save_bill", x); ok(err(call(stock2, "sb_delete_bill", {"id": x["id"]}), "reason") and "boot" in call(stock2, "sb_delete_bill", {"id": x["id"], "reason": "mistake"}), "delete needs a reason")

# Main Stores: the real Main Store code (Web v81) approves the bill from our database
def main(fn, *a):
    try: return json.loads(q(f"begin; set local role anon; select public.{fn}({','.join(a)}); commit;"))
    except RuntimeError as e: return "ERR " + str(e).split("ERROR:")[1].split("\n")[0].strip()
S = lit(d.SECRET); read = lambda c, s=S: main("snacks_store_bill", lit(c), s)
ok(err(read(b1["id"], lit("0" * 64)), "denied"), "Main Stores needs its secret"); m = read(b1["id"].lower())
ok(m["status"] == "WAITING" and m["version"] == 2 and [i["sid"] for i in m["items"]] == ["RM-132", "RM-132", "RM-007"] and "ටී" in m["items"][0]["name"] and "Tea, Fruit juice, Kottu" in m["note"], "Main Stores reads the bill with the section on each line")
ok(err(read(x["id"]), "Bill not found"), "a deleted bill cannot be scanned"); ok(err(read(f"SR{ymd}-ZZZZ"), "Bill not found"), "an unknown bill: not found, as before")
ms = os.environ.get("MAIN_STORE_SRC", "/home/claude/mainstore"); key = new()
if os.path.exists(ms + "/worker/team.js"):
    js = """import {applyStoreRequest as f} from '%s/worker/team.js';const bill=%s;
    const src={generation:0,revision:1,departments:[['Restaurant','රෙස්ටොරන්ට්']],transactions:[],items:[{id:'RM-132',en:'Sugar KG',si:'සීනි',unit:'kg',qty:SUGAR},{id:'RM-007',en:'Eggs',si:'බිත්තර',unit:'pcs',qty:500}]};
    const auth={isAdmin:true,role:'Admin',username:'stores',identityId:'1',displayName:'Stores',permissions:['issue']};
    try{const r=f(src,bill,{issueKey:'%s',confirmed:true,version:bill.version,generation:0,department:0,storekeeper:'Indrani',items:bill.items.map((l,i)=>({line:l.line,id:l.sid,unit:src.items.find(x=>x.id===l.sid).unit,qty:i===2?50:l.requested,...(i===2?{batch:'E-12',exp:'2027-01-20'}:{})}))},auth);
    const rc=r.state.storeRequestReceipts[bill.bill_no];console.log(JSON.stringify({stock:r.state.items.map(i=>i.qty),dup:f(r.state,bill,{},auth).duplicate,issued:rc.lines.map(p=>({line:p.line,qty:p.qty,...Object.fromEntries(['mfg','exp','batch','remarks'].filter(k=>p[k]).map(k=>[k,p[k]]))}))}))}catch(e){console.log(JSON.stringify({err:e.message,details:e.details}))}""" % (ms, json.dumps(m), key)
    run = lambda s: json.loads(subprocess.run(["node", "--input-type=module", "-e", js.replace("SUGAR", str(s))], capture_output=True, text=True).stdout)
    g = run(100); ok(g.get("stock") == [87.5, 450] and g["dup"], f"the real Main Store code takes 12.5 kg sugar and 50 eggs out of its stock, once: {g}")
    ok(run(12).get("err") == "store_request_insufficient_stock", "sugar for two sections together is checked against the stock"); given = g["issued"]
else: given = [{"line": 1, "qty": 10}, {"line": 2, "qty": 2.5}, {"line": 3, "qty": 50, "batch": "E-12", "exp": "2027-01-20"}]
iss = lambda c, g, k: main("snacks_store_bill_issue", lit(c), S, lit(json.dumps(g)) + "::jsonb", lit("Indrani"), lit(k))
r = iss(b1["id"], given, key); ok(r["status"] == "ISSUED" and r["issued_by"] == "Indrani" and [i["qty"] for i in r["issued"]] == [10, 2.5, 50], "issued in Store Bill"); ok(iss(b1["id"], given, key).get("duplicate") is True, "the same approval twice counts once"); ok(err(iss(b1["id"], given, new()), "already issued by Indrani"), "a second approval is refused")
bb = [z for z in call(cash, "sb_boot", {})["bills"] if z["id"] == b1["id"]][0]; ok(bb["status"] == "issued" and bb["lines"][2]["issued"] == 50 and bb["lines"][2]["batch"] == "E-12", "the phone sees what was given")
ok(err(call(stock2, "sb_save_bill", {**e1, "request_id": new(), "version": 2}), "already issued") and err(call(stock2, "sb_delete_bill", {"id": b1["id"], "reason": "x"}), "already issued"), "an issued bill cannot be changed or deleted")
ok(err(iss(p["id"], [{"line": 9, "qty": 1}], new()), "not on bill") and err(iss(p["id"], [{"line": 1, "qty": -1}], new()), "not valid"), "wrong lines and quantities refused")
# a Snacks bill works exactly as before
sn = user("sn", {}); q(f"insert into snacks_private.sync_members values ('{sn}','staff','maheesha')"); sid = f"SR{ymd}-SNAK"
q(f"begin; select set_config('request.jwt.claims','{json.dumps({'sub': sn})}',true) \\g /dev/null\nselect public.snacks_store_requests('{today}', '{json.dumps([{'id': sid, 'items': [{'name': 'Potato', 'unit': 'kg', 'qty': 2, 'recipe': 2, 'sid': 'RM-037'}]}])}'::jsonb) \\g /dev/null\ncommit;")
s0 = read(sid); ok(s0["made_by"] == "maheesha" and "app" not in s0, "a Snacks bill is read as before"); ok(iss(sid, [{"line": 1, "qty": 2}], new())["status"] == "ISSUED", "and issued as before"); ok(err(call(cash, "sb_save_bill", bill(id=sid)), "NUMBER_USED"), "a Snacks number cannot be used again")

# reports against a separate count
rep = call(stock2, "sb_report", {"from": str(today), "to": str(today), "by": "day"}); rows = json.loads(q("select jsonb_agg(jsonb_build_object('l',lines,'i',issued_at is not null,'b',ordered_by)) from storebill.bills where deleted_at is null"))
def tot(sec, sid, f, only=False): return sum(l.get(f, 0) for x_ in rows if x_["i"] or not only for l in x_["l"] if l["sec"] == sec and l["sid"] == sid)
ok(rep["n"] == len(rows) and rep["issued"] == 1 and all(l["qty"] == tot(l["sec"], l["sid"], "qty") and l["issued"] == tot(l["sec"], l["sid"], "issued", True) for l in rep["lines"]) and [l["sec"] for l in rep["lines"]] == ["tea", "kottu", "juice"], f"report adds up: {rep['n']} bills")
ok(err(call(cash, "sb_report", {"from": str(today), "to": str(today)}), "FORBIDDEN"), "reports need permission"); ok(call(stock2, "sb_report", {"from": f"{today.year}-01-01", "to": f"{today.year}-12-31", "by": "month"})["parts"][0]["d"][8:] == "01", "year by month")

# the bill list of a report, and a bill looked up by part of its number
real = json.loads(q("select jsonb_agg(jsonb_build_object('id',id,'by',ordered_by,'g',issued_by,'t',storebill.lk(issued_at),'a',storebill.lk(made_at)) order by made_at desc, id) from storebill.bills where deleted_at is null"))
ok([(b["id"], b["by"], b["issuedBy"], b["issuedAt"], b["at"]) for b in rep["bills"]] == [(b["id"], b["by"], b["g"], b["t"], b["a"]) for b in real] and sum(b["status"] == "issued" for b in rep["bills"]) == rep["issued"], f"the report lists its {len(real)} bills with who ordered, who issued and when")
k = real[0]["id"]; gone = q("select id from storebill.bills where deleted_at is not null limit 1")
ok([b["id"] for b in call(cash, "sb_bills", {"find": " " + k[-4:].lower()})] == [k] and [b["id"] for b in call(cash, "sb_bills", {"find": k.replace("-", "")})] == [k], "found by the last four letters, or the whole number")
ok(err(call(cash, "sb_bills", {"find": "a-%"}), "BAD_REQUEST") and call(cash, "sb_bills", {"find": "%%%%ZZZZ9"}) == [] and (not gone or call(cash, "sb_bills", {"find": gone}) == []), "too short is refused; wildcards and deleted bills find nothing")

# presets, sections
pid = new(); r = call(stock2, "sb_save_preset", {"id": pid, "name": "Normal day", "lines": L}); ok(r["boot"]["presets"][0]["q"]["juice"]["RM-132"] == 2.5, "preset saved"); ok(call(stock2, "sb_delete_preset", {"id": pid})["boot"]["presets"] == [], "preset deleted"); ok(err(call(cash, "sb_save_preset", {"id": pid, "name": "x", "lines": L}), "FORBIDDEN"), "presets need permission")
r = call(admin, "sb_save_section", {"id": "rice", "si": "රයිස්", "en": "Rice", "items": ["RM-002", "RM-031", "RM-002", "NOPE"]}); ok(r["boot"]["sections"][-1]["items"] == ["RM-002", "RM-031"], "section saved; double and unknown items left out"); r = call(admin, "sb_save_section", {"order": ["rice", "tea", "kottu", "grocery", "juice", "biscuit"]}); ok(r["boot"]["sections"][0]["id"] == "rice", "order changed"); r = call(admin, "sb_delete_section", {"id": "tea"}); ok("tea" not in [c["id"] for c in r["boot"]["sections"]], "section deleted")
ok("Tea" in [l["secEn"] for l in call(admin, "sb_report", {"from": str(today), "to": str(today)})["lines"]], "old bills keep the deleted section's name")

# users
ok(err(call(admin, "sb_save_user", {"id": admin, "name": "Thilina", "role": "CASHIER", "perms": []}), "at least one Admin") and err(call(admin, "sb_remove_user", {"id": admin}), "yourself"), "the last Admin stays")
ok(err(call(admin, "sb_set_password", {"id": stock2, "password": "secret99"}), "Stock app") and call(admin, "sb_set_password", {"id": cash, "password": "secret99"})["ok"], "password: own sign-ins only, Stock sign-ins stay with Stock")
call(admin, "sb_save_user", {"id": cash, "name": "Kasun", "role": "CASHIER", "perms": ["make"], "active": False}); ok(err(call(cash, "sb_boot", {}), "switched off") and err(call(cash, "sb_save_bill", bill()), "switched off"), "a switched-off user is out"); call(admin, "sb_save_user", {"id": cash, "name": "Kasun", "role": "CASHIER", "perms": ["make"]})

# master reset
late = bill(offline=True, saved_at=old); ok(err(call(stock2, "sb_reset", {"request_id": new(), "confirm": "RESET"}), "FORBIDDEN") and err(call(admin, "sb_reset", {"request_id": new(), "confirm": "yes"}), "RESET"), "reset: Admin only, RESET typed"); k = int(q("select count(*) from storebill.bills")); rid = new()
r = call(admin, "sb_reset", {"request_id": rid, "confirm": "RESET"}); call(admin, "sb_reset", {"request_id": rid, "confirm": "RESET"}); ok(r["boot"]["bills"] == [] and q("select count(*) from storebill.archived_bills") == str(k) and q("select count(*) from storebill.resets") == "1" and len(r["boot"]["sections"]) == 5, f"{k} bills cleared and kept in the archive")
ok(call(cash, "sb_save_bill", late).get("cleared") is True and call(cash, "sb_save_bill", b1).get("cleared") is True, "bills from before the reset do not come back"); ok(err(read(b1["id"]), "Bill not found (cleared"), "a cleared bill cannot be scanned"); ok("bill" in call(cash, "sb_save_bill", bill()), "new bills work after the reset")
ok("boot" in call(admin, "sb_remove_user", {"id": cash}) and q(f"select count(*) from auth.users where id='{cash}'") == "0", "removed user: own sign-in is gone"); call(admin, "sb_remove_user", {"id": stock2}); ok(q(f"select count(*) from nm.staff where user_id='{stock2}'") == "1", "a Stock user stays in Stock")
print("ALL OK" if not bad else f"{len(bad)} FAILED: {bad}"); sys.exit(bool(bad))
