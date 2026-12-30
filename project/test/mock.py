"""Test-only stand-in for Supabase's web layer (sign-in and rpc), backed by the real SQL on a local Postgres."""
import json, pathlib, secrets, subprocess, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
import dbsetup as d
APP = pathlib.Path(__file__).resolve().parents[2]
lit = lambda x: "'" + str(x).replace("'", "''") + "'"
class State:
    def __init__(s, db): s.db, s.tok, s.ref, s.drop, s.calls, s.lock = db, {}, {}, 0, [], threading.Lock()
    def q(s, sql):
        r = subprocess.run(d.PG + ["-d", s.db, "-t", "-A"], input=sql, capture_output=True, text=True)
        if r.returncode: raise RuntimeError(next((l for l in r.stderr.splitlines() if "ERROR:" in l), r.stderr).split("ERROR:", 1)[-1].strip())
        return r.stdout.strip()
    def ses(s, uid):
        a, r = "a" + secrets.token_hex(12), "r" + secrets.token_hex(12); s.tok[a] = uid; s.ref[r] = uid
        return {"access_token": a, "refresh_token": r, "expires_in": 3600, "user": {"id": uid}}
def handler(st):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def log_message(self, *a): pass
        def send(self, code, obj, ct="application/json"):
            b = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
            self.send_response(code); self.send_header("Content-Type", ct); self.send_header("Content-Length", str(len(b))); self.send_header("Cache-Control", "no-cache"); self.end_headers(); self.wfile.write(b)
        def do_GET(self):
            p = urlparse(self.path).path
            if p == "/config.js": return self.send(200, f'window.NM_CONFIG={{SUPABASE_URL:"http://{self.headers["Host"]}",SUPABASE_KEY:"k",STAFF_EMAIL_BASE:"owner@gmail.com"}};'.encode(), "application/javascript")
            f = (APP / (p.lstrip("/") or "index.html")).resolve()
            if not str(f).startswith(str(APP)) or not f.is_file(): return self.send(404, b"no", "text/plain")
            self.send(200, f.read_bytes(), {"html": "text/html", "js": "application/javascript", "css": "text/css", "png": "image/png", "jpg": "image/jpeg", "webmanifest": "application/manifest+json"}.get(f.suffix[1:], "text/plain"))
        def do_POST(self):
            u = urlparse(self.path); b = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}"); tok = (self.headers.get("Authorization") or "")[7:]
            if u.path == "/auth/v1/signup":
                try: uid = st.q(f"insert into auth.users(email,encrypted_password,raw_user_meta_data) values ({lit(b['email'])}, extensions.crypt({lit(b['password'])}, extensions.gen_salt('bf')), {lit(json.dumps(b.get('data') or {}))}) returning id")
                except RuntimeError as e: return self.send(422, {"error_code": "user_already_exists", "msg": "User already registered"}) if "duplicate" in str(e) else self.send(500, {"message": str(e)})
                return self.send(200, st.ses(uid))
            if u.path == "/auth/v1/token":
                if parse_qs(u.query)["grant_type"][0] == "password":
                    uid = st.q(f"select id from auth.users where email={lit(b['email'])} and encrypted_password=extensions.crypt({lit(b['password'])}, encrypted_password)")
                    return self.send(200, st.ses(uid)) if uid else self.send(400, {"error_code": "invalid_credentials", "msg": "Invalid login credentials"})
                uid = st.ref.pop(b.get("refresh_token"), None); return self.send(200, st.ses(uid)) if uid else self.send(400, {"msg": "Invalid Refresh Token"})
            if u.path == "/auth/v1/logout": return self.send(200, {})
            fn = u.path.rsplit("/", 1)[-1]
            if not fn.startswith("sb_"): return self.send(404, {"message": "no function"})
            uid = st.tok.get(tok)
            if not uid: return self.send(401, {"message": "JWT expired"})
            with st.lock: st.calls.append(fn)
            try: out = st.q(f"begin; set local role authenticated; select set_config('request.jwt.claims', {lit(json.dumps({'sub': uid}))}, true) \\g /dev/null\nselect public.{fn}({lit(json.dumps(b.get('p', {})))}::jsonb)::text; commit;")
            except RuntimeError as e: return self.send(400, {"message": str(e)})
            if fn == "sb_save_bill" and st.drop: st.drop -= 1; self.close_connection = True; self.connection.shutdown(2); return   # saved, but the answer is lost
            self.send(200, out.encode())
    return H
def serve(db, port):
    st = State(db); srv = ThreadingHTTPServer(("127.0.0.1", port), handler(st)); srv.daemon_threads = True; threading.Thread(target=srv.serve_forever, daemon=True).start(); return srv, st
