-- Room passcodes could be guessed without limit. After 5 wrong tries on a board, that account waits 10 minutes.
create table public.room_join_failures (
  room_id   uuid not null references public.rooms (id) on delete cascade,
  user_id   uuid not null references auth.users (id) on delete cascade,
  failed_at timestamptz not null default now()
);
create index room_join_failures_idx on public.room_join_failures (room_id, user_id, failed_at desc);
alter table public.room_join_failures enable row level security;  -- no policies: only join_room touches it
revoke all on public.room_join_failures from public, anon, authenticated;

-- A wrong passcode now returns null instead of raising: an exception would undo the record of the failed try.
create or replace function public.join_room(p_room_id uuid, p_passcode text default null)
returns public.room_role
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms%rowtype;
  v_existing public.room_role;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'room_not_found' using errcode = 'P0002';
  end if;

  select role into v_existing from public.room_members where room_id = p_room_id and user_id = v_uid;
  if v_existing is not null then
    return v_existing;  -- idempotent: re-joining never changes your role
  end if;

  if v_room.passcode_hash is not null then
    if p_passcode is null then
      raise exception 'invalid_passcode' using errcode = '28P01';  -- just opening the link is not a guess
    end if;
    -- one try at a time per person and board, so parallel guesses can't slip past the count
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_room_id::text || v_uid::text));
    if (select count(*) from public.room_join_failures
        where room_id = p_room_id and user_id = v_uid and failed_at > now() - interval '10 minutes') >= 5 then
      raise exception 'too_many_attempts' using errcode = '54000';
    end if;
    if extensions.crypt(p_passcode, v_room.passcode_hash) <> v_room.passcode_hash then
      insert into public.room_join_failures (room_id, user_id) values (p_room_id, v_uid);
      return null;
    end if;
    delete from public.room_join_failures where room_id = p_room_id and user_id = v_uid;
  end if;

  insert into public.room_members (room_id, user_id, role) values (p_room_id, v_uid, v_room.default_role)
    on conflict (room_id, user_id) do nothing;
  return v_room.default_role;
end $$;
