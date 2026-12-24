import { createClient } from '@/lib/supabase/server'
import { createHash } from 'node:crypto'
import { getWinnerAnnouncement, isPointAnnouncement } from '@/lib/live-match-scoring'
import { getAmericanoAnnouncements } from '@/lib/americano-announcements'
import { parseAmericanoScore } from '@/lib/americano-scoring'

export const runtime = 'nodejs'

const standaloneScores = new Map<string, string>([
  ['0', 'Nula.'],
  ['15', 'Pätnásť.'],
  ['30', 'Tridsať.'],
  ['40', 'Štyridsať.'],
  ['Nula', 'Nula.'],
  ['Pätnásť', 'Pätnásť.'],
  ['Tridsať', 'Tridsať.'],
  ['Štyridsať', 'Štyridsať.'],
  ['Zhoda', 'Zhoda.'],
  ['Výhoda', 'Výhoda.'],
])
const allowedAnnouncements = new Set<string>([
  'Skóre gemu bolo vynulované.',
  'Game score reset.',
  'Skóre tajbrejku bolo vynulované.',
  'Tiebreak score reset.',
  'Posledná zmena bola vrátená. Tajbrejk.',
  'Last change undone. Tiebreak.',
  ...standaloneScores.values(),
])
for (const team of [1, 2]) {
  const slovakTeam = team === 1 ? 'jedna' : 'dva'
  allowedAnnouncements.add(`Posledný bod tímu ${team} bol odobratý.`)
  allowedAnnouncements.add(`Team ${team}'s last point was removed.`)
  allowedAnnouncements.add(`Bod pre tím ${slovakTeam}.`)
  allowedAnnouncements.add(`Bod pre tím ${slovakTeam}, gem pre tím ${slovakTeam}.`)
  allowedAnnouncements.add(`Bod pre tím ${slovakTeam}, tajbrejk a set pre tím ${slovakTeam}.`)
  allowedAnnouncements.add(`Bod pre tím ${slovakTeam}, výhoda pre tím ${slovakTeam}.`)
  allowedAnnouncements.add(`Bod pre tím ${slovakTeam}, zhoda.`)
  allowedAnnouncements.add(`Posledná zmena bola vrátená. Výhoda pre tím ${slovakTeam}.`)
  allowedAnnouncements.add(`Gem pre tím ${slovakTeam}.`)
  allowedAnnouncements.add(`Point for Team ${team}.`)
  allowedAnnouncements.add(`Point for Team ${team}, game for Team ${team}.`)
  allowedAnnouncements.add(`Point for Team ${team}, tiebreak and set for Team ${team}.`)
  allowedAnnouncements.add(`Point for Team ${team}, advantage for Team ${team}.`)
  allowedAnnouncements.add(`Point for Team ${team}, deuce.`)
  allowedAnnouncements.add(`Last change undone. Advantage for Team ${team}.`)
  allowedAnnouncements.add(`Podáva Tím ${team}.`)
  allowedAnnouncements.add(`Team ${team} serves.`)
  for (const player of [1, 2]) {
    allowedAnnouncements.add(`Podáva Tím ${team}, hráč ${player}.`)
    allowedAnnouncements.add(`Team ${team}, player ${player} serves.`)
  }
}
for (const a of [0, 15, 30, 40]) {
  for (const b of [0, 15, 30, 40]) {
    allowedAnnouncements.add(`Posledná zmena bola vrátená. Skóre ${a} ku ${b}.`)
    allowedAnnouncements.add(`Last change undone. Score ${a} to ${b}.`)
  }
}

const audioCache = new Map<string, ArrayBuffer>()
const pendingAudio = new Map<string, Promise<ArrayBuffer>>()
let synthesisWindow = 0
let synthesisCount = 0

class ElevenLabsApiError extends Error {
  readonly status: number
  readonly details: string

  constructor(status: number, details: string) {
    super(`ElevenLabs HTTP ${status}`)
    this.name = 'ElevenLabsApiError'
    this.status = status
    this.details = details
  }
}

function slovakPronunciation(text: string): string {
  return text.replace(/(?<![\p{L}\p{M}])gemu?(?![\p{L}\p{M}])/giu, (word) =>
    word[0] === 'G' ? `Gé${word.slice(2)}` : `gé${word.slice(2)}`)
}

async function synthesize(text: string, voice: string, apiKey: string, language: 'sk' | 'en'): Promise<ArrayBuffer> {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': apiKey, Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text,
      model_id: language === 'sk' ? 'eleven_flash_v2_5' : 'eleven_multilingual_v2',
      ...(language === 'sk' ? { language_code: 'sk' } : {}),
      voice_settings: { stability: 0.8, similarity_boost: 0.75, speed: 0.9, style: 0 },
    }),
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
  })
  if (!response.ok) {
    const details = (await response.text()).replaceAll(apiKey, '[REDACTED]')
    console.error('ElevenLabs API error:', response.status, details)
    throw new ElevenLabsApiError(response.status, details)
  }
  if (!response.headers.get('content-type')?.startsWith('audio/')) {
    throw new Error('ElevenLabs did not return audio.')
  }
  const audio = await response.arrayBuffer()
  if (!audio.byteLength || audio.byteLength > 2_000_000) throw new Error('Invalid ElevenLabs audio size.')
  return audio
}

export async function POST(request: Request) {
  const apiKey = process.env.ELEVENLABS_API_KEY
  console.log('Použitý ElevenLabs Key (SHA256 odtlačok):', apiKey
    ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12)
    : 'nenastavený')
  const url = new URL(request.url)
  const expectedOrigin = `${url.protocol}//${request.headers.get('host') ?? url.host}`
  if (request.headers.get('origin') !== expectedOrigin) {
    console.error('Match speech origin rejected:', {
      origin: request.headers.get('origin'),
      expectedOrigin,
    })
    return Response.json({ error: 'Neplatný pôvod požiadavky.' }, { status: 403 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Neplatná požiadavka.' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || !('text' in body) || !('matchId' in body)
    || typeof body.text !== 'string'
    || ('language' in body && body.language !== 'sk' && body.language !== 'en')
    || typeof body.matchId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.matchId)) {
    return Response.json({ error: 'Neplatné hlásenie alebo zápas.' }, { status: 400 })
  }
  const language = 'language' in body && body.language === 'en' ? 'en' : 'sk'
  const trimmedText = body.text.trim()
  const scoreToken = trimmedText.endsWith('.') ? trimmedText.slice(0, -1) : trimmedText
  const text = standaloneScores.get(scoreToken) ?? trimmedText
  const isWinnerAnnouncement = text.startsWith('Zápas vyhral tím ') || text.startsWith('Team 1 won the match.') || text.startsWith('Team 2 won the match.')
  const isCombinedWinnerAnnouncement = (winnerText: string) => text.startsWith(`${winnerText} `)
    && isPointAnnouncement(text.slice(winnerText.length + 1))
  const isAmericanoCandidate = /^(?:Skóre |Score |Bod bol odobratý\. Skóre |Point removed\. Score |Víťazmi sú |The winners are |Zápas sa skončil remízou\. Skóre |The match is a draw\. Score )/.test(text)
    && text.length <= 500
  const isAmericanoSpecific = isAmericanoCandidate && !allowedAnnouncements.has(text) && !isPointAnnouncement(text) && !isWinnerAnnouncement
  if (!text.endsWith('.')
    || (!allowedAnnouncements.has(text) && !isPointAnnouncement(text) && !isWinnerAnnouncement && !isAmericanoCandidate)) {
    return Response.json({ error: 'Neplatné hlásenie alebo zápas.' }, { status: 400 })
  }
  const voice = language === 'en'
    ? process.env.ELEVENLABS_VOICE_ID_EN ?? 'wAGzRVkxKEs8La0lmdrE'
    : process.env.ELEVENLABS_VOICE_ID ?? 'Y6IUK3gCTk4fxRiN2cGE'
  if (!apiKey || !/^[a-zA-Z0-9]{20}$/.test(voice)) {
    console.error('ElevenLabs configuration error:', {
      apiKeyConfigured: Boolean(apiKey),
      voiceIdValid: /^[a-zA-Z0-9]{20}$/.test(voice),
      language,
    })
    return Response.json({ error: 'Hlas ElevenLabs nie je nakonfigurovaný.' }, { status: 503 })
  }
  try {
    const supabase = await createClient(AbortSignal.timeout(5000))
    const { data, error } = isAmericanoSpecific
      ? await supabase.from('live_matches')
        .select('id, set_format, team_a_sets, team_b_sets, team_a_player1_name, team_a_player2_name, team_b_player1_name, team_b_player2_name, americano_score')
        .eq('id', body.matchId).maybeSingle()
      : await supabase.from('live_matches')
        .select('id, set_format, team_a_sets, team_b_sets, team_a_player1_name, team_a_player2_name, team_b_player1_name, team_b_player2_name')
        .eq('id', body.matchId).maybeSingle()
    if (error) throw error
    if (!data) return Response.json({ error: 'Zápas nie je dostupný.' }, { status: 404 })
    let speechText = text
    if (isAmericanoSpecific) {
      if (!('americano_score' in data) || !data.americano_score || typeof data.team_a_player1_name !== 'string'
        || typeof data.team_a_player2_name !== 'string' || typeof data.team_b_player1_name !== 'string'
        || typeof data.team_b_player2_name !== 'string') {
        return Response.json({ error: 'Neplatné hlásenie Americano zápasu.' }, { status: 400 })
      }
      let announcements: ReturnType<typeof getAmericanoAnnouncements>
      try {
        announcements = getAmericanoAnnouncements(parseAmericanoScore(data.americano_score), [
          [data.team_a_player1_name, data.team_a_player2_name],
          [data.team_b_player1_name, data.team_b_player2_name],
        ])
      } catch {
        return Response.json({ error: 'Neplatný stav Americano zápasu.' }, { status: 400 })
      }
      if (!Object.values(announcements).some((announcement) => announcement?.[language] === text)) {
        return Response.json({ error: 'Hlásenie nezodpovedá stavu zápasu.' }, { status: 400 })
      }
    } else if (isWinnerAnnouncement) {
      const announcement = getWinnerAnnouncement(data)
      if (!announcement || (text !== announcement.sk && text !== announcement.en
        && !isCombinedWinnerAnnouncement(announcement.sk) && !isCombinedWinnerAnnouncement(announcement.en))) {
        return Response.json({ error: 'Neplatné hlásenie víťaza zápasu.' }, { status: 400 })
      }
      if (language === 'sk' && text.startsWith(`${announcement.sk} `)) {
        speechText = announcement.sk + slovakPronunciation(text.slice(announcement.sk.length))
      }
    } else if (language === 'sk') {
      speechText = slovakPronunciation(text)
    }
    const cacheKey = `${language}:${voice}:${text}`
    let audio = audioCache.get(cacheKey)
    if (!audio) {
      let pending = pendingAudio.get(cacheKey)
      if (!pending) {
        const now = Date.now()
        if (now - synthesisWindow >= 60_000) { synthesisWindow = now; synthesisCount = 0 }
        if (synthesisCount >= 60 || pendingAudio.size >= 4) {
          return Response.json({ error: 'Hlasová služba je vyťažená.' }, { status: 429 })
        }
        synthesisCount++
        pending = synthesize(speechText, voice, apiKey, language).then((result) => {
          if (audioCache.size >= 128) audioCache.clear()
          audioCache.set(cacheKey, result)
          return result
        }).finally(() => pendingAudio.delete(cacheKey))
        pendingAudio.set(cacheKey, pending)
      }
      audio = await pending
    }
    return new Response(audio, {
      headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    if (error instanceof ElevenLabsApiError) {
      return Response.json({
        error: error.details,
        provider: 'ElevenLabs',
        providerStatus: error.status,
      }, { status: 502, headers: { 'Cache-Control': 'no-store' } })
    }
    const details = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    console.error('ElevenLabs API error:', 'request failed', details.replaceAll(apiKey, '[REDACTED]'))
    return Response.json({ error: 'ElevenLabs nie je dostupný. Použije sa hlas zariadenia.' }, { status: 502 })
  }
}
