'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Camera, ScanQrCode } from 'lucide-react'
import type QrScanner from 'qr-scanner'
import { useLanguage } from '@/components/language-provider'
import { getErrorMessage } from '@/lib/errors'
import { getRivaProfilePath } from '@/lib/riva-qr'
import { getQrScanRegion, QR_VIEWFINDER_RATIO } from '@/lib/qr-scan-region'
import { createClient } from '@/lib/supabase/client'

type Player = { name: string; profileId: string | null }
const emptyPlayers = (): Player[] => Array.from({ length: 4 }, () => ({ name: '', profileId: null }))

export function AmericanoMatchSetup({ onBack, onReady, leagueLoading, busy }: {
  onBack: () => void
  onReady: (names: string[]) => void
  leagueLoading: boolean
  busy: boolean
}) {
  const { t } = useLanguage()
  const tRef = useRef(t)
  tRef.current = t
  const [players, setPlayers] = useState<Player[]>(emptyPlayers)
  const playersRef = useRef(players)
  const [scanSlot, setScanSlot] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const [resolving, setResolving] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const viewfinderRef = useRef<HTMLDivElement>(null)

  function updatePlayers(next: Player[]) {
    playersRef.current = next
    setPlayers(next)
  }

  useEffect(() => {
    if (scanSlot === null) return
    let active = true
    let processing = false
    let scanner: QrScanner | null = null

    async function startCamera() {
      setStarting(true)
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw new Error(tRef.current('Skenovanie potrebuje HTTPS a prehliadač s podporou kamery.', 'Scanning requires HTTPS and a browser with camera support.'))
        }
        const { default: Scanner } = await import('qr-scanner')
        if (!active || !videoRef.current || !viewfinderRef.current) return
        scanner = new Scanner(videoRef.current, (result) => {
          if (!active || processing) return
          processing = true
          setResolving(true)
          void (async () => {
            try {
              const id = getRivaProfilePath(result.data, window.location.origin).split('/')[2]
              if (playersRef.current.some((player, index) => index !== scanSlot && player.profileId === id)) {
                throw new Error(tRef.current('Tento hráč je už v zápase. Naskenuj iného hráča.', 'This player is already in the match. Scan another player.'))
              }
              const { data, error: lookupError } = await createClient()
                .from('proffiles').select('id, full_name').eq('id', id).maybeSingle()
              if (lookupError) throw lookupError
              if (!data) throw new Error(tRef.current('Hráč z QR kódu sa nenašiel.', 'The QR player was not found.'))
              const name = typeof data.full_name === 'string' ? data.full_name.trim() : ''
              if (!name || name.length > 40) {
                throw new Error(tRef.current('Meno v profile chýba alebo je príliš dlhé. Zadaj meno ručne.', 'The profile name is missing or too long. Enter a name manually.'))
              }
              if (!active) return
              const next = playersRef.current.map((player, index) => index === scanSlot ? { name, profileId: id } : player)
              playersRef.current = next
              setPlayers(next)
              setError('')
              setScanSlot(null)
            } catch (scanError) {
              if (!active) return
              console.error('Načítanie QR profilu zlyhalo:', scanError)
              setError(getErrorMessage(scanError, tRef.current('Hráča sa nepodarilo načítať.', 'Could not load the player.')))
              setScanSlot(null)
            } finally {
              if (active) setResolving(false)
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
            if (!active || decodeError === Scanner.NO_QR_CODE_FOUND || decodeError === `Scanner error: ${Scanner.NO_QR_CODE_FOUND}`) return
            console.error('Čítanie QR kódu zlyhalo:', decodeError)
            setError(getErrorMessage(decodeError, tRef.current('QR kód sa nepodarilo prečítať.', 'Could not read the QR code.')))
          },
        })
        await scanner.start()
        if (!active) scanner.destroy()
      } catch (cameraError) {
        if (!active) return
        console.error('Spustenie QR kamery zlyhalo:', cameraError)
        setError(getErrorMessage(cameraError, tRef.current('Kameru sa nepodarilo spustiť. Povoľ prístup ku kamere a skús to znova.', 'Could not start the camera. Allow access and try again.')))
      } finally {
        if (active) setStarting(false)
      }
    }

    setError('')
    void startCamera()
    return () => {
      active = false
      scanner?.destroy()
    }
  }, [scanSlot])

  function closeScanner() {
    setScanSlot(null)
    setResolving(false)
    setStarting(false)
    setError('')
  }

  return <section className="mx-auto max-w-6xl">
    <button type="button" onClick={onBack} disabled={busy} className="inline-flex min-h-11 items-center gap-2 text-sm text-app-fg/60 hover:text-app-accent disabled:opacity-40">
      <ArrowLeft size={17} aria-hidden="true" />{t('Späť na výber hry', 'Back to game selection')}
    </button>
    <div className="mt-5 rounded-3xl border border-amber-300/20 bg-app-court/95 p-6 sm:p-8">
      <h1 className="text-2xl font-black">{t('Americano – Štefanský turnaj', 'Americano – St. Stephen’s tournament')}</h1>
      <p className="mt-3 text-sm leading-6 text-app-fg/60">{t('Zadajte mená alebo naskenujte profily štyroch hráčov. Prví dvaja hrajú proti ďalším dvom. Ide o jeden neoficiálny zápas bez ELO; do profilov sa neukladá.', 'Enter names or scan the profiles of four players. The first two play against the next two. This is one unofficial match without ELO and is not saved to player profiles.')}</p>
      <p className="mt-2 text-sm text-app-fg/60">{t('Vyhráva tím, ktorý ako prvý získa 15 bodov, aj pri stave 15:14. Prvé podanie je na jeden bod, potom sa podanie strieda po dvoch bodoch.', 'The first team to reach 15 points wins, including at 15:14. The first server serves one point, then the serve changes every two points.')}</p>
      <div className="mt-6 grid items-start gap-5 md:grid-cols-2 md:gap-6">
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault()
        const names = playersRef.current.map((player) => player.name.trim())
        if (names.some((name) => !name)) {
          setError(t('Vyplň mená všetkých štyroch hráčov.', 'Enter names for all four players.'))
          return
        }
        setError('')
        onReady(names)
      }}>
        {[0, 1].map((team) => <fieldset key={team} className="space-y-3" disabled={scanSlot !== null || busy}>
          <legend className="mb-2 text-sm font-bold text-app-accent">{t('Dvojica', 'Team')} {team + 1}</legend>
          {[0, 1].map((position) => {
            const index = team * 2 + position
            return <div key={index} className="flex items-end gap-2">
              <label className="min-w-0 flex-1 text-sm">
                <span className="mb-1 block text-app-fg/65">{t('Hráč', 'Player')} {index + 1}</span>
                <input required maxLength={40} autoComplete="off" value={players[index].name}
                  onChange={(event) => {
                    updatePlayers(playersRef.current.map((player, slot) => slot === index ? { name: event.target.value, profileId: null } : player))
                    setError('')
                  }}
                  className="min-h-12 w-full rounded-xl border border-app-line/20 bg-app-canvas px-3 outline-none focus:border-[#a8e63c]" />
              </label>
              <button type="button" onClick={() => setScanSlot(index)} aria-label={`${t('Naskenovať QR kód hráča', 'Scan player QR code')} ${index + 1}`}
                className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-app-line/20 px-3 text-sm hover:border-app-accent">
                <ScanQrCode size={18} aria-hidden="true" /> QR
              </button>
            </div>
          })}
        </fieldset>)}
        {error && scanSlot === null ? <p role="alert" className="text-sm text-app-red-300">{error}</p> : null}
        {leagueLoading ? <p role="status" className="text-sm text-app-fg/60">{t('Načítavam ligu…', 'Loading league…')}</p> : null}
        <button type="submit" disabled={scanSlot !== null || leagueLoading || busy} className="min-h-12 rounded-xl bg-[#a8e63c] px-5 font-bold text-[#061016] disabled:opacity-40">
          {busy ? t('Vytváram zápas…', 'Creating match…') : t('Začať zápas', 'Start match')}
        </button>
      </form>
      {scanSlot !== null ? <div className="fixed inset-0 z-50 overflow-y-auto bg-app-court p-4 md:static md:z-auto md:rounded-2xl md:border md:border-app-line/20 md:p-4">
        <p className="flex items-center gap-2 text-sm font-bold"><Camera size={18} aria-hidden="true" />{t('Naskenuj QR kód profilu hráča', 'Scan the player profile QR code')} {scanSlot + 1}</p>
        <div className="relative mt-3 overflow-hidden rounded-xl bg-black">
          <video ref={videoRef} className="aspect-video w-full object-contain" playsInline muted />
          <div ref={viewfinderRef} className="pointer-events-none absolute inset-0">
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border-2 border-[#a8e63c]" style={{ width: `${QR_VIEWFINDER_RATIO * 100}%`, aspectRatio: '1' }} />
          </div>
        </div>
        {starting || resolving ? <p role="status" className="mt-2 text-sm text-app-fg/60">{resolving ? t('Načítavam hráča…', 'Loading player…') : t('Spúšťam kameru…', 'Starting camera…')}</p> : null}
        {error ? <p role="alert" className="mt-2 text-sm text-app-red-300">{error}</p> : null}
        <button type="button" onClick={closeScanner} className="mt-3 min-h-11 rounded-xl border border-app-line/20 px-4">{t('Zavrieť kameru', 'Close camera')}</button>
      </div> : <div className="hidden rounded-2xl border border-app-line/20 p-4 text-sm text-app-fg/60 md:block">
        <p className="flex items-center gap-2 font-bold text-app-fg"><Camera size={18} aria-hidden="true" />{t('Skenovanie QR kódu', 'QR code scanning')}</p>
        <p className="mt-3">{t('Pri hráčovi vyber QR a kamera sa otvorí tu.', 'Select QR next to a player to open the camera here.')}</p>
      </div>}
      </div>
    </div>
  </section>
}
