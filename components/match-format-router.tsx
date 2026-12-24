'use client'

import { useEffect, useState } from 'react'
import { MatchView } from '@/components/match-view'
import { AmericanoMatchView } from '@/components/americano-match-view'
import { createClient } from '@/lib/supabase/client'
import { getErrorMessage } from '@/lib/errors'

export function MatchFormatRouter(props: { matchId: string; kioskMode: boolean; viewerMode: boolean; courtId: string | null }) {
  const [format, setFormat] = useState<'loading' | 'ordinary' | 'americano' | 'error'>('loading')
  const [message, setMessage] = useState('')
  useEffect(() => {
    let active = true
    async function load() {
      try {
        const { data, error } = await createClient().from('live_matches')
          .select('americano_score').eq('id', props.matchId).maybeSingle()
        if (error?.code === '42703' || error?.code === 'PGRST204') {
          console.warn('Americano zápasy vyžadujú SQL migráciu 116; bežné zápasy zostávajú dostupné.', error)
          if (active) setFormat('ordinary')
          return
        }
        if (error) throw error
        if (!data) throw new Error('Zápas sa nenašiel alebo nemáš prístup.')
        if (active) setFormat(data.americano_score === null ? 'ordinary' : 'americano')
      } catch (error) {
        console.error('Zistenie formátu zápasu zlyhalo:', error)
        if (active) {
          setMessage(getErrorMessage(error, 'Formát zápasu sa nepodarilo načítať.'))
          setFormat('error')
        }
      }
    }
    void load()
    return () => { active = false }
  }, [props.matchId])
  if (format === 'loading') return <p role="status">Načítavam zápas…</p>
  if (format === 'error') return <p role="alert">{message}</p>
  return format === 'americano' ? <AmericanoMatchView {...props} /> : <MatchView {...props} />
}
