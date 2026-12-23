export function createScoreboardRefreshQueue(refresh: () => Promise<void>) {
  let running = false
  let pending = false
  let stopped = false

  async function run() {
    if (running || stopped) return
    running = true
    try {
      while (pending && !stopped) {
        pending = false
        await refresh()
      }
    } finally {
      running = false
    }
  }

  return {
    request() {
      if (stopped) return
      pending = true
      void run().catch((error: unknown) => console.error('Obnovenie obrazovky kurtu zlyhalo:', error))
    },
    stop() {
      stopped = true
      pending = false
    },
  }
}
