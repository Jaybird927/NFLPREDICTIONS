// BallDontLie's NFL games endpoint (free tier, 5 requests/min) updates scores
// in real time during games, unlike nflverse which only has finals a few
// hours later. Used to overlay live/final scores on the nflverse schedule.
const GAMES_URL = 'https://api.balldontlie.io/nfl/v1/games';

export interface BdlScore {
  state: 'in' | 'post';
  awayScore: number;
  homeScore: number;
}

interface BdlGame {
  week: number;
  postseason: boolean;
  status_state: string;
  home_team: { abbreviation: string };
  visitor_team: { abbreviation: string };
  home_team_score: number | null;
  visitor_team_score: number | null;
}

// Same key shape the nflverse client builds. BallDontLie uses ESPN's team
// abbreviations and ESPN's playoff week numbers (1, 2, 3, 5).
export function bdlKey(seasonType: number, week: number, away: string, home: string) {
  return `${seasonType}-${week}-${away}-${home}`;
}

export async function fetchBdlScores(
  season: number,
  weeks: Array<{ seasonType: number; week: number }>
): Promise<Map<string, BdlScore>> {
  const scores = new Map<string, BdlScore>();
  const apiKey = process.env.BALLDONTLIE_API_KEY;
  if (!apiKey || weeks.length === 0) return scores;

  // One request per season type (regular season / playoffs).
  for (const seasonType of [2, 3]) {
    const wanted = [...new Set(weeks.filter((w) => w.seasonType === seasonType).map((w) => w.week))];
    if (wanted.length === 0) continue;

    const params = new URLSearchParams({ 'seasons[]': String(season), postseason: String(seasonType === 3), per_page: '100' });
    for (const w of wanted) params.append('weeks[]', String(w));

    const response = await fetch(`${GAMES_URL}?${params}`, {
      headers: { Authorization: apiKey },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`BallDontLie error: ${response.status} ${response.statusText}`);

    const { data } = (await response.json()) as { data: BdlGame[] };
    for (const g of data) {
      const state = g.status_state === 'final' ? 'post' : g.status_state === 'in_progress' ? 'in' : null;
      if (!state || g.home_team_score === null || g.visitor_team_score === null) continue;
      scores.set(bdlKey(seasonType, g.week, g.visitor_team.abbreviation, g.home_team.abbreviation), {
        state,
        awayScore: g.visitor_team_score,
        homeScore: g.home_team_score,
      });
    }
  }
  return scores;
}
