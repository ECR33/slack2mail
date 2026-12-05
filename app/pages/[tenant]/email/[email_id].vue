<template>
    <v-container>
        <v-alert v-if="message" :type="messageType" class="mb-4">{{ message }}</v-alert>

        <div v-if="!email">
            <v-row>
                <v-col cols="12">
                    <h2>メール編集</h2>
                    <p v-if="loading">読み込み中...</p>
                    <p v-else>メールが見つかりませんでした。</p>
                </v-col>
            </v-row>
        </div>

        <v-row v-else>
            <v-col cols="12">
                <h2>
                    メール編集
                    <v-chip class="ml-2" :color="statusColor" size="small">{{ email.status }}</v-chip>
                </h2>
                <div class="text-sm-grey-darken-2 mb-4">
                    イベント: {{ email.event_name || '-' }} / 作成者: {{ email.created_by }}
                    <div v-if="email.schedule">送信予定: {{ formatDate(email.schedule) }}</div>
                    <div>確認者数条件: {{ email.approval_border }}人(現在 {{ email.approval_count }}人)</div>
                    <div v-if="email.num_of_target">送信対象: {{ email.num_of_target }}人</div>
                </div>
            </v-col>

            <v-col cols="12">
                <v-text-field v-model="subject" label="件名" :disabled="!editable" variant="outlined" />
                <v-textarea v-model="bodyText" label="本文" :rows="12" :disabled="!editable" variant="outlined" />
                <p class="text-caption text-grey-darken-1">
                    宛先条件・送信日時・確認者数の変更はSlackモーダル(「編集」ボタン)で行ってください。
                </p>
            </v-col>

            <v-col cols="12">
                <h3>添付ファイル({{ attachments.length }}個)</h3>
                <p class="text-caption text-grey-darken-1">
                    上限: 1ファイル {{ formatSize(MAX_ATTACHMENT_FILE_BYTES) }} / 合計 {{ formatSize(MAX_ATTACHMENT_TOTAL_BYTES) }} / {{ MAX_ATTACHMENT_COUNT }}個まで
                </p>
                <v-list v-if="attachments.length > 0" density="compact">
                    <v-list-item v-for="a in attachments" :key="a.id">
                        <template v-slot:prepend>
                            <v-icon icon="mdi-paperclip" />
                        </template>
                        <v-list-item-title>{{ a.filename }}</v-list-item-title>
                        <v-list-item-subtitle>{{ formatSize(a.size) }} / {{ a.mimetype }}</v-list-item-subtitle>
                        <template v-slot:append>
                            <v-btn :href="downloadUrl(a.id)" size="small" variant="text" icon="mdi-download" aria-label="ダウンロード" />
                            <v-btn v-if="editable" size="small" variant="text" icon="mdi-delete" color="error"
                                aria-label="削除" @click="removeAttachment(a.id)" />
                        </template>
                    </v-list-item>
                </v-list>
                <div v-if="editable" class="mt-2">
                    <input ref="fileInput" type="file" style="display: none" @change="uploadAttachment" />
                    <v-btn variant="outlined" prepend-icon="mdi-upload" :loading="uploading" @click="fileInput?.click()">
                        添付を追加
                    </v-btn>
                </div>
            </v-col>

            <v-col cols="12">
                <v-btn v-if="editable" color="primary" :loading="saving" @click="save">
                    保存(承認はリセットされます)
                </v-btn>
                <v-btn v-else disabled>ステータス '{{ email.status }}' は編集できません</v-btn>
            </v-col>
        </v-row>
    </v-container>
</template>

<script setup lang="ts">
import { DateTime } from 'luxon'
import { parseAttachmentMetas, formatSize, MAX_ATTACHMENT_FILE_BYTES, MAX_ATTACHMENT_TOTAL_BYTES, MAX_ATTACHMENT_COUNT, type AttachmentMeta } from '#shared/utils/attachments'
import type { Email } from '~~/shared/types'

const route = useRoute()
const supabase = useSupabaseClient()
const currentTenant = useCurrentTenant()

const tenant_id = currentTenant.value?.tenant_id ?? ''
const email_id = String(route.params.email_id ?? '')

const email = ref<Email | null>(null)
const subject = ref('')
const bodyText = ref('')
const attachments = ref<AttachmentMeta[]>([])
const loading = ref(true)
const saving = ref(false)
const uploading = ref(false)
const message = ref('')
const messageType = ref<'error' | 'success' | 'info'>('info')
const fileInput = ref<HTMLInputElement | null>(null)

const editable = computed(() => !!email.value && ['pending', 'approved', 'aborted'].includes(email.value.status))

const statusColor = computed(() => {
    switch (email.value?.status) {
        case 'pending': return 'orange'
        case 'approved': return 'primary'
        case 'sending': return 'info'
        case 'sent': return 'success'
        case 'aborted': return 'error'
        default: return 'grey'
    }
})

const formatDate = (iso: string) => DateTime.fromISO(iso).toFormat('yyyy/MM/dd HH:mm')

const downloadUrl = (attachmentId: string) =>
    `/api/email-attachments/download?tenant_id=${encodeURIComponent(tenant_id)}&email_id=${encodeURIComponent(email_id)}&attachment_id=${encodeURIComponent(attachmentId)}`

const notify = (text: string, type: 'error' | 'success' | 'info') => {
    message.value = text
    messageType.value = type
}

const load = async () => {
    loading.value = true
    const { data, error } = await supabase
        .from('emails')
        .select()
        .eq('tenant_id', tenant_id)
        .eq('email_id', email_id)
        .maybeSingle()
    if (error) {
        console.error('load email error', error.message)
        email.value = null
    } else {
        email.value = data as Email | null
        subject.value = email.value?.subject ?? ''
        bodyText.value = email.value?.body ?? ''
        attachments.value = parseAttachmentMetas(email.value?.attachments)
    }
    loading.value = false
}

const save = async () => {
    saving.value = true
    try {
        const updated = await $fetch<Email>('/api/email-save', {
            method: 'POST',
            body: { tenant_id, email_id, subject: subject.value, body: bodyText.value }
        })
        email.value = updated
        notify('保存しました。Slackの承認もリセットされました。', 'success')
    } catch (e: any) {
        notify(`保存に失敗しました: ${e?.data?.message ?? e?.message ?? ''}`, 'error')
    } finally {
        saving.value = false
    }
}

const uploadAttachment = async (e: Event) => {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    uploading.value = true
    try {
        const fd = new FormData()
        fd.append('tenant_id', tenant_id)
        fd.append('email_id', email_id)
        fd.append('file', file)
        const res = await $fetch<{ attachments: AttachmentMeta[] }>('/api/email-attachments/upload', {
            method: 'POST',
            body: fd
        })
        attachments.value = res.attachments
        await load() // 承認リセット後のステータスを反映
        notify(`添付 '${file.name}' を追加しました。`, 'success')
    } catch (err: any) {
        notify(`添付の追加に失敗しました: ${err?.data?.message ?? err?.message ?? ''}`, 'error')
    } finally {
        uploading.value = false
        input.value = ''
    }
}

const removeAttachment = async (attachmentId: string) => {
    try {
        const res = await $fetch<{ attachments: AttachmentMeta[] }>('/api/email-attachments/remove', {
            method: 'POST',
            body: { tenant_id, email_id, attachment_id: attachmentId }
        })
        attachments.value = res.attachments
        await load()
        notify('添付を削除しました。', 'success')
    } catch (err: any) {
        notify(`添付の削除に失敗しました: ${err?.data?.message ?? err?.message ?? ''}`, 'error')
    }
}

onMounted(load)
</script>
