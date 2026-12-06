/**
 * QRコード画像(PNG)生成。送信タスク(CID添付)とプレビュー(data URI)共用。
 *
 * アプリ共有画面(appshareのnuxt-qrcode)のスタイルを再現する:
 * inner pixel=circle, marker(finder)=rounded, radius=1, 黒/白。
 * メールクライアントはSVG(Gmail/Outlook非表示)を受けけないため、
 * 純JS(qrcode-generator)のモ行列をピクセル描画(4x4サブピxel AA)してPNG化する。
 *
 * サーバ専用: node:zlibを使うためクライアントコードからimportしないこと。
 */
import { deflateSync } from 'node:zlib'
import qrcode from 'qrcode-generator'
import { qrCid } from './html'

// qrCidの再exportはしない(html.tsが正。nitroのduplicated imports警告防止)

// qrcode-generatorの既定stringToBytesはLatin-1(charCodeAt & 0xff)。
// 埋込み値(日本語等)はUTF-8バイトでエンコードするため上書きする。
const utf8StringToBytes = (s: string): number[] => Array.from(new TextEncoder().encode(s))
qrcode.stringToBytes = utf8StringToBytes

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

const CRC_TABLE = (() => {
    const t = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
        let c = n
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
        t[n] = c
    }
    return t
})()

const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff
    for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
}

const pngChunk = (type: string, data: Uint8Array): Uint8Array => {
    // Uint8Array.set(string)は各文字をNaN→0に変換するためcharCode変換が必須
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
}

/** RGB(不白黒グラデーション可)のPNGをfilter-noneで_encode_する */
const encodePng = (width: number, height: number, rgb: Uint8Array): Uint8Array => {
    const stride = width * 3 + 1
    const raw = new Uint8Array(stride * height)
    for (let y = 0; y < height; y++) {
        raw[y * stride] = 0 // filter: none
        raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * stride + 1)
    }
    const ihdr = new Uint8Array(13)
    const view = new DataView(ihdr.buffer)
    view.setUint32(0, width)
    view.setUint32(4, height)
    ihdr[8] = 8 // bit depth
    ihdr[9] = 2 // colorType: RGB
    const parts = [
        PNG_SIG,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', new Uint8Array(0))
    ]
    const total = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(total)
    let pos = 0
    for (const p of parts) {
        out.set(p, pos)
        pos += p.length
    }
    return out
}

/** 角丸矩形の内部判定(半径rのcornerは円弧) */
const inRoundedRect = (px: number, py: number, x: number, y: number, w: number, h: number, r: number): boolean => {
    if (px < x || px > x + w || py < y || py > y + h) return false
    const inCornerX = px < x + r || px > x + w - r
    const inCornerY = py < y + r || py > y + h - r
    if (!inCornerX || !inCornerY) return true
    const cx = px < x + r ? x + r : x + w - r
    const cy = py < y + r ? y + r : y + h - r
    const dx = px - cx
    const dy = py - cy
    return dx * dx + dy * dy <= r * r
}

const SUB = 4 // 4x4サブピクセルサンプリング(アンチエイリアス)

/**
 * QRコードPNGを生成する(白背景・黒前景、quiet zone 4モジュール)。
 * widthPxは正方形の1辺。返回はPNGバイト列(nodemailer添付contentにそのまま渡せる)。
 */
export const generateQrPng = (data: string, widthPx = 300): Uint8Array => {
    const qr = qrcode(0, 'M')
    qr.addData(data)
    qr.make()
    const count = qr.getModuleCount()
    const margin = 4
    const total = count + margin * 2
    const cell = widthPx / total
    const cov = new Float32Array(widthPx * widthPx)

    // 図形のcoverage(0..1)をbbox範囲のピクセルへ加算する
    const addCoverage = (x0: number, x1: number, y0: number, y1: number, test: (px: number, py: number) => boolean) => {
        for (let y = Math.max(0, Math.floor(y0)); y < Math.min(widthPx, Math.ceil(y1)); y++) {
            for (let x = Math.max(0, Math.floor(x0)); x < Math.min(widthPx, Math.ceil(x1)); x++) {
                let hit = 0
                for (let sy = 0; sy < SUB; sy++) {
                    const py = y + (sy + 0.5) / SUB
                    for (let sx = 0; sx < SUB; sx++) {
                        if (test(x + (sx + 0.5) / SUB, py)) hit++
                    }
                }
                if (hit > 0) cov[y * widthPx + x] += hit / (SUB * SUB)
            }
        }
    }
    const addCircle = (cx: number, cy: number, r: number) =>
        addCoverage(cx - r, cx + r, cy - r, cy + r, (px, py) => {
            const dx = px - cx
            const dy = py - cy
            return dx * dx + dy * dy <= r * r
        })
    const addRoundedRect = (x: number, y: number, w: number, h: number, r: number) =>
        addCoverage(x, x + w, y, y + h, (px, py) => inRoundedRect(px, py, x, y, w, h, r))

    // finder(7x7): 外側角丸(r=2cell) - 内側穴(1cell inset, r=cell) = 幅1cellのリング + 中心3x3角丸
    const finder = (row0: number, col0: number) => {
        const x = (col0 + margin) * cell
        const y = (row0 + margin) * cell
        addCoverage(x, x + 7 * cell, y, y + 7 * cell, (px, py) =>
            inRoundedRect(px, py, x, y, 7 * cell, 7 * cell, 2 * cell) &&
            !inRoundedRect(px, py, x + cell, y + cell, 5 * cell, 5 * cell, cell))
        addRoundedRect(x + 2 * cell, y + 2 * cell, 3 * cell, 3 * cell, cell)
    }
    finder(0, 0)
    finder(0, count - 7)
    finder(count - 7, 0)

    // finder領域以外のdarkモジュールは直径cellの円(inner 'circle'スタイル)
    for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
            if (!qr.isDark(r, c)) continue
            if ((r < 7 && c < 7) || (r < 7 && c >= count - 7) || (r >= count - 7 && c < 7)) continue
            addCircle((c + margin + 0.5) * cell, (r + margin + 0.5) * cell, cell / 2)
        }
    }

    const rgb = new Uint8Array(widthPx * widthPx * 3)
    rgb.fill(255) // 白背景
    for (let i = 0; i < cov.length; i++) {
        const shade = Math.round(255 * (1 - Math.min(1, cov[i])))
        rgb[i * 3] = shade
        rgb[i * 3 + 1] = shade
        rgb[i * 3 + 2] = shade
    }
    return encodePng(widthPx, widthPx, rgb)
}

/** プレビュー表示用のdata URI(ブラウザはdata URI画像を表示できる) */
export const qrPngDataUrl = (data: string, widthPx = 300): string =>
    `data:image/png;base64,${Buffer.from(generateQrPng(data, widthPx)).toString('base64')}`
