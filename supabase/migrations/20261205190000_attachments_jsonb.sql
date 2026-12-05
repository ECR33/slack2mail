-- supabase/migrations/20261205190000_attachments_jsonb.sql
-- メール添付ファイルの保存方式変更
--
-- 添付の本体は Supabase Storage の私密バケット 'slack2mail-attachments' に保存し、
-- emails.attachments にはメタデータのjsonb配列のみを保持する。
--   [{id, path, filename, mimetype, size, uploaded_at}, ...]
-- 旧 bytea[] は実使用0件であり、すべてNULLへ変換して破棄する。

alter table "public"."emails"
    alter column "attachments" type jsonb using null;

comment on column "public"."emails"."attachments" is '添付メタデータ(jsonb配列)。本体はStorageバケット slack2mail-attachments に保存';
