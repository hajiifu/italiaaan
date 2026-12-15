import type { Line } from '~/utils/normalize'

export type PlayRange = 'line' | 'scene' | 'all'

export interface PlayerSettings {
  rate: number
  pauseMs: number
  repeat: number
  range: PlayRange
  loop: boolean
  voiceURI: string
  /** ト書きと話者名を読む声（固定） */
  narratorVoiceURI: string
  /** セリフの前に話者名を読む */
  readSpeaker: boolean
  readTranslation: boolean
  defaultLang: string
}

export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

/** 一番近い選択肢に丸める（以前のスライダーで保存された値など） */
export function snapRate(r: number) {
  return RATES.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a))
}

const hasJapanese = (s: string) => /[\u3040-\u30ff\u3400-\u9fff]/.test(s)

type Role = 'dialogue' | 'narrator' | 'translation'

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

export function useVoices() {
  const voices = shallowRef<SpeechSynthesisVoice[]>([])
  const load = () => {
    voices.value = speechSynthesis.getVoices()
  }
  onMounted(() => {
    load()
    speechSynthesis.addEventListener('voiceschanged', load)
  })
  onBeforeUnmount(() => speechSynthesis.removeEventListener('voiceschanged', load))
  return voices
}

/** 言語に合う声のうち、なるべく品質の良さそうなものを選ぶ */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: string, preferredURI?: string, avoid?: SpeechSynthesisVoice) {
  const base = lang.slice(0, 2).toLowerCase()
  let cands = voices.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(base))
  // 別の声があるならそちらを選ぶ（ト書きをセリフと聞き分けられるように）
  if (avoid && cands.length > 1) cands = cands.filter(v => v.voiceURI !== avoid.voiceURI)
  if (preferredURI) {
    const hit = cands.find(v => v.voiceURI === preferredURI)
    if (hit) return hit
  }
  const score = (v: SpeechSynthesisVoice) =>
    (/premium|enhanced|natural|neural/i.test(v.name) ? 4 : 0)
    + (/google/i.test(v.name) ? 2 : 0)
    + (v.lang.toLowerCase().replace('_', '-') === lang.toLowerCase() ? 1 : 0)
  return [...cands].sort((a, b) => score(b) - score(a))[0]
}

export function useSpeechPlayer(opts: {
  lines: Ref<Line[]>
  settings: Ref<PlayerSettings>
  voices: Ref<SpeechSynthesisVoice[]>
  onLineStart?: (line: Line) => void
}) {
  const { lines, settings, voices } = opts
  const playing = ref(false)
  const index = ref(0)
  /** いま読んでいる部分 */
  const speakingPart = ref<'speaker' | 'text' | 'translation' | null>(null)

  let runId = 0
  // Chrome は参照が切れた utterance の onend を落とすことがあるので保持しておく
  let currentUtterance: SpeechSynthesisUtterance | null = null

  const current = computed(() => lines.value[index.value])

  function voiceFor(role: Role, lang: string) {
    const s = settings.value
    if (role === 'translation') return pickVoice(voices.value, lang)
    const dialogueVoice = pickVoice(voices.value, lang, s.voiceURI)
    if (role === 'dialogue') return dialogueVoice
    return pickVoice(voices.value, lang, s.narratorVoiceURI, dialogueVoice)
  }

  function speak(text: string, lang: string, role: Role, id: number): Promise<void> {
    return new Promise((resolve) => {
      if (id !== runId) return resolve()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = lang
      u.rate = settings.value.rate
      const voice = voiceFor(role, lang)
      try {
        if (voice) u.voice = voice
      }
      catch {
        // 声が使えなくても lang 指定で読ませる
      }
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(guard)
        resolve()
      }
      // onend が来ないブラウザのバグ対策（文字数から十分長めに見積もる）
      const guard = setTimeout(finish, Math.max(8000, (text.length * 250) / settings.value.rate))
      u.onend = finish
      u.onerror = finish
      currentUtterance = u
      speechSynthesis.speak(u)
    })
  }

  function sceneBounds(i: number): [number, number] {
    const scene = lines.value[i]?.scene ?? null
    let s = i
    let e = i
    while (s > 0 && (lines.value[s - 1]?.scene ?? null) === scene) s--
    while (e < lines.value.length - 1 && (lines.value[e + 1]?.scene ?? null) === scene) e++
    return [s, e]
  }

  function rangeBounds(i: number): [number, number] {
    const r = settings.value.range
    if (r === 'line') return [i, i]
    if (r === 'scene') return sceneBounds(i)
    return [0, lines.value.length - 1]
  }

  /** 範囲とループ設定に従った次の位置。終わりなら null */
  function nextIndex(i: number): number | null {
    const [s, e] = rangeBounds(i)
    if (i < e) return i + 1
    return settings.value.loop ? s : null
  }

  async function run(id: number) {
    while (id === runId) {
      const line = lines.value[index.value]
      if (!line) break
      opts.onLineStart?.(line)
      const lang = line.lang || settings.value.defaultLang
      // ト書き・話者名は日本語で書かれていることもあるので、そのときは日本語で読む
      const narrLang = (t: string) => (hasJapanese(t) ? 'ja-JP' : lang)
      if (line.kind === 'dialogue' && line.speaker && settings.value.readSpeaker) {
        speakingPart.value = 'speaker'
        await speak(line.speaker, narrLang(line.speaker), 'narrator', id)
        if (id !== runId) return
        await sleep(250)
      }
      for (let r = 0; r < settings.value.repeat && id === runId; r++) {
        if (r > 0) await sleep(settings.value.pauseMs)
        speakingPart.value = 'text'
        if (line.kind === 'direction') await speak(line.text, narrLang(line.text), 'narrator', id)
        else await speak(line.text, lang, 'dialogue', id)
      }
      if (id !== runId) return
      if (settings.value.readTranslation && line.translation) {
        await sleep(Math.min(settings.value.pauseMs, 600))
        speakingPart.value = 'translation'
        await speak(line.translation, 'ja-JP', 'translation', id)
      }
      speakingPart.value = null
      if (id !== runId) return
      const n = nextIndex(index.value)
      if (n === null) break
      await sleep(settings.value.pauseMs)
      if (id !== runId) return
      index.value = n
    }
    if (id === runId) {
      playing.value = false
      speakingPart.value = null
    }
  }

  async function play(from?: number) {
    if (!lines.value.length) return
    if (from !== undefined) index.value = from
    if (index.value >= lines.value.length) index.value = 0
    const id = ++runId
    playing.value = true
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      speechSynthesis.cancel()
      // cancel 直後の speak が無視されるブラウザがあるので少し待つ
      await sleep(80)
    }
    if (id !== runId) return
    speechSynthesis.resume()
    run(id)
  }

  function stop() {
    runId++
    playing.value = false
    speakingPart.value = null
    speechSynthesis.cancel()
    currentUtterance = null
  }

  function toggle() {
    playing.value ? stop() : play()
  }

  function step(delta: number) {
    if (!lines.value.length) return
    const n = Math.min(Math.max(index.value + delta, 0), lines.value.length - 1)
    if (playing.value) play(n)
    else index.value = n
  }

  watch(() => lines.value.length, (len) => {
    if (index.value >= len) {
      stop()
      index.value = 0
    }
  })

  onBeforeUnmount(stop)

  return {
    playing,
    index,
    current,
    speakingPart,
    play,
    stop,
    toggle,
    next: () => step(1),
    prev: () => step(-1),
    sceneBounds,
  }
}
