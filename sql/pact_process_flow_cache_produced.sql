-- ============================================================================
-- pact_process_flow_cache.produced  (owner 2026-12-05)
-- Jobs list row colour on the WIP page: green when PACT's Process Flow Report has a
-- Stock Production number (RMIssueNo, ITP-...) for that Job + Batch + Production Date.
-- "issued" (store issue SIP-...) still decides "Yes / Edit Post" and the WIP page.
-- NOT APPLIED AUTOMATICALLY. Run once in the Supabase SQL editor.
-- Until it is run, the sync and the page keep working; rows are coloured by "issued".
-- ============================================================================
alter table public.pact_process_flow_cache
  add column if not exists produced boolean;

notify pgrst, 'reload schema';
