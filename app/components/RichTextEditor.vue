<template>
    <div ref="editorEl" class="rich-editor"></div>
</template>

<script setup lang="ts">
// Quillはブラウザ専用ライブラリなので SSR では import せず、onMounted で動的 import する。
// 統合はマウント+innerHTML/getText のみ(第三方のVueラッパーは使わない)。
import type Quill from 'quill'

const props = defineProps<{
    modelValue?: string | null
}>()

const emit = defineEmits<{
    'update:modelValue': [html: string]
    'update:plainText': [text: string]
}>()

const editorEl = ref<HTMLDivElement | null>(null)
let quill: Quill | null = null

onMounted(async () => {
    if (!editorEl.value) return
    const { default: QuillClass } = await import('quill')
    await import('quill/dist/quill.snow.css')

    quill = new QuillClass(editorEl.value, {
        theme: 'snow',
        modules: {
            toolbar: [
                [{ header: [1, 2, 3, false] }],
                ['bold', 'italic', 'underline', 'strike'],
                [{ list: 'ordered' }, { list: 'bullet' }],
                [{ align: ['left', 'center', 'right'] }],
                [{ color: [] }],
                ['link', 'clean'],
                // 画像ボタンは意図的に無し(base64画像はサイズ爆発。添付ファイルで代替)
            ]
        }
    })

    if (props.modelValue) {
        // dangerouslyPasteHTML は script等を除去してペーストする
        quill.clipboard.dangerouslyPasteHTML(props.modelValue)
    }

    quill.on('text-change', () => {
        emit('update:modelValue', quill?.root.innerHTML ?? '')
        emit('update:plainText', quill?.getText() ?? '')
    })
})

watch(() => props.modelValue, (v) => {
    if (!quill) return
    if (v && quill.root.innerHTML !== v) {
        quill.clipboard.dangerouslyPasteHTML(v)
    }
})

onBeforeUnmount(() => {
    quill = null
})
</script>

<style scoped>
.rich-editor :deep(.ql-container) {
    min-height: 280px;
    font-size: 0.9rem;
}

.rich-editor :deep(.ql-editor) {
    min-height: 240px;
}

.rich-editor :deep(.ql-toolbar) {
    border-radius: 6px 6px 0 0;
}
</style>
