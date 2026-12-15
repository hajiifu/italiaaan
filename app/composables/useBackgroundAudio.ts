/**
 * バックグラウンド再生の補助。
 *
 * speechSynthesis の読み上げは <audio> のような「メディア」として扱われないので、
 * タブが裏に回ると Media Session（ロック画面・通知・メディアキー）が出ず、
 * 端末によってはページごと凍結される。
 * そこで、裏に回っている間だけ聞こえない音声をループ再生してメディア再生中として扱わせる。
 *
 * 電池の消費と他アプリへの影響を減らすための方針:
 * - 表に出ている間は鳴らさない（タブが見えている間はこの細工がいらない）
 * - 再生ボタン（ユーザー操作）の中で一度だけ再生して止め、後から play() できるようにしておく
 * - OS や他のアプリに止められたら（通話・イヤホンを抜いた・他アプリの再生など）鳴らし直さない
 */

/** 8kHz・16bit・モノラル。Android の通知は 5 秒以上のメディアにしか出ないので 10 秒にする（約 160KB） */
function makeNearSilentWav(seconds = 10, sampleRate = 8000): string {
  const samples = seconds * sampleRate
  const buf = new ArrayBuffer(44 + samples * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  v.setUint32(4, 36 + samples * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  w(36, 'data')
  v.setUint32(40, samples * 2, true)
  // 全部 0 だと無音のメディアとして扱うブラウザがあるので、最小の振幅（±1）を入れる。耳には聞こえない
  for (let i = 0; i < samples; i++) v.setInt16(44 + i * 2, i % 2 ? 1 : -1, true)
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
}

export interface MediaHandlers {
  play: () => void
  pause: () => void
  next: () => void
  prev: () => void
}

export function useBackgroundAudio(handlers: MediaHandlers) {
  const hasMediaSession = typeof navigator !== 'undefined' && 'mediaSession' in navigator
  let audio: HTMLAudioElement | null = null
  /** 読み上げ中で、バックグラウンド再生が有効 */
  let wanted = false
  /** 自分で止めた pause イベントを外からの停止と区別する */
  let selfPausing = false
  /** OS などに止められたので、次にユーザーが再生するまで鳴らさない */
  let interrupted = false

  function ensureAudio() {
    if (audio) return audio
    audio = new Audio(makeNearSilentWav())
    audio.loop = true
    audio.volume = 0.01
    audio.addEventListener('pause', () => {
      if (selfPausing) {
        selfPausing = false
        return
      }
      if (wanted) interrupted = true
    })
    return audio
  }

  function pauseSelf() {
    if (audio && !audio.paused) {
      selfPausing = true
      audio.pause()
    }
  }

  function sync() {
    if (!audio) return
    const shouldPlay = wanted && !interrupted && document.visibilityState === 'hidden'
    if (shouldPlay && audio.paused) audio.play().catch(() => {})
    else if (!shouldPlay) pauseSelf()
  }

  function setupMediaSession() {
    if (!hasMediaSession) return
    const ms = navigator.mediaSession
    const set = (a: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(a, fn)
      }
      catch {}
    }
    set('play', handlers.play)
    set('pause', handlers.pause)
    set('stop', handlers.pause)
    set('nexttrack', handlers.next)
    set('previoustrack', handlers.prev)
  }

  /** ユーザー操作の中で呼ぶこと（自動再生制限を解くため） */
  function start() {
    const a = ensureAudio()
    setupMediaSession()
    wanted = true
    interrupted = false
    if (a.paused) {
      // ここで一度鳴らしておくと、あとでタブが裏に回ったときに play() できる
      a.play().then(sync, () => {})
    }
    else sync()
    if (hasMediaSession) navigator.mediaSession.playbackState = 'playing'
  }

  function stop() {
    wanted = false
    pauseSelf()
    if (hasMediaSession) navigator.mediaSession.playbackState = 'paused'
  }

  function setMetadata(title: string, artist: string) {
    if (!hasMediaSession) return
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Italiaaan' })
  }

  onMounted(() => document.addEventListener('visibilitychange', sync))
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', sync)
    wanted = false
    pauseSelf()
    if (audio?.src) URL.revokeObjectURL(audio.src)
    audio = null
  })

  return { start, stop, setMetadata }
}
