/** localStorage に保存される ref（壊れた値・使えない環境では初期値に戻る） */
export function usePersisted<T>(key: string, initial: T) {
  let start = initial
  try {
    const raw = localStorage.getItem(key)
    if (raw !== null) {
      const parsed = JSON.parse(raw)
      start = (initial && typeof initial === 'object' && !Array.isArray(initial))
        ? { ...initial, ...parsed }
        : parsed
    }
  }
  catch {}
  const state = ref(start) as Ref<T>
  watch(state, (v) => {
    try {
      localStorage.setItem(key, JSON.stringify(v))
    }
    catch {}
  }, { deep: true })
  return state
}
