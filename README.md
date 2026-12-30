# New Monis Store Bill – බඩු ඉල්ලීම

Phone app: the restaurant's sections (tea, kottu, grocery, juice, biscuit) ask for items from Main Stores.

- Live: https://newmonisstore2026-code.github.io/monis-store-bill/
- App: `index.html`, `app.js`, `styles.css`, `sw.js`, `config.js`, `manifest.webmanifest`, `logo.jpg`, icons. No build step. Raise `VERSION` in `sw.js` and `APP_VERSION` in `app.js` for every release.
- Database: `project/supabase_setup.sql` (Supabase project new-monis, private schema `storebill`, functions `public.sb_*`). Safe to run again.
- Main Stores: its server calls `snacks_store_bill` and `snacks_store_bill_issue`. One line in each looks up Store Bill bills. **After any Snacks update that replaces those two functions, run `project/supabase_setup.sql` again.** The app's Setup screen warns the Admin when the link is missing.
- Bills are numbered like Snacks bills (`SRyymmdd-XXXX`), so Main Stores needs no change.
- Tests: `python3 project/test/test_db.py` and `python3 project/test/test_app.py` (Postgres 16, Chrome through Playwright, clones of monis-stock and monis-snacks).
- What changed: `project/CHANGELOG.md`
