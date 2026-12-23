'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { BarChart3, Check, Dice5, Pause, Square, RotateCcw, Undo2, Volume2, VolumeX } from 'lucide-react'
import { isAuthSessionMissingError } from '@supabase/supabase-js'
import { clearQrDeviceToken, createQrDeviceClient, createQrDeviceToken, getQrDeviceToken, saveQrDeviceToken } from '@/lib/qr-match-device'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'
import { useLanguage } from '@/components/language-provider'
import { MatchStatistics } from '@/components/match-statistics'
import { PlayerAvatar } from '@/components/player-avatar'
import { parseMatchAvatars, type MatchAvatars } from '@/lib/live-match-avatars'
import { speakMatchAnnouncement } from '@/lib/match-speech'
import { MatchAudio, type MatchSpeechStatus, type MatchSpeechFailure } from '@/lib/match-audio'
import { isTiebreak, isSuperTiebreak, getTiebreakScore, parsePointHistory, parseTiebreakScore } from '@/lib/live-match-scoring'
import { awardLivePoint, removeLastTeamPoint, undoSavedPoint, resetLiveGame, getPointAnnouncement, getMatchWinner, getWinnerAnnouncement, parseSetStatistics, parseServiceGameStatistics, type LiveScore, type Team, type GameScore, type ServeRotation } from '@/lib/live-match-scoring'
import { PauseMatchDialog } from '@/components/pause-match-dialog'
import { createMatchClickerHandler, type ClickerInputStatus } from '@/lib/match-clicker'
import { isCountryCode, type CountryCode } from '@/lib/countries'
import { FullyClickerBridge } from '@/components/fully-clicker-bridge'
import { orderMatchTeams } from '@/lib/match-team-order'

type MatchRow = LiveScore & {
  country_code: CountryCode
  scoring_type: 'golden_point' | 'advantage'
  set_format: 'standard' | 'pro_set' | 'seven_games_no_tiebreak'
  third_set_format: 'full_set' | 'super_tiebreak'
  serve_rotation: ServeRotation
  advantage_team: Team | null
  id: string | number
  challenge_id: string | null
  team_a_player1_name: string
  team_b_player1_name: string
  team_a_player2_name: string
  team_b_player2_name: string
  team_a_game_score: GameScore
  team_b_game_score: GameScore
  serving_team: Team | null
  initial_server_chosen: boolean
  is_pin_activated: boolean
  statistics_complete: boolean
  qr_created_by: string | null
  official_result_id: string | null
  result_finalized_at: string | null
  paused_at: string | null
  paused_seconds: number
  ended_early_at: string | null
}
type MatchSnapshot = LiveScore
type MatchPatch = Partial<MatchSnapshot>
const REMATCH_PAIRINGS = [
  [0, 1, 2, 3],
  [0, 2, 1, 3],
  [0, 3, 1, 2],
] as const

const MATCH_COLUMNS = 'id, result_finalized_at, ended_early_at, challenge_id, team_a_player1_name, team_a_player2_name, team_b_player1_name, team_b_player2_name, team_a_game_score, team_b_game_score, team_a_games, team_b_games, team_a_sets, team_b_sets, serving_team, serving_player, initial_server_chosen, is_pin_activated, team_a_player1_serve_points_won, team_a_player1_serve_points_lost, team_a_player2_serve_points_won, team_a_player2_serve_points_lost, team_b_player1_serve_points_won, team_b_player1_serve_points_lost, team_b_player2_serve_points_won, team_b_player2_serve_points_lost, team_a_total_points_won, team_b_total_points_won, streak_team, current_point_streak, team_a_longest_point_streak, team_b_longest_point_streak, team_a_break_points, team_a_break_points_converted, team_a_break_points_missed, team_b_break_points, team_b_break_points_converted, team_b_break_points_missed, started_at, finished_at, completed_sets, statistics_complete, qr_created_by, official_result_id, set_statistics, set_format, third_set_format, serve_rotation, point_history, point_history_complete, paused_at, paused_seconds'

function toCounter(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  throw new Error('Neplatná hodnota štatistiky zápasu. Spusti potrebné SQL migrácie 044–046.')
}

function toScore(value: unknown): GameScore {
  if (value === 0 || value === 15 || value === 30 || value === 40) return value
  throw new Error(`Neplatná hodnota skóre zápasu: ${String(value)}`)
}

function toTimestamp(value: unknown, label: string): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Neplatný časový údaj zápasu: ${label}. Spusti SQL migráciu 047.`)
  }
  return value
}

function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(safeSeconds / 3600)
  const minutes = Math.floor((safeSeconds % 3600) / 60)
  const seconds = safeSeconds % 60
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`
}

function normalizeMatch(row: Record<string, unknown>): MatchRow {
  if (!isCountryCode(row.country_code)) throw new Error('Zápas neobsahuje platnú krajinu. Spusti SQL migráciu 069.')
  const servingTeam = row.serving_team
  const streakTeam = row.streak_team
  const scoringType = row.scoring_type ?? 'golden_point'
  const setFormat = row.set_format ?? 'standard'
  const thirdSetFormat = row.third_set_format ?? 'super_tiebreak'
  const serveRotation = row.serve_rotation
  if (servingTeam !== null && servingTeam !== 'TEAM_A' && servingTeam !== 'TEAM_B') {
    throw new Error('Zápas obsahuje neplatný tím podávajúceho.')
  }
  if (typeof row.initial_server_chosen !== 'boolean') {
    throw new Error('Zápas obsahuje neplatný stav úvodného žrebovania podania.')
  }
  if (row.challenge_id !== null && typeof row.challenge_id !== 'string') {
    throw new Error('Zápas obsahuje neplatné ID výzvy.')
  }
  if (typeof row.is_pin_activated !== 'boolean') {
    throw new Error('Zápas obsahuje neplatný stav aktivácie PIN-u.')
  }
  if (typeof row.id !== 'string' && typeof row.id !== 'number') {
    throw new Error('Zápas neobsahuje platné ID.')
  }
  if (row.serving_player !== 1 && row.serving_player !== 2) {
    throw new Error('Neplatný podávajúci hráč. Spusti SQL migráciu 044.')
  }
  if (typeof row.team_a_player2_name !== 'string' || typeof row.team_b_player2_name !== 'string') {
    throw new Error('Chýbajú mená druhých hráčov. Spusti SQL migráciu 044.')
  }
  if (typeof row.statistics_complete !== 'boolean' || !Array.isArray(row.completed_sets)) {
    throw new Error('Chýbajú štatistiky zápasu. Spusti SQL migrácie 045–047.')
  }
  if (streakTeam !== null && streakTeam !== 'TEAM_A' && streakTeam !== 'TEAM_B') {
    throw new Error('Neplatný tím v sérii bodov. Spusti SQL migráciu 047.')
  }
  if (row.qr_created_by !== null && typeof row.qr_created_by !== 'number' && typeof row.qr_created_by !== 'string') {
    throw new Error('Chýba identita organizátora QR zápasu. Spusti SQL migráciu 048.')
  }
  if (row.official_result_id !== null && typeof row.official_result_id !== 'string') {
    throw new Error('Neplatné ID ligového výsledku. Spusti SQL migráciu 048.')
  }
  const completedSets: [number, number][] = row.completed_sets.map((set: unknown) => {
    if (!Array.isArray(set) || set.length !== 2) throw new Error('Neplatné výsledky setov.')
    return [toCounter(set[0]), toCounter(set[1])]
  })
  if (scoringType !== 'golden_point' && scoringType !== 'advantage') {
    throw new Error('Chýbajú pravidlá bodovania. Spusti SQL migráciu 055.')
  }
  if (setFormat !== 'standard' && setFormat !== 'pro_set'
    && setFormat !== 'seven_games_no_tiebreak') {
    throw new Error('Chýba formát setu. Spusti SQL migráciu 057.')
  }
  if (thirdSetFormat !== 'full_set' && thirdSetFormat !== 'super_tiebreak') {
    throw new Error('Chýba formát tretieho setu. Spusti SQL migráciu 057.')
  }
  if (serveRotation !== 'per_game' && serveRotation !== 'per_point' && serveRotation !== 'per_point_first') {
    throw new Error('Chýba pravidlo podania. Spusti SQL migráciu 104.')
  }
  if (row.advantage_team !== null && row.advantage_team !== 'TEAM_A' && row.advantage_team !== 'TEAM_B') {
    throw new Error('Neplatný stav výhody. Spusti SQL migráciu 055.')
  }
  if (!('tiebreak_score' in row)) throw new Error('Chýba stav tajbrejku. Spusti SQL migráciu 056.')
  if (typeof row.paused_seconds !== 'number' || !Number.isFinite(row.paused_seconds) || row.paused_seconds < 0) {
    throw new Error('Neplatný stav prerušenia zápasu. Spusti SQL migráciu 060.')
  }

  return {
    ended_early_at: toTimestamp(row.ended_early_at, 'predčasný koniec'),
    country_code: row.country_code,
    paused_at: toTimestamp(row.paused_at, 'paused_at'),
    paused_seconds: row.paused_seconds,
    tiebreak_score: parseTiebreakScore(row.tiebreak_score),
    scoring_type: scoringType,
    set_format: setFormat,
    third_set_format: thirdSetFormat,
    serve_rotation: serveRotation,
    advantage_team: row.advantage_team,
    id: row.id,
    qr_created_by: row.qr_created_by === null ? null : String(row.qr_created_by),
    official_result_id: row.official_result_id,
    result_finalized_at: toTimestamp(row.result_finalized_at, 'definitívne ukončenie'),
    challenge_id: row.challenge_id,
    team_a_player1_name: typeof row.team_a_player1_name === 'string' && !['Tím A', 'Tím 1'].includes(row.team_a_player1_name) ? row.team_a_player1_name : 'Hráč 1',
    team_b_player1_name: typeof row.team_b_player1_name === 'string' && !['Tím B', 'Tím 2'].includes(row.team_b_player1_name) ? row.team_b_player1_name : 'Hráč 1',
    team_a_player2_name: row.team_a_player2_name,
    team_b_player2_name: row.team_b_player2_name,
    team_a_games: toCounter(row.team_a_games),
    team_b_games: toCounter(row.team_b_games),
    team_a_sets: toCounter(row.team_a_sets),
    team_b_sets: toCounter(row.team_b_sets),
    serving_player: row.serving_player,
    team_a_game_score: toScore(row.team_a_game_score),
    team_b_game_score: toScore(row.team_b_game_score),
    serving_team: servingTeam,
    initial_server_chosen: row.initial_server_chosen,
    is_pin_activated: row.is_pin_activated,
    statistics_complete: row.statistics_complete,
    completed_sets: completedSets,
    set_statistics: parseSetStatistics(row.set_statistics),
    service_game_statistics: parseServiceGameStatistics(row.service_game_statistics),
    point_history: parsePointHistory(row.point_history),
    point_history_complete: row.point_history_complete === true,
    team_a_player1_serve_points_won: toCounter(row.team_a_player1_serve_points_won),
    team_a_player1_serve_points_lost: toCounter(row.team_a_player1_serve_points_lost),
    team_a_player2_serve_points_won: toCounter(row.team_a_player2_serve_points_won),
    team_a_player2_serve_points_lost: toCounter(row.team_a_player2_serve_points_lost),
    team_b_player1_serve_points_won: toCounter(row.team_b_player1_serve_points_won),
    team_b_player1_serve_points_lost: toCounter(row.team_b_player1_serve_points_lost),
    team_b_player2_serve_points_won: toCounter(row.team_b_player2_serve_points_won),
    team_b_player2_serve_points_lost: toCounter(row.team_b_player2_serve_points_lost),
    team_a_total_points_won: toCounter(row.team_a_total_points_won),
    team_b_total_points_won: toCounter(row.team_b_total_points_won),
    streak_team: streakTeam,
    current_point_streak: toCounter(row.current_point_streak),
    team_a_longest_point_streak: toCounter(row.team_a_longest_point_streak),
    team_b_longest_point_streak: toCounter(row.team_b_longest_point_streak),
    team_a_break_points: toCounter(row.team_a_break_points),
    team_a_break_points_converted: toCounter(row.team_a_break_points_converted),
    team_a_break_points_missed: toCounter(row.team_a_break_points_missed),
    team_b_break_points: toCounter(row.team_b_break_points),
    team_b_break_points_converted: toCounter(row.team_b_break_points_converted),
    team_b_break_points_missed: toCounter(row.team_b_break_points_missed),
    started_at: toTimestamp(row.started_at, 'začiatok'),
    finished_at: toTimestamp(row.finished_at, 'koniec'),
  }
}

function snapshot(match: MatchRow): MatchSnapshot {
  return {
    tiebreak_score: match.tiebreak_score,
    scoring_type: match.scoring_type,
    set_format: match.set_format,
    third_set_format: match.third_set_format,
    serve_rotation: match.serve_rotation,
    advantage_team: match.advantage_team,
    team_a_game_score: match.team_a_game_score,
    team_b_game_score: match.team_b_game_score,
    serving_team: match.serving_team,
    initial_server_chosen: match.initial_server_chosen,
    serving_player: match.serving_player,
    team_a_games: match.team_a_games,
    team_b_games: match.team_b_games,
    team_a_sets: match.team_a_sets,
    team_b_sets: match.team_b_sets,
    completed_sets: match.completed_sets,
    set_statistics: match.set_statistics,
    service_game_statistics: match.service_game_statistics,
    point_history: match.point_history ?? [],
    point_history_complete: match.point_history_complete ?? false,
    team_a_player1_serve_points_won: match.team_a_player1_serve_points_won,
    team_a_player1_serve_points_lost: match.team_a_player1_serve_points_lost,
    team_a_player2_serve_points_won: match.team_a_player2_serve_points_won,
    team_a_player2_serve_points_lost: match.team_a_player2_serve_points_lost,
    team_b_player1_serve_points_won: match.team_b_player1_serve_points_won,
    team_b_player1_serve_points_lost: match.team_b_player1_serve_points_lost,
    team_b_player2_serve_points_won: match.team_b_player2_serve_points_won,
    team_b_player2_serve_points_lost: match.team_b_player2_serve_points_lost,
    team_a_total_points_won: match.team_a_total_points_won,
    team_b_total_points_won: match.team_b_total_points_won,
    streak_team: match.streak_team,
    current_point_streak: match.current_point_streak,
    team_a_longest_point_streak: match.team_a_longest_point_streak,
    team_b_longest_point_streak: match.team_b_longest_point_streak,
    team_a_break_points: match.team_a_break_points,
    team_a_break_points_converted: match.team_a_break_points_converted,
    team_a_break_points_missed: match.team_a_break_points_missed,
    team_b_break_points: match.team_b_break_points,
    team_b_break_points_converted: match.team_b_break_points_converted,
    team_b_break_points_missed: match.team_b_break_points_missed,
    started_at: match.started_at,
    finished_at: match.finished_at,
  }
}

function useBleClicker(onTeamAPoint: () => void, onTeamBPoint: () => void, onTeamUndo: (team: Team) => void, onUndo: () => void, onReset: () => void, enabled: boolean, helperMode: boolean, isBusy: () => boolean, onError: (error: unknown) => void) {
  const [diagnostic, setDiagnostic] = useState<{ key: string; code: string; status: ClickerInputStatus; count: number } | null>(null)
  const actionsRef = useRef({ onTeamAPoint, onTeamBPoint, onTeamUndo, onUndo, onReset, enabled, helperMode, isBusy, onError })
  const handlerRef = useRef<ReturnType<typeof createMatchClickerHandler> | null>(null)
  actionsRef.current = { onTeamAPoint, onTeamBPoint, onTeamUndo, onUndo, onReset, enabled, helperMode, isBusy, onError }
  useEffect(() => {
    const handleKeyPress = createMatchClickerHandler({
      isEnabled: () => actionsRef.current.enabled,
      isHelperMode: () => actionsRef.current.helperMode,
      isBusy: () => actionsRef.current.isBusy(),
      onDiagnostic: (key, code, status) => setDiagnostic((previous) => ({
        key, code, status, count: (previous?.count ?? 0) + (status === 'received' ? 1 : 0),
      })),
      onTeamAPoint: () => actionsRef.current.onTeamAPoint(),
      onTeamBPoint: () => actionsRef.current.onTeamBPoint(),
      onTeamUndo: (team) => actionsRef.current.onTeamUndo(team),
      onUndo: () => actionsRef.current.onUndo(),
      onReset: () => actionsRef.current.onReset(),
      onError: (error) => actionsRef.current.onError(error),
    })
    handlerRef.current = handleKeyPress
    window.addEventListener('keydown', handleKeyPress, { passive: false })
    window.addEventListener('blur', handleKeyPress.cancelPending)
    document.addEventListener('visibilitychange', handleKeyPress.cancelPending)
    document.addEventListener('focusin', handleKeyPress.cancelPending)
    window.addEventListener('pointerdown', handleKeyPress.cancelPending)
    return () => {
      handleKeyPress.cancelPending()
      window.removeEventListener('keydown', handleKeyPress)
      window.removeEventListener('blur', handleKeyPress.cancelPending)
      document.removeEventListener('visibilitychange', handleKeyPress.cancelPending)
      document.removeEventListener('focusin', handleKeyPress.cancelPending)
      window.removeEventListener('pointerdown', handleKeyPress.cancelPending)
      handlerRef.current = null
    }
  }, [])
  useEffect(() => { handlerRef.current?.cancelPending() }, [enabled, helperMode])
  return diagnostic
}

function formatScore(score: number) {
  return String(score)
}

export function MatchView({ matchId, kioskMode = false, viewerMode = false, courtId = null }: { matchId: string; kioskMode?: boolean; viewerMode?: boolean; courtId?: string | null }) {
  const router = useRouter()
  const { language, setLanguage, t } = useLanguage()
  const languageRef = useRef(language)
  languageRef.current = language
  const [speechStatus, setSpeechStatus] = useState<MatchSpeechStatus>('ready')
  const [speechFailure, setSpeechFailure] = useState<MatchSpeechFailure | null>(null)
  const audioRef = useRef<MatchAudio | null>(null)
  const [muted, setMuted] = useState(false)
  const [helperMode, setHelperMode] = useState(false)
  const [androidHelper, setAndroidHelper] = useState(false)
  const [androidHoldClicker, setAndroidHoldClicker] = useState(false)
  const [androidHold1500, setAndroidHold1500] = useState(false)
  const [androidHold1200, setAndroidHold1200] = useState(false)
  const activeHelperMode = helperMode
  useEffect(() => {
    const isAndroidHelper = navigator.userAgent.includes('RivaAndroidKiosk/1')
    setAndroidHelper(isAndroidHelper)
    setAndroidHoldClicker(isAndroidHelper && navigator.userAgent.includes('RivaClickerHold/1'))
    setAndroidHold1500(isAndroidHelper && navigator.userAgent.includes('RivaClickerHold1500/1'))
    setAndroidHold1200(isAndroidHelper && navigator.userAgent.includes('RivaClickerHold1200/1'))
    if (isAndroidHelper) setHelperMode(true)
  }, [])
  const mutedRef = useRef(false)
  const [match, setMatch] = useState<MatchRow | null>(null)
  const [clockNow, setClockNow] = useState<number | null>(null)
  const [canEditState, setCanEdit] = useState(false)
  const canEdit = canEditState && !viewerMode
  const [needsLogin, setNeedsLogin] = useState(false)
  const canEditRef = useRef(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [showLiveStatistics, setShowLiveStatistics] = useState(false)
  const statisticsButtonRef = useRef<HTMLButtonElement>(null)
  const statisticsPanelRef = useRef<HTMLElement>(null)
  const [team1WinProbability, setTeam1WinProbability] = useState<number | null>(null)
  const [winProbabilityError, setWinProbabilityError] = useState(false)
  const [pointFlash, setPointFlash] = useState<Team | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [avatars, setAvatars] = useState<MatchAvatars | null>(null)
  const [avatarError, setAvatarError] = useState<string | null>(null)
  const [avatarRetry, setAvatarRetry] = useState(0)
  const [pauseReceipt, setPauseReceipt] = useState<{ pin: string; pauseId: string; dispatchToken: string; recipients: number } | null>(null)
  const [emailStatus, setEmailStatus] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailFailed, setEmailFailed] = useState(false)
  const [confirmingPause, setConfirmingPause] = useState(false)
  const [confirmingEnd, setConfirmingEnd] = useState(false)
  const [isStartingNext, setIsStartingNext] = useState(false)
  const [selectedRematchPairing, setSelectedRematchPairing] = useState(0)
  const startingNextRef = useRef(false)
  const matchRef = useRef<MatchRow | null>(null)
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null)
  const historyRef = useRef<MatchSnapshot[]>([])
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  const writeRevisionRef = useRef(0)
  const writeInFlightRef = useRef(false)

  useEffect(() => {
    if (!showLiveStatistics || viewerMode) return
    statisticsPanelRef.current?.focus({ preventScroll: true })
    return () => statisticsButtonRef.current?.focus({ preventScroll: true })
  }, [showLiveStatistics, viewerMode])

  useEffect(() => {
    if (!pointFlash) return
    const timer = window.setTimeout(() => setPointFlash(null), 300)
    return () => window.clearTimeout(timer)
  }, [pointFlash])

  const resetKiosk = useCallback(() => {
    try {
      clearQrDeviceToken(matchId)
    } catch (resetError) {
      console.error('QR kioskový token sa nepodarilo odstrániť:', resetError)
    }
    router.replace(kioskMode ? `/match?mode=kiosk${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}` : '/match')
    router.refresh()
  }, [courtId, kioskMode, matchId, router])

  const leagueMatch = Boolean(match && (match.qr_created_by !== null || match.challenge_id !== null))
  useEffect(() => {
    let active = true
    setAvatars(null)
    setAvatarError(null)
    if (!leagueMatch || needsLogin) return
    async function loadAvatars() {
      try {
        const { data, error } = await createClient().rpc('live_match_player_avatars', { p_match_id: matchId })
        if (error) throw error
        const photos = parseMatchAvatars(data)
        if (active) setAvatars(photos)
      } catch (error) {
        console.error('Načítanie profilových fotiek zápasu zlyhalo:', error)
        if (active) setAvatarError(getErrorMessage(error, 'Profilové fotky sa nepodarilo načítať.'))
      }
    }
    void loadAvatars()
    return () => { active = false }
  }, [matchId, leagueMatch, needsLogin, match?.is_pin_activated, avatarRetry])

  useEffect(() => {
    if (!match || !leagueMatch) {
      setTeam1WinProbability(null)
      setWinProbabilityError(false)
      return
    }
    let active = true
    setTeam1WinProbability(null)
    setWinProbabilityError(false)
    const client = supabaseRef.current ?? createClient()
    void (async () => {
      try {
        const { data, error } = await client.rpc('live_match_win_probability', { p_match_id: String(match.id) })
        if (error) throw error
        if (data === null) {
          if (active) setTeam1WinProbability(null)
          return
        }
        const probability = typeof data === 'number' ? data : Number(data)
        if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
          throw new Error('Databáza vrátila neplatnú predzápasovú šancu.')
        }
        if (active) setTeam1WinProbability(probability)
      } catch (error: unknown) {
        console.error('Načítanie predzápasovej šance zlyhalo:', error)
        if (active) setWinProbabilityError(true)
      }
    })()
    return () => { active = false }
  }, [match?.id, match?.official_result_id, match?.result_finalized_at, leagueMatch])

  useEffect(() => {
    if (!match?.started_at || match.finished_at || match.paused_at) {
      setClockNow(null)
      return
    }
    setClockNow(Date.now())
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [match?.started_at, match?.finished_at, match?.paused_at])

  useEffect(() => {
    const saved = window.localStorage.getItem('riva-match-muted') === 'true'
    mutedRef.current = saved
    setMuted(saved)
    if (saved) audioRef.current?.stop()
  }, [])

  function toggleMute() {
    const next = !mutedRef.current
    mutedRef.current = next
    setMuted(next)
    audioRef.current?.stop()
    window.localStorage.setItem('riva-match-muted', String(next))
  }

  useEffect(() => {
    const audio = new MatchAudio({
      matchId,
      isMuted: () => mutedRef.current,
      onStatus: (status, failure) => {
        setSpeechStatus(status)
        setSpeechFailure(failure ?? null)
      },
      stopFallback: () => {
        if ('speechSynthesis' in window) window.speechSynthesis.cancel()
      },
      fallback: (text, currentLanguage) => {
        if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
          setSpeechStatus('unsupported')
          return
        }
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.onerror = (event) => {
          if (event.error === 'canceled' || event.error === 'interrupted') return
          console.error('Hlasové hlásenie zápasu zlyhalo:', event.error)
          setSpeechStatus('failed')
        }
        const spoken = speakMatchAnnouncement(window.speechSynthesis, utterance, currentLanguage)
        setSpeechStatus(spoken ? 'fallback' : 'missing')
      },
    })
    audioRef.current = audio
    return () => {
      audio.stop()
      if (audioRef.current === audio) audioRef.current = null
    }
  }, [matchId])

  useEffect(() => {
    audioRef.current?.stop()
    setSpeechStatus('ready')
  }, [language])

  const announce = useCallback((slovak: string, english: string) => {
    if (mutedRef.current) return
    const currentLanguage = languageRef.current === 'sk' ? 'sk' : 'en'
    void audioRef.current?.speak(currentLanguage === 'sk' ? slovak : english, currentLanguage)
  }, [])

  const announcePoint = useCallback((slovak: string, english: string) => {
    if (mutedRef.current) return
    const currentLanguage = languageRef.current === 'sk' ? 'sk' : 'en'
    const text = currentLanguage === 'sk' ? slovak : english
    if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
      try {
        audioRef.current?.stop()
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.onerror = (event) => {
          if (event.error === 'canceled' || event.error === 'interrupted') return
          console.error('Okamžité hlasové hlásenie bodu zlyhalo:', event.error)
          setSpeechStatus('failed')
          setSpeechFailure('playback')
        }
        if (speakMatchAnnouncement(window.speechSynthesis, utterance, currentLanguage)) {
          setSpeechStatus('ready')
          setSpeechFailure(null)
          return
        }
      } catch (speechError) {
        console.error('Okamžité hlasové hlásenie bodu nie je dostupné:', speechError)
      }
    }
    announce(slovak, english)
  }, [announce])

  const celebrateWinner = useCallback((announcement: { sk: string; en: string }) => {
    const currentLanguage = languageRef.current === 'sk' ? 'sk' : 'en'
    void audioRef.current?.celebrate(announcement[currentLanguage], currentLanguage)
  }, [])

  useEffect(() => {
    const supabase = createClient()
    supabaseRef.current = supabase
    let scoreClient = supabase
    let isActive = true
    let channel: ReturnType<typeof supabase.channel> | null = null
    async function loadMatch() {
      try {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(matchId)) {
          throw new Error('Odkaz na zápas nie je platný.')
        }
        const { data, error: queryError } = await supabase
          .from('live_matches')
          .select(`${MATCH_COLUMNS}, country_code, service_game_statistics, scoring_type, advantage_team, tiebreak_score`)
          .eq('id', matchId)
          .maybeSingle()
        if (queryError) throw queryError

        if (!data) throw new Error('Zápas sa nenašiel alebo ešte nemáš prístup.')
        const loaded = normalizeMatch(data)
        let editable = !viewerMode && loaded.qr_created_by === null
        let loginRequired = false
        const deviceToken = viewerMode ? null : getQrDeviceToken(matchId)
        if (deviceToken) {
          scoreClient = createQrDeviceClient(deviceToken)
          supabaseRef.current = scoreClient
          editable = true
        } else if (!viewerMode && !editable) {
          const { data: authData, error: authError } = await supabase.auth.getUser()
          if (authError && !isAuthSessionMissingError(authError)) throw authError
          loginRequired = !authData.user
          if (authData.user?.email) {
            const { data: organizer, error: organizerError } = await supabase
              .from('proffiles').select('email').eq('id', loaded.qr_created_by).maybeSingle()
            if (organizerError) throw organizerError
            editable = typeof organizer?.email === 'string' && organizer.email.toLowerCase() === authData.user.email.toLowerCase()
          }
        }

        if (!isActive) return
        setNeedsLogin(loginRequired)
        canEditRef.current = editable
        setCanEdit(editable)
        matchRef.current = loaded
        setMatch(loaded)

        channel = supabase
          .channel(`match-score-${loaded.id}`)
          .on('postgres_changes', {
            event: '*',
            schema: 'public',
            table: 'live_matches',
            filter: `id=eq.${loaded.id}`,
          }, (payload) => {
            if (!isActive || payload.eventType === 'DELETE') return
            try {
              const updated = normalizeMatch(payload.new as unknown as Record<string, unknown>)
              const previous = matchRef.current
              if (!viewerMode) {
                if (previous && getMatchWinner(previous) && !getMatchWinner(updated)) audioRef.current?.resetCelebration()
                const winnerAnnouncement = previous && !getMatchWinner(previous) ? getWinnerAnnouncement(updated) : null
                const pointAnnouncement = previous ? getPointAnnouncement(previous, updated) : null
                if (winnerAnnouncement) {
                  if (!writeInFlightRef.current) celebrateWinner(pointAnnouncement ? {
                    sk: `${winnerAnnouncement.sk} ${pointAnnouncement.sk}`,
                    en: `${winnerAnnouncement.en} ${pointAnnouncement.en}`,
                  } : winnerAnnouncement)
                } else if (pointAnnouncement) {
                  announce(pointAnnouncement.sk, pointAnnouncement.en)
                } else if (!getMatchWinner(updated) && previous && (updated.serving_team !== previous.serving_team || updated.serving_player !== previous.serving_player) && updated.serving_team !== null) {
                  const teamNumber = updated.serving_team === 'TEAM_A' ? 1 : 2
                  announce(`Podáva Tím ${teamNumber}, hráč ${updated.serving_player}.`, `Team ${teamNumber}, player ${updated.serving_player} serves.`)
                }
              }
              matchRef.current = updated
              setMatch(updated)
            } catch (realtimeError) {
              const message = realtimeError instanceof Error ? realtimeError.message : 'Prišla neplatná aktualizácia zápasu.'
              console.error('Aktualizácia zápasu cez Realtime zlyhala:', realtimeError)
              setError(message)
            }
          })
          .subscribe((status, subscriptionError) => {
            if (!isActive || status === 'SUBSCRIBED') return
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
              const message = subscriptionError?.message ?? 'Spojenie so živými aktualizáciami zápasu zlyhalo.'
              console.error('Realtime pripojenie k zápasu zlyhalo:', message)
              setError(message)
            }
          })
      } catch (loadError: unknown) {
        const message = getErrorMessage(loadError, 'Zápas sa nepodarilo načítať.')
        console.error('Načítanie zápasu zlyhalo:', loadError)
        const loadErrorDetails = loadError instanceof Error
          ? {
            name: loadError.name,
            message: loadError.message,
            stack: loadError.stack,
            properties: Object.fromEntries(Object.entries(loadError)),
          }
          : loadError
        console.error('Match load error detail:', JSON.stringify(loadErrorDetails, null, 2))
        if (isActive) setError(message)
      } finally {
        if (isActive) setIsLoading(false)
      }
    }

    void loadMatch()
    return () => {
      isActive = false
      if (channel) void supabase.removeChannel(channel)
      if (supabaseRef.current === scoreClient) supabaseRef.current = null
    }
  }, [matchId, announce, celebrateWinner, viewerMode])

  const persist = useCallback((patch: MatchPatch, completionAnnouncement?: { sk: string; en: string }, undoWinningPoint = false) => {
    const current = matchRef.current
    const supabase = supabaseRef.current
    if (viewerMode || !canEditRef.current || !current || !supabase || current.paused_at
      || current.result_finalized_at || current.official_result_id || current.ended_early_at
      || ((current.finished_at || getMatchWinner(current)) && !undoWinningPoint) || writeInFlightRef.current) return
    writeInFlightRef.current = true

    const optimistic = { ...current, ...patch }
    const revision = ++writeRevisionRef.current
    matchRef.current = optimistic
    setMatch(optimistic)
    setError(null)
    setIsSaving(true)

    writeQueueRef.current = writeQueueRef.current.then(async () => {
      const { data, error: updateError } = await supabase
        .from('live_matches')
        .update(snapshot(optimistic))
        .eq('id', current.id)
        .filter('finished_at', current.finished_at === null ? 'is' : 'eq', current.finished_at ?? 'null')
        .is('result_finalized_at', null)
        .is('official_result_id', null)
        .is('paused_at', null)
        .eq('paused_seconds', current.paused_seconds)
        .eq('team_a_player1_serve_points_won', current.team_a_player1_serve_points_won)
        .eq('team_a_player1_serve_points_lost', current.team_a_player1_serve_points_lost)
        .eq('team_a_player2_serve_points_won', current.team_a_player2_serve_points_won)
        .eq('team_a_player2_serve_points_lost', current.team_a_player2_serve_points_lost)
        .eq('team_b_player1_serve_points_won', current.team_b_player1_serve_points_won)
        .eq('team_b_player1_serve_points_lost', current.team_b_player1_serve_points_lost)
        .eq('team_b_player2_serve_points_won', current.team_b_player2_serve_points_won)
        .eq('team_b_player2_serve_points_lost', current.team_b_player2_serve_points_lost)
        .eq('team_a_total_points_won', current.team_a_total_points_won)
        .eq('team_b_total_points_won', current.team_b_total_points_won)
        .eq('team_a_break_points', current.team_a_break_points)
        .eq('team_b_break_points', current.team_b_break_points)
        .eq('team_a_games', current.team_a_games)
        .eq('team_b_games', current.team_b_games)
        .eq('team_a_sets', current.team_a_sets)
        .eq('team_b_sets', current.team_b_sets)
        .eq('team_a_game_score', current.team_a_game_score)
        .eq('team_b_game_score', current.team_b_game_score)
        .eq('scoring_type', current.scoring_type)
        .eq('set_format', current.set_format)
        .eq('third_set_format', current.third_set_format)
        .eq('serve_rotation', current.serve_rotation)
        .filter('advantage_team', current.advantage_team === null ? 'is' : 'eq', current.advantage_team ?? 'null')
        .filter('tiebreak_score', current.tiebreak_score == null ? 'is' : 'eq', current.tiebreak_score == null ? 'null' : JSON.stringify(current.tiebreak_score))
        .eq('set_statistics', JSON.stringify(current.set_statistics))
        .select(`${MATCH_COLUMNS}, country_code, service_game_statistics, scoring_type, advantage_team, tiebreak_score`)
        .single()
      if (updateError?.code === 'PGRST116') {
        throw new Error('Zápas sa medzičasom zmenil na inom zariadení. Obnov stránku a skús bod pridať znova.')
      }
      if (updateError) throw updateError

      const saved = normalizeMatch(data as unknown as Record<string, unknown>)
      if (revision === writeRevisionRef.current) {
        matchRef.current = saved
        setMatch(saved)
        if (completionAnnouncement) celebrateWinner(completionAnnouncement)
      }
    }).catch((saveError: unknown) => {
      const message = getErrorMessage(saveError, 'Zmenu zápasu sa nepodarilo uložiť.')
      console.error('Uloženie zápasu do Supabase zlyhalo:', saveError)
      if (revision === writeRevisionRef.current) {
        matchRef.current = current
        setMatch(current)
        setError(message)
      }
    }).finally(() => {
      writeInFlightRef.current = false
      if (revision === writeRevisionRef.current) setIsSaving(false)
    })
  }, [celebrateWinner, viewerMode])

  async function sendPauseEmails(receipt: NonNullable<typeof pauseReceipt>) {
    if (!leagueMatch) {
      setEmailStatus(t('Rýchla hra: PIN sa neposiela e-mailom. Zapíšte si ho na obnovenie zápasu.', 'Quick game: the PIN is not sent by email. Save it to resume the match.'))
      return
    }
    if (!receipt.recipients) {
      setEmailStatus(t('Zápas nemá priradené registračné e-maily. PIN si odfoť alebo zapíš.', 'No registered emails are attached to this match. Save a photo or write down the PIN.'))
      return
    }
    setEmailBusy(true)
    setEmailFailed(false)
    setEmailStatus(t('Odosielam PIN účastníkom…', 'Sending PIN to participants…'))
    try {
      const response = await fetch('/api/pause-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchId, pinCode: receipt.pin, pauseId: receipt.pauseId, dispatchToken: receipt.dispatchToken }),
        signal: AbortSignal.timeout(60_000),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error ?? 'E-maily sa nepodarilo odoslať.')
      const message = leagueMatch && receipt.recipients < 4
        ? t(`PIN bol odoslaný na ${receipt.recipients} dostupných adries. Niektorým účastníkom chýba registračný e-mail; PIN im odovzdajte osobne.`, `PIN sent to ${receipt.recipients} available addresses. Some participants have no registered email; share the PIN with them in person.`)
        : t('Zápas bol úspešne prerušený. E-mailová služba prijala PIN pre všetkých účastníkov. Skontrolujte aj priečinok Spam.', 'Match paused successfully. The email service accepted PIN messages for all participants. Check spam folders too.')
      setEmailStatus(message)
      window.alert(`${message}\n\nPIN: ${receipt.pin}`)
      resetKiosk()
    } catch (emailError) {
      console.error('Odoslanie PIN-u zlyhalo:', emailError)
      setEmailFailed(true)
      setEmailStatus(getErrorMessage(emailError, 'PIN sa nepodarilo odoslať e-mailom.'))
    } finally {
      setEmailBusy(false)
    }
  }

  async function pauseMatch() {
    const current = matchRef.current
    const supabase = supabaseRef.current
    if (viewerMode || !current || !supabase || !canEditRef.current || writeInFlightRef.current || current.finished_at || getMatchWinner(current)) return
    setConfirmingPause(false)
    writeInFlightRef.current = true
    setIsSaving(true)
    setError(null)
    audioRef.current?.stop()
    try {
      const { data, error: pauseError } = await supabase.rpc('pause_live_match', { p_match_id: matchId })
      if (pauseError) throw pauseError
      if (!data || typeof data.pin !== 'string' || !/^\d{4}$/.test(data.pin)
        || typeof data.pauseId !== 'string' || typeof data.dispatchToken !== 'string'
        || typeof data.recipients !== 'number') throw new Error('Databáza nevrátila PIN prerušenia.')
      const receipt = { pin: data.pin, pauseId: data.pauseId, dispatchToken: data.dispatchToken, recipients: data.recipients }
      setPauseReceipt(receipt)
      historyRef.current = []
      const { data: saved, error: reloadError } = await supabase.from('live_matches')
        .select(`${MATCH_COLUMNS}, country_code, service_game_statistics, scoring_type, advantage_team, tiebreak_score`)
        .eq('id', matchId).single()
      if (reloadError) throw reloadError
      const paused = normalizeMatch(saved)
      matchRef.current = paused
      setMatch(paused)
      await sendPauseEmails(receipt)
    } catch (pauseError) {
      console.error('Prerušenie zápasu zlyhalo:', pauseError)
      setError(getErrorMessage(pauseError, 'Zápas sa nepodarilo prerušiť. Over SQL migráciu 060.'))
    } finally {
      writeInFlightRef.current = false
      setIsSaving(false)
    }
  }

  async function endMatch() {
    const current = matchRef.current
    const supabase = supabaseRef.current
    if (viewerMode || !current || !supabase || !canEditRef.current || writeInFlightRef.current || current.finished_at || getMatchWinner(current)) return
    setConfirmingEnd(false)
    writeInFlightRef.current = true
    setIsSaving(true)
    setError(null)
    audioRef.current?.stop()
    try {
      const { data, error: endError } = await supabase.rpc('end_live_match', { p_match_id: matchId })
      if (endError) throw endError
      if (data?.matchId !== matchId) throw new Error('Databáza nepotvrdila ukončenie zápasu.')
      const { data: saved, error: reloadError } = await supabase.from('live_matches')
        .select(`${MATCH_COLUMNS}, country_code, service_game_statistics, scoring_type, advantage_team, tiebreak_score`)
        .eq('id', matchId).single()
      if (reloadError) throw reloadError
      const ended = normalizeMatch(saved)
      matchRef.current = ended
      setMatch(ended)
      historyRef.current = []
      setPauseReceipt(null)
    } catch (endError) {
      console.error('Ukončenie zápasu zlyhalo:', endError)
      setError(getErrorMessage(endError, 'Zápas sa nepodarilo ukončiť. Over SQL migráciu 062.'))
    } finally {
      writeInFlightRef.current = false
      setIsSaving(false)
    }
  }

  async function finishAndExit() {
    const current = matchRef.current
    const supabase = supabaseRef.current
    if (!current || !supabase || writeInFlightRef.current || startingNextRef.current) return
    if (viewerMode || !canEditRef.current) {
      resetKiosk()
      return
    }
    writeInFlightRef.current = true
    setIsSaving(true)
    setError(null)
    try {
      const { data, error: finalizationError } = await supabase.rpc('finalize_live_match', { p_match_id: matchId })
      if (finalizationError) throw finalizationError
      if (data !== matchId) throw new Error('Databáza nepotvrdila definitívne uloženie výsledku.')
      audioRef.current?.stop()
      resetKiosk()
    } catch (finalizationError) {
      console.error('Definitívne uloženie výsledku zlyhalo:', finalizationError)
      setError(getErrorMessage(finalizationError, 'Výsledok sa nepodarilo definitívne uložiť. Over SQL migráciu 077.'))
    } finally {
      writeInFlightRef.current = false
      setIsSaving(false)
    }
  }

  async function startNextMatch() {
    const current = matchRef.current
    const supabase = supabaseRef.current
    if (viewerMode || !current || !supabase || !canEditRef.current || writeInFlightRef.current || startingNextRef.current || !getMatchWinner(current)) return
    startingNextRef.current = true
    setIsStartingNext(true)
    setError(null)
    try {
      const teamSlots = REMATCH_PAIRINGS[selectedRematchPairing]
      if (!teamSlots) throw new Error('Vybrané rozdelenie dvojíc nie je platné.')
      const key = `riva-rematch-${matchId}`
      const stored = window.sessionStorage.getItem(key)
      const pending: unknown = stored ? JSON.parse(stored) : { id: crypto.randomUUID(), token: createQrDeviceToken() }
      if (!pending || typeof pending !== 'object'
        || !('id' in pending) || typeof pending.id !== 'string'
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pending.id)
        || !('token' in pending) || typeof pending.token !== 'string' || !/^[a-f0-9]{64}$/.test(pending.token)) {
        throw new Error('Uložené údaje pre ďalší zápas sú poškodené.')
      }
      window.sessionStorage.setItem(key, JSON.stringify(pending))
      saveQrDeviceToken(pending.id, pending.token)
      const { data, error: creationError } = await supabase.rpc('create_live_match_rematch', {
        p_previous_match_id: matchId, p_next_match_id: pending.id, p_device_token: pending.token,
        p_team_slots: [...teamSlots],
      })
      if (creationError?.code === 'PGRST202') {
        throw new Error(t(
          'V Supabase chýba funkcia pre ďalší zápas s výberom dvojíc. V SQL Editore spusti celý súbor scripts/065_rematch_team_selection.sql a potom klikni znova.',
          'The database is missing the next-match team selection function. Run scripts/065_rematch_team_selection.sql in the Supabase SQL Editor, then try again.',
        ))
      }
      if (creationError) throw creationError
      if (data !== pending.id) throw new Error('Databáza nepotvrdila vytvorenie ďalšieho zápasu.')
      audioRef.current?.stop()
      clearQrDeviceToken(matchId)
      router.replace(`/match?id=${encodeURIComponent(pending.id)}${kioskMode ? '&mode=kiosk' : ''}${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}`)
    } catch (creationError) {
      console.error('Vytvorenie ďalšieho zápasu zlyhalo:', creationError)
      setError(getErrorMessage(creationError, 'Ďalší zápas sa nepodarilo vytvoriť. Over SQL migráciu 065 a skús znova.'))
      startingNextRef.current = false
      setIsStartingNext(false)
    }
  }

  const awardPoint = useCallback((team: Team) => {
    const current = matchRef.current
    if (viewerMode || !canEditRef.current || !current || current.finished_at || current.paused_at || writeInFlightRef.current || getMatchWinner(current) || !current.initial_server_chosen || (current.challenge_id !== null && !current.is_pin_activated)) return
    historyRef.current.push(snapshot(current))

    const patch = awardLivePoint(snapshot(current), team)

    const winnerAnnouncement = getWinnerAnnouncement({ ...current, ...patch })
    const pointAnnouncement = getPointAnnouncement(current, patch)
    const completionAnnouncement = winnerAnnouncement && pointAnnouncement ? {
      sk: `${winnerAnnouncement.sk} ${pointAnnouncement.sk}`,
      en: `${winnerAnnouncement.en} ${pointAnnouncement.en}`,
    } : winnerAnnouncement
    persist(patch, completionAnnouncement ?? undefined)
    setPointFlash(team)
    if (!winnerAnnouncement && pointAnnouncement) announcePoint(pointAnnouncement.sk, pointAnnouncement.en)
  }, [persist, announcePoint, viewerMode])

  const addTeamAPoint = useCallback(() => awardPoint('TEAM_A'), [awardPoint])
  const addTeamBPoint = useCallback(() => awardPoint('TEAM_B'), [awardPoint])

  const undoTeamPoint = useCallback((team: Team) => {
    const current = matchRef.current
    if (viewerMode || !canEditRef.current || !current || current.finished_at || current.paused_at || writeInFlightRef.current || getMatchWinner(current)) return
    try {
      const corrected = removeLastTeamPoint(snapshot(current), team, historyRef.current)
      historyRef.current.push(snapshot(current))
      persist(corrected, getWinnerAnnouncement({ ...current, ...corrected }) ?? undefined)
      const number = team === 'TEAM_A' ? 1 : 2
      announce(`Posledný bod tímu ${number} bol odobratý.`, `Team ${number}'s last point was removed.`)
      setPointFlash(team)
    } catch (correctionError) {
      console.error('Odobratie bodu klikrom zlyhalo:', correctionError)
      setError(getErrorMessage(correctionError, 'Bod sa nepodarilo odobrať.'))
    }
  }, [persist, announce, viewerMode])

  const undo = useCallback(() => {
    const current = matchRef.current
    if (viewerMode || !canEditRef.current || !current || current.paused_at || current.ended_early_at
      || current.result_finalized_at || current.official_result_id || writeInFlightRef.current || startingNextRef.current) return
    const undoWinningPoint = Boolean(getMatchWinner(current))
    let previous: MatchSnapshot
    try {
      previous = undoWinningPoint ? undoSavedPoint(snapshot(current)) : historyRef.current.at(-1) ?? undoSavedPoint(snapshot(current))
    } catch (correctionError) {
      console.error('Vrátenie uloženého bodu zlyhalo:', correctionError)
      setError(getErrorMessage(correctionError, 'Bod sa nepodarilo vrátiť.'))
      return
    }
    historyRef.current.pop()
    if (undoWinningPoint) audioRef.current?.resetCelebration()
    persist(previous, undefined, undoWinningPoint)
    if (isTiebreak(previous)) {
      announce('Posledná zmena bola vrátená. Tajbrejk.', 'Last change undone. Tiebreak.')
    } else if (previous.advantage_team) {
      announce(`Posledná zmena bola vrátená. Výhoda pre tím ${previous.advantage_team === 'TEAM_A' ? 'jedna' : 'dva'}.`, `Last change undone. Advantage for Team ${previous.advantage_team === 'TEAM_A' ? 1 : 2}.`)
    } else {
      announce(`Posledná zmena bola vrátená. Skóre ${previous.team_a_game_score} ku ${previous.team_b_game_score}.`, `Last change undone. Score ${previous.team_a_game_score} to ${previous.team_b_game_score}.`)
    }
  }, [persist, announce, viewerMode])

  const resetGame = useCallback(() => {
    const current = matchRef.current
    if (viewerMode || !canEditRef.current || !current || writeInFlightRef.current || getMatchWinner(current)) return
    const tie = isTiebreak(current) ? getTiebreakScore(current) : null
    if (tie ? tie.a + tie.b === 0 : current.team_a_game_score + current.team_b_game_score === 0) return
    historyRef.current.push(snapshot(current))
    persist(resetLiveGame(snapshot(current)))
    announce(tie ? 'Skóre tajbrejku bolo vynulované.' : 'Skóre gemu bolo vynulované.', tie ? 'Tiebreak score reset.' : 'Game score reset.')
  }, [persist, announce, viewerMode])

  const drawServe = useCallback(() => {
    const current = matchRef.current
    if (viewerMode || !canEditRef.current || !current || current.initial_server_chosen || writeInFlightRef.current || getMatchWinner(current) || (current.challenge_id !== null && !current.is_pin_activated)) return
    const servingTeam: Team = Math.random() < 0.5 ? 'TEAM_A' : 'TEAM_B'
    persist({ serving_team: servingTeam, serving_player: 1, initial_server_chosen: true })
    const teamNumber = servingTeam === 'TEAM_A' ? 1 : 2
    announce(`Podáva Tím ${teamNumber}.`, `Team ${teamNumber} serves.`)
  }, [persist, announce, viewerMode])

  function selectServer(team: Team, player: 1 | 2) {
    const current = matchRef.current
    if (viewerMode || !canEditRef.current || !current || writeInFlightRef.current || getMatchWinner(current) || isTiebreak(current) || (current.serve_rotation === 'per_point_first' && (current.initial_server_chosen || player !== 1)) || (current.serve_rotation === 'per_game' && current.team_a_game_score + current.team_b_game_score > 0) || (current.challenge_id !== null && !current.is_pin_activated)) return
    if (current.initial_server_chosen) historyRef.current.push(snapshot(current))
    persist({ serving_team: team, serving_player: player, initial_server_chosen: true })
    announce(`Podáva Tím ${team === 'TEAM_A' ? 1 : 2}, hráč ${player}.`, `Team ${team === 'TEAM_A' ? 1 : 2}, player ${player} serves.`)
  }

  const clickerDiagnostic = useBleClicker(addTeamAPoint, addTeamBPoint, undoTeamPoint, undo, resetGame, Boolean(canEdit && !error && !confirmingPause && !confirmingEnd && !match?.finished_at && !match?.paused_at && match?.initial_server_chosen && !getMatchWinner(match) && (match.challenge_id === null || match.is_pin_activated)), activeHelperMode, () => writeInFlightRef.current, (clickerError) => {
    console.error('Spracovanie vstupu klikra zlyhalo:', clickerError)
    setError(getErrorMessage(clickerError, 'Vstup klikra sa nepodarilo spracovať. Obnov zápas pred ďalším skórovaním.'))
  })

  if (isLoading) {
    return <div className="mx-auto max-w-5xl py-24 text-center text-sm text-app-fg/60" role="status">Načítavam zápas…</div>
  }

  if (!match) {
    return (
      <section className="mx-auto max-w-3xl rounded-3xl border border-app-line/10 bg-app-court/90 p-8 text-center">
        <h1 className="text-3xl font-black sm:text-4xl">Priebeh zápasu</h1>
        <p role="alert" className="mt-4 text-sm text-app-red-300">{error ?? 'Zápas sa nepodarilo načítať.'}</p>
        <Link href="/match" className="mt-6 inline-block rounded-xl border border-app-line/15 px-5 py-3 text-sm font-semibold hover:bg-app-overlay/5">Späť na výber hry</Link>
      </section>
    )
  }

  const scoreReady = canEdit && !isSaving && !match.finished_at && match.initial_server_chosen && (match.challenge_id === null || match.is_pin_activated)
  const winner = getMatchWinner(match)
  const resultActionsDisabled = isSaving || isStartingNext
  const tie = isTiebreak(match) ? getTiebreakScore(match) : null
  const superTie = isSuperTiebreak(match)
  const displayTeams = orderMatchTeams(
    { team: 'TEAM_A' as const, label: t('Tím 1', 'Team 1'), players: [match.team_a_player1_name, match.team_a_player2_name], score: tie ? tie.a : match.team_a_game_score, games: match.team_a_games, sets: match.team_a_sets },
    { team: 'TEAM_B' as const, label: t('Tím 2', 'Team 2'), players: [match.team_b_player1_name, match.team_b_player2_name], score: tie ? tie.b : match.team_b_game_score, games: match.team_b_games, sets: match.team_b_sets },
    kioskMode && !viewerMode, match,
  )
  const durationEnd = match.finished_at ? Date.parse(match.finished_at) : match.paused_at ? Date.parse(match.paused_at) : clockNow
  const durationSeconds = match.started_at && durationEnd !== null
    ? Math.floor((durationEnd - Date.parse(match.started_at)) / 1000 - match.paused_seconds)
    : 0
  const durationLabel = match.started_at ? formatDuration(durationSeconds) : '00:00'
  const loginNotice = needsLogin ? <p role="status" className="court-stat-warning text-center text-xs text-app-amber-200">{t('Nie si prihlásený. Zápas môžeš sledovať, ale skóre môže meniť iba prihlásený organizátor.', 'You are not signed in. You can watch the match, but only the signed-in organizer can change the score.')} <Link href="/auth/login" className="underline">{t('Prihlásiť sa', 'Sign in')}</Link></p> : null
  const avatarNotice = avatarError ? <div className="court-avatar-error" role="alert">{t('Profilové fotky sa nepodarilo načítať. Skontroluj SQL migráciu 051.', 'Profile photos could not be loaded. Check SQL migration 051.')} <button type="button" onClick={() => setAvatarRetry((retry) => retry + 1)}>{t('Skúsiť znova', 'Retry')}</button></div> : null
  const winProbabilityNotice = winProbabilityError ? <p role="alert" className="court-stat-warning text-center text-xs text-app-amber-200">{t('Predzápasovú šancu sa nepodarilo načítať. Skontroluj SQL migráciu 099.', 'Pre-match win chance could not be loaded. Check SQL migration 099.')}</p> : null
  const speechNotices = <>
    {language === 'nl' ? <p className="court-status mt-3 text-center text-xs text-app-fg/55">{t('Hlasové hlásenia sú zatiaľ dostupné v angličtine.', 'Voice announcements are currently available in English.')}</p> : null}
    {muted || speechStatus !== 'ready' ? <p role="status" className="court-status mt-3 text-center text-xs text-app-amber-200">
      {muted ? t('Hlasové hlásenia sú stíšené.', 'Voice announcements are muted.') : speechStatus === 'fallback'
          ? t('ElevenLabs nie je dostupný. Hlásenia prehráva slovenský hlas zariadenia.', 'ElevenLabs is unavailable. Announcements use the device’s English voice.')
        : speechStatus === 'unsupported'
          ? t('Posledné hlásenie zlyhalo a záložný hlas zariadenia nie je dostupný. Ďalšie hlásenie sa skúsi automaticky.', 'The last announcement failed and the device fallback voice is unavailable. The next announcement will be attempted automatically.')
          : speechStatus === 'failed'
            ? t('Hlasové hlásenie zlyhalo. Skontroluj zvuk a nastavenia hlasu zariadenia.', 'Voice announcement failed. Check the device sound and voice settings.')
            : language === 'sk'
                ? 'Slovenský hlas nie je dostupný. Nainštaluj alebo povoľ slovenský hlas v nastaveniach zariadenia. Anglický hlas sa nepoužije.'
                : 'No English voice is available. Install or enable an English voice in the device settings.'}
    </p> : null}
    {!muted && speechFailure && speechStatus !== 'ready' ? <p role="status" className="court-status mt-2 text-center text-xs text-app-amber-200">
      {speechFailure === 'service'
        ? t('Hlasová služba nevrátila platný zvuk. Skontroluj serverové logy ElevenLabs.', 'The voice service did not return valid audio. Check the ElevenLabs server logs.')
        : speechFailure === 'network'
          ? t('Požiadavka na hlas zlyhala alebo vypršala. Skontroluj pripojenie k internetu.', 'The voice request failed or timed out. Check the internet connection.')
          : speechFailure === 'blocked'
            ? t('Prehrávanie zablokoval prehliadač. Skontroluj povolenie automatického prehrávania.', 'The browser blocked playback. Check autoplay permissions.')
            : t('Zvuk sa načítal, ale zariadenie ho nedokázalo prehrať.', 'Audio was loaded, but the device could not play it.')}
    </p> : null}
  </>
  function resultPlayer(name: string, slot: number) {
    return <span key={slot} className="result-score-player">{leagueMatch ? <PlayerAvatar name={name} src={avatars?.[slot]} className="size-8 text-xs" /> : null}<span>{name}</span></span>
  }
  if (viewerMode) {
    const teams = [
      { key: 'TEAM_A', label: t('Tím 1', 'Team 1'), players: [match.team_a_player1_name, match.team_a_player2_name], points: match.advantage_team === 'TEAM_A' ? 'AD' : formatScore(tie ? tie.a : match.team_a_game_score) },
      { key: 'TEAM_B', label: t('Tím 2', 'Team 2'), players: [match.team_b_player1_name, match.team_b_player2_name], points: match.advantage_team === 'TEAM_B' ? 'AD' : formatScore(tie ? tie.b : match.team_b_game_score) },
    ] as const
    return (
      <section className="live-court live-court-viewer mx-auto max-w-5xl">
        <header className="text-center">
          <Link href="/live-matches" className="mb-5 inline-block text-sm text-app-fg/55 transition hover:text-app-accent">{t('Späť na prebiehajúce zápasy', 'Back to live matches')}</Link>
          <p className="text-xs font-bold uppercase tracking-[0.24em] text-app-accent">RIVA / LIVE</p>
          <h1 className="mt-3 text-3xl font-black tracking-tight sm:text-5xl">{t('Prebiehajúci zápas', 'Live match')}</h1>
        </header>
        <div className="court-teams mt-8 grid gap-4 md:grid-cols-2">
          {teams.map(({ key, label, players, points }) => (
            <article key={key} data-team={key} className="relative overflow-hidden rounded-3xl border border-app-line/10 bg-app-court/90 p-6 text-center sm:p-9">
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-app-fg/45">{label}</p>
              <div className="mt-4 grid gap-2">
                {players.map((player, index) => <p key={index} className={`text-lg font-bold ${leagueMatch ? 'court-player-identity' : ''}`}>{leagueMatch ? <PlayerAvatar name={player} src={avatars?.[(key === 'TEAM_A' ? 0 : 2) + index]} className="size-8 text-xs" /> : null}<span>{player}</span></p>)}
              </div>
              <p className="mt-7 text-xs font-bold uppercase tracking-[0.18em] text-app-fg/40">{tie ? t('Body v tajbrejku', 'Tiebreak points') : t('Body v geme', 'Game points')}</p>
              <p className="mt-3 font-black leading-none tracking-tight text-app-fg tabular-nums text-6xl">{points}</p>
            </article>
          ))}
        </div>
        <div className="court-summary mt-5 grid grid-cols-2 gap-4 rounded-2xl border border-app-line/10 bg-app-court/90 p-5 text-center">
          <div><p className="text-sm text-app-fg/60">{t('Gemy v aktuálnom sete', 'Games in current set')}</p><p className="mt-2 text-3xl font-black">{match.team_a_games} – {match.team_b_games}</p></div>
          <div><p className="text-sm text-app-fg/60">{t('Sety', 'Sets')}</p><p className="mt-2 text-3xl font-black">{match.team_a_sets} – {match.team_b_sets}</p></div>
        </div>
        <div className="mt-5 text-center">
          <button
            type="button"
            aria-expanded={showLiveStatistics}
            aria-controls="spectator-match-statistics"
            onClick={() => setShowLiveStatistics((visible) => !visible)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-app-line/15 px-5 py-2.5 text-sm font-bold text-app-fg/80 transition hover:border-[#a8e63c]/50 hover:text-app-fg"
          >
            <BarChart3 size={17} aria-hidden="true" />
            {showLiveStatistics ? t('Skryť štatistiky zápasu', 'Hide match statistics') : t('Štatistiky zápasu', 'Match statistics')}
          </button>
        </div>
        {showLiveStatistics ? (
          <section id="spectator-match-statistics" className="mt-5 rounded-2xl border border-app-line/10 bg-app-court/90 p-4 sm:p-6" aria-label={t('Štatistiky zápasu', 'Match statistics')}>
            {!match.statistics_complete ? <p className="court-stat-warning mb-4 text-center text-xs text-app-amber-200">{t('Staršie body a sety neboli zaznamenávané. Štatistiky sú iba od zapnutia sledovania.', 'Earlier points and sets were not recorded. Statistics cover only the tracked period.')}</p> : null}
            {winProbabilityNotice}
            <MatchStatistics match={match} showAvatars={leagueMatch} avatars={avatars} showRules={false} team1WinProbability={team1WinProbability} />
          </section>
        ) : null}
      </section>
    )
  }
  if (match.ended_early_at) {
    return (
      <section className="mx-auto max-w-5xl rounded-3xl border border-app-line/10 bg-app-court/95 p-6 sm:p-10">
        <h1 className="text-center text-3xl font-black">{t('Zápas ukončený bez výsledku', 'Match ended without a result')}</h1>
        {leagueMatch ? <p className="mt-4 text-center text-app-fg/70">{t('Priebeh a štatistiky sú uložené. Víťaz nebol určený a ELO sa nezapočítava. PIN už neplatí.', 'The timeline and statistics are saved. No winner was declared and ELO is unchanged. The PIN has expired.')}</p> : null}
        <p className="mt-4 text-center">{match.team_a_sets} : {match.team_b_sets} {t('na sety', 'sets')} · {match.team_a_games} : {match.team_b_games} {t('na gemy', 'games')} · {durationLabel}</p>
        {winProbabilityNotice}
        <MatchStatistics match={match} showAvatars={leagueMatch} avatars={avatars} showRules={leagueMatch} team1WinProbability={team1WinProbability} />
        <button type="button" onClick={resetKiosk} disabled={isSaving} className="mx-auto mt-8 block min-h-12 rounded-xl bg-[#a8e63c] px-6 py-3 font-bold text-[#061016]">{t('Späť na výber hry', 'Back to game selection')}</button>
      </section>
    )
  }
  if (match.paused_at) {
    return (
      <section className="mx-auto max-w-3xl rounded-3xl border border-app-line/10 bg-app-court/95 p-6 text-center sm:p-10">
        <h1 className="text-3xl font-black">{t('Zápas prerušený', 'Match paused')}</h1>
        <p className="mt-4 text-app-fg/70">{t('Skóre, pravidlá, podanie aj priebeh bod po bode sú uložené. Zápas zatiaľ nie je ukončený.', 'The score, rules, server and point timeline are saved. The match is not finished.')}</p>
        <p className="mt-4 text-lg">{match.team_a_sets} : {match.team_b_sets} {t('na sety', 'sets')} · {match.team_a_games} : {match.team_b_games} {t('na gemy', 'games')}</p>
        {pauseReceipt ? <>
          <p className="mt-6 text-sm text-app-fg/60">{t('PIN na pokračovanie', 'Resume PIN')}</p>
          <strong className="my-4 block font-mono text-6xl tracking-[0.25em] text-app-accent">{pauseReceipt.pin}</strong>
          <p className="text-sm text-app-fg/70">{leagueMatch
            ? t('PIN si odfoť alebo zapíš. Na úvode zvoľ „Zadaj PIN kód“ a zadaj tento PIN.', 'Save this PIN. On the home screen choose “Enter PIN code” and enter this PIN.')
            : t('Zapamätajte si alebo zapíšte tento PIN – budete ho potrebovať na obnovenie rýchlej hry. Na úvode zvoľte „Zadaj PIN kód“ a zadajte tento PIN.', 'Remember or write down this PIN – you will need it to resume this quick game. On the home screen choose “Enter PIN code” and enter this PIN.')}</p>
          <p className="mt-2 text-sm text-app-fg/70">{t('Rovnaký PIN platí aj po obnovení a ďalšom prerušení, až do ukončenia zápasu.', 'The same PIN remains valid after resuming and pausing again, until the match ends.')}</p>
        </> : canEdit ? <button type="button" disabled={isSaving} onClick={() => void pauseMatch()} className="mt-6 min-h-12 rounded-xl border border-app-line/20 px-5 py-3">{leagueMatch ? t('Zobraziť PIN a odoslať e-maily', 'Show PIN and send emails') : t('Zobraziť PIN', 'Show PIN')}</button> : null}
        {emailStatus ? <p role={emailFailed ? 'alert' : 'status'} className={`mt-5 text-sm ${emailFailed ? 'text-app-amber-200' : 'text-app-fg/70'}`}>{emailStatus}</p> : null}
        {emailFailed && pauseReceipt ? <button type="button" disabled={emailBusy} onClick={() => void sendPauseEmails(pauseReceipt)} className="mt-4 min-h-12 rounded-xl border border-app-line/20 px-5 py-3">{t('Skúsiť e-maily znova', 'Retry emails')}</button> : null}
        {error ? <p role="alert" className="mt-4 text-app-red-300">{error}</p> : null}
        <button type="button" onClick={resetKiosk} disabled={isSaving || emailBusy} className="mx-auto mt-8 block min-h-12 rounded-xl bg-[#a8e63c] px-6 py-3 font-bold text-[#061016] disabled:opacity-40">{t('Späť na výber hry', 'Back to game selection')}</button>
        {canEdit ? <button type="button" disabled={isSaving || emailBusy} onClick={() => setConfirmingEnd(true)} className="mt-4 min-h-12 rounded-xl border border-red-400/40 px-5 text-app-red-200">{t('Ukončiť zápas', 'End match')}</button> : null}
        {confirmingEnd ? <PauseMatchDialog registered={leagueMatch} ending onCancel={() => setConfirmingEnd(false)} onConfirm={() => void endMatch()} /> : null}
      </section>
    )
  }
  if (winner) {
    return (
      <section className="live-court court-finished">
        <header><h1>{t('Zápas skončený', 'Match finished')}</h1></header>
        <div className="court-results">
        <div className="result-scoreboard">
          <div className="result-score-team result-stat-leading-a"><h2>{t('Tím 1', 'Team 1')}</h2><div className={leagueMatch ? 'result-score-roster' : 'result-quick-roster'}>{resultPlayer(match.team_a_player1_name, 0)}{resultPlayer(match.team_a_player2_name, 1)}</div></div>
          <div className="result-score-center"><span>{t('Konečný výsledok', 'Final result')}</span><strong>{match.team_a_sets}<span>:</span>{match.team_b_sets}</strong><p>{t('Víťaz', 'Winner')}: {winner === 'TEAM_A' ? t('Tím 1', 'Team 1') : t('Tím 2', 'Team 2')}</p></div>
          <div className="result-score-team result-stat-leading-b"><h2>{t('Tím 2', 'Team 2')}</h2><div className={leagueMatch ? 'result-score-roster' : 'result-quick-roster'}>{resultPlayer(match.team_b_player1_name, 2)}{resultPlayer(match.team_b_player2_name, 3)}</div></div>
          <div className="result-match-meta">
            <span>{t('Trvanie zápasu', 'Match duration')}: <strong>{match.started_at && match.finished_at ? formatDuration(durationSeconds) : t('Nedostupné', 'Unavailable')}</strong></span>
            <div className="court-set-results">{match.completed_sets.map((set, index) => <span key={index}>{t('Set', 'Set')} {index + 1} <strong>{set[0]} – {set[1]}</strong></span>)}</div>
          </div>
          {avatarNotice}
          {loginNotice}
        </div>
        <p role="status" className="text-center text-xs">{isSaving ? t('Ukladám konečný výsledok…', 'Saving final result…') : error ? error : t('Výsledok uložený', 'Result saved')}</p>
        {speechNotices}
        {leagueMatch ? <p className="court-stat-warning text-center text-xs text-app-accent">{match.result_finalized_at
          ? t('Výsledok je definitívne uložený a započítaný do ELO. Potvrdenia hráčov nie sú potrebné.', 'The result is finalized and counted towards ELO. Player confirmations are not required.')
          : match.official_result_id
            ? t('Starší výsledok používa pôvodné potvrdenia v profiloch hráčov.', 'This older result uses the original player profile confirmations.')
            : t('Potvrdenia hráčov nie sú potrebné. ELO sa započíta pri „Ukončiť zápas“ alebo „Hrať ďalší zápas“. Dovtedy môžete vrátiť víťazný bod.', 'Player confirmations are not required. ELO is applied when you choose “End match” or “Play another match”. Until then, you can undo the winning point.')}</p> : null}
        {!match.statistics_complete ? <p className="court-stat-warning text-center text-xs text-app-amber-200">{t('Staršie body a sety neboli zaznamenávané. Štatistiky sú iba od zapnutia sledovania.', 'Earlier points and sets were not recorded. Statistics cover only the tracked period.')}</p> : null}
        {winProbabilityNotice}
        <MatchStatistics match={match} showAvatars={leagueMatch} avatars={avatars} showRules={leagueMatch} team1WinProbability={team1WinProbability} />
        {canEdit ? <fieldset className="mx-auto mt-3 w-full max-w-2xl rounded-xl border border-app-line/10 bg-app-court/70 p-2.5">
          <legend className="px-1.5 text-xs font-bold text-app-fg/65">{t('Dvojice pre ďalší zápas', 'Next match teams')}</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {REMATCH_PAIRINGS.map((slots, index) => {
              const roster = [match.team_a_player1_name, match.team_a_player2_name, match.team_b_player1_name, match.team_b_player2_name]
              return <button key={index} type="button" aria-pressed={selectedRematchPairing === index}
                disabled={resultActionsDisabled}
                onClick={() => setSelectedRematchPairing(index)}
                className={`min-h-12 rounded-lg border px-2 py-1.5 text-left transition disabled:opacity-50 ${selectedRematchPairing === index ? 'border-[#a8e63c]/70 bg-[#a8e63c]/10' : 'border-app-line/10 hover:border-app-line/25'}`}>
                <span className={`mb-0.5 block text-[9px] font-bold uppercase tracking-wider ${selectedRematchPairing === index ? 'text-app-accent' : 'text-app-fg/40'}`}>
                  {t('Možnosť', 'Option')} {index + 1}
                </span>
                <span className="block truncate text-[11px] font-semibold leading-tight text-app-fg/90">{roster[slots[0]]} + {roster[slots[1]]}</span>
                <span className="mt-0.5 block truncate text-[11px] leading-tight text-app-fg/55">{roster[slots[2]]} + {roster[slots[3]]}</span>
              </button>
            })}
          </div>
        </fieldset> : null}
        <div className="mx-auto mt-5 flex max-w-2xl flex-wrap items-center justify-center gap-4 rounded-2xl border border-[#a8e63c]/25 bg-app-court p-4 text-center">
          {canEdit && !match.result_finalized_at && !match.official_result_id ? <button type="button"
            onClick={undo} disabled={resultActionsDisabled || !match.point_history?.length}
            className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-amber-300/40 bg-amber-300/10 px-5 py-3 text-sm font-black text-app-amber-200 disabled:opacity-40">
            <Undo2 size={18} aria-hidden="true" />{t('Vrátiť víťazný bod', 'Undo winning point')}
          </button> : null}
          {canEdit ? <button type="button" onClick={() => void startNextMatch()} disabled={resultActionsDisabled} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#a8e63c] px-5 py-3 text-sm font-black text-[#061016] transition hover:bg-[#c1fa66] disabled:cursor-wait disabled:opacity-50">
            <RotateCcw size={18} aria-hidden="true" />
            {isStartingNext ? t('Pripravujem ďalší zápas…', 'Preparing next match…') : t('Hrať ďalší zápas', 'Play another match')}
          </button> : null}
          <button type="button" onClick={() => void finishAndExit()} disabled={resultActionsDisabled} className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-app-line/20 px-5 py-3 text-sm font-black transition hover:bg-app-overlay/5 disabled:cursor-wait disabled:opacity-50">
            <Check size={18} aria-hidden="true" />
            {isSaving ? t('Dokončujem zápas…', 'Finishing match…') : t('Ukončiť zápas', 'End match')}
          </button>
          {error ? <p role="alert" className="w-full text-sm text-app-red-300">{error}</p> : null}
        </div>
        </div>
      </section>
    )
  }

  return (
    <section className="live-court mx-auto max-w-5xl">
      <header className="text-center">
        <Link href="/match" className="mb-5 inline-block text-sm text-app-fg/55 transition hover:text-app-accent">Späť na výber hry</Link>
        <p className="text-xs font-bold uppercase tracking-[0.24em] text-app-accent">RIVA / LIVE SCORE</p>
        <h1 className="mt-3 text-3xl font-black tracking-tight sm:text-5xl">Priebeh zápasu</h1>
        {canEdit ? <button type="button" disabled={isSaving || (match.challenge_id !== null && !match.is_pin_activated)} onClick={() => setConfirmingPause(true)} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-300/40 bg-amber-300/10 px-4 py-2 text-sm font-bold text-app-amber-200 disabled:opacity-40"><Pause size={18} aria-hidden="true" />{t('Prerušiť zápas', 'Pause match')}</button> : null}
        {canEdit ? <button type="button" disabled={isSaving || (match.challenge_id !== null && !match.is_pin_activated)} onClick={() => setConfirmingEnd(true)} className="ml-2 inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-4 py-2 text-sm font-bold text-app-red-200 disabled:opacity-40"><Square size={18} aria-hidden="true" />{t('Ukončiť zápas', 'End match')}</button> : null}
        <p className="mt-3 text-sm text-app-fg/55">Sleduj skóre naživo a ovládaj ho priamo z kurtu.</p>
        <p className="mt-3 flex flex-wrap justify-center gap-2 text-xs text-app-fg/60">
          <span className="rounded-full border border-app-line/10 px-3 py-1">{match.scoring_type === 'advantage' ? t('Klasické výhody (Ad)', 'Classic advantage (Ad)') : t('Zlatá loptička (Punto de Oro)', 'Golden point (Punto de Oro)')}</span>
          <span className="rounded-full border border-app-line/10 px-3 py-1">{match.serve_rotation === 'per_game' ? t('Podanie: jeden hráč celý gem', 'Serve: one player per game') : t('Podanie: striedanie po bode', 'Serve: alternate each point')}</span>
          <span className="rounded-full border border-app-line/10 px-3 py-1">{match.set_format === 'pro_set'
            ? t('Historický Pro-Set · tajbrejk za 8:8', 'Legacy Pro-Set · tiebreak at 8:8')
            : match.set_format === 'seven_games_no_tiebreak'
              ? t('Set do 7 gemov · bez tajbrejku', 'Set to 7 games · no tiebreak')
              : t('Klasický set · tajbrejk za 6:6', 'Standard set · tiebreak at 6:6')}</span>
          {match.set_format !== 'pro_set' ? <span className="rounded-full border border-app-line/10 px-3 py-1">{t('3. set: ', 'Deciding set: ')}{match.third_set_format === 'full_set' ? t('plnohodnotný set', 'full set') : t('Super Tiebreak', 'Super Tiebreak')}</span> : null}
        </p>
        {tie ? <strong className="text-xs text-app-accent">{superTie
          ? t('Super Tiebreak · do 10 bodov, rozdiel 2', 'Super tiebreak · first to 10, win by 2')
          : match.set_format === 'pro_set'
            ? t('Tajbrejk Pro-Setu · do 7 bodov, rozdiel 2', 'Pro-Set tiebreak · first to 7, win by 2')
            : t('Tajbrejk · do 7 bodov, rozdiel 2', 'Tiebreak · first to 7, win by 2')}</strong> : null}
      </header>

      {confirmingPause ? <PauseMatchDialog registered={leagueMatch} onCancel={() => setConfirmingPause(false)} onConfirm={() => void pauseMatch()} /> : null}
      {confirmingEnd ? <PauseMatchDialog registered={leagueMatch} ending onCancel={() => setConfirmingEnd(false)} onConfirm={() => void endMatch()} /> : null}

      {!match.initial_server_chosen ? <div className="court-toolbar mt-8 flex flex-wrap items-center justify-center gap-3">
        <button type="button" onClick={drawServe} disabled={!canEdit || isSaving || (match.challenge_id !== null && !match.is_pin_activated)} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#a8e63c] px-5 py-3 text-sm font-black text-[#061016] transition hover:bg-[#c1fa66] disabled:cursor-not-allowed disabled:opacity-40">
          <Dice5 size={18} aria-hidden="true" /> 🎲 Vylosovať podanie
        </button>
        {!canEdit ? <span className="text-xs text-app-amber-200">{t('Skóre ovláda zariadenie, ktoré zápas vytvorilo, alebo prihlásený organizátor.', 'The creating device or signed-in organizer controls the score.')}</span> : null}
      </div> : null}

      {error ? <div className="court-error mx-auto mt-4 max-w-2xl rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-center text-sm text-app-red-200" role="alert">
        <p>{error}</p>
        <button type="button" disabled={isSaving} onClick={() => window.location.reload()} className="mt-3 min-h-11 rounded-lg border border-red-400/30 px-4 py-2 font-bold disabled:opacity-40">{t('Obnoviť tento zápas', 'Reload this match')}</button>
      </div> : null}
      {avatarNotice}
      {loginNotice}

      <div className="court-summary mt-6 grid grid-cols-2 gap-4 rounded-2xl border border-app-line/10 bg-app-court/90 p-5 text-center">
        <div><p className="text-sm text-app-fg/60">{t('Gemy v aktuálnom sete', 'Games in current set')}</p><p className="mt-2 text-3xl font-black">{displayTeams[0].games} – {displayTeams[1].games}</p></div>
        <div><p className="text-sm text-app-fg/60">{t('Sety', 'Sets')}</p><p className="mt-2 text-3xl font-black">{displayTeams[0].sets} – {displayTeams[1].sets}</p></div>
        <div><p className="text-sm text-app-fg/60">{t('Trvanie zápasu', 'Match duration')}</p><p className="mt-2 text-3xl font-black" aria-live="off">{durationLabel}</p></div>
        <div><p className="text-sm text-app-fg/60">{match.streak_team ? t(`Séria bodov – Tím ${match.streak_team === 'TEAM_A' ? '1' : '2'}`, `Point streak – Team ${match.streak_team === 'TEAM_A' ? '1' : '2'}`) : t('Séria bodov', 'Point streak')}</p><p className="mt-2 text-3xl font-black">{match.current_point_streak}</p></div>
      </div>
      <p className="mt-2 text-center text-xs text-app-fg/45">{t('Pri 6:6 tajbrejk do 7 bodov s rozdielom 2.', 'At 6:6, tiebreak to 7 points, win by 2.')}</p>

      <div className="court-teams mt-8 grid gap-4 md:grid-cols-2">
        {displayTeams.map(({ team, label, players, score }) => {
          const serving = match.serving_team === team
          return (
            <article key={team} data-team={team} className={`relative overflow-hidden rounded-3xl border bg-app-court/90 p-6 transition sm:p-9 ${pointFlash === team ? 'ring-4 ring-[#a8e63c] ring-inset' : ''} ${serving ? 'border-[#a8e63c]/70 shadow-[0_0_35px_rgba(168,230,60,0.15)]' : 'border-app-line/10'}`}>
              {serving ? <div className="absolute right-5 top-5 rounded-full border border-[#a8e63c]/30 bg-[#a8e63c]/10 px-3 py-1 text-xs font-bold text-app-highlight">🎾 PODÁVA</div> : null}
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-app-fg/45">{label}</p>
              <div className="court-players mt-4 grid gap-3">
                {players.map((player, index) => {
                  const playerNumber = index === 0 ? 1 : 2
                  const playerServing = serving && match.serving_player === playerNumber
                  return (
                    <button key={playerNumber} type="button"
                      disabled={!canEdit || isSaving || Boolean(tie) || (match.serve_rotation === 'per_point_first' && (match.initial_server_chosen || playerNumber !== 1)) || (match.serve_rotation === 'per_game' && match.team_a_game_score + match.team_b_game_score > 0) || (match.challenge_id !== null && !match.is_pin_activated)}
                      onClick={() => selectServer(team, playerNumber)}
                      aria-pressed={playerServing}
                      aria-label={`${t('Nastaviť podanie', 'Set server')}: ${label}, ${t('Hráč', 'Player')} ${playerNumber}`}
                      className={`rounded-xl border p-4 text-left transition disabled:opacity-40 ${playerServing ? 'border-[#a8e63c] bg-[#a8e63c]/10 shadow-[0_0_18px_rgba(168,230,60,0.2)]' : 'border-app-line/10 bg-app-overlay/[0.03] hover:border-app-line/30'}`}>
                      <span className="flex flex-wrap items-center justify-between gap-2 text-xs text-app-fg/60">
                        <span>{t('Hráč', 'Player')} {playerNumber}</span>
                        {playerServing ? <span className="font-bold text-app-highlight">🎾 {t('Podáva', 'Serving')}</span> : null}
                      </span>
                      <span className={`mt-2 block text-lg font-bold ${leagueMatch ? 'court-player-identity' : ''}`}>{leagueMatch ? <PlayerAvatar name={player} src={avatars?.[(team === 'TEAM_A' ? 0 : 2) + index]} className="size-8 text-xs" /> : null}<span>{player === 'Hráč 1' ? t('Hráč 1', 'Player 1') : player === 'Hráč 2' ? t('Hráč 2', 'Player 2') : player}</span></span>
                    </button>
                  )
                })}
              </div>
              <p className="court-points-label mt-8 text-xs font-bold uppercase tracking-[0.18em] text-app-fg/40">{tie ? t('Body v tajbrejku', 'Tiebreak points') : t('Body v geme', 'Game points')}</p>
              <p className="court-points mt-3 text-center font-black leading-none tracking-tight text-app-fg tabular-nums" aria-label={`${label}: ${match.advantage_team === team ? t('Výhoda', 'Advantage') : formatScore(score)}`}><span>{match.advantage_team === team ? 'AD' : formatScore(score)}</span></p>
              <button
                type="button"
                onClick={team === 'TEAM_A' ? addTeamAPoint : addTeamBPoint}
                disabled={!scoreReady}
                aria-label={`Pridať bod pre ${label}`}
                className="mt-7 min-h-12 w-full rounded-xl border border-app-line/10 bg-app-overlay/[0.04] text-sm font-bold transition hover:border-[#a8e63c]/50 hover:bg-[#a8e63c]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                + Bod pre {label} <span className="ml-1 text-app-fg/40">({team === 'TEAM_A' ? 'A' : 'L'})</span>
              </button>
              <div className="court-breakpoint-summary text-center text-xs text-app-fg/65">
                {t('Brejkbaly – šance / využité / zahodené', 'Break points – chances / converted / missed')}: <strong>{team === 'TEAM_A' ? match.team_a_break_points : match.team_b_break_points} / {team === 'TEAM_A' ? match.team_a_break_points_converted : match.team_b_break_points_converted} / {team === 'TEAM_A' ? match.team_a_break_points_missed : match.team_b_break_points_missed}</strong>
              </div>
            </article>
          )
        })}
      </div>

      <div className="court-controls mt-5 flex flex-col items-center justify-between gap-4 rounded-2xl border border-app-line/10 bg-app-court/75 p-4 sm:flex-row sm:px-6">
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button type="button" onClick={toggleMute} aria-pressed={muted}
            aria-label={muted ? t('Zapnúť zvuk', 'Enable sound') : t('Vypnúť zvuk', 'Mute sound')}
            className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-bold ${muted ? 'border-amber-300/40 text-app-amber-200' : 'border-[#a8e63c]/40 text-app-accent'}`}>
            {muted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
            {muted ? t('Zvuk vypnutý', 'Sound off') : t('Zvuk zapnutý', 'Sound on')}
          </button>
          <div className="flex items-center gap-2 text-sm text-app-fg/65">
            <Volume2 size={17} className="text-app-accent" aria-hidden="true" />
            {t('Jazyk hlasového hlásenia', 'Announcement language')}
          </div>
          <div className="flex items-center gap-2" role="group" aria-label={t('Jazyk hlasového hlásenia', 'Announcement language')}>
            {([
              { value: 'sk', label: 'Slovenčina', flag: 'sk' },
              { value: 'en', label: 'English', flag: 'gb' },
            ] as const).map(({ value, label, flag }) => (
              <button
                key={value}
                type="button"
                onClick={() => setLanguage(value)}
                aria-label={label}
                aria-pressed={language === value}
                title={label}
                className={`flex h-11 w-14 items-center justify-center overflow-hidden rounded-lg border p-1.5 transition-colors ${language === value ? 'border-[#ccff00] bg-[#ccff00]/15 ring-2 ring-[#ccff00]/30' : 'border-app-line/10 bg-app-panel opacity-60 hover:opacity-100'}`}
              >
                <img src={`/images/flags/${flag}.svg`} alt="" className="h-full w-full rounded-sm object-cover" />
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" onClick={undo} disabled={!canEdit || isSaving || !!match.paused_at || !!match.finished_at || !!getMatchWinner(match) || (!historyRef.current.length && !match.point_history?.length)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-app-line/10 px-4 text-sm font-semibold text-app-fg/75 transition hover:bg-app-overlay/5 disabled:cursor-not-allowed disabled:opacity-40"><Undo2 size={16} aria-hidden="true" /> Späť <kbd className="ml-1 rounded border border-app-line/15 px-1.5 py-0.5 text-[10px]">Z</kbd></button>
          {canEdit ? (['TEAM_A', 'TEAM_B'] as const).map((team, index) => <button key={team} type="button" onClick={() => undoTeamPoint(team)} disabled={isSaving || !!match.paused_at || !!match.finished_at || !!getMatchWinner(match) || !match.point_history?.some(entry => entry.type === 'point' && entry.team === team)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-app-line/10 px-4 text-sm font-semibold text-app-fg/75 transition hover:bg-app-overlay/5 disabled:cursor-not-allowed disabled:opacity-40"><Undo2 size={16} aria-hidden="true" />{index === 0 ? t('Odobrať bod tímu 1', 'Remove Team 1 point') : t('Odobrať bod tímu 2', 'Remove Team 2 point')}</button>) : null}
          <button type="button" onClick={resetGame} disabled={!canEdit || isSaving || (tie ? tie.a + tie.b === 0 : match.team_a_game_score + match.team_b_game_score === 0)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-app-line/10 px-4 text-sm font-semibold text-app-fg/75 transition hover:bg-app-overlay/5 disabled:cursor-not-allowed disabled:opacity-40"><RotateCcw size={16} aria-hidden="true" /> {tie ? t('Reset tajbrejku', 'Reset tiebreak') : t('Reset gemu', 'Reset game')} <kbd className="ml-1 rounded border border-app-line/15 px-1.5 py-0.5 text-[10px]">M</kbd></button>
        </div>
      </div>

      <div className="mt-5 text-center">
        <button
          ref={statisticsButtonRef}
          type="button"
          aria-expanded={showLiveStatistics}
          aria-controls="live-match-statistics"
          onClick={() => setShowLiveStatistics((visible) => !visible)}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-app-line/15 px-5 py-2.5 text-sm font-bold text-app-fg/80 transition hover:border-[#a8e63c]/50 hover:text-app-fg"
        >
          <BarChart3 size={17} aria-hidden="true" />
          {showLiveStatistics ? t('Skryť štatistiky zápasu', 'Hide match statistics') : t('Štatistiky zápasu', 'Match statistics')}
        </button>
      </div>
      {showLiveStatistics ? (
        <section ref={statisticsPanelRef} id="live-match-statistics" className="court-live-statistics" aria-label={t('Štatistiky zápasu', 'Match statistics')} tabIndex={0}>
          <div className="court-live-statistics-header">
            <h2>{t('Štatistiky zápasu', 'Match statistics')}</h2>
            <button type="button" onClick={() => setShowLiveStatistics(false)}>{t('Späť na zápas', 'Back to match')}</button>
          </div>
          <div className="court-live-statistics-content">
            {!match.statistics_complete ? <p className="court-stat-warning mb-4 text-center text-xs text-app-amber-200">{t('Staršie body a sety neboli zaznamenávané. Štatistiky sú iba od zapnutia sledovania.', 'Earlier points and sets were not recorded. Statistics cover only the tracked period.')}</p> : null}
            {winProbabilityNotice}
            <MatchStatistics match={match} showAvatars={leagueMatch} avatars={avatars} showRules={leagueMatch} team1WinProbability={team1WinProbability} />
          </div>
        </section>
      ) : null}

      {speechNotices}

      <p className="mt-4 text-center text-xs text-app-fg/35">Skratky: A = bod pre Tím 1 · L = bod pre Tím 2 · Z = späť · M = reset gemu</p>
      {canEdit ? <label className={`flex items-center justify-center gap-2 text-sm text-app-fg/75 ${kioskMode || androidHelper ? '' : 'mt-4'}`}>
        <input
          type="checkbox"
          data-match-clicker-helper
          aria-label={kioskMode || androidHelper
            ? t('Pomocník pre rozpoznávanie klikrov', 'Clicker recognition helper')
            : t('Windows pomocník pre dva rovnaké klikre', 'Windows helper for two identical clickers')}
          checked={helperMode}
          onChange={(event) => setHelperMode(event.target.checked)}
        />
        {kioskMode || androidHelper
          ? <span className="sr-only">{t('Pomocník pre rozpoznávanie klikrov', 'Clicker recognition helper')}</span>
          : t('Windows pomocník pre dva rovnaké klikre', 'Windows helper for two identical clickers')}
      </label> : null}
      {androidHelper ? <p className="mt-4 text-center text-sm text-app-fg/75">{t('V Android aplikácii je pomocník predvolene zapnutý. Klikre priraď k tímom v hornej lište aplikácie.', 'In the Android app, the helper is enabled by default. Assign clickers to teams in the app toolbar.')}</p> : null}
      {canEdit && kioskMode && !androidHelper ? <FullyClickerBridge enabled={activeHelperMode} /> : null}
      <p role="status" className="mt-2 text-center text-xs text-app-fg/45">{androidHelper && activeHelperMode
        ? t('Android: priradený kliker ovláda svoj tím. V aplikácii 1.7 zostáva priradenie aj po neaktivite; rovnaké klikre sa po pripojení obnovia automaticky.', 'Android: each assigned clicker controls its team. In app 1.7, assignments survive inactivity; the same clickers reconnect automatically.')
        : activeHelperMode
        ? t('Pomocník: F13 = Tím 1 · F14 = Tím 2. Pôvodné mediálne klávesy sú ignorované. Po obnovení stránky zapni tento režim znova.', 'Helper: F13 = Team 1 · F14 = Team 2. Original media keys are ignored. Re-enable this mode after reloading.')
        : t('Bluetooth kliker: VolumeUp / medzerník = Tím 1 · VolumeDown / PlayPause / Enter = Tím 2.', 'Bluetooth clicker: VolumeUp / Space = Team 1 · VolumeDown / PlayPause / Enter = Team 2.')}</p>
      <p className="mt-2 text-center text-xs text-app-fg/55">{androidHold1200
        ? t('Android kliker: krátko stlač a uvoľni pre bod; podrž aspoň 1,2 sekundy a uvoľni pre odobratie posledného bodu svojho tímu. A/L pridávajú bod ihneď.', 'Android clicker: press and release for a point; hold for at least 1.2 seconds and release to remove your team’s last point. A/L add points immediately.')
        : androidHold1500
        ? t('Android kliker: krátko stlač a uvoľni pre bod; podrž aspoň 1,5 sekundy a uvoľni pre odobratie posledného bodu svojho tímu. A/L pridávajú bod ihneď.', 'Android clicker: press and release for a point; hold for at least 1.5 seconds and release to remove your team’s last point. A/L add points immediately.')
        : androidHoldClicker
        ? t('Android kliker: krátko stlač a uvoľni pre bod; podrž aspoň 2 sekundy a uvoľni pre odobratie posledného bodu svojho tímu. A/L pridávajú bod ihneď.', 'Android clicker: press and release for a point; hold for at least 2 seconds and release to remove your team’s last point. A/L add points immediately.')
        : t('Kliker: 1 stlačenie = pridať bod (po 300 ms) · 2 rýchle stlačenia toho istého klikra = odobrať posledný bod jeho tímu. Platí aj po bode súpera. A/L pridávajú bod ihneď.', 'Clicker: 1 press = add a point (after 300 ms) · 2 quick presses of the same clicker = remove its team’s last point, even after an opponent’s point. A/L add points immediately.')}</p>
      {activeHelperMode ? <p role="status" className="mt-2 text-center text-xs text-app-fg/75">
        {androidHelper ? t('Vstup Android pomocníka:', 'Android helper input:') : kioskMode ? t('Vstup pomocníka:', 'Helper input:') : t('Vstup Windows pomocníka:', 'Windows helper input:')} {clickerDiagnostic
          ? `${clickerDiagnostic.key} / ${clickerDiagnostic.code || '—'} (#${clickerDiagnostic.count}) — ${{
            received: t('prijatý vstup', 'input received'),
            context: t('ignorované: klikni na nadpis zápasu, mimo polí a dialógov', 'ignored: click the match heading, outside fields and dialogs'),
            'media-ignored': t('pôvodný signál ignorovaný; čakám F13/F14 z programu', 'original signal ignored; waiting for F13/F14 from helper'),
            disabled: t('bodovanie nie je pripravené: skontroluj podanie, ukladanie alebo pauzu', 'scoring not ready: check serve selection, saving or pause'),
            repeat: t('držanie tlačidla ignorované', 'held key ignored'),
            debounce: t('príliš rýchly duplicitný signál ignorovaný', 'duplicate signal ignored'),
            waiting: t('čakám 300 ms na prípadný dvojklik', 'waiting 300 ms for a possible double-click'),
            undo: t('odobratie bodu tímu; skontroluj skóre a prípadnú chybu', 'team point removal; check score and any error'),
            accepted: t('odoslané do bodovania; skontroluj skóre a prípadnú chybu uloženia', 'passed to scoring; check score and any save error'),
          }[clickerDiagnostic.status]}`
          : t('čakám na signál. Nechaj zápas aktívny a klikni na jeho nadpis.', 'waiting for input. Keep the match active and click its heading.')}
      </p> : null}
      {!scoreReady ? <p className="mt-2 text-center text-xs text-app-highlight/80">{match.challenge_id !== null && !match.is_pin_activated ? 'Najprv aktivuj zápas zadaním PIN-u v kiosku.' : 'Najprv vylosuj podanie, aby sa mohlo začať skórovať.'}</p> : null}
    </section>
  )
}
