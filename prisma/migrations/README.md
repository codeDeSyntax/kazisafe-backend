# Migration conventions

The safety migration creates the application tables; the Neon Auth migration adds verified identity mapping and one-time browser handoffs. Both are committed and applied to the configured database. Do not edit applied SQL or Neon's managed auth schema.

Run pnpm db:migrate --name <descriptive_name> on an isolated development Neon branch.
Review SQL and commit generated migration directories, migration_lock.toml and schema together.
Apply reviewed migrations with pnpm db:deploy in a release job using DIRECT_URL.
Never edit an applied migration or reset shared data. See the backend README for shadow database guidance.
