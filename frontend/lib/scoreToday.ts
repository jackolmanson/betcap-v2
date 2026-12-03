// Shared by the Score Today's Games buttons and /api/score-today.
// ESPN blocks requests from the server's IP, so the browser fetches the
// scoreboard and posts the final scores; the route accepts them only with
// the SCORE_KEY secret.

const ESPN_SCOREBOARD =
  "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard";

const KEY_STORAGE = "betcap-score-key";

export type GameScore = {
  homeId: string;
  awayId: string;
  homeScore: number;
  awayScore: number;
};

// Pacific Time date (fixed UTC-8, matching the pipeline)
export function todayPT(): string {
  const pt = new Date(Date.now() - 8 * 60 * 60 * 1000);
  return pt.toISOString().slice(0, 10);
}

async function fetchCompletedScores(dateStr: string): Promise<GameScore[]> {
  const yyyymmdd = dateStr.replace(/-/g, "");
  const res = await fetch(`${ESPN_SCOREBOARD}?dates=${yyyymmdd}&limit=200&groups=50`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`ESPN scoreboard returned ${res.status}`);
  const data = await res.json();

  const scores: GameScore[] = [];
  for (const event of data.events ?? []) {
    if (!event?.status?.type?.completed) continue;
    const competitors: Array<{ homeAway: string; id: string; score: string }> =
      event.competitions?.[0]?.competitors ?? [];
    if (competitors.length !== 2) continue;
    const home = competitors.find((c) => c.homeAway === "home");
    const away = competitors.find((c) => c.homeAway === "away");
    if (!home || !away) continue;
    const homeScore = parseInt(home.score);
    const awayScore = parseInt(away.score);
    if (Number.isNaN(homeScore) || Number.isNaN(awayScore)) continue;
    scores.push({ homeId: home.id, awayId: away.id, homeScore, awayScore });
  }
  return scores;
}

// Runs the whole flow in the browser and returns a status message for the UI.
// Grades every recent date that still has pending picks, not just today, so
// it also catches up when the nightly pipeline couldn't reach ESPN.
export async function scoreTodayFromBrowser(): Promise<string> {
  let key = localStorage.getItem(KEY_STORAGE);
  if (!key) {
    key = window.prompt("Enter the scoring key:")?.trim() || null;
    if (!key) return "Scoring cancelled.";
  }

  const pending = await fetch("/api/score-today", { cache: "no-store" })
    .then((r) => r.json())
    .catch(() => ({}));
  if (!Array.isArray(pending.dates)) {
    return pending.error ?? "Couldn't load pending dates.";
  }
  if (pending.dates.length === 0) return "No pending picks.";

  let days: Array<{ date: string; scores: GameScore[] }>;
  try {
    days = await Promise.all(
      (pending.dates as string[]).map(async (date) => ({
        date,
        scores: await fetchCompletedScores(date),
      }))
    );
  } catch (err) {
    return `Couldn't load ESPN scores: ${err instanceof Error ? err.message : String(err)}`;
  }

  const res = await fetch("/api/score-today", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Score-Key": key },
    body: JSON.stringify({ days }),
  });
  const data = await res.json().catch(() => ({}));

  if (res.status === 401) {
    localStorage.removeItem(KEY_STORAGE);
    return "Wrong scoring key. Click again to re-enter it.";
  }
  if (res.ok) localStorage.setItem(KEY_STORAGE, key);
  return data.message ?? data.error ?? `Request failed (${res.status}).`;
}
