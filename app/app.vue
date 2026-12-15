<script setup lang="ts">
import type { Block, PageRange } from '~/utils/normalize'
import { RATES, snapRate } from '~/composables/useSpeechPlayer'
import type { PlayerSettings, PlayLine, PlayRange } from '~/composables/useSpeechPlayer'

/** 1回の投下（Gemini の 10 ページ分の出力 1 つ、または JSON ファイル 1 つ） */
interface Source {
  id: string
  name: string
  addedAt: number
  pages?: PageRange
  blocks: Block[]
}

const sources = usePersisted<Source[]>('italiaaan:sources', [])
// 古い形式（作り直す前）のデータは捨てる
if (sources.value.some(s => !Array.isArray(s.blocks))) sources.value = sources.value.filter(s => Array.isArray(s.blocks))

const settings = usePersisted<PlayerSettings>('italiaaan:settings', {
  rate: 1,
  pauseMs: 800,
  range: 'scene',
  loop: true,
  readSpeaker: false,
  pitchSpread: 1,
})
const ui = usePersisted('italiaaan:ui', {
  wakeMode: 'always' as 'always' | 'playing' | 'off',
  background: true,
})

// ---- データ: 全 JSON を1つの配列にして scene でまとめる ----
const NO_SCENE = '（シーンなし）'

/** ページ範囲が分かるものはページ順、分からないものは追加順で後ろに並べる */
const orderedSources = computed(() =>
  [...sources.value].sort((a, b) => {
    if (a.pages && b.pages) return a.pages.from - b.pages.from
    if (a.pages) return -1
    if (b.pages) return 1
    return a.addedAt - b.addedAt
  }),
)

const lines = computed<PlayLine[]>(() => {
  const out: PlayLine[] = []
  let sceneName = NO_SCENE
  let group = -1
  for (const src of orderedSources.value) {
    src.blocks.forEach((b, i) => {
      // scene がないブロックは直前のシーンを引き継ぐ。シーン名が変わったら新しいグループ
      const name = b.scene ?? sceneName
      if (name !== sceneName || group < 0) group++
      sceneName = name
      out.push({ ...b, id: `${src.id}:${i}`, sourceId: src.id, group, sceneName })
    })
  }
  return out
})

const groups = computed(() => {
  const gs: { key: number, name: string, start: number, lines: PlayLine[] }[] = []
  lines.value.forEach((l, i) => {
    const last = gs[gs.length - 1]
    if (last && last.key === l.group) last.lines.push(l)
    else gs.push({ key: l.group, name: l.sceneName, start: i, lines: [l] })
  })
  return gs
})

// ページ範囲の分からない投下が混ざっているときは、抜けを正しく出せないので出さない
const missing = computed(() =>
  sources.value.every(s => s.pages) ? missingPages(sources.value.map(s => s.pages!)) : [],
)
const totalPages = computed(() => Math.max(0, ...sources.value.map(s => s.pages?.total ?? 0)) || undefined)

// ---- 入力 ----
const showInput = ref(false)
const pasteText = ref('')
const inputMessage = ref<{ type: 'error' | 'info', text: string } | null>(null)
const dragging = ref(false)

function addSource(fallbackName: string, text: string): string {
  const { blocks, skipped, pages } = parseInput(text)
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const name = pages ? `${pages.from}-${pages.to}ページ` : fallbackName
  // 同じページ範囲を貼り直したら置き換える
  const replaced = pages ? sources.value.find(s => s.pages?.from === pages.from && s.pages?.to === pages.to) : undefined
  const src = { id, name, addedAt: Date.now(), pages, blocks }
  sources.value = replaced ? sources.value.map(s => (s === replaced ? src : s)) : [...sources.value, src]
  const notes = [`${name}: ${blocks.length} ブロックを${replaced ? '置き換えました' : '追加しました'}`]
  if (skipped) notes.push(`形式が合わない ${skipped} 件を読み飛ばしました`)
  if (!pages && sources.value.some(s => s.pages)) notes.push('ページ範囲が分からないので、ページの分かるものの後ろに並べます')
  return notes.join('。')
}

function addPasted() {
  // 続けて次の 10 ページを貼れるように、入力欄は開いたままにする
  showInput.value = true
  try {
    inputMessage.value = { type: 'info', text: addSource(`貼り付け ${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`, pasteText.value) }
    pasteText.value = ''
  }
  catch (e) {
    inputMessage.value = { type: 'error', text: (e as Error).message }
  }
}

async function addFiles(files: FileList | File[] | null | undefined) {
  if (!files) return
  const msgs: string[] = []
  let failed = false
  for (const f of Array.from(files)) {
    try {
      msgs.push(addSource(f.name, await f.text()))
    }
    catch (e) {
      failed = true
      msgs.push(`${f.name}: ${(e as Error).message}`)
    }
  }
  inputMessage.value = { type: failed ? 'error' : 'info', text: msgs.join('\n') }
  showInput.value = true
}

function onDrop(e: DragEvent) {
  dragging.value = false
  const files = e.dataTransfer?.files
  if (files?.length) return addFiles(files)
  const text = e.dataTransfer?.getData('text/plain')
  if (!text) return
  showInput.value = true
  try {
    inputMessage.value = { type: 'info', text: addSource('ドロップ', text) }
  }
  catch (err) {
    inputMessage.value = { type: 'error', text: (err as Error).message }
  }
}

function removeSource(id: string) {
  sources.value = sources.value.filter(s => s.id !== id)
}
function clearAll() {
  if (confirm('投下した JSON をすべて消しますか？')) {
    sources.value = []
    inputMessage.value = null
  }
}

// ---- 再生 ----
const voices = useVoices()
settings.value.rate = snapRate(settings.value.rate)
function cycleRate() {
  const i = RATES.indexOf(settings.value.rate as typeof RATES[number])
  settings.value.rate = RATES[(i + 1) % RATES.length]!
}

const lineEls = new Map<string, HTMLElement>()
const setLineEl = (id: string) => (el: unknown) => {
  if (el instanceof HTMLElement) lineEls.set(id, el)
  else lineEls.delete(id)
}

const bg = useBackgroundAudio({
  play: () => play(),
  pause: () => player.stop(),
  next: () => player.next(),
  prev: () => player.prev(),
})

const player = useSpeechPlayer({
  lines,
  settings,
  voices,
  onLineStart(line) {
    bg.setMetadata(line.speaker ? `${line.speaker}: ${line.content}` : line.content, line.sceneName)
    if (document.visibilityState === 'visible') {
      lineEls.get(line.id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  },
})

function play(from?: number) {
  if (ui.value.background) bg.start()
  player.play(from)
}
function togglePlay() {
  if (player.playing.value) player.stop()
  else play()
}
watch(player.playing, (p) => {
  if (!p) bg.stop()
})
watch(() => ui.value.background, (on) => {
  if (!on) bg.stop()
  else if (player.playing.value) bg.start()
})

const PITCH_SPREADS = [
  { value: 0, label: 'なし' },
  { value: 0.5, label: '小' },
  { value: 1, label: '中' },
  { value: 1.5, label: '大' },
]

const ranges: { value: PlayRange, label: string }[] = [
  { value: 'line', label: '1ブロック' },
  { value: 'scene', label: 'シーン' },
  { value: 'all', label: '全体' },
]

// 自動消灯: always = タブ表示中はずっと点灯 / playing = 再生中だけ点灯 / off = OS の設定どおり消灯
type WakeMode = 'always' | 'playing' | 'off'
const wakeModes: { value: WakeMode, label: string, badge: string }[] = [
  { value: 'always', label: 'タブ表示中は消灯しない', badge: '☀︎ 常に点灯' },
  { value: 'playing', label: '再生中だけ消灯しない', badge: '▶︎ 再生中は点灯' },
  { value: 'off', label: '自動消灯する（端末の設定どおり）', badge: '☾ 自動消灯' },
]
if (!wakeModes.some(m => m.value === ui.value.wakeMode)) ui.value.wakeMode = 'always'
const wakeMode = computed(() => wakeModes.find(m => m.value === ui.value.wakeMode) ?? wakeModes[0]!)
function cycleWakeMode() {
  const i = wakeModes.findIndex(m => m.value === ui.value.wakeMode)
  ui.value.wakeMode = wakeModes[(i + 1) % wakeModes.length]!.value
}
const wake = useWakeLock(computed(() =>
  ui.value.wakeMode === 'always' || (ui.value.wakeMode === 'playing' && player.playing.value),
))
const wakeActive = wake.active
const showSettings = ref(false)

// キーボード: Space 再生/停止、←→ 前後
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement
  if (t.closest('input, textarea, select, button')) return
  if (e.code === 'Space') {
    e.preventDefault()
    togglePlay()
  }
  else if (e.key === 'ArrowRight') player.next()
  else if (e.key === 'ArrowLeft') player.prev()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
const playing = player.playing
const index = player.index
const current = player.current
const speakingPart = player.speakingPart
const cast = player.cast
const speakers = player.speakers
</script>

<template>
  <div
    class="app"
    @dragover.prevent="dragging = true"
    @dragleave.self="dragging = false"
    @drop.prevent="onDrop"
  >
    <header class="top">
      <h1><span class="flag" aria-hidden="true" />Italiaaan</h1>
      <div class="top-actions">
        <button
          v-if="wake.supported"
          class="badge"
          :class="{ on: wakeActive }"
          :title="`${wakeMode.label}（タップで切り替え）`"
          @click="cycleWakeMode"
        >
          {{ wakeMode.badge }}
        </button>
        <button class="btn primary" @click="showInput = !showInput">
          ＋ JSON を追加
        </button>
      </div>
    </header>

    <p v-if="!supported" class="warn">
      このブラウザは Web Speech API（speechSynthesis）に対応していません。
    </p>

    <section v-if="showInput || !sources.length" class="panel input">
      <p class="hint">
        Gemini の「Playscript PDF to JSON」が出力した JSON の中身（<code>[ … ]</code>）を貼り付けるか、JSON ファイルをドロップしてください。追加した順に後ろへつなげます。
        Gemini の返答をまるごと貼った場合は JSON の部分だけを読み、「処理範囲: 1-10ページ」からページ順に並べます（同じ範囲を貼り直すと置き換え）。
      </p>
      <textarea v-model="pasteText" rows="8" placeholder="[&#10;  { &quot;scene&quot;: &quot;第1場&quot;, &quot;kind&quot;: &quot;stageDirection&quot;, &quot;content&quot;: &quot;…&quot; },&#10;  { &quot;scene&quot;: &quot;第1場&quot;, &quot;kind&quot;: &quot;dialogue&quot;, &quot;speaker&quot;: &quot;…&quot;, &quot;content&quot;: &quot;…&quot; }&#10;]" />
      <div class="row">
        <button class="btn primary" :disabled="!pasteText.trim()" @click="addPasted">
          追加
        </button>
        <label class="btn">
          ファイルを選ぶ
          <input type="file" accept=".json,.txt,.md,application/json" multiple hidden @change="addFiles(($event.target as HTMLInputElement).files)">
        </label>
        <button v-if="sources.length" class="btn ghost" @click="showInput = false">
          閉じる
        </button>
      </div>
      <pre v-if="inputMessage" :class="inputMessage.type">{{ inputMessage.text }}</pre>

      <ul v-if="sources.length" class="sources">
        <li v-for="s in orderedSources" :key="s.id">
          <span>{{ s.name }}</span>
          <small>{{ s.blocks.length }} ブロック</small>
          <button class="icon" title="削除" @click="removeSource(s.id)">
            ✕
          </button>
        </li>
        <li class="sources-foot">
          <small>
            合計 {{ lines.length }} ブロック / {{ groups.length }} シーン
            <template v-if="totalPages"> / 全{{ totalPages }}ページ</template>
            <span v-if="missing.length" class="missing">（未取り込み: {{ missing.join(', ') }}ページ）</span>
          </small>
          <button class="btn ghost small" @click="clearAll">
            すべて消す
          </button>
        </li>
      </ul>
    </section>

    <main v-if="lines.length" class="main">
      <section class="now" :class="{ playing }">
        <div class="now-meta">
          <span class="scene-name">{{ current?.sceneName }}</span>
          <span class="pos">{{ index + 1 }} / {{ lines.length }}</span>
        </div>
        <template v-if="current">
          <p v-if="current.kind === 'stageDirection'" class="speaker">
            ト書き
          </p>
          <p v-else class="speaker" :class="{ speaking: speakingPart === 'speaker' }">
            {{ current.speaker ?? '（話者不明）' }}
          </p>
          <p class="text" :class="{ speaking: speakingPart === 'content', direction: current.kind === 'stageDirection' }" lang="ja">
            {{ current.content }}
          </p>
        </template>
      </section>

      <section class="scenes">
        <div v-for="g in groups" :key="g.key" class="scene" :class="{ active: g.key === current?.group }">
          <div class="scene-head">
            <h2>{{ g.name }}</h2>
            <small>{{ g.lines.length }}</small>
            <button class="btn small" @click="play(g.start)">
              ▶ ここから
            </button>
          </div>
          <ol>
            <li
              v-for="(l, i) in g.lines"
              :key="l.id"
              :ref="setLineEl(l.id)"
              :class="{ current: g.start + i === index, direction: l.kind === 'stageDirection' }"
              @click="play(g.start + i)"
            >
              <span v-if="l.kind === 'dialogue'" class="li-speaker">{{ l.speaker }}</span>
              <span class="li-text" lang="ja">{{ l.content }}</span>
            </li>
          </ol>
        </div>
      </section>
    </main>

    <footer v-if="lines.length" class="controls">
      <div v-if="showSettings" class="settings">
        <div class="field">
          <span>速さ</span>
          <div class="seg" role="radiogroup" aria-label="読み上げの速さ">
            <button
              v-for="r in RATES"
              :key="r"
              type="button"
              role="radio"
              :aria-checked="settings.rate === r"
              :class="{ on: settings.rate === r }"
              @click="settings.rate = r"
            >
              {{ r }}
            </button>
          </div>
        </div>
        <label>
          <span>ブロックの間 <b>{{ (settings.pauseMs / 1000).toFixed(1) }}秒</b></span>
          <input v-model.number="settings.pauseMs" type="range" min="0" max="5000" step="100">
        </label>
        <div class="field">
          <span>登場人物の声の高さの差</span>
          <div class="seg" role="radiogroup" aria-label="声の高さの差">
            <button
              v-for="o in PITCH_SPREADS"
              :key="o.value"
              type="button"
              role="radio"
              :aria-checked="settings.pitchSpread === o.value"
              :class="{ on: settings.pitchSpread === o.value }"
              @click="settings.pitchSpread = o.value"
            >
              {{ o.label }}
            </button>
          </div>
        </div>
        <div class="field cast">
          <span>声<small>（{{ cast.voice?.name ?? '日本語の声がありません' }}・登場人物は高さで分ける）</small></span>
          <ul>
            <li><b>ト書き・話者名</b>高さ 1.00</li>
            <li v-for="sp in speakers" :key="sp">
              <b>{{ sp }}</b>高さ {{ (cast.pitchBySpeaker.get(sp) ?? 1).toFixed(2) }}
            </li>
          </ul>
        </div>
        <label class="check"><input v-model="settings.readSpeaker" type="checkbox"> セリフの前に話者名を読み上げる</label>
        <label>
          <span>画面の消灯</span>
          <select v-model="ui.wakeMode" :disabled="!wake.supported">
            <option v-for="m in wakeModes" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
        </label>
        <label class="check"><input v-model="ui.background" type="checkbox"> バックグラウンド再生（ロック画面から操作）</label>
        <p v-if="!cast.voice" class="warn small-note">
          この端末には日本語の声が入っていません。OS の設定で日本語の音声を追加してください。
        </p>
      </div>

      <div class="bar">
        <div class="seg" role="radiogroup" aria-label="再生範囲">
          <button
            v-for="r in ranges"
            :key="r.value"
            role="radio"
            :aria-checked="settings.range === r.value"
            :class="{ on: settings.range === r.value }"
            @click="settings.range = r.value"
          >
            {{ r.label }}
          </button>
        </div>
        <button class="toggle" :class="{ on: settings.loop }" :aria-pressed="settings.loop" title="ループ" @click="settings.loop = !settings.loop">
          🔁 <span>ループ</span>
        </button>
        <button class="toggle on rate" title="読み上げの速さ（タップで切り替え）" @click="cycleRate">
          {{ settings.rate }}×
        </button>

        <div class="transport">
          <button class="round" title="前へ (←)" @click="player.prev()">
            ⏮
          </button>
          <button class="round big" :title="playing ? '停止 (Space)' : '再生 (Space)'" @click="togglePlay">
            {{ playing ? '⏸' : '▶' }}
          </button>
          <button class="round" title="次へ (→)" @click="player.next()">
            ⏭
          </button>
        </div>

        <button class="toggle" :class="{ on: showSettings }" title="設定" @click="showSettings = !showSettings">
          ⚙︎
        </button>
      </div>
    </footer>

    <div v-if="dragging" class="drop">
      JSON をドロップして追加
    </div>
  </div>
</template>

<style>
:root {
  --bg: #f6f4ef;
  --surface: #ffffff;
  --text: #1d1d1b;
  --muted: #6f6b63;
  --line: #e3ded4;
  --green: #0f7b4a;
  --green-soft: #e3f2ea;
  --red: #c8372d;
  --shadow: 0 1px 2px rgb(0 0 0 / 6%), 0 4px 16px rgb(0 0 0 / 5%);
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #151513;
    --surface: #1f1f1c;
    --text: #ece9e2;
    --muted: #9c978c;
    --line: #34332e;
    --green: #3fbf7f;
    --green-soft: #1d3127;
    --red: #ec6b61;
    --shadow: none;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--text); }
body {
  font-family: system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif;
  line-height: 1.6;
  -webkit-tap-highlight-color: transparent;
}
button, select, input, textarea { font: inherit; color: inherit; }

.app { max-width: 860px; margin: 0 auto; padding: 0 16px 200px; min-height: 100dvh; }

.top { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 0; }
.top h1 { font-size: 1.15rem; margin: 0; white-space: nowrap; display: flex; align-items: center; gap: 10px; }
.flag { width: 22px; height: 15px; border-radius: 2px; background: linear-gradient(90deg, #0f7b4a 33.3%, #fff 33.3% 66.6%, #c8372d 66.6%); box-shadow: 0 0 0 1px var(--line); }
.top-actions { display: flex; align-items: center; gap: 8px; }
.badge { background: transparent; cursor: pointer; font-size: .75rem; color: var(--muted); border: 1px solid var(--line); border-radius: 99px; padding: 2px 10px; white-space: nowrap; }
.badge.on { color: var(--green); border-color: var(--green); }

.btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); background: var(--surface); border-radius: 10px; padding: 8px 14px; cursor: pointer; white-space: nowrap; }
.btn:disabled { opacity: .5; cursor: default; }
.btn.primary { background: var(--green); border-color: var(--green); color: #fff; }
.btn.ghost { background: transparent; }
.btn.small { padding: 4px 10px; font-size: .85rem; }

.warn, .error { color: var(--red); white-space: pre-wrap; }
.info { color: var(--green); white-space: pre-wrap; }
pre.info, pre.error { font-family: inherit; font-size: .88rem; margin: 10px 0 0; }
.missing { color: var(--red); }
.small-note { font-size: .82rem; margin: 0; }
.cast small { color: var(--muted); font-weight: normal; }
.cast ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; font-size: .85rem; max-height: 9em; overflow-y: auto; }
.cast li { display: flex; justify-content: space-between; gap: 12px; border-bottom: 1px dashed var(--line); }
.cast li b { font-weight: 500; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 16px; box-shadow: var(--shadow); margin-bottom: 16px; }
.hint { margin: 0 0 10px; color: var(--muted); font-size: .9rem; }
.input textarea { width: 100%; border: 1px solid var(--line); border-radius: 10px; padding: 10px; background: var(--bg); font-family: ui-monospace, monospace; font-size: .85rem; resize: vertical; }
.row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.sources { list-style: none; padding: 0; margin: 14px 0 0; border-top: 1px solid var(--line); }
.sources li { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.sources li span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sources small { color: var(--muted); }
.sources-foot { justify-content: space-between; border-bottom: 0 !important; }
.icon { border: 0; background: none; cursor: pointer; color: var(--muted); padding: 4px 8px; }

.now { position: sticky; top: 0; z-index: 2; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 18px 20px; box-shadow: var(--shadow); margin-bottom: 20px; }
.now.playing { border-color: var(--green); }
.now-meta { display: flex; justify-content: space-between; font-size: .8rem; color: var(--muted); }
.scene-name { color: var(--green); font-weight: 600; }
.speaker { margin: 8px 0 0; font-size: .85rem; color: var(--muted); }
.text { font-size: clamp(1.35rem, 4.5vw, 2rem); font-weight: 600; line-height: 1.35; margin: 6px 0 8px; overflow-wrap: anywhere; }
.speaking { color: var(--green); }

.scene { margin-bottom: 22px; }
.scene-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.scene-head h2 { font-size: 1rem; margin: 0; }
.scene-head small { color: var(--muted); flex: 1; }
.scene.active .scene-head h2 { color: var(--green); }
.scene ol { list-style: none; margin: 0; padding: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.scene li { display: grid; gap: 2px; padding: 10px 14px; border-top: 1px solid var(--line); cursor: pointer; scroll-margin: 220px 0 160px; }
.scene li:first-child { border-top: 0; }
.scene li:hover { background: var(--bg); }
.scene li.current { background: var(--green-soft); box-shadow: inset 3px 0 0 var(--green); }
.li-speaker { font-size: .75rem; color: var(--muted); }
.li-text { overflow-wrap: anywhere; }
.scene li.direction .li-text, .text.direction { font-style: italic; color: var(--muted); }
.text.direction { font-weight: 500; font-size: clamp(1.1rem, 3.6vw, 1.5rem); }
.toggle.rate { min-width: 52px; font-variant-numeric: tabular-nums; }
.settings .seg { width: fit-content; }

.controls { position: fixed; left: 0; right: 0; bottom: 0; z-index: 5; background: color-mix(in srgb, var(--surface) 92%, transparent); backdrop-filter: blur(12px); border-top: 1px solid var(--line); padding: 10px 16px calc(10px + env(safe-area-inset-bottom)); }
.bar, .settings { max-width: 860px; margin: 0 auto; }
.bar { display: flex; align-items: center; gap: 8px; }
.transport { display: flex; align-items: center; gap: 8px; margin: 0 auto; }
.round { width: 44px; height: 44px; border-radius: 50%; border: 1px solid var(--line); background: var(--surface); cursor: pointer; font-size: 1rem; }
.round.big { width: 58px; height: 58px; background: var(--green); border-color: var(--green); color: #fff; font-size: 1.4rem; }
.seg { display: inline-flex; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.seg button { border: 0; background: transparent; padding: 7px 10px; cursor: pointer; font-size: .85rem; white-space: nowrap; }
.seg button.on { background: var(--green); color: #fff; }
.toggle { border: 1px solid var(--line); background: transparent; border-radius: 10px; padding: 7px 10px; cursor: pointer; font-size: .85rem; white-space: nowrap; opacity: .55; }
.toggle.on { opacity: 1; border-color: var(--green); color: var(--green); }
.settings { max-height: 60dvh; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 20px; padding: 6px 0 12px; font-size: .88rem; }
.settings label, .settings .field { display: grid; gap: 4px; }
.settings label.check { display: flex; align-items: center; gap: 8px; }
.settings select { border: 1px solid var(--line); border-radius: 8px; padding: 6px; background: var(--bg); }
.settings input[type="range"] { accent-color: var(--green); width: 100%; }

.drop { position: fixed; inset: 0; z-index: 10; display: grid; place-items: center; background: color-mix(in srgb, var(--green) 25%, transparent); border: 4px dashed var(--green); font-size: 1.3rem; font-weight: 600; pointer-events: none; }

@media (max-width: 560px) {
  .bar { flex-wrap: wrap; justify-content: space-between; }
  .transport { order: -1; width: 100%; justify-content: center; margin-bottom: 4px; }
  .toggle span { display: none; }
  .top h1 { font-size: .95rem; }
  .top .btn.primary { padding: 6px 10px; font-size: .85rem; }
  .app { padding-bottom: 240px; }
}
</style>
