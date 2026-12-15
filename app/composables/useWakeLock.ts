/**
 * タブが表示されている間は画面を消灯させない。
 * タブが裏に回ると OS 側で自動解除されるので、戻ってきたら取り直す。
 */
export function useWakeLock(enabled: Ref<boolean>) {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator
  const active = ref(false)
  let sentinel: WakeLockSentinel | null = null

  async function acquire() {
    if (!supported || !enabled.value || sentinel || document.visibilityState !== 'visible') return
    try {
      sentinel = await navigator.wakeLock.request('screen')
      active.value = true
      sentinel.addEventListener('release', () => {
        sentinel = null
        active.value = false
      })
    }
    catch {
      active.value = false
    }
  }

  async function release() {
    await sentinel?.release().catch(() => {})
    sentinel = null
    active.value = false
  }

  const onVisibility = () => {
    if (document.visibilityState === 'visible') acquire()
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibility)
    // Safari などはユーザー操作後でないと取れないことがあるので、操作のたびに試す
    window.addEventListener('pointerdown', acquire, { passive: true })
    acquire()
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pointerdown', acquire)
    release()
  })
  watch(enabled, v => (v ? acquire() : release()))

  return { supported, active }
}
