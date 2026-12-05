import { serverSupabaseUser, serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import type { SupabaseClient, Database } from '~/types/database.types'
import type { Email } from '~~/shared/types'

/** 編集可能なステータス(Web UI・Slack共通。sent/sendingは編集不可) */
export const EDITABLE_STATUSES = ['pending', 'approved', 'aborted']

/**
 * Web UIからのメール操作の共通認証:
 * 1. ログイン確認
 * 2. テナント会員確認(RLS)
 * 3. メール取得(テナント所属確認)と編集可否判定
 * @param event
 * @param tenantId テナントuuid文字列
 * @param emailId
 * @param editable 編集可能なステータスを要求するか(falseなら閲覧のみ)
 * @returns user, email, userClient(RLS), adminClient(service_role, Storage用)
 */
export const requireEmailAccess = async (
    event: any,
    tenantId: string,
    emailId: string,
    editable = true
): Promise<{ user: any; email: Email; userClient: SupabaseClient<Database>; adminClient: SupabaseClient<Database> }> => {
    const user = await serverSupabaseUser(event)
    if (!user) throw createError({ statusCode: 401, message: 'ログインが必要です' })

    if (!tenantId || !emailId) {
        throw createError({ statusCode: 400, message: 'tenant_id, email_idが必要です' })
    }

    const userClient = await serverSupabaseClient<Database>(event)

    // RLSにより会員の行のみ取得できる(会員でなければ0件)
    const { data: membership, error: membershipError } = await userClient
        .from('tenant_users')
        .select('tenant_id')
        .eq('tenant_id', tenantId)
        .maybeSingle()
    if (membershipError || !membership) {
        throw createError({ statusCode: 403, message: 'このテナントの会員ではありません' })
    }

    const { data: email, error } = await userClient
        .from('emails')
        .select()
        .eq('tenant_id', tenantId)
        .eq('email_id', emailId)
        .maybeSingle()
    if (error) {
        console.error('requireEmailAccess: メール取得失敗', error.message, emailId)
        throw createError({ statusCode: 500, message: 'メールの取得に失敗しました' })
    }
    if (!email) throw createError({ statusCode: 404, message: 'メールが見つかりません' })
    if (editable && !EDITABLE_STATUSES.includes(email.status)) {
        throw createError({ statusCode: 400, message: `ステータス '${email.status}' では編集できません` })
    }

    const adminClient = serverSupabaseServiceRole<Database>(event)
    return { user, email: email as Email, userClient, adminClient }
}

/**
 * テナント会員確認のみ(メールレコード不要)。件数・プレビュー表示用。
 */
export const requireTenantMembership = async (
    event: any,
    tenantId: string
): Promise<{ user: any; adminClient: SupabaseClient<Database> }> => {
    const user = await serverSupabaseUser(event)
    if (!user) throw createError({ statusCode: 401, message: 'ログインが必要です' })
    if (!tenantId) throw createError({ statusCode: 400, message: 'tenant_idが必要です' })

    const userClient = await serverSupabaseClient<Database>(event)
    const { data: membership, error: membershipError } = await userClient
        .from('tenant_users')
        .select('tenant_id')
        .eq('tenant_id', tenantId)
        .maybeSingle()
    if (membershipError || !membership) {
        throw createError({ statusCode: 403, message: 'このテナントの会員ではありません' })
    }

    const adminClient = serverSupabaseServiceRole<Database>(event)
    return { user, adminClient }
}
