---
'@strutvane/comments': patch
---

Teams apps: the installer now recognises the JSON-style `config/tenancy.ts` that create-strutvane writes (`"enabled": true`), so `comments` and `comment_reactions` get the tenant column (and row-level security on PostgreSQL). 0.1.0 missed it and wrote tables without one, and the ORM refused every statement on them inside a team (`tenant_scope_missing`, answered as `503 comments_unavailable`) (#10).

If you installed 0.1.0 in a teams app, the tables have no tenant column and are empty, because no comment could be created. Add a migration that drops them, and create them again the way the fixed installer writes them, with `t.tenant('<your tenant column>')`. Or, on a fresh database, delete the old migration and run `node strut add comments` again.
