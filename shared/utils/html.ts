/**
 * HTMLメール用の共通ヘルパ
 *
 * - htmlEscape: 宛先埋め込み値をHTML本文に差し込むときの最小エスケープ
 * - parseEmbededHtml: parseEmbededのHTML版(置換値をエスケープ)
 * - normalizeQuillHtml: Quill出力をメールクライアント向けにインラインstyleへ正規化
 */

/** HTML特殊文字のエスケープ(& < > ") */
export const htmlEscape = (value: string): string => {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

/**
 * 埋め込み文字列をパースする(HTML版)。
 * テキスト版(parseEmbeded)と同じマーカー構文だが、置換値をHTMLエスケープする。
 * 置換できないマーカーはそのまま表示する(テキスト版と同じ挙動)。
 */
export const parseEmbededHtml = (html: string, vars: any): string => {
    const replace = (_m: string, key: string) =>
        vars[key] !== undefined ? htmlEscape(String(vars[key])) : _m
    return html
        .replace(/\(\(\(\s*(.*?)\s*\)\)\)/g, replace)
        .replace(/（（（\s*(.*?)\s*）））/g, replace)
}

/** Quillのクラス書式をインラインstyleへ変換する(Gmail等はclass/styleブロックを除去するため) */
const qlClassStyles: Record<string, string> = {
    'ql-align-left': 'text-align: left',
    'ql-align-center': 'text-align: center',
    'ql-align-right': 'text-align: right',
    'ql-align-justify': 'text-align: justify',
    'ql-indent-1': 'margin-left: 1em',
    'ql-indent-2': 'margin-left: 2em',
    'ql-indent-3': 'margin-left: 3em',
    'ql-indent-4': 'margin-left: 4em',
    'ql-indent-5': 'margin-left: 5em',
    'ql-indent-6': 'margin-left: 6em',
    'ql-indent-7': 'margin-left: 7em',
    'ql-indent-8': 'margin-left: 8em',
    'ql-strike': 'text-decoration: line-through',
    'ql-underline': 'text-decoration: underline',
}

/**
 * Quill出力(html)をメール-safeに正規化する。
 * - <script>除去(防御的。QuillのdangerouslyPasteHTMLでも除去される)
 * - ql-* クラスをインラインstyleへ変換
 * 制限: 同一要素に既存style(例: color)とql-*クラスが併記された場合、
 * 変換後のstyle属性が重複する(メールクライアントは最初のstyleを優先)。
 * 実用上はQuillのcolorは稀なので許容する。
 */
export const normalizeQuillHtml = (html: string | null | undefined): string => {
    if (!html) return ''
    let out = html.replace(/<script[\s\S]*?<\/script>/gi, '')
    out = out.replace(/class="([^"]*)"/g, (_m, cls: string) => {
        const styles: string[] = []
        const rest: string[] = []
        for (const c of cls.split(/\s+/)) {
            if (!c) continue
            const style = qlClassStyles[c]
            if (style) styles.push(style)
            else rest.push(c)
        }
        if (styles.length === 0) return _m
        const styleAttr = ` style="${styles.join('; ')}"`
        return rest.length > 0 ? `class="${rest.join(' ')}"${styleAttr}` : styleAttr.trimStart()
    })
    // 空class/style属性の掃除
    out = out.replace(/\s*class=""\s*/g, ' ').replace(/\s*style=""\s*/g, ' ')
    return out
}

/** 埋込み文字チップのドラッグ搬送に使うcustom MIME type(ネイティブテキストドラッグと区別する) */
export const EMBED_DRAG_TYPE = 'application/x-s2m-embed'

/** 添付ダウンロードAPIのURL(プレビュー・編集画面の画像表示用) */
export const attachmentDownloadUrl = (tenantId: string, emailId: string, attachmentId: string): string =>
    `/api/email-attachments/download?tenant_id=${encodeURIComponent(tenantId)}&email_id=${encodeURIComponent(emailId)}&attachment_id=${encodeURIComponent(attachmentId)}`

/**
 * 正HTMLのcid:参照をダウンロードURLに置換して表示する(プレビュー・Quill編集画面)。
 * ブラウザはcid:スキームを解決できない(ERR_UNKNOWN_URL_SCHEME)ため表示専用。
 * email_idが無ければそのまま返す。
 */
export const cidImagesToUrls = (html: string, tenantId: string, emailId: string): string => {
    if (!emailId) return html
    return html.replace(/src="cid:([A-Za-z0-9_-]+)"/g, (_m, id: string) =>
        `src="${attachmentDownloadUrl(tenantId, emailId, id)}"`)
}

/** ダウンロードURLのimg srcをcid:参照へ逆変換(表示DOM→正HTMLのシリアライズ) */
export const urlsToCidImages = (html: string): string =>
    html.replace(/src="\/api\/email-attachments\/download\?[^"]*attachment_id=([A-Za-z0-9_-]+)[^"]*"/g,
        (_m, id: string) => `src="cid:${id}"`)

/**
 * QR埋込み文字マーカー(正形式: ((( qr:key )))。keyは空白・括弧を含まない。
 * DB埋込み文字カラム名(Unicode含)に対応する。汎用parseEmbededより先に解決する。
 * `qr:`は大小文字無視(QR:/qR:等でも解決。key部分は大小文字区別のまま)。
 */
export const QR_MARKER_RE = /\(\(\(\s*qr:([^\s()]+?)\s*\)\)\)/gi

/** マーカーkey→cid(Quillのcid:書式[A-Za-z0-9_-]制約のためFNV-1aハッシュでascii化) */
export const qrCid = (key: string): string => {
    let h = 0x811c9dc5
    for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i)
        h = (h * 0x01000193) >>> 0
    }
    return `qr-${h.toString(16)}`
}

/** htmlのQRマーカーをimgFor(key)の結果で置換(値なしは''でマーカー除去) */
export const resolveQrMarkersHtml = (html: string, imgFor: (key: string) => string): string =>
    html.replace(QR_MARKER_RE, (_m, key: string) => imgFor(key))

/** text本文のQRマーカーを埋込み値の平文で置換(QRはテキストで表現できないため値そのもの。値なしは'') */
export const resolveQrMarkersText = (text: string, vars: any): string =>
    text.replace(QR_MARKER_RE, (_m, key: string) =>
        vars?.[key] !== undefined && vars?.[key] !== null ? String(vars[key]) : '')

/**
 * 平文テキストを初回HTML変換する(改行を<br>に、特殊文字をエスケープ)。
 * テキストのみメールをWebでHTML編集に切り替えたとき、見栄え(改行)を維持するための
 * 一度きりの変換用。
 * 段落<p>分割だとメールクライアントのデフォルトpマージンで行間が広がって見栄えが
 * 変わるため、単一<p>内の<br>連結とする(Quillではsoft line breakとして編集され、
 * getText()の改行も保たれる)。
 */
export const plainToHtml = (text: string): string => {
    const lines = text.split(/\r?\n/).map(htmlEscape)
    return `<p>${lines.join('<br>')}</p>`
}

/** HTML本文のサイズ上限(文字数)。Quill編集現実的な範囲+DB負荷考慮(無料プラン) */
export const MAX_HTML_CHARS = 50_000
