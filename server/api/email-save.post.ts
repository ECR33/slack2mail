/**
 * POST /api/email-save
 *
 * Web UIからメールの件名・本文を保存する。
 * 内容変更のため承認はリセットされる(Slackモーダルのview_submissionと同じ挙動)。
 * 宛先条件・送信予定・確認者数の変更はSlackモーダル側で行う(ここでは変更しない)。
 * 保存後、Slack承認スレッドを再描画する。
 */
import { DateTime } from 'luxon'
import { requireEmailAccess } from '../utils/email-access'
import { syncEmailSlackMessage } from '#shared/utils/slack'

export default defineEventHandler(async event => {
    const body = await readBody(event)
    const tenantId = body?.tenant_id ?? ''
    const emailId = body?.email_id ?? ''
    const subject = typeof body?.subject === 'string' ? body.subject : ''
    const text = typeof body?.body === 'string' ? body.body : ''
    if (!subject.trim()) throw createError({ statusCode: 400, message: '件名が必要です' })
    if (!text.trim()) throw createError({ statusCode: 400, message: '本文が必要です' })

    const { user, email, userClient, adminClient } = await requireEmailAccess(event, tenantId, emailId, true)

    // 承認リセット(Slackモーダルのview_submissionと同じ挙動)
    // edited_byはSlackメンション表示用(<@id>)なのでWeb操作では変更しない(Supabase UUIDは使えない)
    const { data: updated, error } = await userClient
        .from('emails')
        .update({
            subject,
            body: text,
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

    // Slack承認スレッドを再描画(失敗しても保存自体は成功済み)
    const appUrl = useRuntimeConfig(event).public.appUrl as string
    await syncEmailSlackMessage(updated as any, adminClient, appUrl)

    return updated
})
