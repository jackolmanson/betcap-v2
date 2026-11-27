"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import type { PerformancePick } from "@/lib/db";
import WinPctChart from "./WinPctChart";

// A season filter is "season-<start year>", e.g. "season-2026" for 2026-27
type TimeFilter = "all" | `season-${number}` | "30d" | "14d" | "7d" | "yesterday" | "today";

// Seasons start Nov 1; before November a date belongs to the season that began the year before
function seasonStartYear(isoDate: string): number {
  const [y, m] = isoDate.split("-").map(Number);
  return m >= 11 ? y : y - 1;
}

function seasonLabel(startYear: number): string {
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

function currentSeasonFilter(): TimeFilter {
  const today = new Date();
  return `season-${today.getMonth() >= 10 ? today.getFullYear() : today.getFullYear() - 1}`;
}
export type Strategy =
  | "none"
  | "favorites" | "underdogs"
  | "home" | "away"
  | "home_favorites" | "home_underdogs"
  | "away_favorites" | "away_underdogs";

export const STRATEGY_LABELS: Record<Strategy, string> = {
  none: "None",
  favorites: "Always Favorites",
  underdogs: "Always Underdogs",
  home: "Always Home",
  away: "Always Away",
  home_favorites: "Home Favorites",
  home_underdogs: "Home Underdogs",
  away_favorites: "Away Favorites",
  away_underdogs: "Away Underdogs",
};

function hypotheticalPick(p: PerformancePick, strategy: Exclude<Strategy, "none">): "home" | "away" | null {
  const homeFav = p.dk_home_spread < 0;
  switch (strategy) {
    case "home": return "home";
    case "away": return "away";
    case "favorites": return homeFav ? "home" : "away";
    case "underdogs": return homeFav ? "away" : "home";
    case "home_favorites": return homeFav ? "home" : null;
    case "home_underdogs": return !homeFav ? "home" : null;
    case "away_favorites": return !homeFav ? "away" : null;
    case "away_underdogs": return homeFav ? "away" : null;
  }
}

function hypotheticalResult(p: PerformancePick, strategy: Exclude<Strategy, "none">): "win" | "loss" | "push" | null {
  if (p.home_final_score == null || p.away_final_score == null) return null;
  const hypPick = hypotheticalPick(p, strategy);
  if (!hypPick) return null;
  const spread = hypPick === "home" ? p.dk_home_spread : p.dk_away_spread;
  const margin = hypPick === "home"
    ? p.home_final_score - p.away_final_score
    : p.away_final_score - p.home_final_score;
  const covered = margin + spread;
  if (covered > 0) return "win";
  if (covered < 0) return "loss";
  return "push";
}
type ResultFilter = "all" | "win" | "loss" | "push" | "pending";
type SideFilter = "all" | "home" | "away";
type TypeFilter = "all" | "favorite" | "underdog";
type GameTypeFilter = "all" | "conference" | "nonconference";

function getDateBounds(filter: TimeFilter): { from: string; to: string } {
  if (filter === "all") return { from: "", to: "" };
  const today = new Date();
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };
  if (filter.startsWith("season-")) {
    const start = Number(filter.slice("season-".length));
    return { from: `${start}-11-01`, to: `${start + 1}-10-31` };
  }
  if (filter === "today") {
    const s = fmt(today);
    return { from: s, to: s };
  }
  if (filter === "yesterday") {
    const d = new Date(today);
    d.setDate(d.getDate() - 1);
    const s = fmt(d);
    return { from: s, to: s };
  }
  const days = filter === "30d" ? 30 : filter === "14d" ? 14 : 7;
  const d = new Date(today);
  d.setDate(d.getDate() - days);
  return { from: fmt(d), to: "" };
}

function pickedSpread(p: PerformancePick) {
  return p.pick === "home" ? p.dk_home_spread : p.dk_away_spread;
}

function pickedTeam(p: PerformancePick) {
  return p.pick === "home" ? p.home_display : p.away_display;
}

function pickedConference(p: PerformancePick) {
  return p.pick === "home" ? p.home_conference : p.away_conference;
}

function isConferenceGame(p: PerformancePick) {
  return p.home_conference != null && p.home_conference === p.away_conference;
}

function fmt(n: number) {
  return n > 0 ? `+${n.toFixed(1)}` : n.toFixed(1);
}

function fmtDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/New_York",
  });
}

function ResultBadge({ result }: { result: PerformancePick["result"] }) {
  const styles: Record<string, string> = {
    win: "background:#d1fae5;color:#065f46",
    loss: "background:#fee2e2;color:#991b1b",
    push: "background:#e0e7ff;color:#3730a3",
    pending: "background:#f3f4f6;color:#6b7280",
  };
  const label = result ?? "pending";
  return (
    <span
      className="text-xs font-semibold px-2 py-0.5 rounded"
      style={Object.fromEntries(
        (styles[label] ?? styles.pending)
          .split(";")
          .map((s) => s.split(":").map((x) => x.trim()))
      )}
    >
      {label.toUpperCase()}
    </span>
  );
}

export default function PerformanceClient({ picks }: { picks: PerformancePick[] }) {
  const [defaultTimeFilter] = useState<TimeFilter>(currentSeasonFilter);
  const [timeFilter, setTimeFilter] = useState<TimeFilter>(defaultTimeFilter);
  const [sideFilter, setSideFilter] = useState<SideFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [resultFilter, setResultFilter] = useState<ResultFilter>("all");
  const [confFilter, setConfFilter] = useState<Set<string>>(new Set());
  const [gameTypeFilter, setGameTypeFilter] = useState<GameTypeFilter>("all");
  const [strategy, setStrategy] = useState<Strategy>("none");
  const [scoring, setScoring] = useState(false);
  const [scoreMsg, setScoreMsg] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 75;

  async function scoreToday() {
    setScoring(true);
    setScoreMsg(null);
    try {
      const res = await fetch("/api/score-today", { method: "POST" });
      const data = await res.json();
      setScoreMsg(data.message ?? data.error ?? "Done.");
    } catch {
      setScoreMsg("Request failed.");
    } finally {
      setScoring(false);
    }
  }

  // Unique sorted conferences from the data
  const conferences = useMemo(() => {
    const set = new Set<string>();
    for (const p of picks) {
      const c = pickedConference(p);
      if (c) set.add(c);
    }
    return Array.from(set).sort();
  }, [picks]);

  // Seasons covered by the data plus the current one (even before it has picks), newest first
  const seasonOptions = useMemo(() => {
    const years = new Set<number>([Number(defaultTimeFilter.slice("season-".length))]);
    for (const p of picks) years.add(seasonStartYear(p.date));
    return Array.from(years)
      .sort((a, b) => b - a)
      .map((y): [string, string] => [`season-${y}`, seasonLabel(y)]);
  }, [picks, defaultTimeFilter]);

  const filtered = useMemo(() => {
    const { from, to } = getDateBounds(timeFilter);
    return picks.filter((p) => {
      if (from && p.date < from) return false;
      if (to && p.date > to) return false;
      if (sideFilter !== "all" && p.pick !== sideFilter) return false;
      if (resultFilter !== "all") {
        const r = p.result ?? "pending";
        if (r !== resultFilter) return false;
      }
      if (typeFilter !== "all") {
        const spread = pickedSpread(p);
        if (typeFilter === "favorite" && spread >= 0) return false;
        if (typeFilter === "underdog" && spread <= 0) return false;
      }
      if (confFilter.size > 0 && !confFilter.has(pickedConference(p) ?? "")) return false;
      if (gameTypeFilter === "conference" && !isConferenceGame(p)) return false;
      if (gameTypeFilter === "nonconference" && isConferenceGame(p)) return false;
      return true;
    });
  }, [picks, timeFilter, sideFilter, typeFilter, resultFilter, confFilter, gameTypeFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset to first page whenever filters change
  useEffect(() => { setPage(0); }, [timeFilter, sideFilter, typeFilter, resultFilter, confFilter, gameTypeFilter]);

  // Summary stats (excluding pending)
  const settled = filtered.filter((p) => p.result && p.result !== "pending");
  const wins = settled.filter((p) => p.result === "win").length;
  const losses = settled.filter((p) => p.result === "loss").length;
  const pushes = settled.filter((p) => p.result === "push").length;
  const winPct = settled.length > 0 ? ((wins / (wins + losses)) * 100).toFixed(1) : "—";
  // ROI at -110: win = +100/110 units, loss = -1 unit
  const roiUnits = settled.length > 0 ? wins * (100 / 110) - losses : null;
  const roiPct = roiUnits !== null && (wins + losses) > 0
    ? (roiUnits / (wins + losses)) * 100
    : null;

  // Hypothetical strategy stats
  const hypStats = useMemo(() => {
    if (strategy === "none") return null;
    let hypWins = 0, hypLosses = 0, hypPushes = 0, hypPending = 0, hypTotal = 0;
    for (const p of filtered) {
      const hypPick = hypotheticalPick(p, strategy);
      if (!hypPick) continue;
      hypTotal++;
      const r = hypotheticalResult(p, strategy);
      if (r === "win") hypWins++;
      else if (r === "loss") hypLosses++;
      else if (r === "push") hypPushes++;
      else hypPending++;
    }
    const hypSettled = hypWins + hypLosses;
    const hypWinPct = hypSettled > 0 ? ((hypWins / hypSettled) * 100).toFixed(1) : "—";
    const hypRoiUnits = hypSettled > 0 ? hypWins * (100 / 110) - hypLosses : null;
    const hypRoiPct = hypRoiUnits !== null && hypSettled > 0 ? (hypRoiUnits / hypSettled) * 100 : null;
    return { hypWins, hypLosses, hypPushes, hypPending, hypTotal, hypWinPct, hypRoiUnits, hypRoiPct };
  }, [filtered, strategy]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="max-w-6xl mx-auto px-6 sm:px-10 py-8 lg:py-12">
      {/* Header */}
      <div className="mb-8">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-2xl sm:text-3xl font-bold" style={{ color: "var(--text)" }}>
            Performance
          </h1>
          <div className="flex items-center gap-3">
            {scoreMsg && (
              <span className="text-xs" style={{ color: "var(--text-muted)" }}>{scoreMsg}</span>
            )}
            <button
              onClick={scoreToday}
              disabled={scoring}
              className="text-xs px-3 py-1.5 rounded font-semibold"
              style={{ background: "var(--accent)", color: "white", opacity: scoring ? 0.6 : 1 }}
            >
              {scoring ? "Scoring…" : "Score Today's Games"}
            </button>
          </div>
        </div>
        <hr className="mt-4" style={{ borderColor: "var(--border)" }} />
      </div>

      {/* Stats bar */}
      <div className="grid grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
        {[
          { label: "Record", value: `${wins}-${losses}${pushes > 0 ? `-${pushes}` : ""}` },
          { label: "Win %", value: winPct === "—" ? "—" : `${winPct}%` },
          { label: "ROI (units)", value: roiUnits !== null ? `${roiUnits >= 0 ? "+" : ""}${roiUnits.toFixed(1)}u` : "—" },
          { label: "ROI %", value: roiPct !== null ? `${roiPct >= 0 ? "+" : ""}${roiPct.toFixed(1)}%` : "—" },
          { label: "Picks shown", value: filtered.length },
          { label: "Pending", value: filtered.filter((p) => !p.result || p.result === "pending").length },
        ].map(({ label, value }) => (
          <div
            key={label}
            className="rounded-lg p-3 sm:p-4 text-center"
            style={{ background: "var(--card)", border: "1px solid var(--border)" }}
          >
            <div className="text-xs font-medium mb-1 leading-tight" style={{ color: "var(--text-muted)" }}>{label}</div>
            <div className="text-lg sm:text-xl font-bold" style={{ color: "var(--accent)" }}>{value}</div>
          </div>
        ))}
      </div>

      {/* Hypothetical strategy stats bar */}
      {hypStats && (
        <div className="mb-6">
          <div className="text-xs font-semibold mb-2 uppercase tracking-wide" style={{ color: "#e07b39" }}>
            {STRATEGY_LABELS[strategy]}
          </div>
          <div className="grid grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: "Record", value: `${hypStats.hypWins}-${hypStats.hypLosses}${hypStats.hypPushes > 0 ? `-${hypStats.hypPushes}` : ""}` },
              { label: "Win %", value: hypStats.hypWinPct === "—" ? "—" : `${hypStats.hypWinPct}%` },
              { label: "ROI (units)", value: hypStats.hypRoiUnits !== null ? `${hypStats.hypRoiUnits >= 0 ? "+" : ""}${hypStats.hypRoiUnits.toFixed(1)}u` : "—" },
              { label: "ROI %", value: hypStats.hypRoiPct !== null ? `${hypStats.hypRoiPct >= 0 ? "+" : ""}${hypStats.hypRoiPct.toFixed(1)}%` : "—" },
              { label: "Picks shown", value: hypStats.hypTotal },
              { label: "Pending", value: hypStats.hypPending },
            ].map(({ label, value }) => (
              <div
                key={label}
                className="rounded-lg p-3 sm:p-4 text-center"
                style={{ background: "var(--card)", border: "1px solid #e07b39" }}
              >
                <div className="text-xs font-medium mb-1 leading-tight" style={{ color: "var(--text-muted)" }}>{label}</div>
                <div className="text-lg sm:text-xl font-bold" style={{ color: "#e07b39" }}>{value}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Win % chart */}
      <WinPctChart picks={filtered} strategy={strategy} onStrategyChange={setStrategy} />

      {/* Filters */}
      <div
        className="flex flex-wrap gap-3 mb-6 p-4 sm:p-5 rounded-lg"
        style={{ background: "var(--card)", border: "1px solid var(--border)" }}
      >
        <FilterSelect label="Time Period" value={timeFilter} onChange={(v) => setTimeFilter(v as TimeFilter)}
          options={[...seasonOptions, ["all", "All Time"], ["30d", "Last 30 Days"], ["14d", "Last 14 Days"], ["7d", "Last 7 Days"], ["yesterday", "Yesterday"], ["today", "Today"]]} />
        <FilterSelect label="Pick Side" value={sideFilter} onChange={(v) => setSideFilter(v as SideFilter)}
          options={[["all", "All"], ["home", "Home"], ["away", "Away"]]} />
        <FilterSelect label="Pick Type" value={typeFilter} onChange={(v) => setTypeFilter(v as TypeFilter)}
          options={[["all", "All"], ["favorite", "Favorites"], ["underdog", "Underdogs"]]} />
        <FilterSelect label="Result" value={resultFilter} onChange={(v) => setResultFilter(v as ResultFilter)}
          options={[["all", "All"], ["win", "Wins"], ["loss", "Losses"], ["push", "Pushes"], ["pending", "Pending"]]} />
        <FilterSelect label="Game Type" value={gameTypeFilter} onChange={(v) => setGameTypeFilter(v as GameTypeFilter)}
          options={[["all", "All"], ["conference", "Conference"], ["nonconference", "Non-Conference"]]} />
        <ConferenceMultiSelect
          conferences={conferences}
          selected={confFilter}
          onChange={setConfFilter}
        />
        {(timeFilter !== defaultTimeFilter || sideFilter !== "all" || typeFilter !== "all" || resultFilter !== "all" || gameTypeFilter !== "all" || confFilter.size > 0) && (
          <button
            onClick={() => { setTimeFilter(defaultTimeFilter); setSideFilter("all"); setTypeFilter("all"); setResultFilter("all"); setGameTypeFilter("all"); setConfFilter(new Set()); }}
            className="self-end text-xs px-3 py-1 rounded"
            style={{ color: "var(--accent)", border: "1px solid var(--accent)" }}
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <p className="text-center py-12" style={{ color: "var(--text-muted)" }}>No picks match the current filters.</p>
      ) : (() => {
        const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
        const paginated = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
        return (
          <>
            <div className="rounded-lg overflow-x-auto" style={{ border: "1px solid var(--border)" }}>
              <table className="w-full text-sm min-w-[640px]">
                <thead>
                  <tr style={{ background: "var(--navbar)", color: "white" }}>
                    {["Date", "Matchup", "Pick", "Spread", "Score", "Result"].map((h) => (
                      <th key={h} className="text-left px-4 py-3 font-semibold text-xs uppercase tracking-wide">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paginated.map((p, i) => (
                    <tr
                      key={p.id}
                      style={{
                        background: i % 2 === 0 ? "var(--card)" : "var(--bg)",
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      <td className="px-4 py-3 whitespace-nowrap text-sm" style={{ color: "var(--text-muted)" }}>
                        {fmtDate(p.date)}
                      </td>
                      <td className="px-4 py-3 text-sm" style={{ color: "var(--text)" }}>
                        {p.home_display} vs {p.away_display}
                      </td>
                      <td className="px-4 py-3 text-sm font-semibold" style={{ color: "var(--accent)" }}>
                        {pickedTeam(p)}
                        {pickedConference(p) && (
                          <span className="ml-1 text-xs font-normal" style={{ color: "var(--text-muted)" }}>
                            ({pickedConference(p)})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm font-mono font-semibold" style={{ color: "var(--text)" }}>
                        {fmt(pickedSpread(p))}
                      </td>
                      <td className="px-4 py-3 text-sm font-mono" style={{ color: "var(--text-muted)" }}>
                        {p.home_final_score != null
                          ? `${p.home_display} ${p.home_final_score}-${p.away_final_score} ${p.away_display}`
                          : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <ResultBadge result={p.result} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-1 mt-4 flex-wrap">
                {/* Previous */}
                <PageBtn onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>←</PageBtn>

                {/* Page numbers with ellipsis */}
                {buildPageNums(page, totalPages).map((item, i) =>
                  item === "..." ? (
                    <span key={`ellipsis-${i}`} className="px-1 text-xs" style={{ color: "var(--text-muted)" }}>…</span>
                  ) : (
                    <PageBtn key={item} onClick={() => setPage(item as number)} active={page === item}>{(item as number) + 1}</PageBtn>
                  )
                )}

                {/* Next */}
                <PageBtn onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page === totalPages - 1}>→</PageBtn>
              </div>
            )}
          </>
        );
      })()}
    </main>
  );
}

function buildPageNums(current: number, total: number): (number | "...")[] {
  if (total <= 9) return Array.from({ length: total }, (_, i) => i);
  const pages: (number | "...")[] = [];
  const add = (n: number) => { if (!pages.includes(n)) pages.push(n); };
  add(0);
  for (let i = Math.max(1, current - 3); i <= Math.min(total - 2, current + 3); i++) add(i);
  add(total - 1);
  const result: (number | "...")[] = [];
  let prev = -1;
  for (const p of pages as number[]) {
    if (p - prev > 1) result.push("...");
    result.push(p);
    prev = p;
  }
  return result;
}

function PageBtn({ onClick, disabled, active, children }: {
  onClick: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="text-xs px-2.5 py-1.5 rounded min-w-[30px] text-center"
      style={{
        border: "1px solid var(--border)",
        background: active ? "var(--accent)" : "transparent",
        color: active ? "white" : disabled ? "var(--text-muted)" : "var(--text)",
        opacity: disabled ? 0.4 : 1,
        fontWeight: active ? 700 : 400,
      }}
    >
      {children}
    </button>
  );
}

function ConferenceMultiSelect({
  conferences, selected, onChange,
}: {
  conferences: string[];
  selected: Set<string>;
  onChange: (s: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  function toggle(conf: string) {
    const next = new Set(selected);
    if (next.has(conf)) next.delete(conf);
    else next.add(conf);
    onChange(next);
  }

  const label = selected.size === 0
    ? "All Conferences"
    : selected.size === 1
    ? Array.from(selected)[0]
    : `${selected.size} conferences`;

  return (
    <div className="flex flex-col gap-1 relative" ref={ref}>
      <label className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>Conference</label>
      <button
        onClick={() => setOpen((o) => !o)}
        className="text-sm rounded px-2 py-1 text-left flex items-center gap-2"
        style={{ border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)", minWidth: 160 }}
      >
        <span className="flex-1 truncate">{label}</span>
        <span style={{ color: "var(--text-muted)" }}>▾</span>
      </button>
      {open && (
        <div
          className="absolute top-full mt-1 z-50 rounded shadow-lg overflow-y-auto"
          style={{ background: "var(--card)", border: "1px solid var(--border)", minWidth: 200, maxHeight: 260 }}
        >
          {conferences.map((conf) => (
            <label
              key={conf}
              className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:opacity-80"
              style={{ color: "var(--text)" }}
            >
              <input
                type="checkbox"
                checked={selected.has(conf)}
                onChange={() => toggle(conf)}
                className="accent-[var(--accent)]"
              />
              {conf}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function FilterSelect({
  label, value, onChange, options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="text-sm rounded px-2 py-1"
        style={{ border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)" }}
      >
        {options.map(([val, lbl]) => (
          <option key={val} value={val}>{lbl}</option>
        ))}
      </select>
    </div>
  );
}
