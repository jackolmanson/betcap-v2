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

export async function POST(req: Request) {
  if (!process.env.SCORE_KEY) {
    return NextResponse.json({ error: "SCORE_KEY is not configured on the server." }, { status: 500 });
  }
  if (!keyMatches(req.headers.get("x-score-key"))) {
    return NextResponse.json({ error: "Invalid scoring key." }, { status: 401 });
  }

  try {
    const today = todayPT();
    const body = await req.json().catch(() => null);
    if (body?.date !== today) {
      return NextResponse.json(
        { error: `Scores are for ${body?.date ?? "an unknown date"}, but today is ${today}. Reload and try again.` },
        { status: 400 }
      );
    }
    const scores = parseScores(body);
    if (!scores) {
      return NextResponse.json({ error: "Malformed scores payload." }, { status: 400 });
    }

    // Fetch today's unscored picks
    const picks = await sql`
      SELECT id, home_display, away_display,
             home_espn_id, away_espn_id,
             dk_home_spread, dk_away_spread,
             pick, game_time
      FROM picks
      WHERE date = ${today}
        AND result IS NULL
      ORDER BY id
    `;

    if (picks.length === 0) {
      return NextResponse.json({ message: "No pending picks for today.", updated: 0, results: [] });
    }

    const results: Array<{ matchup: string; pick: string; result: string }> = [];
    let updated = 0;
    const unmatched: string[] = [];

    for (const pick of picks) {
      const homeId = pick.home_espn_id?.toString();
      const awayId = pick.away_espn_id?.toString();

      if (!homeId || !awayId) {
        unmatched.push(`${pick.home_display} vs ${pick.away_display} (no ESPN ID)`);
        continue;
      }

      const key = `${homeId}_${awayId}`;
      const flipped = `${awayId}_${homeId}`;

      let homeScore: number, awayScore: number;
      if (scores.has(key)) {
        [homeScore, awayScore] = scores.get(key)!;
      } else if (scores.has(flipped)) {
        [awayScore, homeScore] = scores.get(flipped)!;
      } else {
        unmatched.push(`${pick.home_display} vs ${pick.away_display}`);
        continue;
      }

      const result = calculateResult(pick.pick, pick.dk_home_spread, homeScore, awayScore);
      await sql`
        UPDATE picks
        SET home_final_score = ${homeScore}, away_final_score = ${awayScore}, result = ${result}
        WHERE id = ${pick.id}
      `;

      const pickedTeam = pick.pick === "home" ? pick.home_display : pick.away_display;
      results.push({ matchup: `${pick.home_display} ${homeScore}-${awayScore} ${pick.away_display}`, pick: pickedTeam, result });
      updated++;
    }

    return NextResponse.json({
      message: `Updated ${updated}/${picks.length} picks for ${today}.`,
      updated,
      total: picks.length,
      results,
      unmatched,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
