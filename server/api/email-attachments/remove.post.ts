/**
 * POST /api/email-attachments/remove
 *
 * メールから添付ファイルを1つ削除する(Storage本体 + emails.attachmentsメタデータ)。
 * 内容が変わるため承認はリセットされる(Slack編集と同じ意味)。
 */
import { DateTime } from 'luxon'
import { requireEmailAccess } from '../../utils/email-access'
import { ATTACHMENT_BUCKET, parseAttachmentMetas } from '#shared/utils/attachments'
import { syncEmailSlackMessage } from '#shared/utils/slack'

export default defineEventHandler(async event => {
    const body = await readBody(event)
    const tenantId = body?.tenant_id ?? ''
    const emailId = body?.email_id ?? ''
    const attachmentId = body?.attachment_id ?? ''
    if (!attachmentId) throw createError({ statusCode: 400, message: 'attachment_idが必要です' })

    const { user, email, userClient, adminClient } = await requireEmailAccess(event, tenantId, emailId, true)

    const metas = parseAttachmentMetas(email.attachments)
    const target = metas.find(m => m.id === attachmentId)
    if (!target) throw createError({ statusCode: 404, message: '添付が見つかりません' })

    const remaining = metas.filter(m => m.id !== attachmentId)

    // 承認リセット(Slackモーダル編集時のview_submissionと同じ挙動)
    // edited_byはSlackメンション表示用(<@id>)なのでWeb操作では変更しない(Supabase UUIDは使えない)
    const { data: updated, error: dbError } = await userClient
        .from('emails')
        .update({
            attachments: remaining,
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
        console.error('email-attachments/remove: emails更新失敗', dbError?.message, emailId)
        throw createError({ statusCode: 500, message: '添付情報の更新に失敗しました' })
    }

    // DBから除去できたのでStorage本体を削除(失敗はログのみ。メタデータが無いと読み出されない)
    const { error: storageError } = await adminClient.storage.from(ATTACHMENT_BUCKET).remove([target.path])
    if (storageError) {
        console.warn('email-attachments/remove: Storage削除失敗(メタデータは既に除去済み)', storageError.message, target.path)
    }

    const appUrl = useRuntimeConfig(event).public.appUrl as string
    await syncEmailSlackMessage(updated as any, adminClient, appUrl)

    return { attachments: remaining }
})
