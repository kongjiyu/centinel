create table public.check_result_approvals (
  project_id uuid not null references public.projects(id) on delete cascade,
  check_id text not null check (length(check_id) between 1 and 100),
  result_revision text not null check (result_revision ~ '^[a-f0-9]{64}$'),
  result jsonb not null,
  requested_by uuid not null default auth.uid(),
  requested_at timestamptz not null default now(),
  decision text check (decision in ('accepted', 'rejected')),
  reason text check (length(reason) <= 2000),
  decided_by uuid,
  decided_at timestamptz,
  primary key (project_id, check_id, result_revision),
  check ((decision is null and decided_by is null and decided_at is null and reason is null)
      or (decision is not null and decided_by is not null and decided_at is not null)),
  check (decision is distinct from 'rejected' or coalesce(length(trim(reason)), 0) > 0)
);

alter table public.check_result_approvals enable row level security;
revoke all on public.check_result_approvals from anon, authenticated;
grant select on public.check_result_approvals to authenticated;
grant insert (project_id, check_id, result_revision, result) on public.check_result_approvals to authenticated;
grant update (decision, reason, decided_by, decided_at) on public.check_result_approvals to authenticated;

create policy check_result_approvals_read on public.check_result_approvals for select to authenticated
  using (public.is_project_member(project_id));
create policy check_result_approvals_request on public.check_result_approvals for insert to authenticated
  with check (requested_by = auth.uid() and decision is null
    and exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));
create policy check_result_approvals_decide on public.check_result_approvals for update to authenticated
  using (decision is null and exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()))
  with check (decision is not null and decided_by = auth.uid()
    and exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));
