import type { ServeRotation } from '@/lib/live-match-scoring'

export function isMissingFirstPlayerRotation(error: { code: string; message: string }, rotation: ServeRotation): boolean {
  return rotation === 'per_point_first'
    && ((error.code === '23514' && error.message.includes('live_serve_rotation'))
      || (error.code === 'P0001' && error.message.includes('Neplatne pravidlo podania')))
}
