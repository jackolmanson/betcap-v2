"""
Run each morning to record results for the previous day's picks.

Usage:
    python3 record_results.py             # records yesterday
    python3 record_results.py 2026-03-12  # records a specific date
"""
import sys
import requests
from datetime import date, timedelta

import db

# ESPN serves the same scoreboard from both hosts. Its CDN started returning
# 403 to Railway's IPs in Dec 2026, so try each host before giving up.
ESPN_SCOREBOARD_URLS = [
    "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard",
    "https://site.web.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard",
]
ESPN_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    ),
    "Accept": "application/json",
}


def _get_scoreboard_json(params: dict) -> dict:
    """Fetch the scoreboard from the first ESPN host that answers; raise the last error if none do."""
    last_err = None
    for url in ESPN_SCOREBOARD_URLS:
        try:
            resp = requests.get(url, params=params, headers=ESPN_HEADERS, timeout=30)
            resp.raise_for_status()
            return resp.json()
        except (requests.RequestException, ValueError) as err:
            print(f"  ESPN host failed ({url.split('/')[2]}): {err}")
            last_err = err
    raise last_err


# ESPN statuses meaning the game will not be played on its scheduled date.
CALLED_OFF_STATUSES = {"STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_CANCELLED"}


def fetch_scoreboard(game_date: str) -> tuple:
    """
    Returns (scores, called_off) for game_date (YYYY-MM-DD):
      scores:     {(home_espn_id, away_espn_id): (home_score, away_score)} for completed games
      called_off: {(home_espn_id, away_espn_id)} for postponed or cancelled games
    """
    date_str = game_date.replace("-", "")  # ESPN wants YYYYMMDD
    data = _get_scoreboard_json({"dates": date_str, "limit": 200, "groups": 50})

    scores = {}
    called_off = set()
    for event in data.get("events", []):
        comp = event.get("competitions", [{}])[0]
        status = event.get("status", {}).get("type", {})

        competitors = comp.get("competitors", [])
        if len(competitors) != 2:
            continue

        home = next((c for c in competitors if c.get("homeAway") == "home"), None)
        away = next((c for c in competitors if c.get("homeAway") == "away"), None)
        if not home or not away:
            continue

        try:
            key = (int(home["id"]), int(away["id"]))
        except (KeyError, ValueError):
            continue

        if status.get("name") in CALLED_OFF_STATUSES:
            called_off.add(key)
            continue

        # Skip games that haven't finished
        if not status.get("completed", False):
            continue

        try:
            scores[key] = (int(home["score"]), int(away["score"]))
        except (KeyError, ValueError):
            continue

    return scores, called_off


def fetch_scores(game_date: str) -> dict:
    """Returns {(home_espn_id, away_espn_id): (home_score, away_score)} for completed games."""
    return fetch_scoreboard(game_date)[0]


def calculate_result(pick: dict, home_score: int, away_score: int) -> str:
    """
    Determine win/loss/push for a pick given final scores.

    Coverage logic:
      margin = home_score - away_score
      threshold = -dk_home_spread  (e.g. dk=-5.5 → threshold=5.5)
      home covers if margin > threshold
      away covers if margin < threshold
      push      if margin == threshold
    """
    threshold = -pick["dk_home_spread"]
    margin = home_score - away_score

    if pick["pick"] == "home":
        if margin > threshold:
            return "win"
        elif margin == threshold:
            return "push"
        else:
            return "loss"
    else:
        if margin < threshold:
            return "win"
        elif margin == threshold:
            return "push"
        else:
            return "loss"


def _espn_date_for_pick(pick: dict, fallback_date: str) -> str:
    """Return the ESPN query date for a pick — uses game_time if available."""
    gt = pick.get("game_time")
    if gt:
        from datetime import timezone, timedelta
        PT = timezone(timedelta(hours=-8))  # Pacific Time — most conservative for date boundaries
        return gt.astimezone(PT).date().isoformat()
    # pick["date"] may be a datetime.date object from psycopg2
    d = pick.get("date") or fallback_date
    return d.isoformat() if hasattr(d, "isoformat") else str(d)


def record_results(game_date: str = None):
    """
    Score results for pending picks.
    - No arg: processes ALL pending picks whose game date is in the past.
    - With date arg: processes only picks stored under that DB date.
    """
    db.run_migrations()

    if game_date:
        picks = db.get_picks(game_date)
        # Filter to only unresolved picks
        picks = [p for p in picks if not p.get("result")]
        if not picks:
            print(f"\nNo pending picks for {game_date}.")
            return
    else:
        picks = db.get_pending_picks()
        if not picks:
            print("\nNo pending picks to score.")
            return

    # Group picks by their actual ESPN query date
    by_espn_date: dict[str, list] = {}
    for pick in picks:
        espn_date = _espn_date_for_pick(pick, pick.get("date", game_date))
        by_espn_date.setdefault(espn_date, []).append(pick)

    total_updated = 0
    total_picks = len(picks)
    failed_dates = []

    for espn_date, date_picks in sorted(by_espn_date.items()):
        print(f"\n=== Recording results for {espn_date} ({len(date_picks)} picks) ===\n")

        try:
            scores, called_off = fetch_scoreboard(espn_date)
        except Exception as err:
            # Keep grading other dates; the picks stay pending for the next run
            print(f"Could not fetch ESPN scores for {espn_date}: {err}")
            failed_dates.append(espn_date)
            continue

        # For picks with no game_time, the stored date may be off by one day.
        # Also fetch the next day's scores and merge them in.
        if any(not p.get("game_time") for p in date_picks):
            from datetime import datetime as dt, timedelta
            next_date = (dt.strptime(espn_date, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")
            try:
                next_scores, next_called_off = fetch_scoreboard(next_date)
                for k, v in next_scores.items():
                    if k not in scores:
                        scores[k] = v
                called_off |= next_called_off
            except Exception:
                pass

        print(f"ESPN: {len(scores)} completed games\n")

        unmatched = []
        removed = []
        for pick in date_picks:
            home_id = pick.get("home_espn_id")
            away_id = pick.get("away_espn_id")

            if not home_id or not away_id:
                unmatched.append(f"{pick['home_display']} vs {pick['away_display']} (no ESPN ID)")
                continue

            key = (home_id, away_id)
            flipped = (away_id, home_id)
            if key in scores:
                home_score, away_score = scores[key]
            elif flipped in scores:
                # ESPN home/away designation is reversed vs Odds API — swap scores
                away_score, home_score = scores[flipped]
            elif key in called_off or flipped in called_off:
                # Postponed/cancelled: the pick can never be graded. If the game is
                # rescheduled, the daily run makes a fresh pick under the new date.
                db.delete_pick(pick["id"])
                removed.append(f"{pick['home_display']} vs {pick['away_display']}")
                continue
            else:
                unmatched.append(f"{pick['home_display']} vs {pick['away_display']}")
                continue
            result = calculate_result(pick, home_score, away_score)
            db.update_pick_result(pick["id"], home_score, away_score, result)
            total_updated += 1

            pick_team = pick["home_display"] if pick["pick"] == "home" else pick["away_display"]
            icon = "✓" if result == "win" else ("✗" if result == "loss" else "~")
            print(
                f"{icon} {pick['home_display']} {home_score}-{away_score} {pick['away_display']}"
                f"  |  PICK: {pick_team}  |  {result.upper()}"
            )

        if removed:
            print(f"\nRemoved postponed/cancelled ({len(removed)}):")
            for m in removed:
                print(f"  {m}")

        if unmatched:
            print(f"\nCould not match ({len(unmatched)}):")
            for m in unmatched:
                print(f"  {m}")

    print(f"\nTotal updated: {total_updated}/{total_picks} picks")

    if failed_dates:
        # Fail the run so the Railway cron shows it crashed
        raise RuntimeError(f"ESPN scoreboard unavailable for: {', '.join(failed_dates)}")


if __name__ == "__main__":
    date_arg = sys.argv[1] if len(sys.argv) > 1 else None
    record_results(date_arg)
