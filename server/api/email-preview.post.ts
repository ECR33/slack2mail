/**
 * POST /api/email-preview
 *
 * 現在の条件で送信対象件数とプレビュー(条件一致レコード1件での埋込み解決済み件名・本文)を取得する。
 * count_email_targets / get_sample_event_target はservice_role限定のため
 * 会員確認済みのこのルート経由で呼び出す。
 */
import { requireTenantMembership } from '../utils/email-access'
import { getSampleEventData, getTargetCount } from '#shared/utils/supabase'
import { parseEmbeded } from '#shared/utils'
import { parseEmbededHtml, normalizeQuillHtml } from '#shared/utils/html'

export default defineEventHandler(async event => {
    const body = await readBody(event)
    const tenantId = body?.tenant_id ?? ''
    const emailId = typeof body?.email_id === 'string' ? body.email_id : ''
    const eventName = body?.event_name ?? ''
    const filter = Array.isArray(body?.filter) ? body.filter : []
    const filterMode = body?.filter_mode === 'or' ? 'or' : 'and'
    const subject = typeof body?.subject === 'string' ? body.subject : ''
    const text = typeof body?.body === 'string' ? body.body : ''
    const htmlRaw = typeof body?.html === 'string' ? body.html : ''

    const { adminClient } = await requireTenantMembership(event, tenantId)

    // プレビューでは cid: 参照をダウンロードAPIのURLに置換して画像を表示する
    // (送信時はMailComposerがcidパートを突き合わせる)。
    const cidToUrl = (html: string): string => {
        if (!emailId) return html
        return html.replace(/src="cid:([A-Za-z0-9_-]+)"/g, (_m, id: string) =>
            `src="/api/email-attachments/download?tenant_id=${encodeURIComponent(tenantId)}&email_id=${encodeURIComponent(emailId)}&attachment_id=${encodeURIComponent(id)}"`)
    }

    if (!eventName) {
        return { count: 0, target_info: null, subject, body: text, html: htmlRaw ? cidToUrl(normalizeQuillHtml(htmlRaw)) : null }
    }

    const count = await getTargetCount(tenantId, eventName, filter, filterMode, adminClient)
    const sample = await getSampleEventData(tenantId, eventName, filter, filterMode, adminClient)
    const embeded = sample?.embeded_values ?? {}

    return {
        count,
        target_info: sample?.email_addr ?? null,
        subject: parseEmbeded(subject, embeded),
        body: parseEmbeded(text, embeded),
        html: htmlRaw ? cidToUrl(parseEmbededHtml(normalizeQuillHtml(htmlRaw), embeded)) : null
    }
})
