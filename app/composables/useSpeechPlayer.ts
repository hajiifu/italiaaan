import type { Line } from '~/utils/normalize'

export type PlayRange = 'line' | 'scene' | 'all'

export interface PlayerSettings {
  rate: number
  pauseMs: number
  repeat: number
  range: PlayRange
  loop: boolean
  voiceURI: string
  readTranslation: boolean
  defaultLang: string
}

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
export function pickVoice(voices: SpeechSynthesisVoice[], lang: string, preferredURI?: string) {
  const base = lang.slice(0, 2).toLowerCase()
  const cands = voices.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(base))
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
  /** いま読んでいるのが本文か訳か */
  const speakingPart = ref<'text' | 'translation' | null>(null)

  let runId = 0
  // Chrome は参照が切れた utterance の onend を落とすことがあるので保持しておく
  let currentUtterance: SpeechSynthesisUtterance | null = null

  const current = computed(() => lines.value[index.value])

  function speak(text: string, lang: string, id: number): Promise<void> {
    return new Promise((resolve) => {
      if (id !== runId) return resolve()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = lang
      u.rate = settings.value.rate
      const voice = pickVoice(voices.value, lang, lang.startsWith(settings.value.defaultLang.slice(0, 2)) ? settings.value.voiceURI : undefined)
      if (voice) u.voice = voice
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
      for (let r = 0; r < settings.value.repeat && id === runId; r++) {
        if (r > 0) await sleep(settings.value.pauseMs)
        speakingPart.value = 'text'
        await speak(line.text, lang, id)
      }
      if (id !== runId) return
      if (settings.value.readTranslation && line.translation) {
        await sleep(Math.min(settings.value.pauseMs, 600))
        speakingPart.value = 'translation'
        await speak(line.translation, 'ja-JP', id)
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
