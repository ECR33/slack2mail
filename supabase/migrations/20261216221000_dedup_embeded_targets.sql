-- supabase/migrations/20261216221000_dedup_embeded_targets.sql
-- 宛先の重複排除を「埋込みキーの部分集合」基準に変更する。
--
-- 従来: distinct on (email_addr) で同じアドレスは1通だけ、num_of_target も
--       count(distinct email_addr)。
-- 問題: 同じメールアドレスでも埋込み値が違えば別内容のメールが必要。
--   例) 1年生と3年生の兄弟の親は送付先が同じ。
--     - 埋込みマーカーが無い(生徒全員へ同じ内容) -> 1通でよい
--     - 学年を埋込むメール -> 1年生用と3年生用は内容が違うので2通必要
-- 新基準: このメールが実際に参照する埋込みキー(subject/body/htmlの((( key )))、
--   QRマーカー ((( qr:key ))) はキー 'key' を参照する)の部分集合が同じ行だけ重複排除する。
--   キー集合が空なら従来と同じアドレス単位で1通。
--
-- 注意: このマイグレーションは本番に適用済みの関数本体を意図的に置換する(挙動変更)。
-- push前に dashboard で現在の定義を確認すること。

-- 1) 一意索引: 「同じメール × 同じアドレス × 同じ埋込み値」だけを1行とする。
--    埋込み値は jsonb の正規化テキスト(key順・重複key除去済みの表現)で比較する。
--    式を含む索引は unique constraint に添付できないので、索引のみで一意性を担保する
--    (ON CONFLICT は一意索引の式一致で推論される)。
alter table "public"."sent_emails"
  drop constraint if exists "sent_emails_upsert_constraint";

create unique index if not exists "sent_emails_upsert_constraint"
  on "public"."sent_emails"
  using btree (
    "tenant_id",
    "email_id",
    "event_email_addr",
    coalesce("embeded_values"::text, '{}')
  );

-- 2) 展開: 埋込みキーの部分集合で重複排除する
drop function if exists "public"."claim_and_expand_email_targets"("uuid", "text", "text", "jsonb", "text");

CREATE OR REPLACE FUNCTION public.claim_and_expand_email_targets(
  p_tenant_id uuid,
  p_email_id text,
  p_event_name text,
  p_filter jsonb DEFAULT NULL::jsonb,
  p_filter_mode text DEFAULT 'and'::text,
  p_embeded_keys jsonb DEFAULT NULL::jsonb
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$declare
  v_role text := auth.role();
  v_claimed_id text;
  v_targets jsonb;
  v_target_count int;
  v_mode text := coalesce(p_filter_mode, 'and');
  v_keys text[];
begin
  if v_role <> 'service_role' then
    raise exception 'claim_and_expand_email_targets is only allowed for service_role callers';
  end if;

  if v_mode not in ('and', 'or') then
    raise exception 'filter_mode must be ''and'' or ''or''';
  end if;

  -- 埋込みキー: このメールが実際に参照するキーのみ呼び出し側(TS)が渡す。
  -- NULL/空配列 -> 空キー集合 -> 埋込み差分を考慮しない(アドレス単位で1通)。
  v_keys := coalesce(
    (select array_agg(k) from jsonb_array_elements_text(p_embeded_keys) as k),
    '{}'::text[]
  );

  update public.emails
  set status = 'expanded'
  where email_id = p_email_id
    and tenant_id = p_tenant_id
    and status = 'approved'
  returning email_id into v_claimed_id;

  if v_claimed_id is null then
    return jsonb_build_object('claimed', false, 'targets', '[]'::jsonb);
  end if;

  -- フィルタ条件(called from service_role only):
  --   and モード: 全カラム条件に一致(交差)。カラム内複数値はOR。
  --   or  モード: いずれかのカラム条件に一致(union)。カラム内複数値はOR。
  -- 属性キーが存在しない行(event_attr->>col がNULL)は coalesce で
  -- 「不一致」として扱う(従来の3値論理では条件を満たした扱いになっていた)。
  -- embeded_key は埋込みキーの部分集合(このメールが使うキーだけのjsonb)。
  with matched as (
    select
      ed.email_addr,
      ed.embeded_values,
      ed.numerical_data_id,
      ed.data_id,
      -- キ集合が空なら LEFT JOIN LATERAL が NULL行を作るので filter で除外し '{}' にする
      coalesce(jsonb_object_agg(k.value, ed.embeded_values -> k.value)
        filter (where k.value is not null), '{}'::jsonb) as embeded_key
    from public.event_data ed
    left join lateral unnest(v_keys) as k(value) on true
    where ed.tenant_id = p_tenant_id
      and ed.event_name = p_event_name
      and ed.email_addr is not null
      and trim(ed.email_addr) != ''
      and (
        p_filter is null
        or jsonb_array_length(p_filter) = 0
        or (
          case v_mode
            when 'or' then exists (
              select 1
              from (
                select f->>'column_name' as col, array_agg(f->>'column_value') as vals
                from jsonb_array_elements(p_filter) as f
                group by f->>'column_name'
              ) grouped
              where coalesce(ed.event_attr->>grouped.col = any (grouped.vals), false)
            )
            else not exists (
              select 1
              from (
                select f->>'column_name' as col, array_agg(f->>'column_value') as vals
                from jsonb_array_elements(p_filter) as f
                group by f->>'column_name'
              ) grouped
              where not coalesce(ed.event_attr->>grouped.col = any (grouped.vals), false)
            )
          end
        )
      )
    group by ed.email_addr, ed.embeded_values, ed.numerical_data_id, ed.data_id
  )
  select count(*)
  into v_target_count
  from (select distinct email_addr, embeded_key from matched) dedup;

  update public.emails
  set num_of_target = v_target_count
  where email_id = p_email_id
    and tenant_id = p_tenant_id;

  with matched as (
    select
      ed.email_addr,
      ed.embeded_values,
      ed.numerical_data_id,
      ed.data_id,
      -- キ集合が空なら LEFT JOIN LATERAL が NULL行を作るので filter で除外し '{}' にする
      coalesce(jsonb_object_agg(k.value, ed.embeded_values -> k.value)
        filter (where k.value is not null), '{}'::jsonb) as embeded_key
    from public.event_data ed
    left join lateral unnest(v_keys) as k(value) on true
    where ed.tenant_id = p_tenant_id
      and ed.event_name = p_event_name
      and ed.email_addr is not null
      and trim(ed.email_addr) != ''
      and (
        p_filter is null
        or jsonb_array_length(p_filter) = 0
        or (
          case v_mode
            when 'or' then exists (
              select 1
              from (
                select f->>'column_name' as col, array_agg(f->>'column_value') as vals
                from jsonb_array_elements(p_filter) as f
                group by f->>'column_name'
              ) grouped
              where coalesce(ed.event_attr->>grouped.col = any (grouped.vals), false)
            )
            else not exists (
              select 1
              from (
                select f->>'column_name' as col, array_agg(f->>'column_value') as vals
                from jsonb_array_elements(p_filter) as f
                group by f->>'column_name'
              ) grouped
              where not coalesce(ed.event_attr->>grouped.col = any (grouped.vals), false)
            )
          end
        )
      )
    group by ed.email_addr, ed.embeded_values, ed.numerical_data_id, ed.data_id
  ), ins as (
    insert into public.sent_emails (
      tracking_token, tenant_id, email_id, event_email_addr, embeded_values, status
    )
    -- 同じアドレスでも embeded_key が違えば別行(別内容のメール)として展開する。
    -- 同一アドレス・同一embeded_keyは新しい行(data_id基準)だけを残す。
    select distinct on (email_addr, embeded_key)
      encode(extensions.gen_random_bytes(16), 'hex'),
      p_tenant_id,
      p_email_id,
      email_addr,
      embeded_values,
      'approved'
    from matched
    order by
      email_addr,
      embeded_key,
      numerical_data_id desc nulls last,
      data_id desc
    -- 再展開(中止→承認など)で同じ「アドレス×埋込み値」を二度入れない。
    ON CONFLICT (tenant_id, email_id, event_email_addr, (coalesce(embeded_values::text, '{}')))
    DO NOTHING
    returning *
  )
  select coalesce(jsonb_agg(to_jsonb(ins)), '[]'::jsonb) into v_targets from ins;

  return jsonb_build_object('claimed', true, 'targets', v_targets);
end;$function$
;

REVOKE ALL ON FUNCTION "public"."claim_and_expand_email_targets"("uuid", "text", "text", "jsonb", "text", "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."claim_and_expand_email_targets"("uuid", "text", "text", "jsonb", "text", "jsonb") TO "service_role";

-- 3) 件数プレビュー: 展開時と同じ基準で数える(p_embeded_keys未指定ならアドレス単位)
drop function if exists "public"."count_email_targets"("uuid", "text", "jsonb", "text");

CREATE OR REPLACE FUNCTION public.count_email_targets(
  p_tenant_id uuid,
  p_event_name text,
  p_filter jsonb DEFAULT NULL::jsonb,
  p_filter_mode text DEFAULT 'and'::text,
  p_embeded_keys jsonb DEFAULT NULL::jsonb
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$declare
  v_role text := auth.role();
  v_count int;
  v_mode text := coalesce(p_filter_mode, 'and');
  v_keys text[];
begin
  if v_role <> 'service_role' then
    raise exception 'count_email_targets is only allowed for service_role callers';
  end if;

  if v_mode not in ('and', 'or') then
    raise exception 'filter_mode must be ''and'' or ''or''';
  end if;

  v_keys := coalesce(
    (select array_agg(k) from jsonb_array_elements_text(p_embeded_keys) as k),
    '{}'::text[]
  );

  -- claim_and_expand_email_targets と同じ条件式・同じ重複排除基準。
  -- and モード: 全カラム条件に一致(交差)。 or モード: いずれかのカラム条件に一致(union)。
  -- 属性キーが存在しない行は coalesce で「不一致」として扱う。
  with matched as (
    select
      ed.email_addr,
      -- キ集合が空なら LEFT JOIN LATERAL が NULL行を作るので filter で除外し '{}' にする
      coalesce(jsonb_object_agg(k.value, ed.embeded_values -> k.value)
        filter (where k.value is not null), '{}'::jsonb) as embeded_key
    from public.event_data ed
    left join lateral unnest(v_keys) as k(value) on true
    where ed.tenant_id = p_tenant_id
      and ed.event_name = p_event_name
      and ed.email_addr is not null
      and trim(ed.email_addr) != ''
      and (
        p_filter is null
        or jsonb_array_length(p_filter) = 0
        or (
          case v_mode
            when 'or' then exists (
              select 1
              from (
                select f->>'column_name' as col, array_agg(f->>'column_value') as vals
                from jsonb_array_elements(p_filter) as f
                group by f->>'column_name'
              ) grouped
              where coalesce(ed.event_attr->>grouped.col = any (grouped.vals), false)
            )
            else not exists (
              select 1
              from (
                select f->>'column_name' as col, array_agg(f->>'column_value') as vals
                from jsonb_array_elements(p_filter) as f
                group by f->>'column_name'
              ) grouped
              where not coalesce(ed.event_attr->>grouped.col = any (grouped.vals), false)
            )
          end
        )
      )
    group by ed.email_addr, ed.embeded_values, ed.numerical_data_id, ed.data_id
  )
  select count(*)
  into v_count
  from (select distinct email_addr, embeded_key from matched) dedup;

  return v_count;
end;$function$
;

REVOKE ALL ON FUNCTION "public"."count_email_targets"("uuid", "text", "jsonb", "text", "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."count_email_targets"("uuid", "text", "jsonb", "text", "jsonb") TO "service_role";
