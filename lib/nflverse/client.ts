import db from '../db';
import { ESPNScoreboardResponse } from '@/types';

// nflverse publishes the full NFL schedule with final scores as a public CSV,
// keyed by ESPN's own event ids. ESPN started returning 403 to our server, so
// schedule and score syncs read this instead. Scores land a few hours after a
// game ends (no live in-game updates).
const GAMES_CSV_URL = 'https://github.com/nflverse/nfldata/raw/master/data/games.csv';
const CACHE_MS = 2 * 60 * 1000;

// ESPN team ids, used if a team isn't already in our games table.
const ESPN_TEAMS: Record<string, { id: string; name: string }> = {
  ARI: { id: '22', name: 'Cardinals' }, ATL: { id: '1', name: 'Falcons' }, BAL: { id: '33', name: 'Ravens' },
  BUF: { id: '2', name: 'Bills' }, CAR: { id: '29', name: 'Panthers' }, CHI: { id: '3', name: 'Bears' },
  CIN: { id: '4', name: 'Bengals' }, CLE: { id: '5', name: 'Browns' }, DAL: { id: '6', name: 'Cowboys' },
  DEN: { id: '7', name: 'Broncos' }, DET: { id: '8', name: 'Lions' }, GB: { id: '9', name: 'Packers' },
  HOU: { id: '34', name: 'Texans' }, IND: { id: '11', name: 'Colts' }, JAX: { id: '30', name: 'Jaguars' },
  KC: { id: '12', name: 'Chiefs' }, LV: { id: '13', name: 'Raiders' }, LAC: { id: '24', name: 'Chargers' },
  LAR: { id: '14', name: 'Rams' }, MIA: { id: '15', name: 'Dolphins' }, MIN: { id: '16', name: 'Vikings' },
  NE: { id: '17', name: 'Patriots' }, NO: { id: '18', name: 'Saints' }, NYG: { id: '19', name: 'Giants' },
  NYJ: { id: '20', name: 'Jets' }, PHI: { id: '21', name: 'Eagles' }, PIT: { id: '23', name: 'Steelers' },
  SF: { id: '25', name: '49ers' }, SEA: { id: '26', name: 'Seahawks' }, TB: { id: '27', name: 'Buccaneers' },
  TEN: { id: '10', name: 'Titans' }, WSH: { id: '28', name: 'Commanders' },
};
// nflverse abbreviations that differ from ESPN's.
const TO_ESPN_ABBR: Record<string, string> = { LA: 'LAR', WAS: 'WSH' };

// nflverse playoff rounds -> ESPN season type 3 week numbers (week 4 is the Pro Bowl bye).
const PLAYOFF_WEEK: Record<string, number> = { WC: 1, DIV: 2, CON: 3, SB: 5 };

interface Row {
  season: number;
  seasonType: number;
  week: number;
  espnId: string;
  kickoff: Date;
  away: string;
  home: string;
  awayScore: number | null;
  homeScore: number | null;
}

let cache: { at: number; rows: Row[] } | null = null;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Kickoff times in the CSV are US Eastern; work out the UTC instant.
function easternToDate(day: string, time: string): Date {
  const guess = new Date(`${day}T${time || '13:00'}:00Z`);
  const eastern = new Date(guess.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() + (utc.getTime() - eastern.getTime()));
}

async function loadRows(noCache: boolean): Promise<Row[]> {
  if (!noCache && cache && Date.now() - cache.at < CACHE_MS) return cache.rows;

  const response = await fetch(GAMES_CSV_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`nflverse schedule error: ${response.status} ${response.statusText}`);

  const [header = [], ...lines] = parseCsv(await response.text());
  const col = (name: string) => header.indexOf(name);
  const c = {
    season: col('season'), type: col('game_type'), week: col('week'), day: col('gameday'), time: col('gametime'),
    away: col('away_team'), awayScore: col('away_score'), home: col('home_team'), homeScore: col('home_score'), espn: col('espn'),
  };

  const latestSeason = Math.max(...lines.map((l) => Number(l[c.season]) || 0));
  const rows: Row[] = [];
  for (const l of lines) {
    const get = (i: number) => l[i] ?? '';
    if (Number(get(c.season)) !== latestSeason || !get(c.espn)) continue;
    const type = get(c.type);
    const away = get(c.away);
    const home = get(c.home);
    rows.push({
      season: latestSeason,
      seasonType: type === 'REG' ? 2 : 3,
      week: type === 'REG' ? Number(get(c.week)) : PLAYOFF_WEEK[type] ?? Number(get(c.week)),
      espnId: get(c.espn),
      kickoff: easternToDate(get(c.day), get(c.time)),
      away: TO_ESPN_ABBR[away] ?? away,
      home: TO_ESPN_ABBR[home] ?? home,
      awayScore: get(c.awayScore) === '' ? null : Number(get(c.awayScore)),
      homeScore: get(c.homeScore) === '' ? null : Number(get(c.homeScore)),
    });
  }
  rows.sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime());
  cache = { at: Date.now(), rows };
  return rows;
}

// Reuse the team id/name/logo already stored from earlier syncs so nothing
// about existing games (or picks made on them) changes.
function teamInfo(abbr: string): { id: string; name: string; abbreviation: string; logo: string } {
  const known = db.prepare(`
    SELECT home_team_id AS id, home_team_name AS name, home_team_logo AS logo FROM games WHERE home_team_abbreviation = ?
    UNION ALL
    SELECT away_team_id, away_team_name, away_team_logo FROM games WHERE away_team_abbreviation = ?
    LIMIT 1
  `).get(abbr, abbr) as { id: string; name: string; logo: string | null } | undefined;
  const fallback = ESPN_TEAMS[abbr] ?? { id: abbr, name: abbr };
  return {
    id: known?.id ?? fallback.id,
    name: known?.name ?? fallback.name,
    abbreviation: abbr,
    logo: known?.logo ?? `https://a.espncdn.com/i/teamlogos/nfl/500/${abbr.toLowerCase()}.png`,
  };
}

function toEvent(r: Row) {
  const final = r.awayScore !== null && r.homeScore !== null;
  const started = r.kickoff.getTime() <= Date.now();
  const competitor = (side: 'home' | 'away') => {
    const score = side === 'home' ? r.homeScore : r.awayScore;
    const other = side === 'home' ? r.awayScore : r.homeScore;
    return {
      homeAway: side,
      team: teamInfo(side === 'home' ? r.home : r.away),
      score: score === null ? '0' : String(score),
      winner: final ? (score as number) > (other as number) : false,
    };
  };
  return {
    id: r.espnId,
    date: r.kickoff.toISOString(),
    status: { type: { completed: final, state: final ? 'post' : started ? 'in' : 'pre' } },
    competitions: [{ competitors: [competitor('home'), competitor('away')] }],
  };
}

// The week whose games are still to be played (or the last week once the season is over).
function currentRow(rows: Row[]): Row | undefined {
  return rows.find((r) => r.awayScore === null || r.homeScore === null) ?? rows[rows.length - 1];
}

function sameWeek(a: { seasonType: number; week: number }, b: { seasonType: number; week: number }) {
  return a.seasonType === b.seasonType && a.week === b.week;
}

export class NflverseClient {
  async getScoreboard(seasonType: number, week: number, noCache: boolean = false): Promise<ESPNScoreboardResponse> {
    const rows = await loadRows(noCache);
    const games = rows.filter((r) => sameWeek(r, { seasonType, week }));
    return {
      leagues: [{ season: { year: rows[0]?.season ?? new Date().getFullYear(), type: seasonType } }],
      week: { number: week },
      events: games.map(toEvent),
    } as unknown as ESPNScoreboardResponse;
  }

  async getCurrentWeek(noCache: boolean = false): Promise<{ seasonType: number; week: number; year: number }> {
    const rows = await loadRows(noCache);
    const r = currentRow(rows);
    if (!r) return { seasonType: 2, week: 1, year: new Date().getFullYear() };
    return { seasonType: r.seasonType, week: r.week, year: r.season };
  }

  // The current week plus the week before it, so a game whose final score
  // only just landed (e.g. Monday night) still gets scored after the
  // current week has moved on.
  async getSyncWeeks(noCache: boolean = false): Promise<Array<{ seasonType: number; week: number; year: number }>> {
    const rows = await loadRows(noCache);
    const current = currentRow(rows);
    if (!current) return [];
    const idx = rows.indexOf(current);
    const previous = [...rows.slice(0, idx)].reverse().find((r) => !sameWeek(r, current));
    const weeks = previous ? [previous, current] : [current];
    return weeks.map((r) => ({ seasonType: r.seasonType, week: r.week, year: r.season }));
  }
}

export const nflverseClient = new NflverseClient();
