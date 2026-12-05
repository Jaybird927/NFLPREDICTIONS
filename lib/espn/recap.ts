// Turns an ESPN game summary into a short "why did they win" recap. Shared by
// the server and the browser (ESPN blocks our server, but the summary
// endpoint answers browsers directly).
export const ESPN_SUMMARY_URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary';

export interface Recap {
  headline: string;
  description: string;
  source: string;
  isFallback?: boolean;
}

export function recapFromSummary(data: { article?: { headline?: string; description?: string; source?: string }; leaders?: ESPNTeamLeaders[] }): Recap | null {
  const article = data.article;
  if (article?.description) {
    return {
      headline: article.headline || '',
      description: article.description,
      source: article.source || 'ESPN',
    };
  }

  // ESPN hasn't published a written recap for this game yet — fall back
  // to a quick summary built from the same response's box score leaders
  // instead of leaving the user with nothing.
  return buildFallbackRecap(data);
}

interface ESPNStatLeader {
  displayValue: string;
  athlete?: { shortName?: string };
}

interface ESPNTeamLeaders {
  team?: { abbreviation?: string };
  leaders?: Array<{ name: string; leaders?: ESPNStatLeader[] }>;
}

// Builds a short "who did what" blurb from box score stat leaders when ESPN
// hasn't written a full recap article for the game yet. Returns null if the
// summary response doesn't have enough to say anything useful.
function buildFallbackRecap(data: { leaders?: ESPNTeamLeaders[] }): { headline: string; description: string; source: string; isFallback: true } | null {
  const teams = data.leaders;
  if (!Array.isArray(teams) || teams.length === 0) return null;

  const parts: string[] = [];
  for (const team of teams) {
    const abbr = team.team?.abbreviation;
    if (!abbr) continue;

    const passing = team.leaders?.find((c) => c.name === 'passingYards')?.leaders?.[0];
    const rushing = team.leaders?.find((c) => c.name === 'rushingYards')?.leaders?.[0];

    const bits: string[] = [];
    if (passing?.athlete?.shortName) bits.push(`${passing.athlete.shortName} ${passing.displayValue}`);
    if (rushing?.athlete?.shortName) bits.push(`${rushing.athlete.shortName} ${rushing.displayValue}`);

    if (bits.length > 0) parts.push(`${abbr}: ${bits.join('; ')}`);
  }

  if (parts.length === 0) return null;

  return {
    headline: '',
    description: parts.join('. ') + '.',
    source: 'ESPN Box Score',
    isFallback: true,
  };
}

