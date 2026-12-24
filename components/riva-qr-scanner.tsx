'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Camera, Check, ScanQrCode } from 'lucide-react'
import type QrScanner from 'qr-scanner'
import { useLanguage } from '@/components/language-provider'
import { useLeague } from '@/components/league-provider'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'
import { isMissingFirstPlayerRotation } from '@/lib/serve-rotation-error'
import { getRivaPairId, getRivaProfilePath } from '@/lib/riva-qr'
import { fetchArenas } from '@/lib/arenas'
import useSWR from 'swr'
import { createQrDeviceToken, saveQrDeviceToken } from '@/lib/qr-match-device'
import { getQrScanRegion, QR_VIEWFINDER_RATIO } from '@/lib/qr-scan-region'
import { ScoringModeDialog } from '@/components/scoring-mode-dialog'
import type { MatchSettings } from '@/lib/live-match-scoring'
import { QrPlayerSearch } from '@/components/qr-player-search'
import { assignQrPair, assignQrPlayer, type QrRoster } from '@/lib/qr-roster'
import { markKioskActivity } from '@/lib/use-kiosk-inactivity'
import { getKioskCourtArenaId } from '@/lib/kiosk-court-arena'

type ScannedPlayer = { id: string; name: string }
const slots = [
  { team: 1, player: 1 },
  { team: 1, player: 2 },
  { team: 2, player: 1 },
  { team: 2, player: 2 },
] as const

export function RivaQrScanner({ onClose, kioskMode = false, courtId = null }: { onClose: () => void; kioskMode?: boolean; courtId?: string | null }) {
  const router = useRouter()
  const { t } = useLanguage()
  const { isLoading: leagueLoading } = useLeague()
  const tRef = useRef(t)
  tRef.current = t
  const videoRef = useRef<HTMLVideoElement>(null)
  const viewfinderRef = useRef<HTMLDivElement>(null)
  const scanningLayoutRef = useRef<HTMLDivElement>(null)
  const scannerRef = useRef<QrScanner | null>(null)
  const playersRef = useRef<QrRoster>([null, null, null, null])
  const assignmentHistoryRef = useRef<number[][]>([])
  const processingRef = useRef(false)
  const creationRef = useRef(false)
  const liveMatchIdRef = useRef<string | null>(null)
  const deviceTokenRef = useRef<string | null>(null)
  const [players, setPlayers] = useState<QrRoster>([null, null, null, null])
  const [lastScannedPlayer, setLastScannedPlayer] = useState<ScannedPlayer | null>(null)
  const [selectedArenaId, setSelectedArenaId] = useState('')
  const { data: arenas = [], error: arenasError, isLoading: arenasLoading, mutate: reloadArenas } = useSWR(leagueLoading ? null : ['arenas', 'all'], () => fetchArenas())
  const pairedCourt = kioskMode && courtId !== null
  const { data: kioskArenaId, error: kioskArenaError, isLoading: kioskArenaLoading, mutate: reloadKioskArena } = useSWR(
    pairedCourt ? ['kiosk-court-arena', courtId] : null,
    async ([, id]: [string, string]) => {
      const { data, error: courtError } = await createClient().rpc('get_court_scoreboard', { p_court_id: Number(id) })
      if (courtError) throw courtError
      return getKioskCourtArenaId(data, id)
    },
  )
  const effectiveArenaId = pairedCourt ? kioskArenaId : selectedArenaId
  const selectedArena = arenas.find((item) => item.id === effectiveArenaId)
  const arenaRef = useRef('')
  const [setupReady, setSetupReady] = useState(false)
  const [isChecking, setIsChecking] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [isResolving, setIsResolving] = useState(false)
  const [error, setError] = useState('')
  const [decodedText, setDecodedText] = useState<string | null>(null)
  const [isStarting, setIsStarting] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [choosingRules, setChoosingRules] = useState(false)
  const [manualSlot, setManualSlot] = useState<number | null>(null)
  const manualSearch = manualSlot !== null
  const playerCount = players.filter(Boolean).length

  useEffect(() => {
    if (arenasError) console.error('Načítanie zoznamu arén zlyhalo:', arenasError)
  }, [arenasError])
  useEffect(() => {
    if (kioskArenaError) console.error('Načítanie arény priradeného kiosku zlyhalo:', kioskArenaError)
  }, [kioskArenaError])

  useEffect(() => {
    if (!lastScannedPlayer) return
    const timer = window.setTimeout(() => setLastScannedPlayer(null), 900)
    return () => window.clearTimeout(timer)
  }, [lastScannedPlayer])

  useEffect(() => {
    if (setupReady) scanningLayoutRef.current?.scrollIntoView({ block: 'start' })
  }, [setupReady])

  async function startSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isChecking) return
    setIsChecking(true)
    setError('')
    try {
      if (!selectedArena || (pairedCourt && (kioskArenaLoading || kioskArenaError))) throw new Error(pairedCourt
        ? t('Arénu priradeného kiosku sa nepodarilo overiť.', 'Could not verify the arena assigned to this kiosk.')
        : t('Vyber aktívnu arénu zo zoznamu.', 'Select an active arena from the list.'))
      arenaRef.current = selectedArena.name
      liveMatchIdRef.current = crypto.randomUUID()
      deviceTokenRef.current = createQrDeviceToken()
      saveQrDeviceToken(liveMatchIdRef.current, deviceTokenRef.current)
      setSetupReady(true)
    } catch (setupError) {
      console.error('Príprava QR zápasu zlyhala:', setupError)
      setError(getErrorMessage(setupError, t('QR zápas sa nepodarilo pripraviť.', 'Could not prepare the QR match.')))
    } finally {
      setIsChecking(false)
    }
  }

  const createMatch = useCallback(async (settings: MatchSettings) => {
    const roster = playersRef.current
    if (!roster[0] || !roster[1] || !roster[2] || !roster[3] || creationRef.current) return
    creationRef.current = true
    setIsCreating(true)
    setError('')
    scannerRef.current?.stop()
    try {
      const { data, error: creationError } = await createClient().rpc(courtId ? 'create_qr_court_match_with_settings' : 'create_qr_device_match_with_settings', {
        ...(courtId ? { p_court_id: Number(courtId) } : {}),
        p_scoring_type: settings.scoring_type,
        p_set_format: settings.set_format,
        p_third_set_format: settings.third_set_format,
        p_serve_rotation: settings.serve_rotation,
        p_live_match_id: liveMatchIdRef.current,
        p_team_a_player1_id: roster[0].id,
        p_team_a_player2_id: roster[1].id,
        p_team_b_player1_id: roster[2].id,
        p_team_b_player2_id: roster[3].id,
        p_arena_name: arenaRef.current,
        p_device_token: deviceTokenRef.current,
      })
      if (creationError?.code === 'PGRST202') {
        throw new Error(tRef.current('V Supabase spusti SQL migráciu 104 pre nastavenie podania.', 'Apply SQL migration 104 in Supabase for serving settings.'))
      }
      if (creationError && isMissingFirstPlayerRotation(creationError, settings.serve_rotation)) {
        throw new Error(tRef.current('V Supabase spusti SQL migráciu 110 pre nové pravidlo podania.', 'Apply SQL migration 110 in Supabase for the new serving rule.'))
      }
      if (creationError) throw creationError
      if (typeof data !== 'string' || !/^[0-9a-f-]{36}$/i.test(data)) {
        throw new Error(tRef.current('Databáza nevrátila platné ID zápasu.', 'The database did not return a valid match ID.'))
      }
      router.push(`/match?id=${encodeURIComponent(data)}${kioskMode ? '&mode=kiosk' : ''}${courtId ? `&courtId=${courtId}` : ''}`)
    } catch (creationError) {
      console.error('Vytvorenie QR zápasu zlyhalo:', creationError)
      setError(getErrorMessage(creationError, tRef.current('QR zápas sa nepodarilo vytvoriť. Skús to znova.', 'Could not create the QR match. Please retry.')))
    } finally {
      creationRef.current = false
      setIsCreating(false)
    }
  }, [courtId, kioskMode, router])

  const addPlayer = useCallback((player: ScannedPlayer, slot = playersRef.current.findIndex((entry) => entry === null)) => {
    if (creationRef.current || playersRef.current.every(Boolean)) return
    if (playersRef.current.some((existing) => existing?.id === player.id)) {
      throw new Error(tRef.current('Tento hráč je už v zápase. Vyber iného hráča.', 'This player is already in the match. Choose another player.'))
    }
    const next = assignQrPlayer(playersRef.current, player, slot)
    assignmentHistoryRef.current.push([slot])
    playersRef.current = next
    setPlayers(next)
    setLastScannedPlayer(player)
    markKioskActivity()
    if (typeof navigator.vibrate === 'function') navigator.vibrate(60)
    setError('')
  }, [])

  const addPair = useCallback((pair: [ScannedPlayer, ScannedPlayer]) => {
    if (creationRef.current || playersRef.current.every(Boolean)) return
    if (pair[0].id === pair[1].id || pair.some((player) => playersRef.current.some((existing) => existing?.id === player.id))) {
      throw new Error(tRef.current('Hráč z dvojice je už v zápase.', 'A player from this pair is already in the match.'))
    }
    if (!([0, 2].some((index) => !playersRef.current[index] && !playersRef.current[index + 1]))) {
      throw new Error(tRef.current('Pre dvojicu musí byť voľný celý tím.', 'A whole team must be empty for the pair.'))
    }
    const result = assignQrPair(playersRef.current, pair)
    assignmentHistoryRef.current.push(result.slots)
    playersRef.current = result.roster
    setPlayers(result.roster)
    setLastScannedPlayer(pair[1])
    markKioskActivity()
    if (typeof navigator.vibrate === 'function') navigator.vibrate(60)
    setError('')
  }, [])

  useEffect(() => {
    if (playerCount !== 4) return
    scannerRef.current?.stop()
    const timer = window.setTimeout(() => setChoosingRules(true), 450)
    return () => window.clearTimeout(timer)
  }, [playerCount])

  useEffect(() => {
    if (!setupReady || manualSearch || playersRef.current.every(Boolean)) return
    let isActive = true
    let scanner: QrScanner | null = null
    let lastDecodedText: string | null = null

    async function startCamera() {
      setError('')
      setDecodedText(null)
      setIsStarting(true)
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw new Error(tRef.current('Skenovanie potrebuje HTTPS a prehliadač s podporou kamery.', 'Scanning requires HTTPS and a browser with camera support.'))
        }
        const { default: Scanner } = await import('qr-scanner')
        if (!isActive || !videoRef.current || !viewfinderRef.current) return
        scanner = new Scanner(videoRef.current, (result) => {
          if (!isActive || processingRef.current || playersRef.current.every(Boolean) || lastDecodedText === result.data) return
          setDecodedText(result.data)
          lastDecodedText = result.data
          console.log('RIVA QR: detekovaný obsah:', result.data)
          processingRef.current = true
          setIsResolving(true)
          void (async () => {
            try {
              const pairId = getRivaPairId(result.data)
              if (pairId) {
                const { data, error: lookupError } = await createClient().rpc('get_qr_pair_players', { p_pair_id: pairId })
                if (lookupError?.code === 'PGRST202') throw new Error(tRef.current('V Supabase spusti SQL migráciu 108 pre QR kódy dvojíc.', 'Apply SQL migration 108 in Supabase for pair QR codes.'))
                if (lookupError) throw lookupError
                if (!Array.isArray(data) || data.length !== 2 || data.some((player: unknown) =>
                  typeof player !== 'object' || player === null || !('id' in player) || !('name' in player) ||
                  typeof player.id !== 'string' || typeof player.name !== 'string' || !player.name.trim()
                )) throw new Error(tRef.current('Dvojica z QR kódu sa nenašla alebo už neexistuje.', 'The pair in the QR code was not found or no longer exists.'))
                if (!isActive) return
                addPair([{ id: data[0].id, name: data[0].name }, { id: data[1].id, name: data[1].name }])
                return
              }
              const id = getRivaProfilePath(result.data, window.location.origin).split('/')[2]
              if (playersRef.current.some((player) => player?.id === id)) {
                throw new Error(tRef.current('Tento hráč je už v zápase. Naskenuj iného hráča.', 'This player is already in the match. Scan another player.'))
              }
              const { data, error: lookupError } = await createClient()
                .from('proffiles').select('id, full_name').eq('id', id).maybeSingle()
              if (lookupError) throw lookupError
              if (!data) throw new Error(tRef.current('Hráč z QR kódu sa nenašiel.', 'The QR player was not found.'))
              if (!isActive) return
              addPlayer({
                id,
                name: typeof data.full_name === 'string' && data.full_name.trim() ? data.full_name.trim() : tRef.current(`Hráč ${id}`, `Player ${id}`),
              })
            } catch (scanError) {
              if (!isActive) return
              console.error('Priradenie QR hráča zlyhalo:', scanError)
              setError(getErrorMessage(scanError, tRef.current('Hráča sa nepodarilo pridať.', 'Could not add the player.')))
            } finally {
              processingRef.current = false
              setIsResolving(false)
            }
          })()
        }, {
          preferredCamera: 'user',
          returnDetailedScanResult: true,
          highlightScanRegion: true,
          highlightCodeOutline: false,
          overlay: viewfinderRef.current,
          calculateScanRegion: (video) => getQrScanRegion(video.videoWidth, video.videoHeight),
          onDecodeError: (decodeError) => {
            if (!isActive || decodeError === Scanner.NO_QR_CODE_FOUND || decodeError === `Scanner error: ${Scanner.NO_QR_CODE_FOUND}`) return
            console.error('Čítanie QR kódu zlyhalo:', decodeError)
            setError(getErrorMessage(decodeError, tRef.current('QR kód sa nepodarilo prečítať.', 'Could not read the QR code.')))
          },
        })
        scannerRef.current = scanner
        await scanner.start()
        if (!isActive) scanner.destroy()
      } catch (cameraError) {
        if (!isActive) return
        console.error('Spustenie QR kamery zlyhalo:', cameraError)
        setError(tRef.current('Kameru sa nepodarilo spustiť. Povoľ prístup ku kamere a skús to znova.', 'Could not start the camera. Allow access and try again.') + ' ' + getErrorMessage(cameraError, ''))
      } finally {
        if (isActive) setIsStarting(false)
      }
    }
    void startCamera()
    return () => {
      isActive = false
      scanner?.destroy()
      if (scannerRef.current === scanner) scannerRef.current = null
    }
  }, [attempt, setupReady, manualSearch, addPlayer, addPair])

  function removeLastPlayer() {
    if (processingRef.current || creationRef.current) return
    const indices = assignmentHistoryRef.current.pop()
    if (indices === undefined) return
    const next: QrRoster = [...playersRef.current]
    for (const index of indices) next[index] = null
    playersRef.current = next
    setPlayers(next)
    setLastScannedPlayer(null)
    setAttempt((current) => current + 1)
  }

  const activeSlot = manualSlot ?? players.findIndex((player) => player === null)
  const currentSlot = slots[activeSlot]
  return (
    <section className={`mx-auto ${setupReady ? 'max-w-6xl' : 'max-w-xl'}`}>
      <button type="button" onClick={onClose} disabled={isCreating} className="inline-flex min-h-11 items-center gap-2 text-sm text-app-fg/60 hover:text-app-accent"><ArrowLeft size={17} aria-hidden="true" />{t('Späť na výber hry', 'Back to game selection')}</button>
      <div className="mt-3 rounded-3xl border border-violet-300/20 bg-app-court/95 p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <ScanQrCode size={28} className="shrink-0 text-app-violet-200" aria-hidden="true" />
          <h1 className="text-2xl font-black">{t('QR ligový zápas', 'QR league match')}</h1>
        </div>
        <p className="mt-2 text-sm text-app-fg/55">{t('Spoločný QR kód dvojice pridá oboch hráčov do jedného voľného tímu.', 'A shared pair QR code adds both players to one empty team.')}</p>
        {!setupReady ? <form onSubmit={startSetup} className="mt-5 space-y-3">
          {!pairedCourt ? <>
          <label htmlFor="qr-match-arena" className="block text-sm">{t('Aréna / kurt', 'Arena / court')}</label>
          <select id="qr-match-arena" required value={selectedArenaId} onChange={(event) => setSelectedArenaId(event.target.value)}
            disabled={isChecking || leagueLoading || arenasLoading || Boolean(arenasError) || arenas.length === 0}
            className="mt-2 min-h-12 w-full rounded-xl border border-app-line/20 bg-app-court px-3 outline-none focus:border-[#a8e63c] disabled:opacity-60">
            <option value="">{t('Vyber aktívnu arénu', 'Select any active arena')}</option>
            {arenas.map((item) => <option key={item.id} value={item.id}>{item.name}{item.city ? ` · ${item.city}` : ''}</option>)}
          </select>
          {arenasLoading || leagueLoading ? <p role="status" className="mt-2 text-xs text-app-fg/50">{t('Načítavam arény…', 'Loading arenas…')}</p>
            : arenasError ? <div role="alert" className="mt-2 text-xs text-app-amber-200">{t('Zoznam arén sa nepodarilo načítať.', 'Could not load the arena list.')} <button type="button" onClick={() => void reloadArenas()} className="underline">{t('Skúsiť znova', 'Retry')}</button></div>
              : arenas.length === 0 ? <p role="status" className="mt-2 text-xs text-app-amber-200">{t('Zatiaľ nie sú dostupné aktívne arény.', 'There are no active arenas available yet.')}</p>
                : <p className="mt-2 text-xs text-app-fg/45">{t('Pre QR zápas môžeš vybrať aktívnu arénu v ktorejkoľvek krajine.', 'For a QR match, you can select an active arena in any country.')}</p>}
          </> : kioskArenaLoading || arenasLoading || leagueLoading
            ? <p role="status" className="text-sm text-app-fg/60">{t('Načítavam arénu kiosku…', 'Loading the kiosk arena…')}</p>
            : kioskArenaError || arenasError || !selectedArena
              ? <div role="alert" className="text-sm text-app-amber-200">{t('Arénu priradeného kiosku sa nepodarilo načítať. Skontroluj priradenie kurtu.', 'Could not load the kiosk arena. Check the court assignment.')} <button type="button" onClick={() => { void reloadKioskArena(); void reloadArenas() }} className="underline">{t('Skúsiť znova', 'Retry')}</button></div>
              : <p className="text-sm text-app-fg/65">{t('Aréna', 'Arena')}: <strong className="text-app-fg">{selectedArena.name}</strong></p>}
          <button type="submit" disabled={isChecking || leagueLoading || arenasLoading || Boolean(arenasError) || !selectedArena || (pairedCourt && (kioskArenaLoading || Boolean(kioskArenaError)))} className="min-h-12 rounded-xl bg-[#a8e63c] px-5 font-bold text-[#061016] disabled:cursor-not-allowed disabled:opacity-50">{isChecking ? t('Pripravujem skener…', 'Preparing scanner…') : t('Začať skenovanie', 'Start scanning')}</button>
        </form> : <>
          <div ref={scanningLayoutRef} className="mt-5 grid scroll-mt-4 items-start gap-5 md:grid-cols-2 md:gap-6">
          <div className="order-2 min-w-0 md:order-1">
          <div className="grid grid-cols-2 gap-3">
            {slots.map((slot, index) => <div key={index} className={`min-w-0 rounded-xl border p-3 transition-colors duration-300 motion-reduce:transition-none ${index === activeSlot ? 'border-[#a8e63c] bg-[#a8e63c]/10' : players[index] ? 'border-[#a8e63c]/35 bg-[#a8e63c]/5' : 'border-app-line/15'}`}>
              <p className="text-xs text-app-fg/65">{t('Tím', 'Team')} {slot.team} · {t('Hráč', 'Player')} {slot.player}</p>
              <p key={players[index]?.id ?? 'empty'} className={`mt-1 font-bold ${players[index] ? 'qr-player-arrival' : ''}`}>{players[index] ? <Check size={16} className="mr-1 inline text-app-accent" aria-hidden="true" /> : null}{players[index]?.name ?? t('Čaká na QR kód', 'Waiting for QR code')}</p>
              {!players[index] ? <button type="button" disabled={isResolving || isCreating}
                aria-expanded={manualSlot === index}
                aria-label={`${t('Zadať manuálne', 'Enter manually')}: ${t('Tím', 'Team')} ${slot.team} · ${t('Hráč', 'Player')} ${slot.player}`}
                onClick={() => { setManualSlot((current) => current === index ? null : index); setIsStarting(false); setError('') }}
                className="mt-2 min-h-9 text-xs font-semibold text-app-accent hover:underline disabled:opacity-50">
                {manualSlot === index ? t('Zavrieť vyhľadávanie', 'Close search') : t('Zadať manuálne', 'Enter manually')}
              </button> : null}
              {manualSlot === index ? <QrPlayerSearch key={index} excludedIds={players.flatMap((player) => player ? [player.id] : [])} disabled={isResolving || isCreating}
                onSelect={(player) => {
                  if (processingRef.current) return
                  try { addPlayer(player, index); setManualSlot(null) } catch (selectionError) {
                    console.error('Manuálne priradenie QR hráča zlyhalo:', selectionError)
                    setError(getErrorMessage(selectionError, t('Hráča sa nepodarilo pridať.', 'Could not add the player.')))
                  }
                }} /> : null}
            </div>)}
          </div>
          {!isStarting && !isCreating && !isResolving && !(playerCount === 4 && lastScannedPlayer) ? <div className="mt-4 flex flex-wrap gap-3">
            {playerCount === 4 ? <button type="button" onClick={() => setChoosingRules(true)} className="min-h-11 rounded-xl bg-[#a8e63c] px-4 font-bold text-[#061016]">{t('Vybrať pravidlá a začať', 'Choose rules and start')}</button> : <button type="button" onClick={() => { setManualSlot(null); setAttempt((current) => current + 1) }} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-app-line/15 px-4 text-sm"><Camera size={17} aria-hidden="true" />{t('Skenovať znova', 'Scan again')}</button>}
            {playerCount > 0 ? <button type="button" onClick={removeLastPlayer} className="min-h-11 rounded-xl border border-app-line/15 px-4 text-sm">{t('Odobrať posledné pridanie', 'Undo last addition')}</button> : null}
          </div> : null}
          </div>
          <div className="order-1 min-w-0 md:order-2">
          <h2 role="status" className="text-center text-xl font-bold text-app-accent">{currentSlot ? `${manualSearch ? t('Vyber hráča', 'Select player') : t('Skenuj', 'Scan')}: ${t('Tím', 'Team')} ${currentSlot.team} · ${t('Hráč', 'Player')} ${currentSlot.player}` : t('Všetci hráči sú pridaní', 'All players added')}</h2>
          {error ? <p role="alert" className="mt-4 rounded-xl bg-red-400/10 p-3 text-sm text-app-red-200">{error}</p> : null}
          <p role="status" className="mt-2 min-h-6 text-center text-sm text-app-fg/70">{lastScannedPlayer ? `${lastScannedPlayer.name} — ${t('hráč pridaný', 'player added')}` : manualSearch ? t('Vyhľadaj a vyber hráča pre zvýraznené miesto.', 'Find and select a player for the highlighted slot.') : t('Umiestni celý QR kód do zeleného rámčeka.', 'Place the entire QR code inside the green frame.')}</p>
          <div className={`relative mx-auto mt-4 aspect-square w-full max-w-[min(100%,45vh)] overflow-hidden rounded-2xl border border-app-line/10 bg-black transition-opacity duration-300 motion-reduce:transition-none ${manualSearch || (playerCount === 4 && !lastScannedPlayer) ? 'hidden' : ''} ${isCreating ? 'opacity-0' : 'opacity-100'}`}>
            <video ref={videoRef} autoPlay playsInline muted aria-label={t('Kamera QR skenera', 'QR scanner camera')} className="h-full w-full object-cover" />
            <div ref={viewfinderRef} aria-hidden="true" className={`qr-viewfinder ${lastScannedPlayer ? 'qr-viewfinder-success' : ''}`}
              style={{ left: `${(1 - QR_VIEWFINDER_RATIO) * 50}%`, top: `${(1 - QR_VIEWFINDER_RATIO) * 50}%`, width: `${QR_VIEWFINDER_RATIO * 100}%`, height: `${QR_VIEWFINDER_RATIO * 100}%` }}>
              <span className="qr-viewfinder-corner qr-viewfinder-top-left" />
              <span className="qr-viewfinder-corner qr-viewfinder-top-right" />
              <span className="qr-viewfinder-corner qr-viewfinder-bottom-left" />
              <span className="qr-viewfinder-corner qr-viewfinder-bottom-right" />
              {lastScannedPlayer ? <span key={lastScannedPlayer.id} className="qr-viewfinder-check"><Check size={40} /></span> : null}
            </div>
          </div>
          {isStarting || isResolving || isCreating ? <p role="status" className="mt-3 text-sm text-app-fg/60">{isCreating ? t('Vytváram zápas…', 'Creating match…') : isResolving ? t('Overujem hráča…', 'Checking player…') : t('Spúšťam kameru…', 'Starting camera…')}</p> : null}
          </div>
          <div className="order-3 rounded-xl border border-app-line/15 bg-black/20 p-3 text-xs md:col-start-2">
            <p className="font-semibold text-app-fg/65">{t('Diagnostika QR – prečítaný obsah', 'QR diagnostics – decoded content')}</p>
            <pre role="status" className="mt-2 whitespace-pre-wrap break-all text-app-fg">{decodedText === null ? t('Zatiaľ nebol rozpoznaný žiadny QR kód.', 'No QR code detected yet.') : decodedText}</pre>
          </div>
          </div>
        </>}
        {!setupReady && error ? <p role="alert" className="mt-4 rounded-xl bg-red-400/10 p-3 text-sm text-app-red-200">{error}</p> : null}
      </div>
      {choosingRules ? <ScoringModeDialog busy={isCreating} error={error} onCancel={() => setChoosingRules(false)} onConfirm={(mode) => void createMatch(mode)} /> : null}
    </section>
  )
}
