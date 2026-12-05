// Runs once when the server starts. Keeps scores synced without anyone
// pressing "Sync Scores Now": every minute while a game is on (or just
// ended), otherwise once an hour.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const { default: db } = await import('./lib/db');
  const { syncCurrentWeek } = await import('./lib/services/game.service');

  const TICK_MS = 60 * 1000;
  const IDLE_SYNC_MS = 60 * 60 * 1000;
  let lastSync = 0;
  let running = false;

  const gameIsOn = () => {
    // Kicked off in the last 6 hours and not final yet.
    const row = db.prepare(`
      SELECT 1 FROM games
      WHERE game_status != 'final'
        AND datetime(game_date) <= datetime('now')
        AND datetime(game_date) >= datetime('now', '-6 hours')
      LIMIT 1
    `).get();
    return !!row;
  };

  setInterval(async () => {
    if (running) return;
    if (!gameIsOn() && Date.now() - lastSync < IDLE_SYNC_MS) return;
    running = true;
    try {
      const result = await syncCurrentWeek(true);
      lastSync = Date.now();
      if (result.errors.length) console.error('Auto score sync errors:', result.errors);
    } catch (error) {
      console.error('Auto score sync failed:', error);
    } finally {
      running = false;
    }
  }, TICK_MS);
}
