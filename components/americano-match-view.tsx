'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BarChart3, Dice5, Pause, Square, Undo2, Volume2, VolumeX } from 'lucide-react'
import { useLanguage } from '@/components/language-provider'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'
import { addAmericanoPoint, getAmericanoState, parseAmericanoScore, removeAmericanoPoint, type AmericanoScore, type AmericanoTeam } from '@/lib/americano-scoring'
import { createMatchClickerHandler, type ClickerInputStatus } from '@/lib/match-clicker'
import { FullyClickerBridge } from '@/components/fully-clicker-bridge'
import { AmericanoMatchStatistics } from '@/components/americano-match-statistics'
import { PauseMatchDialog } from '@/components/pause-match-dialog'
import { MatchAudio, type MatchSpeechStatus } from '@/lib/match-audio'
import { speakMatchAnnouncement } from '@/lib/match-speech'
import { getAmericanoAnnouncements } from '@/lib/americano-announcements'

type Game = {
  id: string
  team_a_player1_name: string
  team_a_player2_name: string
  team_b_player1_name: string
  team_b_player2_name: string
  result_finalized_at: string | null
  ended_early_at: string | null
  paused_at: string | null
  paused_seconds: number
  started_at: string | null
  finished_at: string | null
  americano_score: AmericanoScore
}

const columns = 'id, team_a_player1_name, team_a_player2_name, team_b_player1_name, team_b_player2_name, result_finalized_at, ended_early_at, paused_at, paused_seconds, started_at, finished_at, americano_score'

function parseGame(row: Record<string, unknown>): Game {
  const { id, team_a_player1_name, team_a_player2_name, team_b_player1_name, team_b_player2_name, result_finalized_at, ended_early_at, paused_at, paused_seconds, started_at, finished_at } = row
  if (typeof id !== 'string' || typeof team_a_player1_name !== 'string'
    || typeof team_a_player2_name !== 'string' || typeof team_b_player1_name !== 'string'
    || typeof team_b_player2_name !== 'string'
    || (result_finalized_at !== null && typeof result_finalized_at !== 'string')
    || (ended_early_at !== null && typeof ended_early_at !== 'string')
    || (paused_at !== null && typeof paused_at !== 'string')
    || (started_at !== null && (typeof started_at !== 'string' || !Number.isFinite(Date.parse(started_at))))
    || (finished_at !== null && (typeof finished_at !== 'string' || !Number.isFinite(Date.parse(finished_at))))
    || typeof paused_seconds !== 'number' || !Number.isFinite(paused_seconds) || paused_seconds < 0) {
    throw new Error('Neplatné údaje Americano zápasu.')
  }
  return { id, team_a_player1_name, team_a_player2_name, team_b_player1_name,
    team_b_player2_name, result_finalized_at, ended_early_at, paused_at, paused_seconds, started_at, finished_at, americano_score: parseAmericanoScore(row.americano_score) }
}

export function AmericanoMatchView({ matchId, kioskMode, viewerMode, courtId }: {
  matchId: string; kioskMode: boolean; viewerMode: boolean; courtId: string | null
}) {
  const router = useRouter()
  const { t, language, setLanguage } = useLanguage()
  const [game, setGame] = useState<Game | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  const [showStatistics, setShowStatistics] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [confirmPause, setConfirmPause] = useState(false)
  const [pausePin, setPausePin] = useState<string | null>(null)
  const [muted, setMuted] = useState(false)
  const [speechStatus, setSpeechStatus] = useState<MatchSpeechStatus>('ready')
  const [helperMode, setHelperMode] = useState(false)
  const [androidHelper, setAndroidHelper] = useState(false)
  const [androidHold, setAndroidHold] = useState<1.2 | 1.5 | 2 | null>(null)
  const [clickerDiagnostic, setClickerDiagnostic] = useState<{ key: string; code: string; status: ClickerInputStatus; count: number } | null>(null)
  const helperModeRef = useRef(false)
  helperModeRef.current = helperMode
  const gameRef = useRef<Game | null>(null)
  const busyRef = useRef(false)
  const loadRevisionRef = useRef(0)
  const audioRef = useRef<MatchAudio | null>(null)
  const mutedRef = useRef(muted)
  const languageRef = useRef(language)
  mutedRef.current = muted
  languageRef.current = language
  const actionsRef = useRef<{ point: (team: AmericanoTeam) => void; remove: (team: AmericanoTeam) => void; undo: () => void }>({
    point: () => {}, remove: () => {}, undo: () => {},
  })
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    setMuted(window.localStorage.getItem('riva-match-muted') === 'true')
  }, [])
  useEffect(() => {
    const android = navigator.userAgent.includes('RivaAndroidKiosk/1')
    setAndroidHelper(android)
    if (android) {
      setHelperMode(true)
      setAndroidHold(navigator.userAgent.includes('RivaClickerHold1200/1') ? 1.2
        : navigator.userAgent.includes('RivaClickerHold1500/1') ? 1.5
          : navigator.userAgent.includes('RivaClickerHold/1') ? 2 : null)
    }
  }, [])
  useEffect(() => {
    const audio = new MatchAudio({
      matchId,
      isMuted: () => mutedRef.current,
      onStatus: (status) => setSpeechStatus(status),
      stopFallback: () => { if ('speechSynthesis' in window) window.speechSynthesis.cancel() },
      fallback: (text, currentLanguage) => {
        if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
          setSpeechStatus('unsupported')
          return
        }
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.onerror = (event) => {
          if (event.error !== 'canceled' && event.error !== 'interrupted') setSpeechStatus('failed')
        }
        setSpeechStatus(speakMatchAnnouncement(window.speechSynthesis, utterance, currentLanguage) ? 'fallback' : 'missing')
      },
    })
    audioRef.current = audio
    return () => { audio.stop(); if (audioRef.current === audio) audioRef.current = null }
  }, [matchId])

  const save = useCallback(async (next: AmericanoScore) => {
    const current = gameRef.current
    if (!current || viewerMode || busyRef.current || current.result_finalized_at || current.ended_early_at || current.paused_at) return
    busyRef.current = true
    loadRevisionRef.current++
    setBusy(true)
    setError('')
    try {
      const { data, error: updateError } = await createClient().from('live_matches')
        .update({ americano_score: next })
        .eq('id', matchId)
        .eq('americano_score', JSON.stringify(current.americano_score))
        .is('result_finalized_at', null)
        .is('ended_early_at', null)
        .is('paused_at', null)
        .select(columns).maybeSingle()
      if (updateError) throw updateError
      if (!data) throw new Error('Zápas sa zmenil na inom zariadení. Obnov stránku a skús znova.')
      const saved = parseGame(data)
      loadRevisionRef.current++
      gameRef.current = saved
      setGame(saved)
      const before = getAmericanoState(current.americano_score)
      const after = getAmericanoState(saved.americano_score)
      const speechLanguage = languageRef.current === 'sk' ? 'sk' : 'en'
      const announcements = getAmericanoAnnouncements(saved.americano_score, [
        [saved.team_a_player1_name, saved.team_a_player2_name],
        [saved.team_b_player1_name, saved.team_b_player2_name],
      ])
      if (!current.americano_score.firstServer && saved.americano_score.firstServer) {
        const teamNumber = saved.americano_score.firstServer.team === 'TEAM_A' ? 1 : 2
        void audioRef.current?.speak(speechLanguage === 'sk' ? `Podáva Tím ${teamNumber}, hráč 1.` : `Team ${teamNumber}, player 1 serves.`, speechLanguage)
      } else if (!before.complete && after.complete) {
        if (announcements.result) {
          if (after.winner) void audioRef.current?.celebrate(announcements.result[speechLanguage], speechLanguage)
          else void audioRef.current?.speak(announcements.result[speechLanguage], speechLanguage)
        }
      } else {
        if (before.complete && !after.complete) audioRef.current?.resetCelebration()
        const pointRemoved = saved.americano_score.points.length < current.americano_score.points.length
        const serveChanged = after.server && (before.server?.team !== after.server.team || before.server.player !== after.server.player)
        const announcement = pointRemoved
          ? (serveChanged ? announcements.removedWithServe : announcements.removed)
          : (serveChanged ? announcements.pointWithServe : announcements.point)
        void audioRef.current?.speak(announcement[speechLanguage], speechLanguage)
      }
    } catch (saveError) {
      console.error('Uloženie Americano bodu zlyhalo:', saveError)
      setError(getErrorMessage(saveError, 'Bod sa nepodarilo uložiť.'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [matchId, viewerMode])

  actionsRef.current = {
    point: (team) => {
      const current = gameRef.current
      if (!current || !current.americano_score.firstServer || getAmericanoState(current.americano_score).complete) return
      void save(addAmericanoPoint(current.americano_score, team))
    },
    remove: (team) => {
      const current = gameRef.current
      if (!current || !current.americano_score.points.includes(team)) return
      void save(removeAmericanoPoint(current.americano_score, team))
    },
    undo: () => {
      const current = gameRef.current
      const team = current?.americano_score.points.at(-1)
      if (current && team) void save(removeAmericanoPoint(current.americano_score, team))
    },
  }

  useEffect(() => {
    const client = createClient()
    let active = true
    async function load() {
      const revision = ++loadRevisionRef.current
      try {
        const { data, error: loadError } = await client.from('live_matches').select(columns).eq('id', matchId).maybeSingle()
        if (loadError) throw loadError
        if (!data) throw new Error('Zápas sa nenašiel alebo nemáš prístup.')
        const loaded = parseGame(data)
        if (active && !busyRef.current && revision === loadRevisionRef.current) {
          gameRef.current = loaded
          setGame(loaded)
        }
      } catch (loadError) {
        console.error('Načítanie Americano zápasu zlyhalo:', loadError)
        if (active) setError(getErrorMessage(loadError, 'Zápas sa nepodarilo načítať.'))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    const channel = client.channel(`americano-${matchId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'live_matches', filter: `id=eq.${matchId}` }, () => void load())
      .subscribe((status, subscriptionError) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error('Živé pripojenie Americano zápasu zlyhalo:', subscriptionError ?? status)
          if (active) setError('Živé pripojenie nie je dostupné, zápas sa pravidelne obnovuje.')
        }
      })
    const timer = window.setInterval(() => void load(), 3000)
    return () => { active = false; window.clearInterval(timer); void client.removeChannel(channel) }
  }, [matchId])

  useEffect(() => {
    const handler = createMatchClickerHandler({
      isEnabled: () => !viewerMode && !error && !confirmEnd && !confirmPause
        && Boolean(gameRef.current && gameRef.current.americano_score.firstServer && !gameRef.current.result_finalized_at && !gameRef.current.ended_early_at && !gameRef.current.paused_at),
      isHelperMode: () => helperModeRef.current,
      isBusy: () => busyRef.current,
      onDiagnostic: (key, code, status) => setClickerDiagnostic((previous) => ({
        key, code, status, count: (previous?.count ?? 0) + (status === 'received' ? 1 : 0),
      })),
      onTeamAPoint: () => actionsRef.current.point('TEAM_A'),
      onTeamBPoint: () => actionsRef.current.point('TEAM_B'),
      onTeamUndo: (team) => actionsRef.current.remove(team),
      onUndo: () => actionsRef.current.undo(),
      onReset: () => {},
      onError: (clickerError) => {
        console.error('Kliker Americano zápasu zlyhal:', clickerError)
        setError(getErrorMessage(clickerError, 'Kliker sa nepodarilo použiť.'))
      },
    })
    window.addEventListener('keydown', handler)
    window.addEventListener('blur', handler.cancelPending)
    document.addEventListener('visibilitychange', handler.cancelPending)
    document.addEventListener('focusin', handler.cancelPending)
    window.addEventListener('pointerdown', handler.cancelPending)
    return () => {
      handler.cancelPending()
      window.removeEventListener('keydown', handler)
      window.removeEventListener('blur', handler.cancelPending)
      document.removeEventListener('visibilitychange', handler.cancelPending)
      document.removeEventListener('focusin', handler.cancelPending)
      window.removeEventListener('pointerdown', handler.cancelPending)
    }
  }, [viewerMode, helperMode, error, confirmEnd, confirmPause, game?.result_finalized_at, game?.ended_early_at, game?.paused_at])

  async function pause() {
    const current = gameRef.current
    if (!current || viewerMode || busyRef.current || current.paused_at || !current.americano_score.firstServer || getAmericanoState(current.americano_score).complete) return
    busyRef.current = true
    loadRevisionRef.current++
    setBusy(true)
    setConfirmPause(false)
    setError('')
    try {
      const client = createClient()
      const { data, error: pauseError } = await client.rpc('pause_live_match', { p_match_id: matchId })
      if (pauseError) throw pauseError
      if (!data || typeof data.pin !== 'string' || !/^\d{4}$/.test(data.pin)) {
        throw new Error('Databáza nevrátila PIN prerušenia.')
      }
      setPausePin(data.pin)
      const pendingPause = { ...current, paused_at: new Date().toISOString() }
      gameRef.current = pendingPause
      setGame(pendingPause)
      const { data: saved, error: reloadError } = await client.from('live_matches').select(columns).eq('id', matchId).single()
      if (reloadError) throw reloadError
      const paused = parseGame(saved)
      loadRevisionRef.current++
      gameRef.current = paused
      setGame(paused)
    } catch (pauseError) {
      console.error('Prerušenie Americano zápasu zlyhalo:', pauseError)
      setError(getErrorMessage(pauseError, 'Zápas sa nepodarilo prerušiť.'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function finish() {
    if (busyRef.current || viewerMode) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const { data, error: finishError } = await createClient().rpc('finalize_americano_match', { p_match_id: matchId })
      if (finishError) throw finishError
      if (data !== matchId) throw new Error('Databáza nepotvrdila výsledok.')
      router.replace(kioskMode ? `/match?mode=kiosk${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}` : '/match')
    } catch (finishError) {
      console.error('Ukončenie Americano zápasu zlyhalo:', finishError)
      setError(getErrorMessage(finishError, 'Zápas sa nepodarilo ukončiť.'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function endEarly() {
    if (busyRef.current || viewerMode) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const { data, error: endError } = await createClient().rpc('end_live_match', { p_match_id: matchId })
      if (endError) throw endError
      if (!data || data.matchId !== matchId) throw new Error('Databáza nepotvrdila ukončenie zápasu.')
      router.replace(kioskMode ? `/match?mode=kiosk${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}` : '/match')
    } catch (endError) {
      console.error('Predčasné ukončenie Americano zápasu zlyhalo:', endError)
      setError(getErrorMessage(endError, 'Zápas sa nepodarilo ukončiť.'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (loading) return <p role="status">{t('Načítavam zápas…', 'Loading match…')}</p>
  if (!game) return <p role="alert">{error}</p>
  const state = getAmericanoState(game.americano_score)
  const locked = viewerMode || busy || Boolean(game.result_finalized_at || game.ended_early_at || game.paused_at)
  const lastTeam = game.americano_score.points.at(-1)
  const streak = lastTeam ? game.americano_score.points.slice().reverse().findIndex((team) => team !== lastTeam) : 0
  const streakCount = lastTeam ? (streak < 0 ? game.americano_score.points.length : streak) : 0
  const endTime = game.paused_at ?? game.finished_at
  const elapsed = game.started_at ? Math.max(0, Math.floor(((endTime ? Date.parse(endTime) : now) - Date.parse(game.started_at)) / 1000 - game.paused_seconds)) : 0
  const duration = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`
  const home = kioskMode ? `/match?mode=kiosk${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}` : '/match'
  const teams = [
    { id: 'TEAM_A' as const, names: [game.team_a_player1_name, game.team_a_player2_name], points: state.a },
    { id: 'TEAM_B' as const, names: [game.team_b_player1_name, game.team_b_player2_name], points: state.b },
  ]
  if (state.complete && !game.paused_at && !game.ended_early_at) {
    return <section className="live-court court-finished">
      <header><h1>{t('Zápas skončený', 'Match finished')}</h1></header>
      <div className="court-results">
        <div className="result-scoreboard">
          <div className="result-score-team result-stat-leading-a"><h2>{t('Tím 1', 'Team 1')}</h2><div className="result-quick-roster">{teams[0].names.map((name, index) => <p key={index}>{name}</p>)}</div></div>
          <div className="result-score-center"><span>{t('Konečný výsledok', 'Final result')}</span><strong>{state.a}<span>:</span>{state.b}</strong><p>{state.winner ? `${t('Víťaz', 'Winner')}: ${state.winner === 'TEAM_A' ? t('Tím 1', 'Team 1') : t('Tím 2', 'Team 2')}` : t('Remíza', 'Draw')}</p></div>
          <div className="result-score-team result-stat-leading-b"><h2>{t('Tím 2', 'Team 2')}</h2><div className="result-quick-roster">{teams[1].names.map((name, index) => <p key={index}>{name}</p>)}</div></div>
        </div>
        <p role="status" className="mt-4 text-center text-xs">{game.result_finalized_at ? t('Výsledok uložený', 'Result saved') : t('Pred ukončením môžeš opraviť výsledok.', 'You can correct the result before finishing.')}</p>
        <AmericanoMatchStatistics score={game.americano_score} names={[[game.team_a_player1_name, game.team_a_player2_name], [game.team_b_player1_name, game.team_b_player2_name]]} />
        <div className="mx-auto mt-5 flex max-w-2xl flex-wrap items-center justify-center gap-4 rounded-2xl border border-[#a8e63c]/25 bg-app-court p-4 text-center">
          {!viewerMode && !game.result_finalized_at ? <button type="button" disabled={locked} onClick={() => actionsRef.current.undo()}
            className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-amber-300/40 bg-amber-300/10 px-5 py-3 text-sm font-black text-app-amber-200 disabled:opacity-40"><Undo2 size={18} />{t('Vrátiť víťazný bod', 'Undo winning point')}</button> : null}
          <button type="button" disabled={busy} onClick={() => game.result_finalized_at || viewerMode ? router.replace(home) : void finish()}
            className="min-h-12 rounded-xl border border-app-line/20 px-5 py-3 text-sm font-black disabled:opacity-40">{t('Ukončiť zápas', 'End match')}</button>
          {error ? <p role="alert" className="w-full text-sm text-app-red-300">{error}</p> : null}
        </div>
      </div>
    </section>
  }
  return <section className={`live-court mx-auto max-w-5xl ${viewerMode ? 'live-court-viewer' : ''}`}>
    <header>
      <a href={home} className="text-sm text-app-fg/55">{t('Späť na výber hry', 'Back to game selection')}</a>
      <h1 className="text-3xl font-black">{t('Priebeh zápasu', 'Match in progress')}</h1>
      {!viewerMode && !state.complete && !game.paused_at && !game.result_finalized_at && !game.ended_early_at ? <>
        <button type="button" disabled={busy || !game.americano_score.firstServer} onClick={() => setConfirmPause(true)} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-300/40 bg-amber-300/10 px-4 py-2 text-sm font-bold text-app-amber-200 disabled:opacity-40"><Pause size={18} aria-hidden="true" />{t('Prerušiť zápas', 'Pause match')}</button>
        <button type="button" disabled={busy} onClick={() => setConfirmEnd(true)} className="ml-2 inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-4 py-2 text-sm font-bold text-app-red-200 disabled:opacity-40"><Square size={18} aria-hidden="true" />{t('Ukončiť zápas', 'End match')}</button>
      </> : null}
    </header>
    {!game.americano_score.firstServer && !game.paused_at ? <div className="court-toolbar flex justify-center">
      <button type="button" disabled={locked} onClick={() => void save({ ...game.americano_score, firstServer: { team: Math.random() < 0.5 ? 'TEAM_A' : 'TEAM_B', player: 1 } })}
        className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#a8e63c] px-5 py-3 text-sm font-black text-[#061016] disabled:opacity-40">
        <Dice5 size={18} aria-hidden="true" /> 🎲 {t('Vylosovať podanie', 'Draw serve')}
      </button>
    </div> : null}
    {game.paused_at ? <div className="mt-5 rounded-xl border border-amber-300/30 p-4 text-center">
      <h2 className="font-bold">{t('Zápas prerušený', 'Match paused')}</h2>
      {pausePin ? <>
        <p className="mt-2 text-sm">{t('PIN na pokračovanie', 'Resume PIN')}</p>
        <strong className="my-3 block font-mono text-5xl text-app-accent">{pausePin}</strong>
        <p className="text-sm">{t('PIN si zapíšte. Na úvode zvoľte „Zadaj PIN kód“.', 'Write down the PIN. Choose “Enter PIN code” on the start screen.')}</p>
      </> : <p className="mt-2 text-sm">{t('Na pokračovanie použite PIN zápasu.', 'Use the match PIN to resume.')}</p>}
      <button type="button" onClick={() => router.replace(kioskMode ? `/match?mode=kiosk${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}` : '/match')}
        className="mt-4 min-h-11 rounded-xl border border-app-line/20 px-4">{t('Späť na výber hry', 'Back to game selection')}</button>
    </div> : null}
    <div className="court-summary mt-6 grid grid-cols-2 gap-4 rounded-2xl border border-app-line/10 bg-app-court/90 p-5 text-center">
      <div><p className="text-sm text-app-fg/60">{t('Odohrané body', 'Points played')}</p><p className="mt-2 text-3xl font-black">{state.a + state.b}{game.americano_score.rules ? '' : ' / 12'}</p></div>
      <div><p className="text-sm text-app-fg/60">{t('Podanie', 'Serve')}</p><p className="mt-2 text-3xl font-black">{game.americano_score.rules === 'first_to_15_tiebreak' ? t('Ako v tajbrejku', 'Tiebreak rotation') : t('Po 2 bodoch', 'Every 2 points')}</p></div>
      <div><p className="text-sm text-app-fg/60">{t('Trvanie zápasu', 'Match duration')}</p><p className="mt-2 text-3xl font-black" aria-live="off">{duration}</p></div>
      <div><p className="text-sm text-app-fg/60">{lastTeam ? `${t('Séria bodov – Tím', 'Point streak – Team')} ${lastTeam === 'TEAM_A' ? 1 : 2}` : t('Séria bodov', 'Point streak')}</p><p className="mt-2 text-3xl font-black">{streakCount}</p></div>
    </div>
    <div className="court-teams mt-8 grid gap-4 md:grid-cols-2">
      {teams.map((team, index) => <article key={team.id} data-team={team.id} className={`relative overflow-hidden rounded-3xl border bg-app-court/90 p-6 sm:p-9 ${state.server?.team === team.id ? 'border-[#a8e63c]/70 shadow-[0_0_35px_rgba(168,230,60,0.15)]' : 'border-app-line/10'}`}>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-app-fg/45">{t('Tím', 'Team')} {index + 1}</p>
        <div className="court-players mt-4 grid gap-3">
          {team.names.map((name, player) => <button key={player} type="button" disabled
            className={`rounded-xl border p-4 text-left ${state.server?.team === team.id && state.server.player === player + 1 ? 'border-[#a8e63c] bg-[#a8e63c]/10' : 'border-app-line/10 bg-app-overlay/[0.03]'}`}>
            <span className="flex flex-wrap items-center justify-between gap-2 text-xs text-app-fg/60"><span>{t('Hráč', 'Player')} {player + 1}</span>{state.server?.team === team.id && state.server.player === player + 1 ? <span className="font-bold text-app-highlight">🎾 {t('Podáva', 'Serving')}</span> : null}</span>
            <span className="mt-2 block text-lg font-bold">{name}</span>
          </button>)}
        </div>
        <p className="court-points-label mt-8 text-xs font-bold uppercase tracking-[0.18em] text-app-fg/40">{t('Body', 'Points')}</p>
        <p className="court-points mt-3 text-center font-black leading-none tracking-tight text-app-fg tabular-nums"><span>{team.points}</span></p>
          <button type="button" disabled={locked || state.complete || !game.americano_score.firstServer} onClick={() => actionsRef.current.point(team.id)}
            className="mt-7 min-h-12 w-full rounded-xl border border-app-line/10 bg-app-overlay/[0.04] text-sm font-bold transition hover:border-[#a8e63c]/50 hover:bg-[#a8e63c]/10 disabled:cursor-not-allowed disabled:opacity-40">+ {t('Bod pre Tím', 'Point for Team')} {index + 1} <span className="ml-1 text-app-fg/40">({index === 0 ? 'A' : 'L'})</span></button>
        <div className="court-breakpoint-summary text-center text-xs text-app-fg/65">{game.americano_score.rules === 'first_to_15_tiebreak' ? t('Americano · podanie ako v tajbrejku', 'Americano · tiebreak service rotation') : t('Americano · podanie po dvoch bodoch', 'Americano · serve changes every two points')}</div>
      </article>)}
    </div>
    {error ? <p role="alert" className="court-error mt-4 text-center text-app-red-300">{error}</p> : null}
    <div className="court-controls mt-5 flex flex-col items-center justify-between gap-4 rounded-2xl border border-app-line/10 bg-app-court/75 p-4 sm:flex-row sm:px-6">
      <div className="flex flex-wrap items-center justify-center gap-3">
      <button type="button" aria-pressed={!muted} onClick={() => {
        if (!muted) audioRef.current?.stop()
        window.localStorage.setItem('riva-match-muted', String(!muted))
        setMuted((value) => !value)
      }} className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-bold ${muted ? 'border-amber-300/40 text-app-amber-200' : 'border-[#a8e63c]/40 text-app-accent'}`}>
        {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        {muted ? t('Zvuk vypnutý', 'Sound off') : t('Zvuk zapnutý', 'Sound on')}
      </button>
      <div className="flex items-center gap-2 text-sm text-app-fg/65"><Volume2 size={17} />{t('Jazyk hlasového hlásenia', 'Announcement language')}</div>
      <div className="flex items-center gap-2" role="group" aria-label={t('Jazyk hlasového hlásenia', 'Announcement language')}>
        {([{ value: 'sk', label: 'Slovenčina', flag: 'sk' }, { value: 'en', label: 'English', flag: 'gb' }] as const).map(({ value, label, flag }) =>
          <button key={value} type="button" onClick={() => setLanguage(value)} aria-label={label} aria-pressed={language === value} title={label}
            className={`flex h-11 w-14 items-center justify-center overflow-hidden rounded-lg border p-1.5 ${language === value ? 'border-[#ccff00] bg-[#ccff00]/15 ring-2 ring-[#ccff00]/30' : 'border-app-line/10 bg-app-panel opacity-60'}`}>
            <img src={`/images/flags/${flag}.svg`} alt="" className="h-full w-full rounded-sm object-cover" />
          </button>)}
      </div></div>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" disabled={locked || !lastTeam} onClick={() => actionsRef.current.undo()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-app-line/10 px-4 text-sm font-semibold text-app-fg/75 disabled:opacity-40"><Undo2 size={16} /> {t('Späť', 'Undo')} <kbd className="ml-1 rounded border border-app-line/15 px-1.5 py-0.5 text-[10px]">Z</kbd></button>
        {teams.map((team, index) => <button key={team.id} type="button" disabled={locked || !game.americano_score.points.includes(team.id)} onClick={() => actionsRef.current.remove(team.id)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-app-line/10 px-4 text-sm font-semibold text-app-fg/75 disabled:opacity-40"><Undo2 size={16} />{t('Odobrať bod tímu', 'Remove point from Team')} {index + 1}</button>)}
      </div>
    </div>
    {speechStatus !== 'ready' && !muted ? <p role="status" className="court-status text-center text-xs text-app-amber-200">
      {speechStatus === 'fallback' ? t('Hlásenia prehráva hlas zariadenia.', 'Announcements use the device voice.') : t('Hlasové hlásenie sa nepodarilo prehrať. Skontroluj zvuk a hlas zariadenia.', 'Could not play the voice announcement. Check the device sound and voice.')}
    </p> : null}
    <div className="mt-5 text-center">
      {!state.complete ? <button type="button" onClick={() => setShowStatistics((visible) => !visible)}
        aria-expanded={showStatistics} className="min-h-11 rounded-xl border border-app-line/20 px-4 text-sm font-bold">
        <BarChart3 size={17} className="inline" /> {showStatistics ? t('Skryť štatistiky zápasu', 'Hide match statistics') : t('Štatistiky zápasu', 'Match statistics')}
      </button> : null}
    </div>
    {showStatistics ? <section className="court-live-statistics" aria-label={t('Štatistiky zápasu', 'Match statistics')}>
      <div className="court-live-statistics-header"><h2>{t('Štatistiky zápasu', 'Match statistics')}</h2><button type="button" onClick={() => setShowStatistics(false)}>{t('Zavrieť', 'Close')}</button></div>
      <div className="court-live-statistics-content"><AmericanoMatchStatistics score={game.americano_score} names={[[game.team_a_player1_name, game.team_a_player2_name], [game.team_b_player1_name, game.team_b_player2_name]]} /></div>
    </section> : null}
    {!viewerMode && !game.result_finalized_at && !game.ended_early_at && !game.paused_at ? <div className="mt-5 text-center">
      <label className="inline-flex items-center gap-2 text-sm text-app-fg/70">
        <input type="checkbox" data-match-clicker-helper checked={helperMode} onChange={(event) => setHelperMode(event.target.checked)} />
        {kioskMode || androidHelper
          ? t('Pomocník pre rozpoznávanie klikrov', 'Clicker recognition helper')
          : t('Windows pomocník pre dva rovnaké klikre', 'Windows helper for two identical clickers')}
      </label>
      {androidHelper ? <p className="mt-2 text-sm text-app-fg/65">{t('V Android aplikácii je pomocník predvolene zapnutý. Klikre priraď k tímom v hornej lište aplikácie.', 'In the Android app, the helper is enabled by default. Assign clickers to teams in the app toolbar.')}</p> : null}
      {kioskMode && !androidHelper ? <FullyClickerBridge enabled={helperMode} /> : null}
      <p className="mt-2 text-xs text-app-fg/65">{androidHold === 1.2
        ? t('Android kliker: krátko stlač a uvoľni pre bod; podrž aspoň 1,2 sekundy a uvoľni pre odobratie posledného bodu svojho tímu.', 'Android clicker: press and release for a point; hold for at least 1.2 seconds and release to remove your team’s last point.')
        : androidHold === 1.5
          ? t('Android kliker: krátko stlač a uvoľni pre bod; podrž aspoň 1,5 sekundy a uvoľni pre odobratie posledného bodu svojho tímu.', 'Android clicker: press and release for a point; hold for at least 1.5 seconds and release to remove your team’s last point.')
          : androidHold === 2
            ? t('Android kliker: krátko stlač a uvoľni pre bod; podrž aspoň 2 sekundy a uvoľni pre odobratie posledného bodu svojho tímu.', 'Android clicker: press and release for a point; hold for at least 2 seconds and release to remove your team’s last point.')
        : t('Kliker: jedno stlačenie pridá bod, dve rýchle stlačenia odoberú posledný bod daného tímu.', 'Clicker: one press adds a point; two quick presses remove that team’s last point.')}</p>
      {helperMode ? <p role="status" className="mt-2 text-xs text-app-fg/65">
        {t('Vstup pomocníka:', 'Helper input:')} {clickerDiagnostic
          ? `${clickerDiagnostic.key} / ${clickerDiagnostic.code || '—'} (#${clickerDiagnostic.count}) — ${clickerDiagnostic.status}`
          : t('Čakám na vstup.', 'Waiting for input.')}
      </p> : null}
    </div> : null}
    {game.result_finalized_at ? <p className="mt-5 text-center">{t('Výsledok bol uložený.', 'Result saved.')}</p> : null}
    {game.ended_early_at ? <p className="mt-5 text-center">{t('Zápas bol ukončený bez výsledku.', 'The match ended without a result.')}</p> : null}
    {game.result_finalized_at || game.ended_early_at ? <div className="mt-5 text-center">
      <button type="button" onClick={() => router.replace(kioskMode ? `/match?mode=kiosk${courtId ? `&courtId=${encodeURIComponent(courtId)}` : ''}` : '/match')}
        className="min-h-11 rounded-xl border border-app-line/20 px-4">{t('Späť na výber hry', 'Back to game selection')}</button>
    </div> : null}
    {confirmEnd ? <PauseMatchDialog registered={false} ending onCancel={() => setConfirmEnd(false)} onConfirm={() => { setConfirmEnd(false); void endEarly() }} /> : null}
    {confirmPause ? <PauseMatchDialog registered={false} onCancel={() => setConfirmPause(false)} onConfirm={() => void pause()} /> : null}
  </section>
}
