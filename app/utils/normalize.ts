/**
 * Gemini のスキル「Playscript PDF to JSON」が出力する JSON を読む。
 *
 *   interface Block {
 *     scene?: string                          // シーン名。なければキーごと省略
 *     kind: 'dialogue' | 'stageDirection'     // セリフ / ト書き
 *     content: string
 *     speaker?: string                        // dialogue のときだけ
 *   }
 *   type OutputJson = Block[]
 *
 * 出力は 10 ページ単位で、本文に「処理範囲: 1-10ページ / 全42ページ」が付く。
 */

export type Kind = 'dialogue' | 'stageDirection'

export interface Block {
  /** JSON に書かれていたシーン名（なければ undefined） */
  scene?: string
  kind: Kind
  speaker?: string
  content: string
}

export interface PageRange {
  from: number
  to: number
  total?: number
}

export interface ParseResult {
  blocks: Block[]
  /** スキーマに合わず読み飛ばしたブロック数 */
  skipped: number
  pages?: PageRange
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

export function toBlock(v: unknown): Block | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const content = str(o.content)
  if (!content) return null
  const speaker = str(o.speaker)
  // kind が抜けていても、話者があればセリフとみなす
  const kind: Kind | undefined = o.kind === 'dialogue' || o.kind === 'stageDirection'
    ? o.kind
    : (speaker ? 'dialogue' : undefined)
  if (!kind) return null
  return {
    scene: str(o.scene),
    kind,
    speaker: kind === 'dialogue' ? speaker : undefined,
    content,
  }
}

/** テキストの中から JSON 配列/オブジェクトを括弧の対応で切り出す（パースできないものは捨てる） */
function scanJsonValues(s: string): unknown[] {
  const out: unknown[] = []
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
    if (c === '"' && depth > 0) inStr = true
    else if (c === '{' || c === '[') {
      if (depth === 0) start = i
      depth++
    }
    else if ((c === '}' || c === ']') && depth > 0) {
      depth--
      if (depth === 0) {
        try {
          out.push(JSON.parse(s.slice(start, i + 1)))
        }
        catch {}
      }
    }
  }
  return out
}

const PAGE_RE = /処理範囲\s*[:：]?\s*(\d+)\s*[-‐–—〜~～ー]\s*(\d+)\s*ページ(?:\s*[/／]\s*全\s*(\d+)\s*ページ)?/

/**
 * 貼り付けたテキスト（Gemini の返答をまるごと貼ってもよい）か JSON ファイルの中身を読む。
 * ```json のコードブロックがあればその中だけを読む。複数あれば全部つなげる。
 */
export function parseInput(raw: string): ParseResult {
  const fenced = [...raw.matchAll(/```(?:json)?[^\S\n]*\n([\s\S]*?)```/gi)].map(m => m[1] ?? '')
  const values: unknown[] = []
  for (const chunk of fenced.length ? fenced : [raw]) {
    const t = chunk.trim()
    try {
      values.push(JSON.parse(t))
    }
    catch {
      values.push(...scanJsonValues(t))
    }
  }
  if (!values.length) throw new Error('JSON が見つかりませんでした')

  const items = values.flatMap(v => (Array.isArray(v) ? v : [v]))
  const blocks: Block[] = []
  let skipped = 0
  for (const it of items) {
    const b = toBlock(it)
    if (b) blocks.push(b)
    else skipped++
  }
  if (!blocks.length) throw new Error('セリフ・ト書きのブロックが見つかりませんでした（kind と content が必要です）')

  const m = raw.match(PAGE_RE)
  const pages = m ? { from: Number(m[1]), to: Number(m[2]), total: m[3] ? Number(m[3]) : undefined } : undefined
  return { blocks, skipped, pages }
}

/** 取り込んだページ範囲から、抜けているページ範囲を出す */
export function missingPages(ranges: PageRange[]): string[] {
  if (!ranges.length) return []
  const total = Math.max(...ranges.map(r => r.total ?? 0), ...ranges.map(r => r.to))
  const sorted = [...ranges].sort((a, b) => a.from - b.from)
  const gaps: string[] = []
  let next = 1
  for (const r of sorted) {
    if (r.from > next) gaps.push(r.from - 1 === next ? `${next}` : `${next}-${r.from - 1}`)
    next = Math.max(next, r.to + 1)
  }
  if (next <= total) gaps.push(next === total ? `${total}` : `${next}-${total}`)
  return gaps
}

/**
 * 長いセリフは Chrome などで途中で切れることがあるので、文の切れ目で分けて読む。
 * 日本語は 1 文字あたりの読み上げ時間が長いので、1 回あたり 80 文字程度に抑える。
 */
export function splitForSpeech(text: string, max = 80): string[] {
  const sentences = (text.match(/[.!?。！？…]*[^.!?。！？…]+(?:[.!?。！？…]+["'”’」』)]*|$)/g) ?? [text])
    .map(s => s.trim())
    .filter(Boolean)
  const pieces: string[] = []
  for (const s of sentences) {
    if (s.length <= max) {
      pieces.push(s)
      continue
    }
    // それでも長い文は読点・カンマで分ける
    let buf = ''
    for (const part of s.split(/(?<=[,;:、，；：])\s*/)) {
      if (buf && (buf + part).length > max) {
        pieces.push(buf)
        buf = ''
      }
      buf += part
    }
    if (buf) pieces.push(buf)
  }
  // 短い断片は前とつなげる（細切れだと間が不自然になる）
  return pieces.reduce<string[]>((acc, s) => {
    const last = acc[acc.length - 1]
    if (last !== undefined && (last + s).length <= max && (last.length < 40 || s.length < 12)) acc[acc.length - 1] = last + s
    else acc.push(s)
    return acc
  }, [])
}
