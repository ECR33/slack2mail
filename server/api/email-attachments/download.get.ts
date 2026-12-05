/**
 * GET /api/email-attachments/download?tenant_id=..&email_id=..&attachment_id=..
 *
 * 添付ファイルをダウンロードする。Storageのバケットは私密なので
 * 認証+テナント会員チェック済みのこのルートのみが読み出せる。
 * ステータスに関わらず閲覧可(承認者・作成者both)。
 */
import { requireEmailAccess } from '../../utils/email-access'
import { ATTACHMENT_BUCKET, parseAttachmentMetas } from '#shared/utils/attachments'

export default defineEventHandler(async event => {
    const query = getQuery(event)
    const tenantId = String(query.tenant_id ?? '')
    const emailId = String(query.email_id ?? '')
    const attachmentId = String(query.attachment_id ?? '')
    if (!attachmentId) throw createError({ statusCode: 400, message: 'attachment_idが必要です' })

    // 編集可否は要求しない(pending/approved/sent/sent後の確認でも閲覧可)
    const { email, adminClient } = await requireEmailAccess(event, tenantId, emailId, false)

    const metas = parseAttachmentMetas(email.attachments)
    const target = metas.find(m => m.id === attachmentId)
    if (!target) throw createError({ statusCode: 404, message: '添付が見つかりません' })

    const { data, error } = await adminClient.storage.from(ATTACHMENT_BUCKET).download(target.path)
    if (error || !data) {
        console.error('email-attachments/download: Storage読み出し失敗', error?.message, target.path)
        throw createError({ statusCode: 502, message: `添付の読み出しに失敗しました: ${error?.message ?? 'data is null'}` })
    }

    const buffer = Buffer.from(await data.arrayBuffer())
    setHeader(event, 'Content-Type', target.mimetype)
    setHeader(event, 'Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(target.filename)}`)
    return buffer
})
