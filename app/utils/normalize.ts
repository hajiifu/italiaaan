/**
 * 投下された JSON（形はスキルの出力に合わせて柔軟に受ける）を
 * 読み上げ用の行（Line）の配列に正規化する。
 *
 * 受け付ける形の例:
 *   - [{ "scene": "Al bar", "italian": "Un caffè, per favore.", "japanese": "コーヒーをください" }, ...]
 *   - { "scene": "Al bar", "lines": [{ "text": "...", "translation": "..." }] }
 *   - { "scenes": [{ "scene": "...", "dialogue": [...] }] }
 *   - ["Ciao!", "Come stai?"]
 *
 * ト書き（kind: 'direction'）とみなすもの:
 *   - type / kind / speaker などが "direction" "narration" "ト書き" "didascalia" など
 *   - "direction" "stage_direction" "didascalia" などのキーに文が入っている
 *   - 話者がなく、文全体が（ ）や [ ] で囲まれている
 * キー名が違う場合は下の *_KEYS に足せば拾える。
 */

export interface Line {
  id: string
  sourceId: string
  scene: string | null
  /** dialogue = セリフ / direction = ト書き */
  kind: 'dialogue' | 'direction'
  text: string
  translation?: string
  speaker?: string
  lang?: string
  note?: string
}

const TEXT_KEYS = ['italian', 'it', 'text', 'sentence', 'phrase', 'utterance', 'speech', 'line', 'content', 'original', 'source']
const TRANS_KEYS = ['japanese', 'ja', 'jp', 'translation', 'translated', 'meaning', 'target']
const SPEAKER_KEYS = ['speaker', 'role', 'character', 'who', 'person']
const NOTE_KEYS = ['note', 'notes', 'explanation', 'comment', 'hint', 'grammar']
const DIRECTION_TEXT_KEYS = ['direction', 'stage_direction', 'stageDirection', 'didascalia', 'narration', 'action', 'togaki']
const KIND_KEYS = ['type', 'kind', 'category']
const DIRECTION_WORDS = new Set(['direction', 'directions', 'stage', 'stage_direction', 'stagedirection', 'stage direction', 'narration', 'narrator', 'description', 'action', 'didascalia', 'narratore', 'narratrice', 'ト書き', 'とがき', 'ナレーション', 'ナレーター', '地の文'])
const isDirectionWord = (s?: string) => !!s && DIRECTION_WORDS.has(s.trim().toLowerCase())
const isBracketed = (s: string) => /^\s*[(（\[［【].*[)）\]］】]\s*$/s.test(s)
const LANG_KEYS = ['lang', 'language', 'locale']
const SCENE_KEYS = ['scene', 'sceneName', 'scene_name', 'sceneTitle', 'scene_title']
const SCENE_TITLE_KEYS = [...SCENE_KEYS, 'title', 'name']
const LIST_KEYS = ['lines', 'items', 'sentences', 'phrases', 'dialogue', 'dialog', 'conversation', 'conversations', 'script', 'examples', 'entries', 'data', 'scenes']

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function pickString(o: Obj, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number') return String(v)
  }
  return undefined
}

function sceneOf(o: Obj): string | undefined {
  return pickString(o, SCENE_KEYS)
}

export function normalize(input: unknown, sourceId: string): Line[] {
  const out: Line[] = []
  let n = 0

  const push = (partial: Omit<Line, 'id' | 'sourceId'>) => {
    out.push({ id: `${sourceId}:${n++}`, sourceId, ...partial })
  }

  const walk = (node: unknown, scene: string | null) => {
    if (typeof node === 'string') {
      const t = node.trim()
      if (t) push({ scene, kind: isBracketed(t) ? 'direction' : 'dialogue', text: t })
      return
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, scene)
      return
    }
    if (!isObj(node)) return

    // scene がオブジェクトで、その中に行が入っているパターン
    if (isObj(node.scene)) {
      walk(node.scene, scene)
      return
    }

    const directionText = pickString(node, DIRECTION_TEXT_KEYS)
    const text = pickString(node, TEXT_KEYS) ?? directionText
    const listKey = LIST_KEYS.find(k => Array.isArray(node[k]))

    // 子に行リストを持つ → シーン（またはコンテナ）
    if (listKey && !text) {
      const ownScene = listKey === 'scenes' ? sceneOf(node) : pickString(node, SCENE_TITLE_KEYS)
      walk(node[listKey], ownScene ?? scene)
      return
    }

    if (text) {
      let speaker = pickString(node, SPEAKER_KEYS)
      const direction = isDirectionWord(pickString(node, KIND_KEYS))
        || isDirectionWord(speaker)
        || (text === directionText && !pickString(node, TEXT_KEYS))
        || (!speaker && isBracketed(text))
      if (direction && isDirectionWord(speaker)) speaker = undefined
      push({
        scene: sceneOf(node) ?? scene,
        kind: direction ? 'direction' : 'dialogue',
        text,
        translation: pickString(node, TRANS_KEYS),
        speaker,
        lang: pickString(node, LANG_KEYS),
        note: pickString(node, NOTE_KEYS),
      })
      return
    }

    // 知らない形: 配列/オブジェクトの値を全部たどる
    const ownScene = sceneOf(node) ?? scene
    for (const v of Object.values(node)) {
      if (typeof v === 'object' && v !== null) walk(v, ownScene)
    }
  }

  walk(input, null)
  return out
}

/**
 * 貼り付けテキストから JSON を取り出す。
 * - 1つの JSON
 * - ```json フェンス付き
 * - 複数の JSON をそのまま連結 / 改行区切り（JSONL）
 * のどれでも受ける。
 */
export function parseManyJson(raw: string): unknown[] {
  // コードフェンスの記号だけ消して、中身もフェンス外もまとめて読む
  const chunks = [raw.replace(/```[a-z]*\s*$/gim, '\n')]
  const results: unknown[] = []

  for (const chunk of chunks) {
    const s = chunk.trim()
    if (!s) continue
    try {
      results.push(JSON.parse(s))
      continue
    }
    catch {
      // 連結された JSON を括弧の深さで切り出す
    }
    let depth = 0
    let start = -1
    let inStr = false
    let esc = false
    for (let i = 0; i < s.length; i++) {
      const c = s[i]
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === '"') inStr = false
        continue
      }
      if (c === '"') inStr = true
      else if (c === '{' || c === '[') {
        if (depth === 0) start = i
        depth++
      }
      else if (c === '}' || c === ']') {
        depth--
        if (depth === 0 && start >= 0) {
          results.push(JSON.parse(s.slice(start, i + 1)))
          start = -1
        }
      }
    }
    if (depth !== 0) throw new Error('JSON の括弧が閉じていません')
  }

  if (!results.length) throw new Error('JSON が見つかりません')
  return results
}
