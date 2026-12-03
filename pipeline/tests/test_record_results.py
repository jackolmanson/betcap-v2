"""
Unit tests for record_results.py — calculate_result and fetch_scores parsing.
"""
import pytest
from unittest.mock import patch, MagicMock

from record_results import calculate_result, fetch_scores


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def pick(side, dk_home_spread):
    return {"pick": side, "dk_home_spread": dk_home_spread}


# ---------------------------------------------------------------------------
# calculate_result — home pick
# ---------------------------------------------------------------------------

class TestCalculateResultHomePick:

    def test_home_covers_favored(self):
        """Home -5.5, wins by 7 → win."""
        assert calculate_result(pick("home", -5.5), 75, 68) == "win"

    def test_home_fails_to_cover_favored(self):
        """Home -5.5, wins by only 4 → loss."""
        assert calculate_result(pick("home", -5.5), 75, 71) == "loss"

    def test_home_push_favored(self):
        """Home -3, wins by exactly 3 → push."""
        assert calculate_result(pick("home", -3.0), 73, 70) == "push"

    def test_home_covers_underdog(self):
        """Home +3.5 (underdog), loses by only 2 → win (covered +3.5)."""
        assert calculate_result(pick("home", 3.5), 68, 70) == "win"

    def test_home_underdog_loses_badly(self):
        """Home +3.5, loses by 6 → loss."""
        assert calculate_result(pick("home", 3.5), 64, 70) == "loss"

    def test_home_underdog_wins_outright(self):
        """Home +3.5, wins outright → win."""
        assert calculate_result(pick("home", 3.5), 72, 68) == "win"

    def test_home_pick_em_wins(self):
        """Pick-em (0), home wins → win."""
        assert calculate_result(pick("home", 0.0), 70, 68) == "win"

    def test_home_pick_em_loses(self):
        """Pick-em (0), home loses → loss."""
        assert calculate_result(pick("home", 0.0), 68, 70) == "loss"

    def test_home_pick_em_tie_is_push(self):
        """Pick-em (0), tied → push (OT in NCAAB is very rare but spread of 0 can push)."""
        assert calculate_result(pick("home", 0.0), 70, 70) == "push"

    def test_home_wins_by_exactly_spread(self):
        """Home -7, wins by exactly 7 → push."""
        assert calculate_result(pick("home", -7.0), 77, 70) == "push"

    def test_large_home_favorite_covers(self):
        """Home -20.5, wins by 25 → win."""
        assert calculate_result(pick("home", -20.5), 90, 65) == "win"

    def test_large_home_favorite_fails(self):
        """Home -20.5, wins by only 15 → loss."""
        assert calculate_result(pick("home", -20.5), 80, 65) == "loss"


# ---------------------------------------------------------------------------
# calculate_result — away pick
# ---------------------------------------------------------------------------

class TestCalculateResultAwayPick:

    def test_away_covers_as_underdog(self):
        """Away +5.5, home wins by only 4 → away wins (covered +5.5)."""
        assert calculate_result(pick("away", -5.5), 75, 71) == "win"

    def test_away_fails_to_cover_as_underdog(self):
        """Away +5.5, home wins by 7 → away loses."""
        assert calculate_result(pick("away", -5.5), 75, 68) == "loss"

    def test_away_wins_outright_as_underdog(self):
        """Away +5.5, away wins outright → win."""
        assert calculate_result(pick("away", -5.5), 68, 75) == "win"

    def test_away_push(self):
        """Away +3, home wins by exactly 3 → push."""
        assert calculate_result(pick("away", -3.0), 73, 70) == "push"

    def test_away_covers_as_favorite(self):
        """Away -3.5 (away favored, dk_home=+3.5), away wins by 6 → win."""
        assert calculate_result(pick("away", 3.5), 68, 74) == "win"

    def test_away_favorite_fails_to_cover(self):
        """Away -3.5 (dk_home=+3.5), away wins by only 2 → loss."""
        assert calculate_result(pick("away", 3.5), 70, 72) == "loss"

    def test_away_pick_em_wins(self):
        """Pick-em, away wins → win."""
        assert calculate_result(pick("away", 0.0), 68, 70) == "win"

    def test_away_pick_em_loses(self):
        """Pick-em, away loses → loss."""
        assert calculate_result(pick("away", 0.0), 70, 68) == "loss"


# ---------------------------------------------------------------------------
# Symmetry: a pick can't be both a win and a loss
# ---------------------------------------------------------------------------

class TestResultSymmetry:

    def test_one_side_wins_other_loses(self):
        """For any non-push result, exactly one side wins."""
        home_result = calculate_result(pick("home", -5.5), 75, 68)
        away_result = calculate_result(pick("away", -5.5), 75, 68)
        results = {home_result, away_result}
        assert results == {"win", "loss"}

    def test_push_is_symmetric(self):
        """A push is a push for both sides."""
        home_result = calculate_result(pick("home", -3.0), 73, 70)
        away_result = calculate_result(pick("away", -3.0), 73, 70)
        assert home_result == "push"
        assert away_result == "push"

    def test_symmetry_away_favored(self):
        home_result = calculate_result(pick("home", 4.5), 68, 74)
        away_result = calculate_result(pick("away", 4.5), 68, 74)
        results = {home_result, away_result}
        assert results == {"win", "loss"}


# ---------------------------------------------------------------------------
# fetch_scores — ESPN response parsing
# ---------------------------------------------------------------------------

class TestFetchScores:

    def _mock_event(self, home_id, away_id, home_score, away_score, completed=True):
        return {
            "status": {"type": {"completed": completed}},
            "competitions": [{
                "competitors": [
                    {"homeAway": "home", "id": str(home_id), "score": str(home_score)},
                    {"homeAway": "away", "id": str(away_id), "score": str(away_score)},
                ]
            }]
        }

    def _mock_response(self, events):
        mock = MagicMock()
        mock.json.return_value = {"events": events}
        return mock

    def test_parses_completed_game(self):
        event = self._mock_event(150, 2305, 75, 68)
        with patch("record_results.requests.get", return_value=self._mock_response([event])):
            scores = fetch_scores("2026-03-12")
        assert (150, 2305) in scores
        assert scores[(150, 2305)] == (75, 68)

    def test_skips_incomplete_game(self):
        event = self._mock_event(150, 2305, 40, 35, completed=False)
        with patch("record_results.requests.get", return_value=self._mock_response([event])):
            scores = fetch_scores("2026-03-12")
        assert scores == {}

    def test_multiple_games(self):
        events = [
            self._mock_event(150, 2305, 75, 68),
            self._mock_event(2509, 77, 82, 79),
        ]
        with patch("record_results.requests.get", return_value=self._mock_response([*events])):
            scores = fetch_scores("2026-03-12")
        assert len(scores) == 2
        assert scores[(2509, 77)] == (82, 79)

    def test_ids_are_integers(self):
        """ESPN returns IDs as strings; we must convert to int for matching."""
        event = self._mock_event(150, 2305, 75, 68)
        with patch("record_results.requests.get", return_value=self._mock_response([event])):
            scores = fetch_scores("2026-03-12")
        key = list(scores.keys())[0]
        assert isinstance(key[0], int)
        assert isinstance(key[1], int)

    def test_scores_are_integers(self):
        event = self._mock_event(150, 2305, 75, 68)
        with patch("record_results.requests.get", return_value=self._mock_response([event])):
            scores = fetch_scores("2026-03-12")
        home_score, away_score = scores[(150, 2305)]
        assert isinstance(home_score, int)
        assert isinstance(away_score, int)

    def test_date_formatted_correctly_for_espn(self):
        """ESPN wants YYYYMMDD, not YYYY-MM-DD."""
        with patch("record_results.requests.get") as mock_get:
            mock_get.return_value.json.return_value = {"events": []}
            fetch_scores("2026-03-12")
            params = mock_get.call_args[1]["params"]
            assert params["dates"] == "20260312"

    def test_empty_response(self):
        with patch("record_results.requests.get", return_value=self._mock_response([])):
            assert fetch_scores("2026-03-12") == {}

    def test_missing_homeaway_field_skipped(self):
        event = {
            "status": {"type": {"completed": True}},
            "competitions": [{
                "competitors": [
                    {"id": "150", "score": "75"},   # no homeAway key
                    {"id": "2305", "score": "68"},
                ]
            }]
        }
        with patch("record_results.requests.get", return_value=self._mock_response([event])):
            scores = fetch_scores("2026-03-12")
        assert scores == {}

    def test_raises_on_http_error(self):
        mock = MagicMock()
        mock.raise_for_status.side_effect = Exception("503")
        with patch("record_results.requests.get", return_value=mock):
            with pytest.raises(Exception, match="503"):
                fetch_scores("2026-03-12")


# ---------------------------------------------------------------------------
# fetch_scoreboard / record_results — postponed and cancelled games
# ---------------------------------------------------------------------------

def _status_event(home_id, away_id, status_name, completed=False):
    return {
        "status": {"type": {"name": status_name, "completed": completed}},
        "competitions": [{
            "competitors": [
                {"homeAway": "home", "id": str(home_id), "score": "0"},
                {"homeAway": "away", "id": str(away_id), "score": "0"},
            ]
        }]
    }


def _response(events):
    mock = MagicMock()
    mock.json.return_value = {"events": events}
    return mock


class TestCalledOffGames:

    def test_postponed_and_cancelled_reported_separately(self):
        from record_results import fetch_scoreboard
        events = [
            _status_event(172, 2430, "STATUS_POSTPONED"),
            _status_event(2483, 2492, "STATUS_CANCELED"),
            _status_event(1, 2, "STATUS_SCHEDULED"),
        ]
        with patch("record_results.requests.get", return_value=_response(events)):
            scores, called_off = fetch_scoreboard("2026-11-14")
        assert scores == {}
        assert called_off == {(172, 2430), (2483, 2492)}

    def test_record_results_deletes_called_off_pick_and_grades_others(self):
        import record_results
        picks = [
            {"id": 1, "date": "2026-11-14", "game_time": None, "home_display": "Cornell",
             "away_display": "Unc Greensboro", "home_espn_id": 172, "away_espn_id": 2430,
             "dk_home_spread": -2.5, "pick": "home"},
            {"id": 2, "date": "2026-11-14", "game_time": None, "home_display": "A",
             "away_display": "B", "home_espn_id": 10, "away_espn_id": 20,
             "dk_home_spread": -3.0, "pick": "home"},
        ]
        board = ({(10, 20): (80, 70)}, {(2430, 172)})  # flipped orientation still matches
        with patch.object(record_results, "db") as mock_db, \
             patch.object(record_results, "fetch_scoreboard", return_value=board):
            mock_db.get_pending_picks.return_value = picks
            record_results.record_results()
        mock_db.delete_pick.assert_called_once_with(1)
        mock_db.update_pick_result.assert_called_once_with(2, 80, 70, "win")


# ---------------------------------------------------------------------------
# ESPN host fallback (ESPN's CDN 403s Railway's IPs)
# ---------------------------------------------------------------------------

class TestEspnFallback:

    def _forbidden(self):
        import requests
        mock = MagicMock()
        mock.raise_for_status.side_effect = requests.HTTPError("403 Client Error: Forbidden")
        return mock

    def test_falls_back_to_second_host_on_403(self):
        import record_results
        ok = _response([_status_event(150, 2305, "STATUS_FINAL", completed=True)])
        with patch("record_results.requests.get", side_effect=[self._forbidden(), ok]) as mock_get:
            scores, _ = record_results.fetch_scoreboard("2026-12-02")
        assert scores == {(150, 2305): (0, 0)}
        urls = [c[0][0] for c in mock_get.call_args_list]
        assert urls == record_results.ESPN_SCOREBOARD_URLS

    def test_raises_when_every_host_fails(self):
        import requests
        import record_results
        with patch("record_results.requests.get", side_effect=[self._forbidden(), self._forbidden()]):
            with pytest.raises(requests.HTTPError, match="403"):
                record_results.fetch_scoreboard("2026-12-02")

    def test_record_results_grades_other_dates_then_fails(self):
        import record_results
        picks = [
            {"id": 1, "date": "2026-12-01", "game_time": None, "home_display": "A",
             "away_display": "B", "home_espn_id": 10, "away_espn_id": 20,
             "dk_home_spread": -3.0, "pick": "home"},
            {"id": 2, "date": "2026-12-03", "game_time": None, "home_display": "C",
             "away_display": "D", "home_espn_id": 30, "away_espn_id": 40,
             "dk_home_spread": -3.0, "pick": "home"},
        ]

        def board(date):
            if date == "2026-12-01":
                raise RuntimeError("403")
            return ({(30, 40): (80, 70)}, set())

        with patch.object(record_results, "db") as mock_db, \
             patch.object(record_results, "fetch_scoreboard", side_effect=board):
            mock_db.get_pending_picks.return_value = picks
            with pytest.raises(RuntimeError, match="2026-12-01"):
                record_results.record_results()
        mock_db.update_pick_result.assert_called_once_with(2, 80, 70, "win")
