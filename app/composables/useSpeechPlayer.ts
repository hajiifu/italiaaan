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
  range: PlayRange
  loop: boolean
  /** セリフの前に話者名を読む */
  readSpeaker: boolean
  /** 登場人物ごとの声の高さの差（0 = 差なし、1 = 標準） */
  pitchSpread: number
}

/** 台本は常に日本語で読む */
export const LANG = 'ja-JP'

export const RATES = [0.5, 0.75, 0.85, 1, 1.25, 1.5, 2] as const

/** 一番近い選択肢に丸める（以前のスライダーで保存された値など） */
export function snapRate(r: number) {
  return RATES.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a))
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

export const voicesForLang = (voices: SpeechSynthesisVoice[], lang: string) => {
  const base = lang.slice(0, 2).toLowerCase()
  return voices.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(base))
}

/**
 * macOS / iOS の Eloquence 系の声（Eddy, Flo, Grandma, Grandpa, Reed, Rocko, Sandy, Shelley）。
 * 日本語の解析が弱く、文脈によって語を読み飛ばす（例:「…信じるのがいいのかなあ、って。」の「かなあ」）。
 * 他に日本語の声があれば使わない。
 */
const isEloquence = (v: SpeechSynthesisVoice) =>
  /eloquence/i.test(v.voiceURI) || /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/.test(v.name)

/** 品質の良さそうな順に並べる */
export function rankVoices(voices: SpeechSynthesisVoice[]) {
  const score = (v: SpeechSynthesisVoice) =>
    (/premium|enhanced|natural|neural/i.test(v.name) ? 4 : 0)
    + (/google/i.test(v.name) ? 2 : 0)
    + (v.localService ? 1 : 0)
    - (isEloquence(v) ? 10 : 0)
  return [...voices].sort((a, b) => score(b) - score(a))
}

export interface Cast {
  /** 全員が使う声（日本語の声の先頭） */
  voice?: SpeechSynthesisVoice
  /** 登場人物ごとの声の高さ（ト書き・話者名は 1） */
  pitchBySpeaker: Map<string, number>
}

/**
 * 登場人物ごとの高さのずれ。高い・低いを交互にして、初登場が近い人ほど離れるようにする。
 * 10 人を超えたら繰り返す（同じ高さの人が出る）。
 */
const PITCH_STEPS = [-0.2, 0.25, -0.1, 0.15, -0.3, 0.35, -0.15, 0.1, -0.25, 0.3]

/**
 * 声の割り振り。日本語の声の先頭（例: Kyoko）を全員で使い、登場人物は声の高さで分ける。
 * ト書き・話者名は高さ 1（そのまま）。
 * Eloquence 系の声は読み飛ばしがあるので、それしかないときだけ使う。
 */
export function castVoices(voices: SpeechSynthesisVoice[], speakers: string[], spread: number): Cast {
  const all = rankVoices(voicesForLang(voices, LANG))
  const usable = all.filter(v => !isEloquence(v))
  const voice = (usable.length ? usable : all)[0]
  const pitchBySpeaker = new Map(speakers.map((sp, i) => {
    const p = 1 + PITCH_STEPS[i % PITCH_STEPS.length]! * spread
    return [sp, Math.round(Math.min(1.9, Math.max(0.3, p)) * 100) / 100]
  }))
  return { voice, pitchBySpeaker }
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
  // Chrome は参照が切れた utterance の onend を落とすことがあるので、読み終わるまで保持しておく
  const alive = new Set<SpeechSynthesisUtterance>()

  const current = computed(() => lines.value[index.value])

  /** 登場人物（初登場順） */
  const speakers = computed(() => [...new Set(lines.value.flatMap(l => (l.kind === 'dialogue' && l.speaker ? [l.speaker] : [])))])
  const cast = computed(() => castVoices(voices.value, speakers.value, settings.value.pitchSpread ?? 1))

  function speakOne(text: string, pitch: number, id: number): Promise<void> {
    return new Promise((resolve) => {
      if (id !== runId) return resolve()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = LANG
      u.rate = settings.value.rate
      u.pitch = pitch
      try {
        const voice = cast.value.voice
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
        alive.delete(u)
        resolve()
      }
      // onend が来ないブラウザのバグ対策。遅い声（Eddy で 1 文字 0.23 秒ほど）でも
      // 読み終わる前に次へ進まないよう、1 文字 0.5 秒で見積もる
      const guard = setTimeout(finish, Math.max(10000, (text.length * 500) / settings.value.rate))
      u.onend = finish
      u.onerror = finish
      alive.add(u)
      speechSynthesis.speak(u)
    })
  }

  async function speak(text: string, pitch: number, id: number) {
    for (const piece of splitForSpeech(text)) {
      if (id !== runId) return
      await speakOne(piece, pitch, id)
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
          await speakOne(line.speaker, 1, id)
          if (id !== runId) return
          await sleep(200)
        }
        lastSpeaker = line.speaker
      }
      speakingPart.value = 'content'
      const pitch = line.kind === 'dialogue' && line.speaker ? (cast.value.pitchBySpeaker.get(line.speaker) ?? 1) : 1
      await speak(line.content, pitch, id)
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
    alive.clear()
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
    cast,
    speakers,
    play,
    stop,
    next: () => step(1),
    prev: () => step(-1),
  }
}
