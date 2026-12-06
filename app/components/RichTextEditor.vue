<template>
    <!-- .prevent修飾子はhandler前にpreventDefaultするので使わない。
        埋込みチップ(custom type)のdragoverだけpreventDefaultし、drop自体は
        標準挙動(contenteditableの挿入)に任せる。ネイティブ挿入はマウス位置の
        caretに入り、Quillのmutation観察でtext-change→emitされる。
        (自前のinsertText+setFocusは不要。スクロール飛びやネイティブドラッグ
        妨げを防ぐ) -->
    <div ref="editorEl" class="rich-editor" @dragover="onDragOver" @drop="onDrop"></div>
    <!-- 画像(INSERT)選択時に幅変更バーを表示。Quill v2はリサイズUIを廃止したため
        width属性を直接セットし、MutationObserver→text-changeでmodelへ反映する。 -->
    <div v-if="selectedImage" class="image-resize-bar">
        <span class="text-caption text-grey-darken-1 mr-2">画像の幅:</span>
        <v-btn size="x-small" variant="tonal" class="mr-1" @click="applyWidth('25%')">25%</v-btn>
        <v-btn size="x-small" variant="tonal" class="mr-1" @click="applyWidth('50%')">50%</v-btn>
        <v-btn size="x-small" variant="tonal" class="mr-1" @click="applyWidth('100%')">100%</v-btn>
        <v-btn size="x-small" variant="tonal" color="warning" @click="applyWidth(null)">幅をリセット</v-btn>
    </div>
</template>

<script setup lang="ts">
// Quillはブラウザ専用ライブラリなので SSR では import せず、onMounted で動的 import する。
// 統合はマウント+innerHTML/getText のみ(第三方のVueラッパーは使わない)。
import type Quill from 'quill'
import { EMBED_DRAG_TYPE, urlsToCidImages, attachmentDownloadUrl } from '#shared/utils/html'

const props = defineProps<{
    modelValue?: string | null
    tenantId?: string
    emailId?: string
}>()

const emit = defineEmits<{
    'update:modelValue': [html: string]
    'update:plainText': [text: string]
}>()

const editorEl = ref<HTMLDivElement | null>(null)
let quill: Quill | null = null

// 選択されている画像のimg要素(幅変更バー用)。Quill v2にリサイズUIは無いため
// width属性を直接DOMにセットする(MutationObserverがblotへ同期しtext-change発火)。
const selectedImage = ref<HTMLImageElement | null>(null)

const applyWidth = (v: string | null) => {
    if (!selectedImage.value) return
    if (v) selectedImage.value.setAttribute('width', v)
    else selectedImage.value.removeAttribute('width')
}

// cid: URLはブラウザで解決できない(ERR_UNKNOWN_URL_SCHEME)ため、表示DOMだけ
// ダウンロードAPIのURLへパッチする。正HTML(modelValue・保存・送信)はcid:のまま。
// 注: img srcのスキーム判定はQuillのformats/image上書き(CidImage)が通す。
const patchImages = () => {
    if (!quill || !props.emailId) return
    quill.root.querySelectorAll('img[src^="cid:"]').forEach(img => {
        img.setAttribute('src', attachmentDownloadUrl(props.tenantId ?? '', props.emailId ?? '', img.getAttribute('src')!.slice(4)))
    })
}

onMounted(async () => {
    if (!editorEl.value) return
    const { default: QuillClass } = await import('quill')
    await import('quill/dist/quill.snow.css')

    // cid: 画像(本文埋め込み画像)を通すためのImageフォーマット上書き。
    // Quill純正のsanitizeはhttp/https/dataしか通さず、matchも拡張子/base64のみ。
    const BaseImage = QuillClass.import('formats/image') as any
    class CidImage extends BaseImage {
        static sanitize(url: string) {
            if (/^cid:[A-Za-z0-9_-]+$/.test(url)) return url
            return BaseImage.sanitize(url)
        }
        static match(url: string) {
            return BaseImage.match(url) || /^cid:[A-Za-z0-9_-]+$/.test(url)
        }
    }
    QuillClass.register('formats/image', CidImage, true)

    quill = new QuillClass(editorEl.value, {
        theme: 'snow',
        modules: {
            toolbar: [
                [{ header: [1, 2, 3, false] }],
                ['bold', 'italic', 'underline', 'strike'],
                // listはボタン形式(icons.list.ordered/bulletが存在)。select形式にしない
                [{ list: 'ordered' }, { list: 'bullet' }],
                // alignは必ず空配列: Quillがデフォルト([false,'center','right','justify'])で
                // fillし、icons.alignは左を''キーとする。['left',...]指定は
                // icons.align['left']がundefinedになり「undefined」表示になる(v2の罠)
                [{ align: [] }],
                [{ color: [] }],
                ['link', 'clean'],
                // 画像ボタンは意図的に無し(base64画像はサイズ爆発。添付ファイルで代替)
            ]
        }
    })

    if (props.modelValue) {
        // dangerouslyPasteHTML は script等を除去してペーストする
        quill.clipboard.dangerouslyPasteHTML(props.modelValue)
        patchImages()
    }

    quill.on('text-change', () => {
        patchImages()
        emit('update:modelValue', urlsToCidImages(quill?.root.innerHTML ?? ''))
        emit('update:plainText', quill?.getText() ?? '')
    })

    // 画像embedの選択/非選択で幅変更バーを出し分けする。
    quill.on('selection-change', (range: { index?: number } | null) => {
        if (!range || !quill) {
            selectedImage.value = null
            return
        }
        const leaf = quill.getLeaf(range.index ?? 0)[0] as { domNode?: HTMLElement } | null
        selectedImage.value = leaf?.domNode?.tagName === 'IMG' ? (leaf.domNode as HTMLImageElement) : null
    })
})

watch(() => props.modelValue, (v) => {
    if (!quill) return
    // DOMには表示URLが入っているので正形式(cid:)に正規化して比較する。
    // パースは正のcid:で行い、DOMパッチ(patchImages)が表示URL化する。
    if (v && urlsToCidImages(quill.root.innerHTML) !== v) {
        selectedImage.value = null // 再ペーストで旧img要素は無効
        quill.clipboard.dangerouslyPasteHTML(v)
        patchImages()
    }
})

// 埋込み文字チップ(custom type)のdragoverだけ許可する。
// dropは自前処理: Chromeはcontenteditableへの標準ドロップ挿入もQuillが
// 横取りするため、マウス位置のDOM caretをQuill選択に写してinsertTextする。
// setFocusしない(スクロール飛び防止)。
const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes(EMBED_DRAG_TYPE)) e.preventDefault()
}

const onDrop = (e: DragEvent) => {
    const marker = e.dataTransfer?.getData(EMBED_DRAG_TYPE)
    if (!marker || !quill) return
    e.preventDefault()

    let index: number | null = null
    const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY)
    if (caret && editorEl.value?.contains(caret.startContainer)) {
        const selection = window.getSelection()
        if (selection) {
            selection.setBaseAndExtent(caret.startContainer, caret.startOffset, caret.startContainer, caret.startOffset)
            index = quill.getSelection()?.index ?? null
        }
    }
    if (index == null) index = Math.max(0, (quill.getLength() ?? 1) - 1)

    quill.insertText(index, marker, 'user')
}

// カーソル位置(選択がなければ末尾)にHTML(例: <img src="cid:...">)を挿入する。
// Quill v2にsetFocusは無い(v1からの削除)。focusしない(スクロール飛び防止)。
const insertHtml = (html: string) => {
    if (!quill) return
    const sel = quill.getSelection()
    const index = sel?.index ?? Math.max(0, (quill.getLength() ?? 1) - 1)
    quill.clipboard.dangerouslyPasteHTML(index, html)
}

defineExpose({ insertHtml })

onBeforeUnmount(() => {
    quill = null
})
</script>

<style scoped>
/* ラッパー(div自体がQuillの.ql-containerになる)に確定heightを与える。
   height:auto + :deep(.ql-container){min-height} はscoped选择器が自分自身に
   効かず、%heightの親自動解決で下端がレイアウト高さを超えて重なる。
   固定heightにより.v-colのフロウ高さが確定し、下の項目(埋込み文字等)と
   重ならない。編集領域はcore.cssのoverflow-y:autoでスクロール。
   toolbarはラッパーの sibling(直前に挿入)なのでフロウ高さには別枠で含まれる。 */
.rich-editor {
    position: relative;
    margin-bottom: 12px;
    height: 340px;
}

.rich-editor :deep(.ql-editor) {
    font-size: 0.9rem;
}

.image-resize-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    margin: 4px 0 12px;
}
</style>
