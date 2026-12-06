<template>
    <h1>メール編集 <v-chip class="ml-2" :color="statusColor" size="small">{{ email?.status ?? '読み込み中' }}</v-chip></h1>

    <v-row>
        <v-col>
            <v-expansion-panels>
                <v-expansion-panel title="解説">
                    <template v-slot:text>
                        この画面ではメールの件名・本文・宛先条件・送信予定・確認者数・添付ファイルを編集できます。<br>
                        形式を<b>HTML</b>にするとリッチテキスト(Quill)でHTMLメールを作成できます(Slackでは作れません)。<br>
                        保存すると内容が変わったため<b>承認はリセットされます</b>(Slackの「編集」と同じ動き)。<br>
                        添付ファイルの追加・削除はWebでのみ可能です(SlackモーダルにはアップロードUIがありません)。<br>
                        「プレビュー」は宛先条件に一致する1件のレコードで埋込み文字((( 変数名 )))を解決した結果を表示します。
                    </template>
                </v-expansion-panel>
            </v-expansion-panels>
        </v-col>
    </v-row>

    <v-row>
        <v-col>
            <v-progress-linear :indeterminate="loading"></v-progress-linear>
        </v-col>
    </v-row>

    <div v-if="!email && !loading">
        <v-row>
            <v-col cols="12">メールが見つかりませんでした。</v-col>
        </v-row>
    </div>

    <template v-else-if="email">
        <h3>メール内容</h3>
        <v-row>
            <v-col cols="12">
                <v-text-field v-model="subject" label="件名" placeholder="メールの件名" variant="outlined" density="compact"
                    hide-details :disabled="!editable" />
            </v-col>
            <v-col cols="12" sm="4">
                <v-switch :model-value="format === 'html'" label="HTML形式" hide-details :disabled="!editable"
                    @update:model-value="format = $event ? 'html' : 'text'" />
            </v-col>
            <v-col v-if="format === 'text'" cols="12">
                <v-textarea v-model="bodyText" label="本文" placeholder="メールの本文" variant="outlined" density="compact"
                    hide-details rows="12" :disabled="!editable" :readonly="htmlLocked" @dragover="onBodyDragOver"
                    @drop="onBodyDrop" />
                <template v-if="htmlLocked">
                    <p class="text-caption text-grey-darken-1 mt-1">
                        HTML版の平文表示(ミラー)です。編集はHTMLエディタで行ってください。
                    </p>
                    <v-btn size="small" variant="tonal" color="warning" class="mt-1" :disabled="!editable"
                        @click="discardHtml">HTMLを捨ててテキスト編集に戻す</v-btn>
                </template>
            </v-col>
            <v-col v-else cols="12">
                <RichTextEditor ref="richEditorRef" v-model="htmlContent" :tenant-id="tenant_id" :email-id="email_id"
                    @update:plain-text="plainText = $event" />
                <p class="text-caption text-grey-darken-1">
                    HTML版を作成します。Slackの表示とテキストフォールバックには、この内容の平文が自動で使われます。
                </p>
                <div v-if="editable && inlineImages.length > 0" class="mt-1">
                    <span class="text-caption text-grey-darken-1 mr-2">本文画像(クリックでカーソル位置に挿入):</span>
                    <v-chip v-for="img in inlineImages" :key="img.id" size="x-small" variant="tonal" class="mr-1"
                        @click="insertInlineImage(img)">
                        <v-icon icon="mdi-image" size="x-small" class="mr-1" />{{ img.filename }}
                    </v-chip>
                </div>
            </v-col>
            <v-col v-if="embeddedVarNames.length > 0" cols="12">
                <span class="text-caption text-grey-darken-1 mr-2">埋込み文字(本文やエディタにドラッグして挿入):</span>
                <v-chip v-for="v in embeddedVarNames" :key="v" size="x-small" variant="tonal" class="mr-1"
                    :disabled="!editable" :draggable="true" @dragstart="startEmbedDrag(v, $event)">((( {{ v }}
                    )))</v-chip>
            </v-col>
            <v-col v-if="embeddedVarNames.length > 0" cols="12">
                <span class="text-caption text-grey-darken-1 mr-2">QR埋込み文字(ドラッグで挿入。送信時にそのレコードの値からQRコード画像になります):</span>
                <v-chip v-for="v in embeddedVarNames" :key="'qr-' + v" size="x-small" variant="tonal" class="mr-1"
                    :disabled="!editable" :draggable="true" @dragstart="startQrEmbedDrag(v, $event)">QR((( {{ v }}
                    )))</v-chip>
            </v-col>
        </v-row>

        <h3>宛先条件</h3>
        <v-row>
            <v-col cols="12" sm="4">
                <v-select v-model="eventName" label="イベント" :items="eventNames" variant="outlined" density="compact"
                    hide-details :disabled="!editable" @update:model-value="onEventChange" />
            </v-col>
            <v-col v-if="recipientGroups.length > 0" cols="12" sm="4">
                <v-select v-model="filterMode" label="宛先選択条件" :items="filterModeItems" item-title="name"
                    item-value="value" variant="outlined" density="compact" hide-details :disabled="!editable" />
            </v-col>
            <v-col v-for="group in recipientGroups" :key="group.column_name" cols="12" sm="6">
                <v-select v-model="selectedFilters[group.column_name]" :label="group.column_name"
                    :items="group.column_values.map(v => String(v))" multiple chips variant="outlined" density="compact"
                    hide-details :disabled="!editable" />
            </v-col>
        </v-row>
        <v-row>
            <v-col cols="auto" sm="auto">
                <v-btn variant="tonal" prepend-icon="mdi-account-multiple-outline" :loading="counting"
                    @click="showCount">送信対象件数: {{ targetCount ?? '-' }}</v-btn>
            </v-col>
            <v-col cols="auto" sm="auto">
                <v-btn color="primary" variant="tonal" prepend-icon="mdi-eye-outline" :loading="previewing"
                    @click="openPreview">プレビュー</v-btn>
            </v-col>
        </v-row>

        <v-row class="align-center">
            <v-col cols="12" sm="4">
                <v-select v-model="scheduleMode" label="送信予定" :items="scheduleModeItems" item-title="name"
                    item-value="value" variant="outlined" density="compact" hide-details :disabled="!editable" />
            </v-col>
            <v-col v-if="scheduleMode === 'spec'" cols="12" sm="4">
                <v-text-field v-model="scheduleLocal" label="日時" type="datetime-local" variant="outlined"
                    density="compact" hide-details :disabled="!editable" />
            </v-col>
        </v-row>

        <v-row>
            <v-col cols="12" sm="4">
                <v-select v-model="approvalBorder" label="確認者数" :items="[5, 4, 3, 2, 1]" variant="outlined"
                    density="compact" hide-details :disabled="!editable" />
            </v-col>
        </v-row>

        <v-row>
            <v-col cols="12">
                <p class="text-caption text-grey-darken-1">
                    添付ファイル({{ attachments.length }}個) 上限: 1ファイル {{ formatSize(MAX_ATTACHMENT_FILE_BYTES) }} / 合計 {{
                        formatSize(MAX_ATTACHMENT_TOTAL_BYTES)
                    }} / {{ MAX_ATTACHMENT_COUNT }}個まで
                </p>
                <v-list v-if="attachments.length > 0" density="compact">
                    <v-list-item v-for="a in attachments" :key="a.id">
                        <template v-slot:prepend>
                            <v-icon :icon="a.inline ? 'mdi-image' : 'mdi-paperclip'" />
                        </template>
                        <v-list-item-title>{{ a.filename }}</v-list-item-title>
                        <v-list-item-subtitle>{{ formatSize(a.size) }} / {{ a.mimetype }}{{ a.inline ? ' / 本文画像(CID埋め込み)' : ''
                            }}</v-list-item-subtitle>
                        <template v-slot:append>
                            <v-btn :href="downloadUrl(a.id)" size="small" variant="text" icon="mdi-download"
                                aria-label="ダウンロード" />
                            <v-btn v-if="editable" size="small" variant="text" icon="mdi-delete" color="error"
                                aria-label="削除" @click="removeAttachment(a.id)" />
                        </template>
                    </v-list-item>
                </v-list>
                <div v-if="editable" class="mt-2 d-flex gap-2 flex-wrap">
                    <input ref="fileInput" type="file" style="display: none" @change="uploadAttachment" />
                    <input ref="imageFileInput" type="file" accept="image/*" style="display: none"
                        @change="uploadImage" />
                    <v-btn variant="outlined" prepend-icon="mdi-upload" :loading="uploading"
                        @click="fileInput?.click()">
                        添付を追加
                    </v-btn>
                    <v-btn variant="outlined" prepend-icon="mdi-image-plus" :loading="uploading"
                        @click="imageFileInput?.click()">
                        本文画像を追加(HTML)
                    </v-btn>
                </div>
            </v-col>
        </v-row>
        <v-row>
            <v-col cols="12" sm="auto">
                <v-btn v-if="editable" color="primary" :loading="saving" @click="save">保存</v-btn>
                <v-btn v-else disabled>ステータス '{{ email.status }}' は編集できません</v-btn>
            </v-col>
        </v-row>

        <!-- プレビュー(Slackのプレビューモーダル相当) -->
        <v-dialog max-width="600" v-model="previewDialog">
            <v-card title="メールプレビュー">
                <v-card-text>
                    <div v-if="previewTargetInfo === null" class="mb-3 text-caption">
                        検索条件に一致するレコードがありません(題名と本文はそのまま表示されています)
                    </div>
                    <div v-else-if="previewTargetInfo" class="mb-3 text-caption">
                        検索条件に一致するレコードの例: {{ previewTargetInfo }}
                    </div>
                    <div class="text-subtitle-1 mb-2">{{ previewSubject }}</div>
                    <!-- HTML版はsandbox iframeで表示。sandbox=""(opaque origin)だと
                        画像GETがcross-site扱いでSupabaseセッションcookieが送られず
                        download APIが401になる。allow-same-originのみ許可すれば
                        cookieが送られ画像が表示される(スクリプトはsandbox既定で禁止、
                        normalizeQuillHtmlでもscript除去済み)。 -->
                    <iframe v-if="previewHtml" class="mail-preview-frame" sandbox="allow-same-origin" :srcdoc="previewHtml" />
                    <pre v-else class="mail-preview">{{ previewBody }}</pre>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn @click="previewDialog = false">閉じる</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <v-snackbar-queue ref="snackbarQueue" v-model="snackbarMessages" :total-visible="5" closable></v-snackbar-queue>
    </template>
</template>

<script setup lang="ts">
import { DateTime } from 'luxon'
import { parseAttachmentMetas, formatSize, MAX_ATTACHMENT_FILE_BYTES, MAX_ATTACHMENT_TOTAL_BYTES, MAX_ATTACHMENT_COUNT, type AttachmentMeta } from '#shared/utils/attachments'
import { plainToHtml, EMBED_DRAG_TYPE, htmlEscape } from '#shared/utils/html'
import { getEventNames, getReceipientGroupMenuData, getEmbededVarNames } from '#shared/utils/supabase'
import type { Email } from '~~/shared/types'

const route = useRoute()
const supabase = useSupabaseClient()
const currentTenant = useCurrentTenant()

const tenant_id = currentTenant.value?.tenant_id ?? ''
const email_id = String(route.params.email_id ?? '')

const email = ref<Email | null>(null)
const subject = ref('')
const bodyText = ref('')
const format = ref<'text' | 'html'>('text')
const htmlContent = ref('')
const plainText = ref('')
const eventName = ref('')
const filterMode = ref<'and' | 'or'>('and')
const approvalBorder = ref(3)
const scheduleMode = ref<'auto' | 'spec'>('auto')
const scheduleLocal = ref('')
const selectedFilters = ref<Record<string, string[]>>({})

const eventNames = ref<string[]>([])
const recipientGroups = ref<{ column_name: string; column_values: string[] }[]>([])
const embeddedVarNames = ref<string[]>([])

const attachments = ref<AttachmentMeta[]>([])
const inlineImages = computed(() => attachments.value.filter(a => a.inline))
const loading = ref(true)
const saving = ref(false)
const uploading = ref(false)
const previewing = ref(false)
const counting = ref(false)
const targetCount = ref<number | null>(null)
const previewDialog = ref(false)
const previewSubject = ref('')
const previewBody = ref('')
const previewHtml = ref<string | null>(null)
const previewTargetInfo = ref<string | null | undefined>(undefined)
const fileInput = ref<HTMLInputElement | null>(null)
const imageFileInput = ref<HTMLInputElement | null>(null)
const richEditorRef = ref<{ insertHtml: (html: string) => void } | null>(null)

const snackbarQueue = ref()
const snackbarMessages = ref<{ text: string, color: string }[]>([])

const filterModeItems = [
    { name: 'すべての条件に一致 (AND)', value: 'and' },
    { name: 'いずれかの条件に一致 (OR)', value: 'or' },
]
const scheduleModeItems = [
    { name: '自動設定(確認5分後)', value: 'auto' },
    { name: '指定の日時', value: 'spec' },
]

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

const downloadUrl = (attachmentId: string) =>
    `/api/email-attachments/download?tenant_id=${encodeURIComponent(tenant_id)}&email_id=${encodeURIComponent(email_id)}&attachment_id=${encodeURIComponent(attachmentId)}`

watch(format, (f) => {
    // text→html: HTML未作成なら初回のみ平文→HTML変換。HTMLがあればそのまま維持
    // (HTMLが単一の正。テキスト欄はミラー表示で編集不可)。
    // html→text: Quill平文を本文(ミラー)へ反映。
    if (f === 'html' && !htmlContent.value) htmlContent.value = plainToHtml(bodyText.value)
    if (f === 'text' && plainText.value.trim()) bodyText.value = plainText.value
})

// HTML編集中(HTMLが存在しスイッチoff)はテキスト欄をミラー(read-only)にする。
const htmlLocked = computed(() => format.value === 'text' && !!htmlContent.value)

// HTMLを捨ててテキスト編集に戻る(明示的なルート)。
const discardHtml = () => {
    htmlContent.value = ''
    plainText.value = ''
}

// 埋込み文字チップのドラッグ&ドロップ挿入。
// custom MIME typeで搬送し、ネイティブのテキストドラッグ(スクロール等)と区別する。
// Chromeはtextareaへの標準ドロップ挿入を実装していないため自前挿入(caret位置)。
const startEmbedDrag = (v: string, e: DragEvent) => {
    const marker = `((( ${v} )))`
    e.dataTransfer?.setData(EMBED_DRAG_TYPE, marker)
    e.dataTransfer?.setData('text/plain', marker)
}

// QR埋込み文字マーカー。送信・プレビュー時にレコード値からQR画像へ解決される。
const startQrEmbedDrag = (v: string, e: DragEvent) => {
    const marker = `((( qr:${v} )))`
    e.dataTransfer?.setData(EMBED_DRAG_TYPE, marker)
    e.dataTransfer?.setData('text/plain', marker)
}

const onBodyDragOver = (e: DragEvent) => {
    // custom typeのときだけpreventDefault(Vueの.prevent修飾子はhandler前に発火するので
    // 関数内で制御し、ネイティブのテキストドラッグ/スクロール挙動を妨げない)。
    // Vuetifyがroot/textarea両方にリスナーをattachするが、preventDefaultの重複は無害。
    if (e.dataTransfer?.types.includes(EMBED_DRAG_TYPE)) e.preventDefault()
}

let handledDrop: Event | null = null

const onBodyDrop = (e: DragEvent) => {
    // VuetifyのfilterInputAttrsがon*リスナーをtextareaとrootの両方に attachするため
    // 同一イベントが2回発火する。イベント identity で一度だけ処理(二重挿入防止)。
    if (handledDrop === e) return
    if (htmlLocked.value) return // ミラー欄(read-only)では挿入しない
    const marker = e.dataTransfer?.getData(EMBED_DRAG_TYPE)
    if (!marker) return
    handledDrop = e
    e.preventDefault()

    const el = e.target as HTMLTextAreaElement
    const pos = typeof el.selectionStart === 'number' ? el.selectionStart : bodyText.value.length

    // focusedのままvalueを再適用するとcaretが末尾へ移動しviewが末尾にスクロール
    // する(「文の最後にスクロール」の正体)。insert前にblurしてスクロールを抑制し、
    // 再適用後caretを挿入位置直後へ復元する(focusしない=余計なスクロールなし)。
    const wasFocused = document.activeElement === el
    if (wasFocused) el.blur()
    bodyText.value = bodyText.value.slice(0, pos) + marker + bodyText.value.slice(pos)
    nextTick(() => {
        el.setSelectionRange(pos + marker.length, pos + marker.length)
    })
}

const addMessage = (color: string, text: string) => {
    snackbarMessages.value.push({ text, color })
}

/** selectedFilters(Record)を emails.event_filter形式([{column_name, column_value}])へ */
const buildFilter = () => {
    const flat: { column_name: string, column_value: string }[] = []
    for (const [column_name, values] of Object.entries(selectedFilters.value)) {
        for (const v of values ?? []) {
            flat.push({ column_name, column_value: v })
        }
    }
    return flat
}

/** emails.event_filterからselectedFiltersを再構築(SlackのgetEvetnFilterの逆変換) */
const parseFilter = (raw: unknown): Record<string, string[]> => {
    const grouped: Record<string, string[]> = {}
    if (Array.isArray(raw)) {
        for (const f of raw) {
            if (f && typeof f.column_name === 'string' && typeof f.column_value === 'string') {
                (grouped[f.column_name] ??= []).push(f.column_value)
            }
        }
    }
    return grouped
}

const loadGroups = async () => {
    embeddedVarNames.value = (await getEmbededVarNames(tenant_id, eventName.value, supabase)) ?? []
    recipientGroups.value = (await getReceipientGroupMenuData(tenant_id, eventName.value, supabase)) ?? []
    // v-selectのv-modelキーを確保(選択済み値はselectedFiltersに残す)
    for (const g of recipientGroups.value) {
        if (!selectedFilters.value[g.column_name]) selectedFilters.value[g.column_name] = []
    }
}

const onEventChange = async () => {
    // イベントが変わると宛先グループ・埋込み変数が変わるため選択をリセット(Slackモーダルと同じ)
    selectedFilters.value = {}
    targetCount.value = null
    try {
        await loadGroups()
    } catch (e: any) {
        console.error('onEventChange: グループ取得失敗', e)
        addMessage('error', '宛先グループの取得に失敗しました')
    }
}

const load = async () => {
    loading.value = true
    try {
        const { data, error } = await supabase
            .from('emails')
            .select()
            .eq('tenant_id', tenant_id)
            .eq('email_id', email_id)
            .maybeSingle()
        if (error) {
            console.error('load email error', error.message)
            email.value = null
            return
        }
        email.value = data as Email | null
        if (!email.value) return

        subject.value = email.value.subject ?? ''
        bodyText.value = email.value.body ?? ''
        format.value = email.value.html ? 'html' : 'text'
        htmlContent.value = email.value.html ?? ''
        plainText.value = email.value.body ?? ''
        eventName.value = email.value.event_name ?? ''
        filterMode.value = email.value.filter_mode === 'or' ? 'or' : 'and'
        approvalBorder.value = email.value.approval_border ?? 3
        selectedFilters.value = parseFilter(email.value.event_filter)
        if (email.value.schedule) {
            scheduleMode.value = 'spec'
            scheduleLocal.value = DateTime.fromISO(email.value.schedule).toFormat("yyyy-MM-dd'T'HH:mm")
        } else {
            scheduleMode.value = 'auto'
            scheduleLocal.value = ''
        }
        attachments.value = parseAttachmentMetas(email.value.attachments)
        targetCount.value = email.value.num_of_target ?? null

        eventNames.value = await getEventNames(tenant_id, supabase)
        if (eventName.value) {
            await loadGroups()
        }
    } catch (e: any) {
        console.error('load: 読み込み失敗', e)
        addMessage('error', 'メールデータの読み込み中にエラーが発生しました')
    } finally {
        loading.value = false
    }
}

/** 送信予定をISOへ(未指定はnull)。datetime-localのnaive値はローカルタイムゾーンとして解釈 */
const buildSchedule = (): string | null => {
    if (scheduleMode.value !== 'spec') return null
    if (!scheduleLocal.value) return null
    const parsed = DateTime.fromISO(scheduleLocal.value)
    if (!parsed.isValid) return null
    return parsed.toISO()
}

const save = async () => {
    if (!eventName.value) {
        addMessage('error', 'イベントを選択してください')
        return
    }
    // HTML形式でも本文(Slack表示・fallback用平文)は必須。Quillの平文をそのまま使う
    const plainBody = format.value === 'html' ? plainText.value : bodyText.value
    if (!plainBody.trim()) {
        addMessage('error', '本文の平文が必要です(HTML入力が空です)')
        return
    }
    saving.value = true
    try {
        const updated = await $fetch<Email>('/api/email-save', {
            method: 'POST',
            body: {
                tenant_id,
                email_id,
                subject: subject.value,
                body: plainBody,
                // HTMLはスイッチ表示に関らずhtmlContentがあれば保存(単一の正)。
                // 空(discardHtml後)はnull=テキストのみメール。
                html: htmlContent.value,
                event_name: eventName.value,
                event_filter: buildFilter(),
                filter_mode: filterMode.value,
                schedule: buildSchedule(),
                approval_border: approvalBorder.value
            }
        })
        email.value = updated
        htmlContent.value = updated.html ?? ''
        plainText.value = updated.body ?? ''
        // HTMLデータがあればスイッチはHTML(loadと同じ規則)
        format.value = updated.html ? 'html' : 'text'
        addMessage('success', '保存しました。Slackの承認もリセットされました。')
    } catch (e: any) {
        addMessage('error', `保存に失敗しました: ${e?.data?.message ?? e?.message ?? ''}`)
    } finally {
        saving.value = false
    }
}

const requestPreview = async () => {
    return await $fetch<{
        count: number
        target_info: string | null
        subject: string
        body: string
        html: string | null
    }>('/api/email-preview', {
        method: 'POST',
        body: {
            tenant_id,
            email_id,
            event_name: eventName.value,
            filter: buildFilter(),
            filter_mode: filterMode.value,
            subject: subject.value,
            body: format.value === 'html' ? plainText.value : bodyText.value,
            // 送信と同じくhtmlContentがあればHTMLをプレビュー(スイッチは無関係)
            html: htmlContent.value
        }
    })
}

const openPreview = async () => {
    previewing.value = true
    try {
        const res = await requestPreview()
        targetCount.value = res.count
        previewSubject.value = res.subject
        previewBody.value = res.body
        previewHtml.value = res.html ?? null
        previewTargetInfo.value = eventName.value ? res.target_info : undefined
        previewDialog.value = true
    } catch (e: any) {
        addMessage('error', `プレビューに失敗しました: ${e?.data?.message ?? e?.message ?? ''}`)
    } finally {
        previewing.value = false
    }
}

const showCount = async () => {
    counting.value = true
    try {
        const res = await requestPreview()
        targetCount.value = res.count
    } catch (e: any) {
        addMessage('error', `件数取得に失敗しました: ${e?.data?.message ?? e?.message ?? ''}`)
    } finally {
        counting.value = false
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
        addMessage('success', `添付 '${file.name}' を追加しました。`)
    } catch (err: any) {
        addMessage('error', `添付の追加に失敗しました: ${err?.data?.message ?? err?.message ?? ''}`)
    } finally {
        uploading.value = false
        input.value = ''
    }
}

// 本文画像(HTML)追加。inline=1でアップロードし、送信時はCIDパートになる。
const uploadImage = async (e: Event) => {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    uploading.value = true
    try {
        const fd = new FormData()
        fd.append('tenant_id', tenant_id)
        fd.append('email_id', email_id)
        fd.append('inline', '1')
        fd.append('file', file)
        const res = await $fetch<{ attachments: AttachmentMeta[] }>('/api/email-attachments/upload', {
            method: 'POST',
            body: fd
        })
        attachments.value = res.attachments
        await load() // 承認リセット後のステータスを反映
        addMessage('success', `本文画像 '${file.name}' を追加しました。`)
    } catch (err: any) {
        addMessage('error', `本文画像の追加に失敗しました: ${err?.data?.message ?? err?.message ?? ''}`)
    } finally {
        uploading.value = false
        input.value = ''
    }
}

// エディタのカーソル位置にcid参照の<img>を挿入する。
// 送信時はMailComposerがcid:参照と添付(CIDパート)を突き合わせる。
const insertInlineImage = (img: AttachmentMeta) => {
    richEditorRef.value?.insertHtml(`<img src="cid:${img.id}" alt="${htmlEscape(img.filename)}">`)
}

const removeAttachment = async (attachmentId: string) => {
    try {
        const res = await $fetch<{ attachments: AttachmentMeta[] }>('/api/email-attachments/remove', {
            method: 'POST',
            body: { tenant_id, email_id, attachment_id: attachmentId }
        })
        attachments.value = res.attachments
        await load()
        addMessage('success', '添付を削除しました。')
    } catch (err: any) {
        addMessage('error', `添付の削除に失敗しました: ${err?.data?.message ?? err?.message ?? ''}`)
    }
}

onMounted(load)
</script>

<style scoped>
.mail-preview {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: rgba(128, 128, 128, 0.12);
    border-radius: 6px;
    padding: 8px;
    font-size: 0.875rem;
    margin: 0;
}

.mail-preview-frame {
    width: 100%;
    min-height: 320px;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 6px;
    background: #fff;
}
</style>
