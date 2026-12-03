import { NextResponse } from "next/server";
import postgres from "postgres";
import { createHash, timingSafeEqual } from "crypto";
import { todayPT, type GameScore } from "@/lib/scoreToday";

const sql = postgres(process.env.DATABASE_URL!, { ssl: "require" });

// ESPN blocks this server's IP, so the browser fetches the scoreboard and
// posts the completed scores here. Only requests carrying SCORE_KEY are accepted.

function keyMatches(given: string | null): boolean {
  const expected = process.env.SCORE_KEY;
  if (!expected || !given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function parseScores(body: unknown): Map<string, [number, number]> | null {
  const list = (body as { scores?: unknown })?.scores;
  if (!Array.isArray(list) || list.length > 500) return null;
  const scores = new Map<string, [number, number]>();
  for (const g of list as GameScore[]) {
    const ok =
      /^\d+$/.test(String(g?.homeId)) &&
      /^\d+$/.test(String(g?.awayId)) &&
      Number.isInteger(g?.homeScore) && g.homeScore >= 0 && g.homeScore < 300 &&
      Number.isInteger(g?.awayScore) && g.awayScore >= 0 && g.awayScore < 300;
    if (!ok) return null;
    scores.set(`${g.homeId}_${g.awayId}`, [g.homeScore, g.awayScore]);
  }
  return scores;
}

function calculateResult(
  pick: "home" | "away",
  dkHomeSpread: number,
  homeScore: number,
  awayScore: number
): "win" | "loss" | "push" {
  const threshold = -dkHomeSpread;
  const margin = homeScore - awayScore;
  if (pick === "home") {
    if (margin > threshold) return "win";
    if (margin === threshold) return "push";
    return "loss";
  } else {
    if (margin < threshold) return "win";
    if (margin === threshold) return "push";
    return "loss";
  }
}

// How far back the button will grade pending picks
const LOOKBACK_DAYS = 14;

function earliestDate(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - LOOKBACK_DAYS);
  return d.toISOString().slice(0, 10);
}

// Dates (today and the past LOOKBACK_DAYS) that still have ungraded picks
async function pendingDates(today: string): Promise<string[]> {
  const rows = await sql`
    SELECT DISTINCT to_char(date, 'YYYY-MM-DD') AS d
    FROM picks
    WHERE result IS NULL
      AND date BETWEEN ${earliestDate(today)} AND ${today}
    ORDER BY d
  `;
  return rows.map((r) => r.d as string);
}

export async function GET() {
  try {
    return NextResponse.json({ dates: await pendingDates(todayPT()) });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

type Pick = {
  id: number;
  home_display: string;
  away_display: string;
  home_espn_id: number | null;
  away_espn_id: number | null;
  dk_home_spread: number;
  pick: "home" | "away";
};

async function gradeDate(date: string, scores: Map<string, [number, number]>) {
  const picks = await sql<Pick[]>`
    SELECT id, home_display, away_display, home_espn_id, away_espn_id, dk_home_spread, pick
    FROM picks
    WHERE date = ${date} AND result IS NULL
    ORDER BY id
  `;

  let updated = 0;
  const unmatched: string[] = [];
  for (const pick of picks) {
    const homeId = pick.home_espn_id?.toString();
    const awayId = pick.away_espn_id?.toString();
    if (!homeId || !awayId) {
      unmatched.push(`${pick.home_display} vs ${pick.away_display} (no ESPN ID)`);
      continue;
    }

    let homeScore: number, awayScore: number;
    if (scores.has(`${homeId}_${awayId}`)) {
      [homeScore, awayScore] = scores.get(`${homeId}_${awayId}`)!;
    } else if (scores.has(`${awayId}_${homeId}`)) {
      [awayScore, homeScore] = scores.get(`${awayId}_${homeId}`)!;
    } else {
      // Not finished yet, or not on ESPN's board for this date
      unmatched.push(`${pick.home_display} vs ${pick.away_display}`);
      continue;
    }

    const result = calculateResult(pick.pick, pick.dk_home_spread, homeScore, awayScore);
    await sql`
      UPDATE picks
      SET home_final_score = ${homeScore}, away_final_score = ${awayScore}, result = ${result}
      WHERE id = ${pick.id}
    `;
    updated++;
  }
  return { date, total: picks.length, updated, unmatched };
}

export async function POST(req: Request) {
  if (!process.env.SCORE_KEY) {
    return NextResponse.json({ error: "SCORE_KEY is not configured on the server." }, { status: 500 });
  }
  if (!keyMatches(req.headers.get("x-score-key"))) {
    return NextResponse.json({ error: "Invalid scoring key." }, { status: 401 });
  }

  try {
    const today = todayPT();
    const earliest = earliestDate(today);
    const body = await req.json().catch(() => null);
    const days: unknown[] = Array.isArray(body?.days) ? body.days : [];
    if (days.length === 0 || days.length > LOOKBACK_DAYS + 1) {
      return NextResponse.json({ error: "Malformed scores payload." }, { status: 400 });
    }

    // Validate everything before touching the database
    const parsed: Array<{ date: string; scores: Map<string, [number, number]> }> = [];
    for (const day of days) {
      const date = (day as { date?: unknown })?.date;
      const scores = parseScores(day);
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !scores) {
        return NextResponse.json({ error: "Malformed scores payload." }, { status: 400 });
      }
      if (date < earliest || date > today) {
        return NextResponse.json(
          { error: `${date} is outside the last ${LOOKBACK_DAYS} days. Reload and try again.` },
          { status: 400 }
        );
      }
      parsed.push({ date, scores });
    }

    const graded = [];
    for (const { date, scores } of parsed) graded.push(await gradeDate(date, scores));

    const updated = graded.reduce((n, g) => n + g.updated, 0);
    const total = graded.reduce((n, g) => n + g.total, 0);
    const where = graded.length === 1 ? `for ${graded[0].date}` : `across ${graded.length} dates`;
    return NextResponse.json({
      message: total === 0 ? "No pending picks." : `Updated ${updated}/${total} picks ${where}.`,
      updated,
      total,
      dates: graded,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
