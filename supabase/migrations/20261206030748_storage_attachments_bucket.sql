-- supabase/migrations/20261206030748_storage_attachments_bucket.sql
-- メール添付ファイル本体用の私密Storageバケット slack2mail-attachments を作成する
--
-- emails.attachments(jsonb)はメタデータのみを保持し、本体はこのバケットに
-- storagePath(tenantId, emailId, attachmentId) のパスで保存する(shared/utils/attachments.ts)。
-- バケットは私密(public=false)とし、読み書きはアプリのサーバールート
-- (POST /api/email-attachments/upload, GET /api/email-attachments/download)
-- が service_role(adminClient) で行う。storage.objects の RLS は有効のまま
-- ポリシーなしなので、anon/authenticated から直接はアクセスできない。
--
-- on conflict do nothing により再適用可能(作成済みなら無視)。

insert into storage.buckets (id, name, public)
    values ('slack2mail-attachments', 'slack2mail-attachments', false)
    on conflict (id) do nothing;
