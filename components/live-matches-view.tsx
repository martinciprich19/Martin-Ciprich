'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowLeft, ArrowRight, MapPin, Radio, RefreshCw, UserRound } from 'lucide-react'
import { useLanguage } from '@/components/language-provider'
import { useLeague } from '@/components/league-provider'
import { uiTranslations } from '@/lib/i18n/ui-translations'
import { createClient } from '@/lib/supabase/client'
import { fetchArenas } from '@/lib/arenas'
import { arenasForRegion, matchInRegion } from '@/lib/live-match-filters'
import { matchHasPlayerName } from '@/lib/match-players'
import { subdivisionCode, type CountryCode } from '@/lib/countries'
import { myLiveMatchIds, type LiveMatchChallengeRoster, type LiveMatchRoster } from '@/lib/my-live-matches'
import { getAmericanoState, parseAmericanoScore, type AmericanoScore } from '@/lib/americano-scoring'

type LiveMatch = {
  country_code: CountryCode
  id: string
  team_a_player1_name: string
  team_a_player2_name: string
  team_b_player1_name: string
  team_b_player2_name: string
  team_a_game_score: number
  team_b_game_score: number
  team_a_games: number
  team_b_games: number
  team_a_sets: number
  team_b_sets: number
  started_at: string
  paused_at: string | null
  arena_id: string | number | null
  arena_name: string | null
  city: string | null
  region: string | null
  americano_score?: AmericanoScore | null
}

const ALL_REGIONS = 'all-regions'
const ALL_ARENAS = 'all-arenas'

async function fetchMyLiveMatchIds(email: string, matchIds: string[]): Promise<string[]> {
  const supabase = createClient()
  const { data: profile, error: profileError } = await supabase.from('proffiles')
    .select('id').eq('email', email).maybeSingle()
  if (profileError) throw profileError
  if (!profile) throw new Error('Profil prihláseného hráča sa nenašiel.')

  const rosters: LiveMatchRoster[] = []
  for (let offset = 0; offset < matchIds.length; offset += 100) {
    const { data, error } = await supabase.from('live_matches')
      .select('id, challenge_id, team_a_player1_id, team_a_player2_id, team_b_player1_id, team_b_player2_id')
      .in('id', matchIds.slice(offset, offset + 100))
    if (error) throw error
    rosters.push(...(data ?? []))
  }

  const challengeIds = [...new Set(rosters.flatMap((match) => match.challenge_id ? [match.challenge_id] : []))]
  const challenges: LiveMatchChallengeRoster[] = []
  for (let offset = 0; offset < challengeIds.length; offset += 100) {
    const { data, error } = await supabase.from('challenges')
      .select('id, challenger_1_id, challenger_2_id, challenged_1_id, challenged_2_id')
      .in('id', challengeIds.slice(offset, offset + 100))
    if (error) throw error
    challenges.push(...(data ?? []))
  }
  return myLiveMatchIds(profile.id, rosters, challenges)
}

export function LiveMatchesView() {
  const { country, isLoading } = useLeague()
  return isLoading ? null : <CountryLiveMatchesView key={country} />
}

function CountryLiveMatchesView() {
  const { t } = useLanguage()
  const { country, regions } = useLeague()
  const [matches, setMatches] = useState<LiveMatch[]>([])
  const [selectedRegion, setSelectedRegion] = useState(ALL_REGIONS)
  const [selectedArena, setSelectedArena] = useState(ALL_ARENAS)
  const [playerSearch, setPlayerSearch] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [showMyMatches, setShowMyMatches] = useState(false)
  const [authUser, setAuthUser] = useState<{ id: string; email: string } | null | undefined>(undefined)
  const { data: allArenas = [], error: arenasError, isLoading: arenasLoading, mutate: reloadArenas } = useSWR(
    ['arenas', country],
    () => fetchArenas(country),
  )
  const matchIds = useMemo(() => matches.map((match) => match.id).sort(), [matches])
  const { data: personalMatchIds, error: personalError, isLoading: personalLoading, mutate: reloadPersonalMatches } = useSWR(
    showMyMatches && authUser ? ['my-live-matches', authUser.id, authUser.email, matchIds] : null,
    ([, , email, ids]) => fetchMyLiveMatchIds(email, ids),
    { refreshInterval: 15_000 },
  )

  useEffect(() => {
    const { data: { subscription } } = createClient().auth.onAuthStateChange((_event, session) => {
      const user = session?.user
      setAuthUser(user?.email && user.email_confirmed_at ? { id: user.id, email: user.email } : null)
    })
    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('mine') === '1') setShowMyMatches(true)
  }, [])

  const loadMatches = useCallback(async (background = false, isActive: () => boolean = () => true) => {
    if (background) setIsRefreshing(true)
    else setIsLoading(true)

    try {
      const { data, error } = await createClient().rpc('get_public_live_matches', { p_country_code: country })
      if (error) throw error
      if (!isActive()) return
      setMatches(((data ?? []) as LiveMatch[]).filter((match) => match.country_code === country))
      setLoadError(false)
    } catch (error: unknown) {
      console.error('Načítanie prebiehajúcich zápasov zlyhalo:', error)
      if (isActive()) setLoadError(true)
    } finally {
      if (isActive()) {
        setIsLoading(false)
        setIsRefreshing(false)
      }
    }
  }, [country])

  useEffect(() => {
    let active = true
    const checkActive = () => active
    void loadMatches(false, checkActive)
    const interval = window.setInterval(() => void loadMatches(true, checkActive), 15_000)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [loadMatches])

  const region = selectedRegion === ALL_REGIONS ? null : selectedRegion
  const subdivision = region === null ? null : subdivisionCode(country, region)
  const arenas = useMemo(() => arenasForRegion(allArenas, region, subdivision), [allArenas, region, subdivision])
  const personalMatches = useMemo(() => new Set(personalMatchIds ?? []), [personalMatchIds])
  const visibleMatches = matches.filter((match) =>
    matchInRegion(match, allArenas, region, subdivision) &&
    (selectedArena === ALL_ARENAS || String(match.arena_id) === selectedArena) &&
    (!showMyMatches || personalMatches.has(match.id)) &&
    matchHasPlayerName(match, playerSearch))

  return (
    <section className="mx-auto max-w-[1120px] py-6">
      <Link href="/profile?view=overview" className="mb-6 inline-flex min-h-10 items-center gap-2 rounded-lg border border-app-line/15 px-3 py-2 text-sm font-bold text-app-fg/70 transition hover:border-app-league/50 hover:text-app-fg">
        <ArrowLeft size={16} aria-hidden="true" />{t('Späť na prehľad', 'Back to overview')}
      </Link>
      <header>
        <p className="text-xs font-bold uppercase tracking-[0.22em] text-app-league">RIVA / LIVE</p>
        <h1 className="mt-2 text-3xl font-black">{t('Prebiehajúce zápasy', 'Live matches')}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-app-fg/50">{t('Sleduj hrané aj prerušené zápasy v aplikácii RIVA Padel a filtruj ich podľa kraja alebo arény.', 'Follow live and paused matches in RIVA Padel and filter by region or arena.')}</p>
      </header>

      <button type="button" aria-pressed={showMyMatches} onClick={() => {
        setShowMyMatches((current) => !current)
        if (!showMyMatches) {
          setSelectedRegion(ALL_REGIONS)
          setSelectedArena(ALL_ARENAS)
          setPlayerSearch('')
        }
      }} className={`mt-6 inline-flex min-h-10 items-center gap-2 rounded-lg border px-4 py-2 text-sm font-bold transition ${showMyMatches ? 'border-app-league bg-app-league/15 text-app-league' : 'border-app-line/15 text-app-fg/70 hover:border-app-league/50 hover:text-app-fg'}`}>
        <UserRound size={16} aria-hidden="true" />{t('Moje zápasy', 'My matches')}
      </button>

      <div className="mt-7 grid gap-3 sm:grid-cols-2">
        <label>
          <span className="mb-1.5 block text-xs font-semibold text-app-fg/65">{country === 'NL' ? t('Provincia', 'Province') : t('Kraj', 'Region')}</span>
          <select value={selectedRegion} onChange={(event) => { setSelectedRegion(event.target.value); setSelectedArena(ALL_ARENAS) }} className="w-full rounded-xl border border-app-line/10 bg-app-panel px-4 py-3 text-sm text-app-fg outline-none focus:border-[#a8e63c]">
            <option value={ALL_REGIONS}>{country === 'NL' ? t('Všetky provincie', 'All provinces') : t('Všetky kraje', 'All regions')}</option>
            {regions.map((region) => <option key={region} value={region}>{t(region, uiTranslations[region] ?? region)}</option>)}
          </select>
        </label>
        <label>
          <span className="mb-1.5 block text-xs font-semibold text-app-fg/65">{t('Aréna', 'Arena')}</span>
          <select value={selectedArena} onChange={(event) => setSelectedArena(event.target.value)} disabled={arenasLoading || Boolean(arenasError)} className="w-full rounded-xl border border-app-line/10 bg-app-panel px-4 py-3 text-sm text-app-fg outline-none focus:border-[#a8e63c] disabled:opacity-50">
            <option value={ALL_ARENAS}>{t('Všetky arény', 'All arenas')}</option>
            {arenas.map((arena) => <option key={arena.id} value={arena.id}>{arena.name}{arena.city ? ` – ${arena.city}` : ''}</option>)}
          </select>
        </label>
      </div>

      <label className="mt-4 block">
        <span className="mb-1.5 block text-xs font-semibold text-app-fg/65">{t('Hľadať hráča', 'Search player')}</span>
        <input type="search" value={playerSearch} onChange={(event) => setPlayerSearch(event.target.value)} placeholder={t('Hľadať hráča...', 'Search player...')} className="w-full rounded-xl border border-app-line/10 bg-app-panel px-4 py-3 text-sm text-app-fg outline-none focus:border-[#a8e63c]" />
      </label>

      {arenasError ? <p role="alert" className="mt-3 text-sm text-app-red-300">{t('Arény sa nepodarilo načítať. Skús obnoviť stránku.', 'Could not load arenas. Try refreshing the page.')}</p> : null}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-xs text-app-fg/45">
        <p>{t('Počet zápasov', 'Matches')}: <strong className="text-app-fg">{showMyMatches && (!authUser || personalLoading || personalError) ? '–' : visibleMatches.length}</strong></p>
        <button type="button" onClick={() => { void loadMatches(true); void reloadArenas().catch((error: unknown) => console.error('Obnovenie arén zlyhalo:', error)); if (showMyMatches && authUser) void reloadPersonalMatches().catch((error: unknown) => console.error('Obnovenie vlastných zápasov zlyhalo:', error)) }} disabled={isRefreshing} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-app-line/10 px-3 py-2 font-semibold text-app-fg/70 transition hover:border-app-line/30 disabled:opacity-50">
          <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} aria-hidden="true" />{t('Obnoviť', 'Refresh')}
        </button>
      </div>

      {loadError ? (
        <p role="alert" className="mt-6 rounded-2xl border border-red-400/30 bg-red-500/10 p-6 text-center text-sm text-app-red-200">{t('Prebiehajúce zápasy sa nepodarilo načítať. Skontroluj nasadenie SQL migrácií 067–069.', 'Could not load live matches. Check that SQL migrations 067–069 have been applied.')}</p>
      ) : showMyMatches && authUser === null ? (
        <div className="mt-6 rounded-2xl border border-app-line/10 bg-app-panel p-8 text-center">
          <p className="text-sm text-app-fg/70">{t('Pre zobrazenie svojich zápasov sa prihlás.', 'Sign in to see your matches.')}</p>
          <Link href="/auth/login?next=%2Flive-matches%3Fmine%3D1" className="mt-4 inline-flex min-h-10 items-center rounded-lg bg-app-league px-4 py-2 text-sm font-bold text-app-ink">{t('Prihlásiť sa', 'Log in')}</Link>
        </div>
      ) : showMyMatches && personalError ? (
        <p role="alert" className="mt-6 rounded-2xl border border-red-400/30 bg-red-500/10 p-6 text-center text-sm text-app-red-200">{t('Tvoje zápasy sa nepodarilo načítať. Skús ich obnoviť.', 'Could not load your matches. Try refreshing.')}</p>
      ) : isLoading || (showMyMatches && (authUser === undefined || personalLoading)) ? (
        <p role="status" className="mt-6 rounded-2xl border border-app-line/10 bg-app-panel p-8 text-center text-sm text-app-fg/50">{t('Načítavam zápasy…', 'Loading matches…')}</p>
      ) : visibleMatches.length === 0 ? (
        <div className="mt-6 flex min-h-64 flex-col items-center justify-center rounded-2xl border border-app-line/10 bg-app-panel p-6 text-center">
          <Radio size={34} className="text-app-highlight" aria-hidden="true" />
          <h2 className="mt-4 text-xl font-black">{showMyMatches && selectedRegion === ALL_REGIONS && selectedArena === ALL_ARENAS && !playerSearch.trim() ? t('Nemáš žiadne hrané ani prerušené zápasy.', 'You have no live or paused matches.') : matches.length === 0 ? t('Momentálne nie sú žiadne hrané ani prerušené zápasy.', 'There are no live or paused matches right now.') : t('Pre tento filter sa nenašli zápasy.', 'No matches found for these filters.')}</h2>
          <p className="mt-2 max-w-lg text-sm leading-6 text-app-fg/45">{t('Zobrazujú sa spustené zápasy vrátane prerušených. Ukončené zápasy sa nezobrazujú.', 'Started matches, including paused matches, are shown. Finished matches are not shown.')}</p>
        </div>
      ) : (
        <ul className="mt-6 grid gap-4 lg:grid-cols-2">
          {visibleMatches.map((match) => {
            const americano = match.americano_score == null ? null : getAmericanoState(parseAmericanoScore(match.americano_score))
            return (
            <li key={match.id}>
              <Link href={`/match?id=${encodeURIComponent(match.id)}&view=viewer`} className="group block rounded-2xl border border-app-line/10 bg-app-panel p-5 transition hover:border-[#a8e63c]/45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a8e63c]">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs text-app-fg/50"><MapPin size={13} aria-hidden="true" />{match.arena_name || t('Aréna neuvedená', 'Arena not specified')}{match.city ? ` · ${match.city}` : ''}</p>
                    {match.region ? <p className="mt-1 text-[11px] text-app-fg/35">{t(match.region, uiTranslations[match.region] ?? match.region)}</p> : null}
                  </div>
                  {match.paused_at ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-amber-400/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-amber-300">{t('Prerušený zápas', 'Paused match')}</span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-400/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-300"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300" />{t('Naživo', 'Live')}</span>
                  )}
                </div>

                <div className="mt-5 flex items-start justify-between gap-4">
                  <div className="min-w-0 space-y-2">
                    <p className="truncate text-sm font-bold text-app-fg">{match.team_a_player1_name} / {match.team_a_player2_name}</p>
                    <p className="truncate text-sm font-bold text-app-fg">{match.team_b_player1_name} / {match.team_b_player2_name}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-app-fg/40">{americano ? 'Americano' : t('Sety', 'Sets')}</p>
                    <p className="mt-1 text-xl font-black tabular-nums text-app-fg">{americano ? americano.a : match.team_a_sets} : {americano ? americano.b : match.team_b_sets}</p>
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-app-line/10 pt-3 text-xs text-app-fg/45">
                  <span>{americano ? `${t('Odohrané body', 'Points played')} ${americano.a + americano.b}${match.americano_score?.rules === 'first_to_13' ? '' : '/12'}` : <>{t('Gemy', 'Games')} {match.team_a_games}:{match.team_b_games} · {t('Body', 'Points')} {match.team_a_game_score}:{match.team_b_game_score}</>}</span>
                  <span className="inline-flex items-center gap-1 font-bold text-app-highlight">{t('Otvoriť zápas', 'Open match')}<ArrowRight size={13} aria-hidden="true" className="transition-transform group-hover:translate-x-0.5" /></span>
                </div>
              </Link>
            </li>
          )})}
        </ul>
      )}
    </section>
  )
}
