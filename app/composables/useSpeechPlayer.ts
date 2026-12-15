import type { Block } from '~/utils/normalize'
import { splitForSpeech } from '~/utils/normalize'

export type PlayRange = 'line' | 'scene' | 'all'

/** 再生用のブロック（全 JSON をつなげた後のもの） */
export interface PlayLine extends Block {
  id: string
  sourceId: string
  /** 何番目のシーンか（同じ名前のシーンが離れて出てきても別扱い） */
  group: number
  /** 表示用のシーン名（scene がないブロックは直前のシーンを引き継ぐ） */
  sceneName: string
}

export interface PlayerSettings {
  rate: number
  pauseMs: number
  repeat: number
  range: PlayRange
  loop: boolean
  /** 台本の言語 */
  lang: string
  /** セリフの声 */
  voiceURI: string
  /** ト書きと話者名を読む声（固定） */
  narratorVoiceURI: string
  /** セリフの前に話者名を読む */
  readSpeaker: boolean
}

export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

/** 一番近い選択肢に丸める（以前のスライダーで保存された値など） */
export function snapRate(r: number) {
  return RATES.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a))
}

type Role = 'dialogue' | 'narrator'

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

export const voicesForLang = (voices: SpeechSynthesisVoice[], lang: string) => {
  const base = lang.slice(0, 2).toLowerCase()
  return voices.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(base))
}

/** 言語に合う声のうち、なるべく品質の良さそうなものを選ぶ */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: string, preferredURI?: string, avoid?: SpeechSynthesisVoice) {
  let cands = voicesForLang(voices, lang)
  if (preferredURI) {
    const hit = cands.find(v => v.voiceURI === preferredURI)
    if (hit) return hit
  }
  // 別の声があるならそちらを選ぶ（ト書きをセリフと聞き分けられるように）
  if (avoid && cands.length > 1) cands = cands.filter(v => v.voiceURI !== avoid.voiceURI)
  const score = (v: SpeechSynthesisVoice) =>
    (/premium|enhanced|natural|neural/i.test(v.name) ? 4 : 0)
    + (/google/i.test(v.name) ? 2 : 0)
    + (v.lang.toLowerCase().replace('_', '-') === lang.toLowerCase() ? 1 : 0)
  return [...cands].sort((a, b) => score(b) - score(a))[0]
}

export function useSpeechPlayer(opts: {
  lines: Ref<PlayLine[]>
  settings: Ref<PlayerSettings>
  voices: Ref<SpeechSynthesisVoice[]>
  onLineStart?: (line: PlayLine) => void
}) {
  const { lines, settings, voices } = opts
  const playing = ref(false)
  const index = ref(0)
  /** いま読んでいる部分（話者名 / 本文） */
  const speakingPart = ref<'speaker' | 'content' | null>(null)

  let runId = 0
  // Chrome は参照が切れた utterance の onend を落とすことがあるので保持しておく
  let currentUtterance: SpeechSynthesisUtterance | null = null

  const current = computed(() => lines.value[index.value])

  function voiceFor(role: Role) {
    const s = settings.value
    const dialogueVoice = pickVoice(voices.value, s.lang, s.voiceURI)
    if (role === 'dialogue') return dialogueVoice
    return pickVoice(voices.value, s.lang, s.narratorVoiceURI, dialogueVoice)
  }

  function speakOne(text: string, role: Role, id: number): Promise<void> {
    return new Promise((resolve) => {
      if (id !== runId) return resolve()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = settings.value.lang
      u.rate = settings.value.rate
      try {
        const voice = voiceFor(role)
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

  async function speak(text: string, role: Role, id: number) {
    for (const piece of splitForSpeech(text)) {
      if (id !== runId) return
      await speakOne(piece, role, id)
    }
  }

  function sceneBounds(i: number): [number, number] {
    const g = lines.value[i]?.group
    let s = i
    let e = i
    while (s > 0 && lines.value[s - 1]?.group === g) s--
    while (e < lines.value.length - 1 && lines.value[e + 1]?.group === g) e++
    return [s, e]
  }

  function rangeBounds(i: number): [number, number] {
    const r = settings.value.range
    if (r === 'line') return [i, i]
    if (r === 'scene') return sceneBounds(i)
    return [0, lines.value.length - 1]
  }

  async function run(id: number) {
    // 同じ話者が続くとき（セリフ → ト書き → 同じ人のセリフ など）は名前を繰り返さない
    let lastSpeaker: string | undefined
    while (id === runId) {
      const line = lines.value[index.value]
      if (!line) break
      opts.onLineStart?.(line)

      if (line.kind === 'dialogue') {
        if (line.speaker && settings.value.readSpeaker && line.speaker !== lastSpeaker) {
          speakingPart.value = 'speaker'
          await speakOne(line.speaker, 'narrator', id)
          if (id !== runId) return
          await sleep(200)
        }
        lastSpeaker = line.speaker
      }
      for (let r = 0; r < settings.value.repeat && id === runId; r++) {
        if (r > 0) await sleep(settings.value.pauseMs)
        speakingPart.value = 'content'
        await speak(line.content, line.kind === 'stageDirection' ? 'narrator' : 'dialogue', id)
      }
      speakingPart.value = null
      if (id !== runId) return

      // 範囲とループ設定に従って次へ
      const [s, e] = rangeBounds(index.value)
      let n: number
      if (index.value < e) n = index.value + 1
      else if (settings.value.loop) {
        n = s
        lastSpeaker = undefined
      }
      else break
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
    next: () => step(1),
    prev: () => step(-1),
  }
}
