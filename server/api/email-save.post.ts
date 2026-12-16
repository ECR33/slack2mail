/**
 * POST /api/email-save
 *
 * Web UIからメールを保存する(件名・本文・イベント・宛先条件・送信予定・確認者数)。
 * 内容変更のため承認はリセットされる(Slackモーダルのview_submissionと同じ挙動)。
 * 保存後、Slack承認スレッドを再描画する。
 */
import { DateTime } from 'luxon'
import { requireEmailAccess } from '../utils/email-access'
import { syncEmailSlackMessage } from '#shared/utils/slack'
import { getTargetCount } from '#shared/utils/supabase'
import { normalizeQuillHtml, MAX_HTML_CHARS } from '#shared/utils/html'

export default defineEventHandler(async event => {
    const body = await readBody(event)
    const tenantId = body?.tenant_id ?? ''
    const emailId = body?.email_id ?? ''
    const subject = typeof body?.subject === 'string' ? body.subject : ''
    const text = typeof body?.body === 'string' ? body.body : ''
    const eventName = typeof body?.event_name === 'string' ? body.event_name : ''
    if (!subject.trim()) throw createError({ statusCode: 400, message: '件名が必要です' })
    if (!text.trim()) throw createError({ statusCode: 400, message: '本文(Slack表示・fallback用テキスト)が必要です' })
    if (!eventName.trim()) throw createError({ statusCode: 400, message: 'イベントを選択してください' })

    // HTML本文: Quill出力をインラインstyleへ正規化して保存。null/空はテキストのみメール
    let html: string | null = null
    if (typeof body?.html === 'string' && body.html.trim()) {
        html = normalizeQuillHtml(body.html)
        if (html.length > MAX_HTML_CHARS) {
            throw createError({ statusCode: 400, message: `HTML本文が長すぎます(${MAX_HTML_CHARS}文字まで)` })
        }
    }

    // event_filter: [{column_name, column_value}] に正規化(不正要素は除外)
    const filter = Array.isArray(body?.event_filter)
        ? body.event_filter.filter(f => f && typeof f.column_name === 'string' && typeof f.column_value === 'string')
        : []
    const filterMode = body?.filter_mode === 'or' ? 'or' : 'and'

    // schedule: ISO文字列またはnull('自動設定'はnull。承認時にSlack確認で+5分設定される)
    let schedule: string | null = null
    if (body?.schedule) {
        const parsed = DateTime.fromISO(String(body.schedule))
        if (!parsed.isValid) throw createError({ statusCode: 400, message: '送信日時が不正です' })
        schedule = parsed.toISO()
    }

    // approval_border: 1..5(Slackモーダルの選択肢と同じ)
    const approvalBorder = Number(body?.approval_border ?? 3)
    if (!Number.isInteger(approvalBorder) || approvalBorder < 1 || approvalBorder > 5) {
        throw createError({ statusCode: 400, message: '確認者数は1〜5の整数です' })
    }

    const { user, email, userClient, adminClient } = await requireEmailAccess(event, tenantId, emailId, true)

    // 承認リセット(Slackモーダルのview_submissionと同じ挙動)
    // edited_byはSlackメンション表示用(<@id>)なのでWeb操作では変更しない(Supabase UUIDは使えない)
    const { data: updated, error } = await userClient
        .from('emails')
        .update({
            subject,
            body: text,
            html,
            event_name: eventName,
            event_filter: filter,
            filter_mode: filterMode,
            schedule,
            approval_border: approvalBorder,
            status: 'pending',
            approval_count: 0,
            approved_by: [],
            edited_at: DateTime.now().toISO()
        })
        .eq('tenant_id', tenantId)
        .eq('email_id', emailId)
        .select()
        .maybeSingle()
    if (error || !updated) {
        console.error('email-save: 保存失敗', error?.message, emailId)
        throw createError({ statusCode: 500, message: 'メールの保存に失敗しました' })
    }

    // Slack承認スレッドを再描画(件数も再計算して表示。失敗しても保存自体は成功済み)
    const appUrl = useRuntimeConfig(event).public.appUrl as string
    let targetCount: number | null = null
    try {
        targetCount = await getTargetCount(tenantId, eventName, filter, filterMode, adminClient, { subject, body: text, html })
    } catch (e) {
        console.warn('email-save: 対象件数計算失敗(表示なしで続行)', e)
    }
    await syncEmailSlackMessage(updated as any, adminClient, appUrl, targetCount)

    return updated
})
