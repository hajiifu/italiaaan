/**
 * バックグラウンド再生の補助。
 *
 * speechSynthesis 単体だと、タブが裏に回ったときにタイマーが間引かれたり
 * OS にメディア再生中と見なされずに止められたりする。
 * ほぼ無音の音声をループ再生しておくと「音を出しているページ」扱いになり、
 * Media Session（ロック画面・通知のコントロール）も使えるようになる。
 */

function makeNearSilentWav(seconds = 2, sampleRate = 8000): string {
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
  // 完全な無音だと「再生していない」と判定するブラウザがあるので、聞こえない程度の振幅を入れる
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
  let audio: HTMLAudioElement | null = null
  const hasMediaSession = typeof navigator !== 'undefined' && 'mediaSession' in navigator

  function ensureAudio() {
    if (audio) return audio
    audio = new Audio(makeNearSilentWav())
    audio.loop = true
    audio.volume = 0.01
    return audio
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

  /** ユーザー操作の中で呼ぶこと（自動再生制限のため） */
  async function start() {
    const a = ensureAudio()
    setupMediaSession()
    try {
      await a.play()
    }
    catch {}
    if (hasMediaSession) navigator.mediaSession.playbackState = 'playing'
  }

  function stop() {
    audio?.pause()
    if (hasMediaSession) navigator.mediaSession.playbackState = 'paused'
  }

  function setMetadata(title: string, artist: string) {
    if (!hasMediaSession) return
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Italiano Speaker' })
  }

  onBeforeUnmount(() => {
    audio?.pause()
    if (audio?.src) URL.revokeObjectURL(audio.src)
    audio = null
  })

  return { start, stop, setMetadata }
}
