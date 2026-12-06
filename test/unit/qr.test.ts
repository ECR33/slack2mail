import { describe, it, expect } from 'vitest'
import { inflateSync } from 'node:zlib'
import { simpleParser } from 'mailparser'
import jsQR from 'jsqr'
import { qrCid, resolveQrMarkersHtml, resolveQrMarkersText } from '../../shared/utils/html'
import { generateQrPng, qrPngDataUrl } from '../../shared/utils/qr'
import { createRawMessage } from '../../shared/utils/mailutilsr'

/** inflateしたscanline(filter-none RGB)をjsQR用のRGBAピクセルへ変換 */
const rgbToRgba = (raw: Uint8Array, width: number, height: number): Uint8ClampedArray => {
    const stride = width * 3 + 1
    const out = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * stride + 1 + x * 3
            const o = (y * width + x) * 4
            out[o] = raw[i]
            out[o + 1] = raw[i + 1]
            out[o + 2] = raw[i + 2]
            out[o + 3] = 255
        }
    }
    return out
}

/** PNGチャンクからIDATの生圧縮データを取り出す(テスト用簡易パーサ) */
const idatRaw = (png: Uint8Array): Uint8Array => {
    let pos = 8 // signature
    const chunks: Uint8Array[] = []
    while (pos < png.length) {
        const len = new DataView(png.buffer, png.byteOffset + pos).getUint32(0)
        const type = new TextDecoder().decode(png.subarray(pos + 4, pos + 8))
        if (type === 'IDAT') chunks.push(png.subarray(pos + 8, pos + 8 + len))
        pos += 12 + len
    }
    const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let p = 0
    for (const c of chunks) {
        joined.set(c, p)
        p += c.length
    }
    return inflateSync(joined)
}

describe('QR埋込みマーカー(html.ts)', () => {
    it('qrCid: ascii安全・決定論・keyごとに異なる', () => {
        const a = qrCid('氏名')
        expect(a).toMatch(/^qr-[0-9a-f]+$/)
        expect(qrCid('氏名')).toBe(a)
        expect(qrCid('会員番号')).not.toBe(a)
    })

    it('resolveQrMarkersHtml: マーカーをimgに置換、値なしは除去', () => {
        const html = '<p>((( qr:氏名 )))</p>'
        expect(resolveQrMarkersHtml(html, key => `<img src="cid:${qrCid(key)}" alt="QRコード" width="200">`))
            .toBe(`<p><img src="cid:${qrCid('氏名')}" alt="QRコード" width="200"></p>`)
        expect(resolveQrMarkersHtml(html, () => '')).toBe('<p></p>')
        // 通常埋込みマーカーは触らない
        expect(resolveQrMarkersHtml('((( 氏名 )))', () => 'X')).toBe('((( 氏名 )))')
        // qr:は大小文字無視(QR:/Qr:等も解決。key部分はそのまま)
        expect(resolveQrMarkersHtml('((( QR:氏名 )))', key => `[${key}]`)).toBe('[氏名]')
        expect(resolveQrMarkersHtml('((( Qr:氏名 )))', key => `[${key}]`)).toBe('[氏名]')
        expect(qrCid('氏名')).toBe(qrCid('氏名'))
    })

    it('resolveQrMarkersText: 埋込み値の平文に解決、値なしは除去', () => {
        expect(resolveQrMarkersText('ID: ((( qr:id )))', { id: 'abc123' })).toBe('ID: abc123')
        expect(resolveQrMarkersText('ID: ((( qr:id )))', {})).toBe('ID: ')
    })
})

describe('QR PNG生成(qr.ts)', () => {
    it('有効なPNG(署名・300x300・darkピクセルあり)', () => {
        const png = generateQrPng('https://example.org/abc')
        expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
        const ihdr = idatRaw(png) // inflate後
        expect(ihdr.length).toBe((300 * 3 + 1) * 300)
        // dark(黒)ピクセルが存在し、全部白ではない
        let dark = 0
        for (let i = 1; i < ihdr.length; i++) {
            if (ihdr[i] < 128) dark++
        }
        expect(dark).toBeGreaterThan(1000)
    })

    it('日本語UTF-8値も生成できる(Latin-1化しない)', () => {
        const png = generateQrPng('氏名: 田中太郎 https://example.org/x')
        expect(png.length).toBeGreaterThan(1000)
        expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    })

    it('data URI形式でbase64 PNGを含む', () => {
        const url = qrPngDataUrl('abc')
        expect(url.startsWith('data:image/png;base64,')).toBe(true)
    })

    it('生成PNGはjsQRで復号できる(丸ピクセルスタイルでもスキャン可能)', () => {
        const value = 'https://example.org/member/abc123'
        const png = generateQrPng(value, 300)
        const pixels = rgbToRgba(idatRaw(png), 300, 300)
        const result = jsQR(pixels, 300, 300)
        expect(result?.data).toBe(value)
    })

    it('日本語UTF-8値のQRも復号できる', () => {
        const value = '氏名: 田中太郎'
        const png = generateQrPng(value, 300)
        const pixels = rgbToRgba(idatRaw(png), 300, 300)
        const result = jsQR(pixels, 300, 300)
        expect(result?.data).toBe(value)
    })
})

describe('QR CID添付のmultipart/related(MailComposer)', () => {
    it('QRマーカー解決後のhtmlとQR PNG添付がcid対応する', async () => {
        const png = generateQrPng('https://example.org/member/abc')
        const cid = qrCid('会員url')
        const html = resolveQrMarkersHtml('<p>((( qr:会員url )))</p>', () =>
            `<img src="cid:${cid}" alt="QRコード" width="200">`)
        const raw = await createRawMessage({
            from: '"sender" <sender@example.com>',
            to: 'user@example.com',
            subject: 'QRテスト',
            text: '平文',
            html,
            replyTo: 'sender@example.com',
            attachments: [{ filename: 'qr.png', content: Buffer.from(png), contentType: 'image/png', cid }]
        })
        const rawText = raw.toString()
        expect(rawText).toContain('multipart/related')
        expect(rawText).toContain(`Content-ID: <${cid}>`)
        const parsed = await simpleParser(raw)
        expect(parsed.attachments?.[0]?.contentId).toBe(`<${cid}>`)
    })
})
