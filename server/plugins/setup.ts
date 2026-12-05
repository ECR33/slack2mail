import { createClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { ATTACHMENT_BUCKET } from '#shared/utils/attachments'

export default defineNitroPlugin(async nitroApp => {
    const config = useRuntimeConfig()
    console.info('slack2mail: Nuxtサーバが起動しました')
    if (process.env.NODE_ENV != 'production') {
        console.info('Runtime config', config)
        console.info('INTERVAL', process.env.INTERVAL, 'LIMIT', process.env.LIMIT)
        console.info('-0-')
    }

    // 添付ファイル用Storageバケット(私密)。存在すればエラーは無視する。
    const url = process.env.NUXT_SUPABASE_PROJECT_URL ?? ''
    const key = process.env.NUXT_SUPABASE_SERVICE_ROLE ?? ''
    if (url && key) {
        const storageClient = createClient<Database>(url, key)
        const { error } = await storageClient.storage.createBucket(ATTACHMENT_BUCKET, { public: false })
        if (error) {
            if (/already exists/i.test(error.message ?? '')) {
                console.info(`Storage bucket '${ATTACHMENT_BUCKET}' は作成済み`)
            } else {
                console.error('Storageバケット作成失敗', error.message)
            }
        } else {
            console.info(`Storageバケット '${ATTACHMENT_BUCKET}' を作成しました`)
        }
    } else {
        console.warn('NUXT_SUPABASE_PROJECT_URL / NUXT_SUPABASE_SERVICE_ROLE が未設定のためStorageバケットチェックをスキップ')
    }
})