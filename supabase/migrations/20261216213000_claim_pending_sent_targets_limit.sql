-- supabase/migrations/20261216213000_claim_pending_sent_targets_limit.sql
-- 本番環境の schema に合わせる(本番を正とする)。
--
-- 本番(https://ekthiamerkjgnqxdzlih.supabase.co)では claim_pending_sent_targets が
-- p_limit 付きの3引数版だけが存在する。2026-12-16 に PostgREST の schema cache へ
-- read-only の probe で確認した:
--   POST /rpc/claim_pending_sent_targets {p_tenant_id:<存在しないuuid>, p_email_id, p_limit} -> [] (成功)
--   POST /rpc/claim_pending_sent_targets {p_tenant_id:<存在しないuuid>, p_email_id}
--     -> PGRST202 "Could not find the function public.claim_pending_sent_targets(p_email_id, p_tenant_id)"
--        hint: "Perhaps you meant to call the function public.claim_pending_sent_targets(p_email_id, p_limit, p_tenant_id)"
-- 一方ローカルのマイグレーション(20260917102558_schema.sql)は limit 100 固定の2引数版を作っていたため、
-- 本番とローカルで RPC の引数 signature が食い違い、ローカルでは3引数呼び出しが失敗し
-- 本番では2引数呼び出しが失敗していた(送信タスクの停止要因)。
--
-- 本番へ push しても既存の関数定義を上書きしないように、
-- 関数が存在しない環境(ローカル / 新規環境)でのみ作成する。

drop function if exists public.claim_pending_sent_targets(uuid, text);

do $$
begin
  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'claim_pending_sent_targets'
      and p.proargnames @> array['p_limit']::text[]
  ) then
    execute $fn$
      create or replace function public.claim_pending_sent_targets(
        p_tenant_id uuid,
        p_email_id text,
        p_limit int4
      ) returns setof public.sent_emails
      language plpgsql
      security definer
      set search_path to 'public'
      as $body$
    begin
      if auth.role() <> 'service_role' then
        raise exception 'claim_pending_sent_targets is only allowed for service_role callers';
      end if;

      -- 'approved'(未送信)の宛先だけを原子的に'sending'へ遷移させて返す。
      -- UPDATEの行ロックにより、この関数を同時に何回呼んでも
      -- 各宛先行はどれか1回しか claim できない(=同じ宛先への二重送信を防止)
      return query
      with targets as (
        select tracking_token
        from public.sent_emails
        where tenant_id = p_tenant_id
          and email_id = p_email_id
          and status = 'approved'
        limit p_limit
        for update skip locked -- 同時実行時のデッドロックと待機を防止
      )
      update public.sent_emails
      set status = 'sending'
      from targets
      where public.sent_emails.tracking_token = targets.tracking_token
      returning public.sent_emails.*;
    end;
    $body$;
    $fn$;
  end if;
end $$;

revoke all on function public.claim_pending_sent_targets(uuid, text, int4) from public;
grant all on function public.claim_pending_sent_targets(uuid, text, int4) to service_role;
