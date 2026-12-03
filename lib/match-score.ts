export type MatchResultSet = { team1Score: number; team2Score: number; type?: 'super_tiebreak' }

export function validateMatchScore(form: Record<string, string>) {
  const errors: Record<number, string> = {}
  const sets: MatchResultSet[] = []

  const validateSet = (setNumber: number) => {
    const first = form[`set${setNumber}a`] ?? ''
    const second = form[`set${setNumber}b`] ?? ''
    if (first === '' || second === '') {
      errors[setNumber] = 'Vyplň skóre oboch dvojíc.'
      return null
    }
    const team1Score = Number(first)
    const team2Score = Number(second)
    const winnerScore = Math.max(team1Score, team2Score)
    const loserScore = Math.min(team1Score, team2Score)
    const superTiebreak = setNumber === 3 && form.thirdSetFormat === 'super_tiebreak'
    const validScores = /^\d+$/.test(first) && /^\d+$/.test(second)
      && Number.isSafeInteger(team1Score) && Number.isSafeInteger(team2Score)
      && winnerScore <= 2147483647
    const validResult = superTiebreak
      ? winnerScore >= 10 && winnerScore - loserScore >= 2
      : (winnerScore === 6 && loserScore <= 4) || (winnerScore === 7 && (loserScore === 5 || loserScore === 6))
    if (!validScores || !validResult) {
      errors[setNumber] = superTiebreak
        ? 'Super tajbrejk musí skončiť aspoň 10 bodmi a rozdielom minimálne dvoch bodov.'
        : 'Neplatný výsledok setu. Povolené: 6:0 až 6:4, 7:5 alebo 7:6 (aj opačne).'
      return null
    }
    const set: MatchResultSet = { team1Score, team2Score, ...(superTiebreak ? { type: 'super_tiebreak' as const } : {}) }
    sets.push(set)
    return team1Score > team2Score ? 1 : 2
  }

  const firstWinner = validateSet(1)
  const secondWinner = validateSet(2)
  const thirdSetEnabled = firstWinner !== null && secondWinner !== null && firstWinner !== secondWinner
  if (thirdSetEnabled) {
    validateSet(3)
  } else if (form.set3a || form.set3b) {
    errors[3] = 'Tretí set je povolený iba pri stave setov 1:1.'
  }

  return { errors, sets, thirdSetEnabled, isValid: Object.keys(errors).length === 0 }
}