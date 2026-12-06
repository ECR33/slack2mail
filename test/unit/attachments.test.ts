import { describe, it, expect } from 'vitest'
import { simpleParser } from 'mailparser'
import {
    parseAttachmentMetas, sanitizeFilename, formatSize, storagePath, attachmentTotalSize
} from '../../shared/utils/attachments'
import { createRawMessage, getMessageId } from '../../shared/utils/mailutilsr'

describe('添付メタデータ', () => {
    it('parseAttachmentMetas: null・配列以外は空配列', () => {
        expect(parseAttachmentMetas(null)).toEqual([])
        expect(parseAttachmentMetas(undefined)).toEqual([])
        expect(parseAttachmentMetas('buffer-like')).toEqual([])
        expect(parseAttachmentMetas({})).toEqual([])
    })

    it('parseAttachmentMetas: 正規のメタデータを通す、不完全要素を除外', () => {
        const good = { id: '01ABC', path: 't1/e1/01ABC', filename: 'a.pdf', mimetype: 'application/pdf', size: 100, uploaded_at: '2026-12-05T00:00:00Z' }
        expect(parseAttachmentMetas([good])).toEqual([good])
        expect(parseAttachmentMetas([good, { id: 'x' }, null, { path: 'p', filename: 'f', size: 'big' }])).toEqual([good])
    })

    it('parseAttachmentMetas: inline(本文画像)フラグを保持する', () => {
        const img = { id: '01IMG', path: 't1/e1/01IMG', filename: 'photo.png', mimetype: 'image/png', size: 500, uploaded_at: '2026-12-06T00:00:00Z', inline: true }
        expect(parseAttachmentMetas([img])).toEqual([img])
        expect(parseAttachmentMetas([img])[0].inline).toBe(true)
        expect(parseAttachmentMetas([{ id: '01A', path: 'p', filename: 'f', mimetype: 'application/pdf', size: 1, uploaded_at: '' }])[0].inline).toBeUndefined()
    })

    it('sanitizeFilename: パス区切り・改行を除去', () => {
        expect(sanitizeFilename('folder/a b.pdf')).toBe('a b.pdf')
        expect(sanitizeFilename('a\r\nb')).toBe('a__b')
        expect(sanitizeFilename('')).toBe('attachment')
        expect(sanitizeFilename('x'.repeat(200)).length).toBe(120)
    })

    it('formatSize: KB/MB表示', () => {
        expect(formatSize(1024)).toBe('1 KB')
        expect(formatSize(10 * 1024 * 1024)).toBe('10.0 MB')
        expect(formatSize(1536 * 1024)).toBe('1.5 MB')
    })

    it('storagePathと合計サイズ', () => {
        expect(storagePath('t1', 'e1', 'a1')).toBe('t1/e1/a1')
        expect(attachmentTotalSize([{ size: 100 } as any, { size: 200 } as any])).toBe(300)
        expect(attachmentTotalSize([])).toBe(0)
    })
})

describe('添付付きRFC822メッセージ(MailComposer)', () => {
    it('multipart/mixedで添付パートが含まれる', async () => {
        const mailMessage = {
            from: '"sender" <sender@example.com>',
            to: 'user@example.com',
            subject: '添付テスト',
            text: '本文です',
            replyTo: 'sender@example.com',
            attachments: [
                { filename: 'report.pdf', content: Buffer.from('%PDF-1.4 fake'), contentType: 'application/pdf' },
                { filename: 'photo.png', content: Buffer.from('png-bytes'), contentType: 'image/png' }
            ]
        }
        const raw = await createRawMessage(mailMessage)
        const text = raw.toString()

        expect(text).toContain('multipart/mixed')
        expect(text).toContain('filename=report.pdf')
        expect(text).toContain('filename=photo.png')
        expect(text).toContain('application/pdf')
        expect(text).toContain('Content-Disposition: attachment')

        // 本文はbase64エンコードされるためmailparserでデコードして検証する
        const parsed = await simpleParser(raw)
        expect(parsed.text).toContain('本文です')
        expect(parsed.attachments?.length).toBe(2)
        expect(parsed.attachments?.[0]?.filename).toBe('report.pdf')

        const messageId = await getMessageId(raw)
        expect(messageId).not.toEqual('')
    })
})
