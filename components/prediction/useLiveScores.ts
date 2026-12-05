'use client';

import { useEffect, useState } from 'react';
import { Game } from '@/types';

// ESPN blocks our server, but its public scoreboard still answers browsers
// (it sends Access-Control-Allow-Origin: *). So live scores are fetched
// straight from each viewer's browser while a game is on. These are display
// only: official scoring still comes from the server sync once the final
// score is published.
const SCOREBOARD_URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const POLL_MS = 30 * 1000;

export interface LiveScore {
  homeScore: number;
  awayScore: number;
  state: 'pre' | 'in' | 'post';
  detail: string; // e.g. "Q3 4:12", "Halftime", "Final"
}

interface ScoreboardEvent {
  id: string;
  status?: { type?: { state?: string; shortDetail?: string } };
  competitions?: Array<{ competitors?: Array<{ homeAway: string; score?: string }> }>;
}

export function useLiveScores(games: Game[]): Map<string, LiveScore> {
  const [scores, setScores] = useState<Map<string, LiveScore>>(new Map());

  // Only poll while some game has kicked off but isn't final on our side yet.
  const watching = games.some(
    (g) => g.gameStatus !== 'final' && new Date(g.gameDate).getTime() <= Date.now()
  );

  useEffect(() => {
    if (!watching) return;
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch(SCOREBOARD_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { events?: ScoreboardEvent[] };
        const next = new Map<string, LiveScore>();
        for (const e of data.events ?? []) {
          const teams = e.competitions?.[0]?.competitors ?? [];
          const home = teams.find((t) => t.homeAway === 'home');
          const away = teams.find((t) => t.homeAway === 'away');
          const state = e.status?.type?.state;
          if (!home || !away || (state !== 'pre' && state !== 'in' && state !== 'post')) continue;
          next.set(e.id, {
            homeScore: Number(home.score ?? 0),
            awayScore: Number(away.score ?? 0),
            state,
            detail: e.status?.type?.shortDetail ?? '',
          });
        }
        if (!cancelled) setScores(next);
      } catch {
        // Live scores are a nice-to-have; keep showing what we have.
      }
    };

    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [watching]);

  return scores;
}
