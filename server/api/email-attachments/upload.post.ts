/**
 * POST /api/email-attachments/upload
 *
 * Web UIからメールに添付ファイルを1つ追加する。
 * 本体はStorageバケット(私密)へ保存し、emails.attachments(jsonb)にメタデータを追記する。
 * 無料プラン制限: 1ファイル10MB / 1メール合計20MB / 10個まで。
 * 内容が変わるため承認はリセットされる(Slack編集と同じ意味)。
 */
import { ulid } from 'ulid'
import { DateTime } from 'luxon'
import { requireEmailAccess } from '../../utils/email-access'
import {
    ATTACHMENT_BUCKET, MAX_ATTACHMENT_FILE_BYTES, MAX_ATTACHMENT_TOTAL_BYTES,
    MAX_ATTACHMENT_COUNT, parseAttachmentMetas, sanitizeFilename, formatSize,
    attachmentTotalSize, storagePath, type AttachmentMeta
} from '#shared/utils/attachments'
import { syncEmailSlackMessage } from '#shared/utils/slack'

export default defineEventHandler(async event => {
    const parts = await readMultipartFormData(event)
    // nitropackのmultipart partにはtext()がないためdata.toString()で抽出する
    const tenantId = parts?.find(p => p.name === 'tenant_id')?.data?.toString() ?? ''
    const emailId = parts?.find(p => p.name === 'email_id')?.data?.toString() ?? ''
    // inline=1 はHTML本文に埋める画像(CID添付)。image/*のみ受け付ける
    const inline = parts?.find(p => p.name === 'inline')?.data?.toString() === '1'
    const filePart = parts?.find(p => p.name === 'file')
    if (!filePart?.data || filePart.data.length === 0) {
        throw createError({ statusCode: 400, message: 'ファイルがありません' })
    }

    const { user, email, userClient, adminClient } = await requireEmailAccess(event, tenantId, emailId, true)

    // 無料プラン・SMTP上限考慮のサイズ/個数チェック
    if (filePart.data.length > MAX_ATTACHMENT_FILE_BYTES) {
        throw createError({
            statusCode: 400,
            message: `1ファイルは${formatSize(MAX_ATTACHMENT_FILE_BYTES)}までです(現在 ${formatSize(filePart.data.length)})`
        })
    }
    const metas = parseAttachmentMetas(email.attachments)
    if (metas.length >= MAX_ATTACHMENT_COUNT) {
        throw createError({ statusCode: 400, message: `添付は${MAX_ATTACHMENT_COUNT}個までです` })
    }
    if (attachmentTotalSize(metas) + filePart.data.length > MAX_ATTACHMENT_TOTAL_BYTES) {
        throw createError({
            statusCode: 400,
            message: `添付合計は${formatSize(MAX_ATTACHMENT_TOTAL_BYTES)}までです(追加後 ${formatSize(attachmentTotalSize(metas) + filePart.data.length)})`
        })
    }

    const attachmentId = ulid()
    const path = storagePath(tenantId, emailId, attachmentId)
    const filename = sanitizeFilename(filePart.filename ?? 'attachment')
    const mimetype = filePart.type ?? 'application/octet-stream'
    if (inline && !mimetype.startsWith('image/')) {
        throw createError({ statusCode: 400, message: '本文画像は画像ファイル(image/*)のみです' })
    }

    const { error: uploadError } = await adminClient.storage
        .from(ATTACHMENT_BUCKET)
        .upload(path, filePart.data, { contentType: mimetype })
    if (uploadError) {
        console.error('email-attachments/upload: Storage保存失敗', uploadError.message, path)
        throw createError({ statusCode: 502, message: `添付の保存に失敗しました: ${uploadError.message}` })
    }

    const meta: AttachmentMeta = {
        id: attachmentId,
        path,
        filename,
        mimetype,
        size: filePart.data.length,
        uploaded_at: DateTime.now().toISO(),
        ...(inline ? { inline: true } : {})
    }

    // 承認リセット(Slackモーダル編集時のview_submissionと同じ挙動)
    // edited_byはSlackメンション表示用(<@id>)なのでWeb操作では変更しない(Supabase UUIDは使えない)
    const { data: updated, error: dbError } = await userClient
        .from('emails')
        .update({
            attachments: [...metas, meta],
            status: 'pending',
            approval_count: 0,
            approved_by: [],
            edited_at: DateTime.now().toISO()
        })
        .eq('tenant_id', tenantId)
        .eq('email_id', emailId)
        .select()
        .maybeSingle()
    if (dbError || !updated) {
        // DB更新失敗はStorage側も削除して整合を保つ
        await adminClient.storage.from(ATTACHMENT_BUCKET).remove([path])
        console.error('email-attachments/upload: emails更新失敗', dbError?.message, emailId)
        throw createError({ statusCode: 500, message: '添付情報の登録に失敗しました' })
    }

    // Slack承認スレッドを再描画(失敗しても操作は成功済み)
    const appUrl = useRuntimeConfig(event).public.appUrl as string
    await syncEmailSlackMessage(updated as any, adminClient, appUrl)

    return { attachments: parseAttachmentMetas(updated.attachments) }
})
