import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { MatchAudio } from '../lib/match-audio.ts'
import { getWinnerAnnouncement, isPointAnnouncement } from '../lib/live-match-scoring.ts'
import { getAmericanoState, parseAmericanoScore } from '../lib/americano-scoring.ts'

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

test('winner fanfare precedes named speech once, uses the same player and respects mute', async () => {
  const original = { fetch: globalThis.fetch, Audio: globalThis.Audio, context: globalThis.AudioContext, create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  const requests = []
  const fallbacks = []
  const clips = []
  const events = []
  let players = 0
  let muted = false
  class AudioMock {
    constructor() { players++ }
    async play() {
      events.push(clips.at(-1).type)
      if (clips.at(-1).type === 'audio/wav') queueMicrotask(() => this.onended?.())
    }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  globalThis.AudioContext = class {
    constructor() { assert.fail('Fanfare must work without Web Audio support') }
  }
  globalThis.Audio = AudioMock
  URL.createObjectURL = (blob) => { clips.push(blob); return `blob:victory-${clips.length}` }
  URL.revokeObjectURL = () => {}
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body))
    return new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
  }
  const makeAudio = () => new MatchAudio({
    matchId: id, isMuted: () => muted, onStatus() {}, stopFallback() {},
    fallback: (text, language) => fallbacks.push({ text, language }),
  })
  const speech = makeAudio()
  const silent = makeAudio()
  const unavailable = makeAudio()
  try {
    const text = 'Zápas vyhral tím jedna. Víťazná dvojica: Martin a Peter.'
    await Promise.all([speech.celebrate(text, 'sk'), speech.celebrate(text, 'sk')])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].text, text)
    assert.equal(requests[0].language, 'sk')
    assert.deepEqual(events, ['audio/wav', 'audio/mpeg'])
    assert.equal(players, 1)
    const wav = new DataView(await clips[0].arrayBuffer())
    assert.equal(wav.getUint32(24, true), 22050)
    assert.equal(wav.getUint32(40, true) / 2 / 22050, 2.4)
    assert.equal(Buffer.from(await clips[0].arrayBuffer()).subarray(0, 4).toString(), 'RIFF')
    assert.ok(Array.from({ length: (wav.byteLength - 44) / 2 }, (_, index) => wav.getInt16(44 + index * 2, true)).some(value => value !== 0))
    speech.stop()
    muted = true
    await silent.celebrate(text, 'sk')
    assert.equal(requests.length, 1)
    assert.equal(clips.length, 2)
    muted = false
    await silent.celebrate(text, 'sk')
    assert.equal(requests.length, 1)
    globalThis.AudioContext = undefined
    globalThis.fetch = async () => new Response('failed', { status: 502 })
    await unavailable.celebrate('Team 2 won the match. Winning pair.', 'en')
    assert.deepEqual(fallbacks, [{ text: 'Team 2 won the match. Winning pair.', language: 'en' }])
    globalThis.fetch = async (url, options) => {
      requests.push(JSON.parse(options.body))
      return new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
    }
    speech.resetCelebration()
    await speech.celebrate(text, 'sk')
    assert.equal(requests.length, 1, 'Re-celebration reuses the cached named announcement')
    assert.deepEqual(events.slice(-2), ['audio/wav', 'audio/mpeg'])
  } finally {
    speech.stop(); silent.stop(); unavailable.stop()
    globalThis.fetch = original.fetch
    globalThis.Audio = original.Audio
    globalThis.AudioContext = original.context
    URL.createObjectURL = original.create
    URL.revokeObjectURL = original.revoke
  }
})

test('stopping a fanfare cancels winner speech and playback failure still attempts the named announcement', async () => {
  const original = { fetch: globalThis.fetch, Audio: globalThis.Audio, create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  const blobs = new Map()
  const requests = []
  const statuses = []
  let player
  let denyFanfare = false
  let urls = 0
  class AudioMock {
    constructor() { player = this }
    async play() {
      if (denyFanfare && blobs.get(this.src).type === 'audio/wav') {
        const error = new Error('Autoplay denied')
        error.name = 'NotAllowedError'
        throw error
      }
    }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  globalThis.Audio = AudioMock
  URL.createObjectURL = blob => { const url = `blob:${++urls}`; blobs.set(url, blob); return url }
  URL.revokeObjectURL = () => {}
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body).text)
    return new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
  }
  const makeAudio = () => new MatchAudio({
    matchId: id, isMuted: () => false, onStatus: (status, failure) => statuses.push({ status, failure }),
    stopFallback() {}, fallback() { assert.fail('Primary winner speech should still play') },
  })
  const speech = makeAudio()
  const failedFanfare = makeAudio()
  try {
    const pending = speech.celebrate('Winning pair: Martin and Peter.', 'en')
    assert.equal(requests.length, 0, 'Speech must wait for the fanfare to end')
    assert.equal(blobs.get(player.src).type, 'audio/wav')
    const staleEnded = player.onended
    speech.stop()
    await speech.speak('New announcement.', 'en')
    const activeUrl = player.src
    staleEnded()
    await pending
    assert.deepEqual(requests, ['New announcement.'])
    assert.equal(player.src, activeUrl, 'Cancelled fanfare must not release newer audio')
    denyFanfare = true
    await failedFanfare.celebrate('Winning pair: Jana and Eva.', 'en')
    assert.deepEqual(requests, ['New announcement.', 'Winning pair: Jana and Eva.'])
    assert.ok(statuses.some(entry => entry.status === 'failed' && entry.failure === 'blocked'))
    assert.equal(statuses.at(-1).status, 'ready')
  } finally {
    speech.stop(); failedFanfare.stop()
    globalThis.fetch = original.fetch
    globalThis.Audio = original.Audio
    URL.createObjectURL = original.create
    URL.revokeObjectURL = original.revoke
  }
})

test('audio respects mute, cleans up URLs and falls back only for current announcements', async () => {
  const original = { fetch: globalThis.fetch, Audio: globalThis.Audio, create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  let muted = false
  let requests = 0
  let stopFallback = 0
  const fallbacks = []
  const statuses = []
  const audios = []
  const revoked = []
  const deferred = []
  class AudioMock {
    paused = false
    constructor(url) { this.url = url; audios.push(this) }
    async play() { this.played = true }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
  }
  globalThis.Audio = AudioMock
  URL.createObjectURL = () => `blob:test-${audios.length}`
  URL.revokeObjectURL = (url) => revoked.push(url)
  globalThis.fetch = async (url, options) => {
    requests++
    assert.equal(url, '/api/match-speech')
    assert.equal(JSON.parse(options.body).matchId, id)
    assert.equal(JSON.parse(options.body).language, requests === 1 ? 'sk' : 'en')
    return new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
  }
  const speech = new MatchAudio({
    matchId: id,
    isMuted: () => muted,
    onStatus: (status) => statuses.push(status),
    fallback: (text, language) => fallbacks.push({ text, language }),
    stopFallback: () => stopFallback++,
  })
  try {
    muted = true
    await speech.speak('Muted', 'sk')
    assert.equal(requests, 0)
    muted = false
    await speech.speak('Podáva Tím 1.', 'sk')
    assert.equal(audios[0].played, true)
    assert.equal(statuses.at(-1), 'ready')
    audios[0].onended()
    assert.equal(revoked.length, 1)
    await speech.speak('Point for Team 1.', 'en')
    muted = true
    speech.stop()
    assert.equal(audios[0].paused, true)
    assert.equal(revoked.length, 2)
    muted = false
    globalThis.fetch = async () => new Response('failed', { status: 502 })
    await speech.speak('Bod pre tím jedna.', 'sk')
    assert.deepEqual(fallbacks.at(-1), { text: 'Bod pre tím jedna.', language: 'sk' })
    globalThis.fetch = async () => { throw new TypeError('Network offline') }
    await speech.speak('Game score reset.', 'en')
    assert.equal(fallbacks.at(-1).language, 'en')
    globalThis.fetch = () => new Promise((resolve) => deferred.push(resolve))
    const stale = speech.speak('old', 'sk')
    const current = speech.speak('new', 'en')
    deferred[0](new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } }))
    await stale
    assert.equal(audios.length, 1)
    muted = true
    speech.stop()
    deferred[1](new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } }))
    await current
    assert.equal(audios.length, 1)
    assert.equal(fallbacks.length, 2)
    muted = false
    globalThis.fetch = async () => new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
    AudioMock.prototype.play = async function () {
      this.onerror()
      throw new Error('Playback denied')
    }
    await speech.speak('Podáva Tím 2.', 'sk')
    assert.equal(fallbacks.length, 3)
    assert.equal(revoked.length, 3)
    assert.ok(stopFallback > 0)
  } finally {
    speech.stop()
    globalThis.fetch = original.fetch
    globalThis.Audio = original.Audio
    URL.createObjectURL = original.create
    URL.revokeObjectURL = original.revoke
  }
})

test('repeated match announcements reuse one player and bounded clips, recover after failures', async () => {
  const original = { fetch: globalThis.fetch, Audio: globalThis.Audio, create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  const requests = []
  const statuses = []
  const fallbacks = []
  let players = 0
  let failure = null
  let playbackFailure = false
  let player
  class AudioMock {
    constructor() { players++; player = this }
    async play() {
      if (playbackFailure) throw new DOMException('Autoplay blocked', 'NotAllowedError')
    }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  globalThis.Audio = AudioMock
  URL.createObjectURL = () => 'blob:cached'
  URL.revokeObjectURL = () => {}
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body))
    if (failure === 'network') throw new TypeError('Offline')
    if (failure === 'service') return new Response('unavailable', { status: 502 })
    return new Response('mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
  }
  const audio = new MatchAudio({
    matchId: id, isMuted: () => false,
    onStatus: (status, failure) => statuses.push({ status, failure }),
    fallback: text => fallbacks.push(text), stopFallback() {},
  })
  try {
    for (let i = 0; i < 100; i++) {
      await audio.speak('Bod pre tím jedna.', 'sk')
      player.onended()
    }
    assert.equal(players, 1)
    assert.equal(requests.length, 1)
    assert.equal(fallbacks.length, 0)
    failure = 'network'
    await audio.speak('Bod pre tím jedna.', 'sk')
    assert.equal(requests.length, 1)
    await audio.speak('Point for Team 1.', 'en')
    assert.deepEqual(statuses.at(-1), { status: 'failed', failure: 'network' })
    failure = 'service'
    await audio.speak('Point for Team 1.', 'en')
    assert.deepEqual(statuses.at(-1), { status: 'failed', failure: 'service' })
    failure = null
    await audio.speak('Point for Team 1.', 'en')
    assert.deepEqual(statuses.at(-1), { status: 'ready', failure: undefined })
    playbackFailure = true
    await audio.speak('Point for Team 1.', 'en')
    assert.deepEqual(statuses.at(-1), { status: 'failed', failure: 'blocked' })
    playbackFailure = false
    await audio.speak('Point for Team 1.', 'en')
    assert.equal(statuses.at(-1).status, 'ready')
    for (let i = 0; i < 65; i++) await audio.speak(`clip ${i}`, 'en')
    const before = requests.length
    await audio.speak('Bod pre tím jedna.', 'sk')
    assert.equal(requests.length, before + 1)
    assert.equal(players, 1)
    let largeRequests = 0
    let bytes = 1_000_000
    globalThis.fetch = async () => {
      largeRequests++
      return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'audio/mpeg' } })
    }
    for (let i = 0; i < 9; i++) await audio.speak(`large ${i}`, 'sk')
    await audio.speak('large 0', 'sk')
    assert.equal(largeRequests, 10, 'byte budget must evict the oldest 1 MB clip')
    bytes = 2_000_001
    await audio.speak('oversized', 'sk')
    assert.deepEqual(statuses.at(-1), { status: 'failed', failure: 'service' })
    bytes = 10
    await audio.speak('oversized', 'sk')
    assert.equal(largeRequests, 12, 'invalid audio must not be cached')
    assert.equal(statuses.at(-1).status, 'ready')
  } finally {
    audio.stop()
    globalThis.fetch = original.fetch
    globalThis.Audio = original.Audio
    URL.createObjectURL = original.create
    URL.revokeObjectURL = original.revoke
  }
})

async function loadRoute() {
  const calls = []
  const errors = []
  let visible = true
  let providerFailure = null
  let match = {
    id, set_format: 'standard', team_a_sets: 0, team_b_sets: 0,
    team_a_player1_name: 'Martin', team_a_player2_name: 'Peter',
    team_b_player1_name: 'Jana', team_b_player2_name: 'Eva',
  }
  const supabase = {
    from: () => ({ select: (columns) => ({ eq: () => ({
      maybeSingle: async () => ({ data: visible
        ? Object.fromEntries(columns.split(',').map(column => column.trim()).map(column => [column, match[column]]))
        : null, error: null }),
    }) }) }),
  }
  const context = vm.createContext({
    Request, Response, URL, AbortSignal, Date,
    console: { error: (...args) => errors.push(args), log: () => {} },
    process: { env: { ELEVENLABS_API_KEY: 'server-secret-test', ELEVENLABS_VOICE_ID: '2bNrEsM0omyhLiEyOwqY' } },
    fetch: async (url, options) => {
      calls.push({ url, options })
      if (providerFailure) return new Response(providerFailure.text, { status: providerFailure.status })
      return new Response('mock-mp3', { headers: { 'Content-Type': 'audio/mpeg' } })
    },
  })
  const source = await readFile(new URL('../app/api/match-speech/route.ts', import.meta.url), 'utf8')
  const module = new vm.SourceTextModule(stripTypeScriptTypes(source), { context })
  const americanoSource = await readFile(new URL('../lib/americano-announcements.ts', import.meta.url), 'utf8')
  const americanoModule = new vm.SourceTextModule(stripTypeScriptTypes(americanoSource), { context })
  await americanoModule.link(async () => new vm.SyntheticModule(['getAmericanoState'], function () {
    this.setExport('getAmericanoState', getAmericanoState)
  }, { context }))
  await americanoModule.evaluate()
  await module.link(async (name) => {
    if (name === '@/lib/americano-announcements') return americanoModule
    if (name === '@/lib/americano-scoring') return new vm.SyntheticModule(['parseAmericanoScore'], function () {
      this.setExport('parseAmericanoScore', parseAmericanoScore)
    }, { context })
    if (name === '@/lib/live-match-scoring') {
      return new vm.SyntheticModule(['getWinnerAnnouncement', 'isPointAnnouncement'], function () {
        this.setExport('getWinnerAnnouncement', getWinnerAnnouncement)
        this.setExport('isPointAnnouncement', isPointAnnouncement)
      }, { context })
    }
    if (name === 'node:crypto') {
      return new vm.SyntheticModule(['createHash'], function () {
        this.setExport('createHash', createHash)
      }, { context })
    }
    assert.equal(name, '@/lib/supabase/server')
    const dependency = new vm.SyntheticModule(['createClient'], function () {
      this.setExport('createClient', async () => supabase)
    }, { context })
    return dependency
  })
  await module.evaluate()
  const post = (text, { origin = 'https://riva.test', matchId = id, host = 'riva.test', url = 'https://riva.test/api/match-speech', language } = {}) => module.namespace.POST(new Request(url, {
    method: 'POST',
    headers: { Origin: origin, Host: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, matchId, language }),
  }))
  return { post, calls, errors, context, setVisible: (value) => { visible = value },
    setMatch: (value) => { match = { ...match, ...value } },
    setFailure: (status = 401, text = 'Provider rejected key server-secret-test') => { providerFailure = { status, text } } }
}

test('Americano uses the configured scoring voices and validates persisted match announcements', async () => {
  const route = await loadRoute()
  route.setMatch({ americano_score: { firstServer: { team: 'TEAM_A', player: 1 }, points: ['TEAM_A', 'TEAM_B'] } })
  assert.equal((await route.post('Skóre 1 ku 1. Podáva Jana.', { language: 'sk' })).status, 200)
  assert.match(route.calls.at(-1).url, /2bNrEsM0omyhLiEyOwqY$/)
  assert.equal((await route.post('Score 1 to 1. Jana serves.', { language: 'en' })).status, 200)
  assert.match(route.calls.at(-1).url, /wAGzRVkxKEs8La0lmdrE$/)
  assert.equal((await route.post('Score 7 to 1.', { language: 'en' })).status, 400)
  assert.equal((await route.post('Score 1 to 1. Someone else serves.', { language: 'en' })).status, 400)
  route.setMatch({ americano_score: { firstServer: { team: 'TEAM_A', player: 1 }, points: Array(12).fill('TEAM_A') } })
  assert.equal((await route.post('The winners are Martin and Peter. Score 12 to 0.', { language: 'en' })).status, 200)
  assert.equal((await route.post('The winners are Jana and Eva. Score 12 to 0.', { language: 'en' })).status, 400)
  route.setMatch({ americano_score: { firstServer: { team: 'TEAM_A', player: 1 }, points: Array.from({ length: 12 }, (_, i) => i % 2 ? 'TEAM_A' : 'TEAM_B') } })
  assert.equal((await route.post('Zápas sa skončil remízou. Skóre 6 ku 6.', { language: 'sk' })).status, 200)
  route.setMatch({ americano_score: { rules: 'first_to_13', firstServer: { team: 'TEAM_A', player: 1 }, points: [...Array.from({ length: 24 }, (_, i) => i % 2 ? 'TEAM_B' : 'TEAM_A'), 'TEAM_A'] } })
  assert.equal((await route.post('The winners are Martin and Peter. Score 13 to 12.', { language: 'en' })).status, 200)
  assert.equal((await route.post('The match is a draw. Score 13 to 12.', { language: 'en' })).status, 400)
  route.setMatch({ americano_score: { rules: 'first_to_15_tiebreak', firstServer: { team: 'TEAM_A', player: 1 }, points: [...Array.from({ length: 28 }, (_, i) => i % 2 ? 'TEAM_B' : 'TEAM_A'), 'TEAM_A'] } })
  assert.equal((await route.post('The winners are Martin and Peter. Score 15 to 14.', { language: 'en' })).status, 200)
  assert.equal((await route.post('The match is a draw. Score 15 to 14.', { language: 'en' })).status, 400)
})

test('language selects separate voices and caches without changing Slovak delivery settings', async () => {
  const route = await loadRoute()
  const text = 'Team 1 serves.'
  assert.equal((await route.post(text, { language: 'de' })).status, 400)
  assert.equal(route.calls.length, 0)
  assert.equal((await route.post(text, { language: 'en' })).status, 200)
  assert.equal(route.calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/wAGzRVkxKEs8La0lmdrE')
  assert.equal((await route.post(text, { language: 'sk' })).status, 200)
  assert.equal(route.calls[1].url, 'https://api.elevenlabs.io/v1/text-to-speech/2bNrEsM0omyhLiEyOwqY')
  assert.deepEqual(JSON.parse(route.calls[0].options.body).voice_settings, { stability: 0.8, similarity_boost: 0.75, speed: 0.9, style: 0 })
  assert.deepEqual(JSON.parse(route.calls[1].options.body).voice_settings, { stability: 0.8, similarity_boost: 0.75, speed: 0.9, style: 0 })
  assert.equal(JSON.parse(route.calls[0].options.body).model_id, 'eleven_multilingual_v2')
  assert.equal(JSON.parse(route.calls[0].options.body).language_code, undefined)
  assert.equal(JSON.parse(route.calls[1].options.body).model_id, 'eleven_flash_v2_5')
  assert.equal(JSON.parse(route.calls[1].options.body).language_code, 'sk')
  await route.post(text, { language: 'en' })
  await route.post(text)
  assert.equal(route.calls.length, 2)
  route.context.process.env.ELEVENLABS_VOICE_ID_EN = 'invalid'
  assert.equal((await route.post(text, { language: 'en' })).status, 503)
  assert.equal((await route.post(text, { language: 'sk' })).status, 200)
  route.context.process.env.ELEVENLABS_VOICE_ID_EN = 'abcdefghijklmnopqrst'
  assert.equal((await route.post(text, { language: 'en' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/abcdefghijklmnopqrst')
})

test('default Slovak announcer uses Matus and winner uses the configured scoring voice', async () => {
  const route = await loadRoute()
  delete route.context.process.env.ELEVENLABS_VOICE_ID
  assert.equal((await route.post('Podáva Tím 1.', { language: 'sk' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/Y6IUK3gCTk4fxRiN2cGE')
  assert.equal((await route.post('Team 1 serves.', { language: 'en' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/wAGzRVkxKEs8La0lmdrE')
  route.context.process.env.ELEVENLABS_VOICE_ID = 'abcdefghijklmnopqrst'
  assert.equal((await route.post('Podáva Tím 1.', { language: 'sk' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/abcdefghijklmnopqrst')
  route.setMatch({ team_a_sets: 2 })
  assert.equal((await route.post('Zápas vyhral tím jedna. Víťazná dvojica: Martin a Peter.', { language: 'sk' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/abcdefghijklmnopqrst')
  assert.equal(JSON.parse(route.calls.at(-1).options.body).voice_settings.speed, 0.9)
})

test('language enforcement remains isolated when Slovak and English use the same voice', async () => {
  const route = await loadRoute()
  route.context.process.env.ELEVENLABS_VOICE_ID_EN = route.context.process.env.ELEVENLABS_VOICE_ID
  for (const language of ['sk', 'en', 'sk', 'en']) {
    assert.equal((await route.post('Podáva Tím 1.', { language })).status, 200)
  }
  assert.equal(route.calls.length, 2)
  assert.equal(JSON.parse(route.calls[0].options.body).language_code, 'sk')
  assert.equal(JSON.parse(route.calls[1].options.body).language_code, undefined)
})

test('advantage, deuce and undo phrases are accepted for both announcement languages', async () => {
  const route = await loadRoute()
  for (const team of [1, 2]) {
    const word = team === 1 ? 'jedna' : 'dva'
    for (const text of [
      `Bod pre tím ${word}, výhoda pre tím ${word}.`, `Bod pre tím ${word}, zhoda.`,
      `Bod pre tím ${word}, tajbrejk a set pre tím ${word}.`,
      `Posledná zmena bola vrátená. Výhoda pre tím ${word}.`,
    ]) assert.equal((await route.post(text, { language: 'sk' })).status, 200)
    for (const text of [
      `Point for Team ${team}, advantage for Team ${team}.`, `Point for Team ${team}, deuce.`,
      `Point for Team ${team}, tiebreak and set for Team ${team}.`,
      `Last change undone. Advantage for Team ${team}.`,
    ]) assert.equal((await route.post(text, { language: 'en' })).status, 200)
  }
  for (const text of ['Skóre tajbrejku bolo vynulované.', 'Posledná zmena bola vrátená. Tajbrejk.']) {
    assert.equal((await route.post(text, { language: 'sk' })).status, 200)
  }
  for (const text of ['Tiebreak score reset.', 'Last change undone. Tiebreak.']) {
    assert.equal((await route.post(text, { language: 'en' })).status, 200)
  }
  assert.ok(route.calls.every(call => JSON.parse(call.options.body).text.endsWith('.')))
})

test('server uses private key, configured voice settings, audio caching and input/access validation', async () => {
  const route = await loadRoute()
  assert.equal((await route.post('Podáva Tím 1.', { origin: 'https://evil.test' })).status, 403)
  route.errors.length = 0
  assert.equal((await route.post('arbitrary paid synthesis')).status, 400)
  assert.equal((await route.post('Podáva Tím 1.', { matchId: 'bad' })).status, 400)
  route.setVisible(false)
  assert.equal((await route.post('Podáva Tím 1.')).status, 404)
  assert.equal(route.calls.length, 0)
  assert.equal((await route.post('Podáva Tím 1.', {
    url: 'http://0.0.0.0:3000/api/match-speech',
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
  })).status, 404)
  route.setVisible(true)
  const response = await route.post('Podáva Tím 1.')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'audio/mpeg')
  assert.equal(await response.text(), 'mock-mp3')
  assert.equal(route.calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/2bNrEsM0omyhLiEyOwqY')
  assert.equal(route.calls[0].options.headers['xi-api-key'], 'server-secret-test')
  assert.deepEqual(JSON.parse(route.calls[0].options.body), {
    text: 'Podáva Tím 1.',
    model_id: 'eleven_flash_v2_5',
    language_code: 'sk',
    voice_settings: { stability: 0.8, similarity_boost: 0.75, speed: 0.9, style: 0 },
  })
  await route.post('Podáva Tím 1.')
  assert.equal(route.calls.length, 1)
  const repeated = await Promise.all(Array.from({ length: 4 }, () => route.post('Point for Team 1.')))
  assert.ok(repeated.every((r) => r.status === 200))
  assert.equal(route.calls.length, 2)
  route.setFailure()
  const failed = await route.post('Game score reset.')
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), {
    error: 'Provider rejected key [REDACTED]',
    provider: 'ElevenLabs',
    providerStatus: 401,
  })
  assert.equal(failed.headers.get('cache-control'), 'no-store')
  assert.equal(route.errors.length, 1)
  assert.equal(route.errors[0][0], 'ElevenLabs API error:')
  assert.equal(route.errors[0][1], 401)
  assert.equal(route.errors[0][2], 'Provider rejected key [REDACTED]')
  assert.ok(!JSON.stringify(route.errors).includes('server-secret-test'))
  route.context.process.env.ELEVENLABS_API_KEY = ''
  assert.equal((await route.post('Podáva Tím 1.')).status, 503)
})

test('double-click point removals use the configured scoring voice in both languages', async () => {
  const route = await loadRoute()
  route.context.process.env.ELEVENLABS_VOICE_ID_EN = 'wAGzRVkxKEs8La0lmdrE'
  for (const team of [1, 2]) {
    for (const language of ['sk', 'en']) {
      const text = language === 'sk'
        ? `Posledný bod tímu ${team} bol odobratý.`
        : `Team ${team}'s last point was removed.`
      const response = await route.post(text, { language })
      assert.equal(response.status, 200, text)
      assert.equal(response.headers.get('content-type'), 'audio/mpeg')
      const call = route.calls.at(-1)
      const voice = language === 'sk' ? '2bNrEsM0omyhLiEyOwqY' : 'wAGzRVkxKEs8La0lmdrE'
      assert.equal(call.url, `https://api.elevenlabs.io/v1/text-to-speech/${voice}`)
      const payload = JSON.parse(call.options.body)
      assert.equal(payload.text, text)
      assert.equal(payload.model_id, language === 'sk' ? 'eleven_flash_v2_5' : 'eleven_multilingual_v2')
      assert.equal(payload.language_code, language === 'sk' ? 'sk' : undefined)
      assert.equal(payload.voice_settings.speed, 0.9)
      assert.equal((await route.post(text.slice(0, -1), { language })).status, 400)
    }
  }
  const count = route.calls.length
  for (const text of [
    'Posledný bod tímu 3 bol odobratý.',
    "Team 3's last point was removed.",
    'Posledný bod tímu 1 bol odobratý. Ľubovoľný text.',
    "Team 1's last point was removed. Arbitrary speech.",
  ]) assert.equal((await route.post(text)).status, 400, text)
  assert.equal(route.calls.length, count)
})

test('Slovak point announcements use exact team wording and require a final period', async () => {
  const route = await loadRoute()
  for (const team of ['tím jedna', 'tím dva']) {
    for (const suffix of ['', `, gem pre ${team}`]) {
      const text = `Bod pre ${team}${suffix}.`
      assert.equal((await route.post(text)).status, 200)
      assert.equal(JSON.parse(route.calls.at(-1).options.body).text, text.replace('gem', 'gém'))
      assert.equal((await route.post(text.slice(0, -1))).status, 400)
      assert.equal((await route.post(`${text.slice(0, -1)}?`)).status, 400)
    }
  }
  assert.equal(route.calls.length, 4)
  assert.ok(route.calls.every(({ options }) => JSON.parse(options.body).text.endsWith('.')))
  for (const team of ['prvý tím', 'druhý tím', 'tím jeden']) {
    assert.equal((await route.post(`Bod pre ${team}.`)).status, 400)
    assert.equal((await route.post(`Bod pre ${team}, gem pre ${team}.`)).status, 400)
  }
  assert.equal(route.calls.length, 4)
})

test('score announcements accept generated game, advantage, deuce and tiebreak scores', async () => {
  const route = await loadRoute()
  const phrases = [
    'Bod pre tím jedna. Pätnásť nula.',
    'Bod pre tím dva. Tridsať pätnásť.',
    'Bod pre tím jedna. Zlatá loptička.',
    'Bod pre tím dva. Zhoda.',
    'Bod pre tím jedna. Výhoda pre tím jedna.',
    'Gem tím jedna. Stav gemov: tri dva pre tím jedna.',
    'Gem tím jedna. Stav gemov: jeden jeden.',
    'Tajbrejk a set pre tím dva. Sedem päť.',
    'Point for Team 1. Fifteen love.',
    'Game for Team 2. Game score: six three for Team 2.',
    'Game for Team 2. Game score: two two.',
    'Tiebreak and set for Team 1. Ten eight.',
  ]
  for (const text of phrases) assert.equal((await route.post(text)).status, 200, text)
  for (const text of [
    'Bod pre tím jedna. Skóre 15:0.',
    'Bod pre tím jedna. Vyhrajeme.',
    'Game for Team 1. arbitrary speech.',
  ]) assert.equal((await route.post(text)).status, 400, text)
})

test('only validated Slovak game words are adjusted for pronunciation, never winner names', async () => {
  const route = await loadRoute()
  const samples = [
    ['Gem tím jedna. Stav gemov: jeden jeden.', 'Gém tím jedna. Stav gemov: jeden jeden.'],
    ['Skóre gemu bolo vynulované.', 'Skóre gému bolo vynulované.'],
    ['Gem pre tím dva.', 'Gém pre tím dva.'],
    ['Game score reset.', 'Game score reset.'],
  ]
  for (const [input, expected] of samples) {
    assert.equal((await route.post(input)).status, 200)
    assert.equal(JSON.parse(route.calls.at(-1).options.body).text, expected)
  }
  route.setMatch({ team_a_sets: 2, team_a_player1_name: 'Gem', team_a_player2_name: 'Peter' })
  const winner = 'Zápas vyhral tím jedna. Víťazná dvojica: Gem a Peter.'
  assert.equal((await route.post(`${winner} Gem tím jedna. Stav gemov: šesť dva pre tím jedna.`)).status, 200)
  assert.equal(JSON.parse(route.calls.at(-1).options.body).text, `${winner} Gém tím jedna. Stav gemov: šesť dva pre tím jedna.`)
  assert.equal((await route.post('Bod pre tím jedna, gém pre tím jedna.')).status, 400)
})

test('speech text is trimmed before validation, synthesis and cache lookup', async () => {
  const route = await loadRoute()
  const text = 'Bod pre tím jedna.'
  assert.equal((await route.post(` \t\n\uFEFF\u00A0${text}\u00A0\r\n `)).status, 200)
  assert.deepEqual(JSON.parse(route.calls[0].options.body), {
    text,
    model_id: 'eleven_flash_v2_5',
    language_code: 'sk',
    voice_settings: { stability: 0.8, similarity_boost: 0.75, speed: 0.9, style: 0 },
  })
  assert.equal((await route.post(text)).status, 200)
  assert.equal(route.calls.length, 1)
  assert.equal((await route.post(' \t\n ')).status, 400)
  assert.equal((await route.post(`\u200B${text}`)).status, 400)
  assert.equal(route.calls.length, 1)
})

test('standalone Slovak scores are spoken as words with a final period', async () => {
  const route = await loadRoute()
  for (const [input, text] of [
    ['0', 'Nula.'], ['15', 'Pätnásť.'], ['30', 'Tridsať.'], ['40', 'Štyridsať.'],
    ['Zhoda', 'Zhoda.'], ['Výhoda', 'Výhoda.'],
  ]) {
    assert.equal((await route.post(` ${input} `)).status, 200)
    assert.equal(JSON.parse(route.calls.at(-1).options.body).text, text)
    assert.equal((await route.post(`${input}.`)).status, 200)
    assert.equal((await route.post(text)).status, 200)
    assert.equal((await route.post(text.slice(0, -1))).status, 200)
  }
  assert.equal(route.calls.length, 6)
  for (const text of ['Gem pre tím jedna.', 'Gem pre tím dva.']) {
    assert.equal((await route.post(text)).status, 200)
    assert.equal(JSON.parse(route.calls.at(-1).options.body).text, text.replace('Gem', 'Gém'))
  }
  for (const text of ['45', '45.', 'Pätnásť?', 'Výhoda!', 'Gem pre tím jedna']) {
    assert.equal((await route.post(text)).status, 400)
  }
  assert.equal(route.calls.length, 8)
  assert.ok(route.calls.every(({ options }) => {
    const body = JSON.parse(options.body)
    return body.text.endsWith('.') && body.voice_settings.stability === 0.8
      && body.voice_settings.style === 0
  }))
})

test('winner speech names only the actual winning pair of a finished match', async () => {
  const route = await loadRoute()
  const first = 'Zápas vyhral tím jedna. Víťazná dvojica: Martin a Peter.'
  const second = 'Zápas vyhral tím dva. Víťazná dvojica: Jana a Eva.'
  assert.equal((await route.post(first)).status, 400)
  route.setMatch({ team_a_sets: 2, team_b_sets: 1 })
  assert.equal((await route.post(first)).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/2bNrEsM0omyhLiEyOwqY')
  assert.equal(JSON.parse(route.calls.at(-1).options.body).text, first)
  assert.equal((await route.post(second)).status, 400)
  assert.equal((await route.post(first.replace('Martin', 'Someone else'))).status, 400)
  const combinedWinner = `${first} Gem tím jedna. Stav gemov: šesť dva pre tím jedna.`
  assert.equal((await route.post(combinedWinner)).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/2bNrEsM0omyhLiEyOwqY')
  assert.equal((await route.post('Team 1 won the match. The winning pair: Martin and Peter.', { language: 'en' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/wAGzRVkxKEs8La0lmdrE')
  route.setMatch({ team_a_sets: 1, team_b_sets: 2 })
  assert.equal((await route.post(second)).status, 200)
  assert.equal(JSON.parse(route.calls.at(-1).options.body).text, second)
  assert.equal(route.calls.length, 4)
  route.context.process.env.ELEVENLABS_VOICE_ID_WINNER = '12345678901234567890'
  assert.equal((await route.post(second)).status, 200)
  assert.equal(route.calls.length, 4)
  route.context.process.env.ELEVENLABS_VOICE_ID_WINNER = 'invalid'
  assert.equal((await route.post(second)).status, 200)
  assert.equal((await route.post('Bod pre tím jedna.', { language: 'sk' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/2bNrEsM0omyhLiEyOwqY')
  assert.equal((await route.post('Point for Team 1.', { language: 'en' })).status, 200)
  assert.equal(route.calls.at(-1).url, 'https://api.elevenlabs.io/v1/text-to-speech/wAGzRVkxKEs8La0lmdrE')
})

test('quick, QR and PIN winners use the same language voice and model as scoring, including Pro-Set', async () => {
  for (const identity of [
    { challenge_id: null, qr_created_by: null },
    { challenge_id: null, qr_created_by: '123' },
    { challenge_id: 'challenge-1', qr_created_by: null },
  ]) {
    for (const setFormat of ['standard', 'seven_games_no_tiebreak', 'pro_set']) {
      for (const team of ['a', 'b']) {
        const route = await loadRoute()
        route.context.process.env.ELEVENLABS_VOICE_ID = 'abcdefghijklmnopqrst'
        route.context.process.env.ELEVENLABS_VOICE_ID_EN = 'ABCDEFGHIJKLMNOPQRST'
        route.context.process.env.ELEVENLABS_VOICE_ID_WINNER = 'invalid'
        const score = team === 'a'
          ? { team_a_sets: setFormat === 'pro_set' ? 1 : 2, team_b_sets: 0 }
          : { team_a_sets: 0, team_b_sets: setFormat === 'pro_set' ? 1 : 2 }
        route.setMatch({ ...identity, set_format: setFormat, ...score })
        const names = team === 'a' ? ['Martin', 'Peter'] : ['Jana', 'Eva']
        const number = team === 'a' ? 1 : 2
        const announcements = {
          sk: `Zápas vyhral tím ${number === 1 ? 'jedna' : 'dva'}. Víťazná dvojica: ${names[0]} a ${names[1]}.`,
          en: `Team ${number} won the match. The winning pair: ${names[0]} and ${names[1]}.`,
        }
        for (const language of ['sk', 'en']) {
          const point = language === 'sk' ? 'Bod pre tím jedna.' : 'Point for Team 1.'
          assert.equal((await route.post(point, { language })).status, 200)
          const scoringCall = route.calls.at(-1)
          assert.equal((await route.post(announcements[language], { language })).status, 200)
          const winnerCall = route.calls.at(-1)
          const scoringPayload = JSON.parse(scoringCall.options.body)
          const winnerPayload = JSON.parse(winnerCall.options.body)
          assert.equal(winnerCall.url, scoringCall.url)
          assert.equal(winnerPayload.text, announcements[language])
          assert.equal(winnerPayload.model_id, scoringPayload.model_id)
          assert.equal(winnerPayload.language_code, scoringPayload.language_code)
          assert.deepEqual(winnerPayload.voice_settings, scoringPayload.voice_settings)
          const suffix = language === 'sk'
            ? `Gem tím ${number === 1 ? 'jedna' : 'dva'}. Stav gemov: šesť dva pre tím ${number === 1 ? 'jedna' : 'dva'}.`
            : `Game for Team ${number}. Game score: six two for Team ${number}.`
          assert.equal((await route.post(`${announcements[language]} ${suffix}`, { language })).status, 200)
          const combinedCall = route.calls.at(-1)
          assert.equal(combinedCall.url, scoringCall.url)
          assert.equal(JSON.parse(combinedCall.options.body).text,
            `${announcements[language]} ${language === 'sk' ? suffix.replace('Gem', 'Gém') : suffix}`)
        }
        assert.equal((await route.post(announcements.sk.replace(names[0], 'Other'))).status, 400)
      }
    }
  }
})

test('winner screen retains speech fallback and failure notices', async () => {
  const source = await readFile(new URL('../components/match-view.tsx', import.meta.url), 'utf8')
  const start = source.indexOf('  if (winner) {')
  const winnerScreen = source.slice(start, source.indexOf('  return (\n    <section className="live-court mx-auto', start))
  assert.match(winnerScreen, /\{speechNotices\}/)
  assert.match(source, /speechStatus === 'fallback'/)
  assert.match(source, /speechFailure === 'service'/)
})

test('provider 403 returns the entire original error body and status without truncation', async () => {
  const route = await loadRoute()
  const details = JSON.stringify({
    detail: { status: 'permission_denied', message: `Voice access denied.\n${'Details '.repeat(600)}` },
  })
  route.setFailure(403, details)
  const response = await route.post('Podáva Tím 2.')
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), {
    error: details, provider: 'ElevenLabs', providerStatus: 403,
  })
  assert.deepEqual(route.errors[0], ['ElevenLabs API error:', 403, details])
})
