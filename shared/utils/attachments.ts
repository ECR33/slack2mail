/**
 * メール添付ファイルのメタデータとStorage保存の共通定義
 *
 * 本体は Supabase Storage の私密バケット(ATTACHMENT_BUCKET)に保存する。
 * emails.attachments(jsonb)には AttachmentMeta の配列のみを保持する。
 *
 * 無料プラン前提の上限:
 * - Supabase Storage 合計1GB / SMTPの添付上限(多くのサーバで~25MB)を考慮し、
 *   1ファイル10MB・メール1通合計20MB・10個までとする。
 * - 送信タスク(Oracle Cloud Free)はメール単位で添付Bufferをメモリに読む。
 *   合計20MB上限により1通あたりのメモリ使用量は抑えられる。
 */

/** Storageバケット名(私密。サーバ側のservice_roleのみが読み書きする) */
export const ATTACHMENT_BUCKET = 'slack2mail-attachments'

/** 1ファイルのサイズ上限(bytes) */
export const MAX_ATTACHMENT_FILE_BYTES = 10 * 1024 * 1024

/** 1メールの添付合計サイズ上限(bytes) */
export const MAX_ATTACHMENT_TOTAL_BYTES = 20 * 1024 * 1024

/** 1メールの添付個数上限 */
export const MAX_ATTACHMENT_COUNT = 10

/** emails.attachments(jsonb)に保存する1添付のメタデータ */
export type AttachmentMeta = {
    id: string          // ulid
    path: string        // Storage内のパス
    filename: string    // 表示・メールヘッダ用のファイル名
    mimetype: string
    size: number        // bytes
    uploaded_at: string // ISO
    /** HTML本文に埋める画像(true)。送信時はmultipart/relatedのCIDパートになる */
    inline?: boolean
}

/**
 * emails.attachments(jsonb)からAttachmentMeta配列を安全に抽出する。
 * null・配列以外・不完全な要素は除外する。
 */
export const parseAttachmentMetas = (value: unknown): AttachmentMeta[] => {
    if (!Array.isArray(value)) return []
    return value.filter(v =>
        v && typeof v === 'object' &&
        typeof (v as AttachmentMeta).id === 'string' &&
        typeof (v as AttachmentMeta).path === 'string' &&
        typeof (v as AttachmentMeta).filename === 'string' &&
        typeof (v as AttachmentMeta).size === 'number'
    ) as AttachmentMeta[]
}

/**
 * ファイル名をサニタイズする(パス区切り・改行を除き、120文字に制限)
 */
export const sanitizeFilename = (name: string): string => {
    const base = name.split('/').pop() ?? 'attachment'
    return base.replace(/[\r\n\t]/g, '_').slice(0, 120) || 'attachment'
}

/** サイズの人間可読表示(Slack・Web表示用) */
export const formatSize = (bytes: number): string => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Storageオブジェクトのパス。テナント/メール/添付IDで分離する */
export const storagePath = (tenantId: string, emailId: string, attachmentId: string): string => {
    return `${tenantId}/${emailId}/${attachmentId}`
}

/** 添付メタデータ配列の合計サイズ */
export const attachmentTotalSize = (metas: AttachmentMeta[]): number => {
    return metas.reduce((sum, m) => sum + (m.size ?? 0), 0)
}
