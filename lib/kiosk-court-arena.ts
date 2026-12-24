export function getKioskCourtArenaId(data: unknown, courtId: string): string {
  if (!Array.isArray(data) || data.length !== 1 || typeof data[0] !== 'object' || data[0] === null) {
    throw new Error('Priradený kurt sa nenašiel alebo nie je aktívny.')
  }
  const row: Record<string, unknown> = data[0]
  if (String(row.court_id) !== courtId || !/^[1-9]\d*$/.test(String(row.arena_id))
    || !Number.isSafeInteger(Number(row.arena_id))) {
    throw new Error('Priradenie kiosku k aréne sa nepodarilo overiť.')
  }
  return String(row.arena_id)
}
