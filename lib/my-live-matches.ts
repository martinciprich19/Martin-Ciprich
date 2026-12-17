type PlayerId = string | number | null

export type LiveMatchRoster = {
  id: string
  challenge_id: string | null
  team_a_player1_id: PlayerId
  team_a_player2_id: PlayerId
  team_b_player1_id: PlayerId
  team_b_player2_id: PlayerId
}

export type LiveMatchChallengeRoster = {
  id: string | number
  challenger_1_id: PlayerId
  challenger_2_id: PlayerId
  challenged_1_id: PlayerId
  challenged_2_id: PlayerId
}

export function myLiveMatchIds(
  profileId: string | number,
  matches: LiveMatchRoster[],
  challenges: LiveMatchChallengeRoster[],
): string[] {
  const isPlayer = (id: PlayerId) => id !== null && String(id) === String(profileId)
  const myChallenges = new Set(challenges
    .filter((challenge) => [
      challenge.challenger_1_id, challenge.challenger_2_id,
      challenge.challenged_1_id, challenge.challenged_2_id,
    ].some(isPlayer))
    .map((challenge) => String(challenge.id)))

  return matches.filter((match) =>
    [match.team_a_player1_id, match.team_a_player2_id, match.team_b_player1_id, match.team_b_player2_id].some(isPlayer) ||
    (match.challenge_id !== null && myChallenges.has(String(match.challenge_id))),
  ).map((match) => match.id)
}
