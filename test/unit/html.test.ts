import { describe, it, expect } from 'vitest'
import { simpleParser } from 'mailparser'
import { htmlEscape, parseEmbededHtml, normalizeQuillHtml, plainToHtml, cidImagesToUrls, urlsToCidImages } from '../../shared/utils/html'
import { createRawMessage, getMessageId, getTrailerLinkHtml } from '../../shared/utils/mailutilsr'

describe('HTMLメールヘルパ', () => {
    it('htmlEscape: 特殊文字をエスケープ', () => {
        expect(htmlEscape('a<b>c&d"e')).toBe('a&lt;b&gt;c&amp;d&quot;e')
        expect(htmlEscape('plain')).toBe('plain')
    })

    it('parseEmbededHtml: 置換値をエスケープ、未解決マーカーはそのまま', () => {
        expect(parseEmbededHtml('名前: ((( name )))', { name: '<Kento>&"S"' })).toBe('名前: &lt;Kento&gt;&amp;&quot;S&quot;')
        expect(parseEmbededHtml('((( missing )))', {})).toBe('((( missing )))')
        expect(parseEmbededHtml('（（（ name ）））', { name: 'A&B' })).toBe('A&amp;B')
    })

    it('normalizeQuillHtml: qlクラスをインラインstyle化、script除去', () => {
        expect(normalizeQuillHtml('<div class="ql-align-center">x</div>'))
            .toBe('<div style="text-align: center">x</div>')
        expect(normalizeQuillHtml('<span class="ql-strike">y</span>'))
            .toBe('<span style="text-decoration: line-through">y</span>')
        expect(normalizeQuillHtml('<div class="ql-indent-2">z</div>'))
            .toBe('<div style="margin-left: 2em">z</div>')
        expect(normalizeQuillHtml('<script>alert(1)</script><p>ok</p>')).toBe('<p>ok</p>')
        // Quill標準のstrong/emはそのまま
        expect(normalizeQuillHtml('<strong>x</strong>')).toBe('<strong>x</strong>')
        expect(normalizeQuillHtml(null)).toBe('')
        expect(normalizeQuillHtml('')).toBe('')
    })

    it('getTrailerLinkHtml: anchorリンクを含む', () => {
        const t = getTrailerLinkHtml('https://app.example.org', 'abc123')
        expect(t).toContain('<a href="https://app.example.org/received?id=abc123"')
        expect(t).toContain('受信確認')
    })
})

describe('plainToHtml(初回平文→HTML変換)', () => {
    it('改行が<br>で維持され、特殊文字がエスケープされる', () => {
        const html = plainToHtml('一行目\n二行目\n\n三行目')
        expect(html).toBe('<p>一行目<br>二行目<br><br>三行目</p>')

        const escaped = plainToHtml('a < b & c "d"')
        expect(escaped).toBe('<p>a &lt; b &amp; c &quot;d&quot;</p>')
    })
    it('埋込みマーカーは原文のまま残る', () => {
        expect(plainToHtml('(((氏名)))')).toBe('<p>(((氏名)))</p>')
    })
})

describe('cid画像の表示URL変換(編集画面・プレビュー)', () => {
    it('cidImagesToUrls: cid:参照をダウンロードAPI URLに置換する', () => {
        const html = '<p><img src="cid:ABC123" alt="img"></p>'
        const out = cidImagesToUrls(html, 't1', 'e2')
        expect(out).toBe('<p><img src="/api/email-attachments/download?tenant_id=t1&email_id=e2&attachment_id=ABC123" alt="img"></p>')
        // email_idが無ければそのまま(ブラウザはcid:を解決できないが保存形式は維持)
        expect(cidImagesToUrls(html, 't1', '')).toBe(html)
    })

    it('urlsToCidImages: 表示URLをcid:へ逆変換し往復で元に戻る', () => {
        const canonical = '<p><img src="cid:ABC123" alt="img"><img src="cid:DEF-456" alt="x"></p>'
        const display = cidImagesToUrls(canonical, 't1', 'e2')
        expect(urlsToCidImages(display)).toBe(canonical)
        // 通常画像(http)は変えない
        expect(urlsToCidImages('<img src="https://example.org/a.png">')).toBe('<img src="https://example.org/a.png">')
    })
})

describe('HTMLメールRFC822(MailComposer)', () => {
    it('text+htmlでmultipart/alternativeが生成される', async () => {
        const raw = await createRawMessage({
            from: '"sender" <sender@example.com>',
            to: 'user@example.com',
            subject: 'HTMLテスト',
            text: '平文本文',
            html: '<p>HTML本文 <strong>太字</strong></p>',
            replyTo: 'sender@example.com'
        })
        expect(raw.toString()).toContain('multipart/alternative')

        const parsed = await simpleParser(raw)
        expect(parsed.text).toContain('平文本文')
        expect(parsed.html).toContain('<strong>太字</strong>')

        const messageId = await getMessageId(raw)
        expect(messageId).not.toEqual('')
    })

    it('cid付き添付でmultipart/relatedが生成されhtmlのcid参照と対応する', async () => {
        const raw = await createRawMessage({
            from: '"sender" <sender@example.com>',
            to: 'user@example.com',
            subject: 'CID画像テスト',
            text: '平文',
            html: '<p><img src="cid:ABC123" alt="img"></p>',
            replyTo: 'sender@example.com',
            attachments: [{ filename: 'img.png', content: Buffer.from('fake'), contentType: 'image/png', cid: 'ABC123' }]
        })
        const rawText = raw.toString()
        expect(rawText).toContain('multipart/related')
        expect(rawText).toContain('Content-ID: <ABC123>')

        const parsed = await simpleParser(raw)
        // mailparserはrelated添付をhtml内でdata URIに展開して表示する。
        // cid対応はrawのContent-IDとparsed.attachments.contentIdで確認する。
        expect(parsed.attachments?.[0]?.contentId).toBe('<ABC123>')
        expect(parsed.attachments?.[0]?.filename).toBe('img.png')
    })
})
