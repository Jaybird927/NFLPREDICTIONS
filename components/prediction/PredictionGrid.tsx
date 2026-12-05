'use client';

import { useState, useEffect } from 'react';
import { Game, User, Prediction } from '@/types';
import { PredictionCell } from './PredictionCell';
import { useLiveScores } from './useLiveScores';
import { ESPN_SUMMARY_URL, recapFromSummary } from '@/lib/espn/recap';
import { formatGameTime, isGameLocked } from '@/lib/utils/date';

interface PredictionGridProps {
  games: Game[];
  users: User[];
  predictions: Prediction[];
  onSave: (predictions: Array<{ userId: number; gameId: number; predictedWinnerTeamId: string | null }>) => Promise<void>;
  isAdmin: boolean;
  onRequestAuth: () => void;
  authToken?: string;
  restrictToUser?: number;
  passInfo?: { fifteenMinUnused: number; designatedGameId: number | null; activeGameId: number | null; usedFifteenGameIds: number[]; correctionUnused: number; correctionUsedGameIds: number[] };
  selectingPass?: boolean;
  onPassUpdate?: () => void;
  currentUserId?: number;
}

export function PredictionGrid({ games, users, predictions, onSave, isAdmin, onRequestAuth, authToken, restrictToUser, passInfo, selectingPass, onPassUpdate, currentUserId }: PredictionGridProps) {
  // Filter users if restrictToUser is set
  const displayUsers = restrictToUser ? users.filter(u => u.id === restrictToUser) : users;
  // Build a map for quick lookup: "userId-gameId" -> prediction
  const predictionMap = new Map<string, Prediction>();
  predictions.forEach((pred) => {
    predictionMap.set(`${pred.userId}-${pred.gameId}`, pred);
  });

  // State for current selections
  const [selections, setSelections] = useState<Map<string, string | null>>(new Map());
  const [isSaving, setIsSaving] = useState(false);
  const liveScores = useLiveScores(games);

  // State for expanded "why did they win" recaps, keyed by game id
  const [recaps, setRecaps] = useState<Map<number, { loading: boolean; text: string | null; source?: string }>>(new Map());

  const toggleRecap = async (gameId: number, espnEventId: string) => {
    const existing = recaps.get(gameId);
    if (existing) {
      // Already open or loading - collapse it
      setRecaps((prev) => {
        const next = new Map(prev);
        next.delete(gameId);
        return next;
      });
      return;
    }

    setRecaps((prev) => new Map(prev).set(gameId, { loading: true, text: null }));

    try {
      // Fetched from the browser: ESPN blocks our server but not browsers.
      const res = await fetch(`${ESPN_SUMMARY_URL}?event=${encodeURIComponent(espnEventId)}`);
      const recap = res.ok ? recapFromSummary(await res.json()) : null;
      setRecaps((prev) =>
        new Map(prev).set(gameId, {
          loading: false,
          text: recap?.description || 'No recap available for this game yet.',
          source: recap?.source,
        })
      );
    } catch (error) {
      console.error('Failed to load recap:', error);
      setRecaps((prev) => new Map(prev).set(gameId, { loading: false, text: 'Failed to load recap.' }));
    }
  };

  // Sync selections with predictions when they change
  useEffect(() => {
    const map = new Map<string, string | null>();
    predictions.forEach((pred) => {
      map.set(`${pred.userId}-${pred.gameId}`, pred.predictedWinnerTeamId);
    });
    setSelections(map);
  }, [predictions]);

  const handleCellChange = async (userId: number, gameId: number, teamId: string | null, isLocked: boolean, inGrace: boolean = false) => {
    if (isLocked && !isAdmin && !inGrace) {
      if (restrictToUser) {
        alert('This game has already started. Picks are locked.');
        return;
      }
      onRequestAuth();
      return;
    }

    const key = `${userId}-${gameId}`;

    // Optimistically update UI
    setSelections((prev) => {
      const next = new Map(prev);
      next.set(key, teamId);
      return next;
    });

    // Auto-save immediately
    setIsSaving(true);
    try {
      await onSave([{
        userId,
        gameId,
        predictedWinnerTeamId: teamId,
      }]);
    } catch (error) {
      console.error('Failed to save prediction:', error);
      alert('Failed to save prediction. Please try again.');
      // Revert optimistic update on error
      setSelections((prev) => {
        const next = new Map(prev);
        const prediction = predictionMap.get(key);
        if (prediction) {
          next.set(key, prediction.predictedWinnerTeamId);
        } else {
          next.delete(key);
        }
        return next;
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (games.length === 0) {
    return (
      <div className="text-center py-8 text-gray-500">
        No games available for this week
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-white border border-gray-300 px-4 py-2 text-left font-semibold text-sm">
                Game
              </th>
              {displayUsers.map((user) => (
                <th
                  key={user.id}
                  className="border border-gray-300 px-2 py-2 text-center font-semibold text-sm"
                >
                  {currentUserId && user.id === currentUserId ? <strong>You</strong> : user.displayName}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {games.map((game) => {
              const locked = isGameLocked(game.gameDate);
              const now = Date.now();
              const msSinceStart = now - new Date(game.gameDate).getTime();
              const isDesignated = passInfo?.designatedGameId === game.id;
              const isActivePassGame = passInfo?.activeGameId === game.id;
              const inGraceWindow = locked && msSinceStart <= 15 * 60 * 1000 && isActivePassGame;
              const isEffectivelyLocked = locked && !inGraceWindow;

              const usedFifteenMin = passInfo?.usedFifteenGameIds?.includes(game.id) ?? false;
              const usedCorrection = passInfo?.correctionUsedGameIds?.includes(game.id) ?? false;
              const isYellow = usedFifteenMin || usedCorrection || isDesignated;
              // A final game with no winner is a tie, which doesn't count for anyone
              const isTie = game.gameStatus === 'final' && !game.winnerTeamId;
              const rowBg = isTie ? 'bg-blue-50' : isYellow ? 'bg-yellow-50' : locked ? 'bg-gray-50' : '';
              const stickyBg = isTie ? 'bg-blue-50' : isYellow ? 'bg-yellow-50' : 'bg-white';

              const handleDesignate = async () => {
                if (!authToken) return;
                await fetch('/api/passes/designate', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
                  body: JSON.stringify({ gameId: game.id }),
                });
                onPassUpdate?.();
              };

              return (
                <tr key={game.id} className={rowBg}>
                  <td className={`sticky left-0 z-10 border border-gray-300 px-4 py-2 text-sm ${stickyBg}`}>
                    <div className="flex flex-col">
                      <div className="font-medium">
                        {game.awayTeam.abbreviation} @ {game.homeTeam.abbreviation}
                      </div>
                      <div className="text-xs text-gray-500">
                        {formatGameTime(game.gameDate)}
                      </div>
                      {selectingPass && !locked && (
                        <button
                          onClick={handleDesignate}
                          className="mt-1 text-xs bg-yellow-400 hover:bg-yellow-500 text-yellow-900 font-semibold px-2 py-0.5 rounded"
                        >
                          Select this game
                        </button>
                      )}
                      {inGraceWindow && (
                        <div className="text-xs text-yellow-600 font-semibold">⏱ 15-min window open!</div>
                      )}
                      {usedFifteenMin && !inGraceWindow && (
                        <div className="text-xs text-yellow-600 font-semibold">⏱ 15-min pass used</div>
                      )}
                      {usedCorrection && (
                        <div className="text-xs text-yellow-600 font-semibold">✏️ Correction applied</div>
                      )}
                      {(() => {
                        // Live score from ESPN (via the browser) until our own sync has the final.
                        const live = game.gameStatus === 'final'
                          ? undefined
                          : liveScores.get(game.espnEventId) ??
                            (game.gameStatus === 'in_progress'
                              ? { state: 'in' as const, awayScore: game.awayScore, homeScore: game.homeScore, detail: '' }
                              : undefined);
                        if (!live || live.state === 'pre') return null;
                        return (
                          <div className="text-xs font-semibold mt-1">
                            {live.state === 'in' && (
                              <span className="mr-1 inline-flex items-center gap-1 text-red-600">
                                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-red-600" />
                                LIVE
                              </span>
                            )}
                            {game.awayTeam.abbreviation} {live.awayScore} - {live.homeScore}{' '}
                            {game.homeTeam.abbreviation}
                            <span className="ml-1 font-normal text-gray-600">
                              {live.state === 'post' ? '(F) · points update soon' : live.detail}
                            </span>
                          </div>
                        );
                      })()}
                      {game.gameStatus === 'final' && (
                        <div className="text-xs font-semibold mt-1">
                          {game.awayTeam.abbreviation} {game.awayScore} - {game.homeScore}{' '}
                          {game.homeTeam.abbreviation}
                          {game.gameStatus === 'final' && (
                            <span className="ml-1 text-gray-600">(F)</span>
                          )}
                          {isTie && (
                            <span className="ml-1 text-blue-700">TIE</span>
                          )}
                        </div>
                      )}
                      {game.gameStatus === 'final' && (
                        <>
                          <button
                            onClick={() => toggleRecap(game.id, game.espnEventId)}
                            className="mt-1 text-xs text-blue-600 hover:underline text-left w-fit"
                          >
                            {recaps.has(game.id) ? 'Hide why ▲' : 'Why? ▼'}
                          </button>
                          {recaps.has(game.id) && (
                            <div className="mt-1 text-xs text-gray-600 max-w-xs whitespace-normal">
                              {recaps.get(game.id)!.loading ? (
                                'Loading...'
                              ) : (
                                <>
                                  {recaps.get(game.id)!.text}
                                  {recaps.get(game.id)!.source && (
                                    <span className="text-gray-400"> — {recaps.get(game.id)!.source}</span>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                  {displayUsers.map((user) => {
                    const key = `${user.id}-${game.id}`;
                    const prediction = predictionMap.get(key);
                    const selectedTeamId = selections.get(key) || null;

                    return (
                      <td key={key} className="border border-gray-300 px-2 py-2 text-center">
                        <div className="flex flex-col items-center gap-0.5">
                          <PredictionCell
                            homeTeam={game.homeTeam}
                            awayTeam={game.awayTeam}
                            selectedTeamId={selectedTeamId}
                            isLocked={isEffectivelyLocked}
                            isCorrect={prediction?.isCorrect}
                            winnerTeamId={game.winnerTeamId}
                            isTie={isTie}
                            onChange={(teamId) => handleCellChange(user.id, game.id, teamId, locked, inGraceWindow)}
                          />
                          {inGraceWindow && restrictToUser === user.id && (
                            <span className="text-xs text-yellow-700 font-semibold">⏱ 15-min pass</span>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {isSaving && (
        <div className="flex justify-center">
          <p className="text-sm text-blue-600 font-semibold">
            💾 Saving...
          </p>
        </div>
      )}
    </div>
  );
}
