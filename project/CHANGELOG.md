# New Monis Store Bill – changes

| Version | Date | What changed | Database |
|---|---|---|---|
| 1.1.0 | 2027-01-02 | Reports: a list of the bills with the bill number, who ordered, who issued, dates and times; a tap on a number opens that bill, with a way back to the report; find a bill by its number (4 characters are enough), also from another period. The bill shows who ordered, entered, edited and issued it, and when, as a table. | project/supabase_setup.sql (sb_report, sb_bills) |
| 1.0.0 | 2026-12-30 | First version. One bill a day (or more) for all restaurant sections in one table; presets; items from the Main Stores list; who ordered, date and time; new bills work offline and are sent once; barcode bill on A4 or B5 and PDF; day, week, month and year reports; Admin, Manager and Cashier with permissions set by the Admin; master reset (bills kept in an archive); Main Stores scans the bills with its present Scan Store Request screen. | project/supabase_setup.sql |
