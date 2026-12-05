-- supabase/migrations/20261206013000_email_html.sql
-- HTMLメール本文(emails.html)追加
--
-- Web UI(Quillエディタ)でのみ作成可能。送信時に html があれば
-- text(body)と html のmultipart/alternativeとして送信する(Slack表示・
-- fallbackは平文body)。Quill出力は保存時にインラインstyleへ正規化される。

alter table "public"."emails"
    add column if not exists "html" text;

comment on column "public"."emails"."html" is 'HTMLメール本文(インラインstyle正規化済み)。nullはテキストのみメール';
