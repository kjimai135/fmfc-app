import { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';

// ⏱️ 경기 소요 시간 (AttendanceStats.jsx와 동일 기준)
const MATCH_DURATION_HOURS = 2;
const PRESENT_STATUSES = ['출석', '늦참', '조퇴'];

// 🎁 별 교환 단위 (10개 = 1회)
const EXCHANGE_UNIT = 10;

// 👆 스와이프 감도 (팀 아카이브와 동일)
const SWIPE_THRESHOLD = 25;   // 이 거리(px) 이상 가로로 밀면 전환
const DIRECTION_LOCK = 5;     // 이 거리(px) 이상 움직이면 가로/세로 방향 판별
const WHEEL_THRESHOLD = 10;   // 트랙패드 가로 스크롤 감도
const WHEEL_LOCK_MS = 400;    // 트랙패드 연속 스크롤로 여러 번 넘어가는 것 방지

// 🗓️ 시즌 값 정규화
function normalizeSeason(label) {
  if (!label) return null;
  const m = String(label).trim().match(/^(\d{4})-(\d{1,2})$/);
  if (!m) return String(label).trim();
  return `${m[1]}-${String(parseInt(m[2], 10)).padStart(2, '0')}`;
}

function compareSeasonsDesc(a, b) {
  const pa = String(a).match(/^(\d{4})-(\d{1,2})$/);
  const pb = String(b).match(/^(\d{4})-(\d{1,2})$/);
  if (!pa || !pb) return String(b).localeCompare(String(a));
  const ay = parseInt(pa[1], 10), an = parseInt(pa[2], 10);
  const by = parseInt(pb[1], 10), bn = parseInt(pb[2], 10);
  if (ay !== by) return by - ay;
  return bn - an;
}

function isSpecialGoal(g) {
  if (!g.player_id) return true;
  const name = g.player_name;
  if (name === 'PK(핸디캡)' || name === 'PK' || name === '자책골') return true;
  return false;
}

function parseStartHour(timeStr) {
  if (!timeStr) return null;
  const m = String(timeStr).match(/\d{1,2}/);
  if (!m) return null;
  const h = parseInt(m[0], 10);
  if (isNaN(h) || h < 0 || h > 23) return null;
  return h;
}

function makeIsFinished(resvData) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const safeList = Array.isArray(resvData) ? resvData : [];

  const startHourByDate = {};
  for (const r of safeList) {
    if (startHourByDate[r.date] === undefined || r.is_confirmed) {
      const h = parseStartHour(r.time);
      if (h !== null) startHourByDate[r.date] = h;
    }
  }

  return (d) => {
    if (d < todayKey) return true;
    if (d > todayKey) return false;
    const sh = startHourByDate[d];
    if (sh === undefined || sh === null) return true;
    return now.getHours() >= sh + MATCH_DURATION_HOURS;
  };
}

async function fetchAllRows(table, columns) {
  const PAGE_SIZE = 1000;
  let from = 0;
  let all = [];
  try {
    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .range(from, from + PAGE_SIZE - 1);
      if (error) {
        console.error(`[PersonalRecord] ${table} 조회 실패:`, error.message || error);
        break;
      }
      all = all.concat(data || []);
      if (!data || data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
  } catch (e) {
    console.error(`[PersonalRecord] ${table} 조회 중 예외:`, e);
  }
  return all;
}

const SORT_OPTIONS = [
  { key: 'goals', label: '⚽ 득점순' },
  { key: 'star', label: '⭐ 별순' },
  { key: 'attendance', label: '📊 출석율순' },
  { key: 'exchange', label: '🎁 교환순' },
];
const SORT_ORDER = SORT_OPTIONS.map((o) => o.key);

// ⭐ 별 사유별 아이콘·색상
function reasonInfo(reason) {
  if (!reason) return { icon: '⭐', color: '#fbbf24', label: '별' };
  if (reason.includes('챔스') && reason.includes('MVP')) return { icon: '⭐', color: '#a78bfa', label: '챔스 MVP' };
  if (reason.includes('챔스')) return { icon: '👑', color: '#f59e0b', label: '챔스 우승' };
  if (reason.includes('리그')) return { icon: '🏆', color: '#fbbf24', label: '리그 우승' };
  if (reason.includes('득점왕')) return { icon: '👟', color: '#10b981', label: '득점왕' };
  if (reason.includes('키퍼')) return { icon: '🧤', color: '#2dd4bf', label: '베스트 키퍼' };
  if (reason.includes('베스트')) return { icon: '📊', color: '#60a5fa', label: '베스트 플레이어' };
  if (reason.includes('주장')) return { icon: '🎖️', color: '#f472b6', label: '주장' };
  return { icon: '⭐', color: '#fbbf24', label: reason };
}

const POPUP_WIDTH = 440;
const POPUP_MAX_HEIGHT = 560;

function StarDetailPopup({ data, onClose }) {
  const ref = useRef(null);

  useEffect(() => {
    function onClickOutside(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    }
    function onKey(e) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('touchstart', onClickOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('touchstart', onClickOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  if (!data) return null;

  const W = 220;
  const margin = 8;
  let left = data.x - W / 2;
  if (left + W > window.innerWidth - margin) left = window.innerWidth - W - margin;
  if (left < margin) left = margin;

  const spaceBelow = window.innerHeight - data.y;
  const placeAbove = spaceBelow < 200;
  const top = placeAbove ? data.y - 28 : data.y + 8;

  return (
    <div
      ref={ref}
      className="fixed z-[60] bg-slate-800 border border-yellow-500/50 rounded-lg shadow-2xl shadow-black/70 overflow-hidden"
      style={{
        left,
        top,
        width: W,
        transform: placeAbove ? 'translateY(-100%)' : 'none',
      }}
    >
      <div className="px-3 py-1.5 bg-yellow-500/15 border-b border-slate-700 flex items-center justify-between">
        <span className="text-yellow-300 text-xs font-bold">⭐ {data.season} 별 내역</span>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-white text-xs px-1"
          aria-label="닫기"
        >
          ✕
        </button>
      </div>
      <div className="p-2 space-y-1 max-h-52 overflow-y-auto">
        {data.list.map((x, i) => {
          const info = reasonInfo(x.reason);
          return (
            <div
              key={i}
              className="flex items-center gap-2 px-2 py-1.5 rounded bg-slate-900/60"
            >
              <span className="text-sm flex-shrink-0">{info.icon}</span>
              <span className="text-xs font-semibold truncate" style={{ color: info.color }}>
                {x.reason || info.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DetailPopup({ player, seasons, anchor, onClose }) {
  const ref = useRef(null);
  const [starDetail, setStarDetail] = useState(null);

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape' && !starDetail) onClose();
    }
    function onClickOutside(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [onClose, starDetail]);

  if (!player || !anchor) return null;

  const gap = 6;
  const margin = 8;
  const spaceBelow = window.innerHeight - anchor.bottom;
  const placeAbove = spaceBelow < POPUP_MAX_HEIGHT && anchor.top > spaceBelow;

  let left = anchor.left;
  if (left + POPUP_WIDTH > window.innerWidth - margin) {
    left = window.innerWidth - POPUP_WIDTH - margin;
  }
  if (left < margin) left = margin;

  const style = placeAbove
    ? { left, top: anchor.top - gap, transform: 'translateY(-100%)' }
    : { left, top: anchor.bottom + gap };

  function handleStarClick(e, season, list) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setStarDetail({
      season,
      list,
      x: rect.left + rect.width / 2,
      y: rect.bottom,
    });
  }

  return (
    <>
      <div
        ref={ref}
        className="fixed z-50 bg-slate-900 border border-amber-500/40 rounded-xl shadow-2xl shadow-black/60 overflow-hidden"
        style={{ ...style, width: POPUP_WIDTH, maxWidth: '95vw' }}
      >
        <div className="bg-gradient-to-r from-amber-500/25 to-orange-500/10 px-4 py-2.5 border-b border-slate-700 flex items-center justify-between">
          <div className="text-white font-bold text-base">
            👤 {player.name}
            {player.exchangeTimes > 0 && (
              <span className="ml-2 text-sm font-bold text-amber-400">
                🎁×{player.exchangeTimes}
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white text-base leading-none px-1.5 py-0.5 rounded hover:bg-slate-700 transition-colors"
            aria-label="닫기"
          >
            ✕
          </button>
        </div>

        {/* 통산 요약 (칩) */}
        <div className="grid grid-cols-3 gap-2 px-4 py-3 bg-slate-800/40 border-b border-slate-700">
          <div className="text-center rounded-lg bg-amber-500/10 border border-amber-500/30 py-1.5">
            <div className="text-[11px] text-amber-200/70">통산 득점</div>
            <div className="text-amber-300 font-black text-lg">⚽ {player.totalGoals}</div>
          </div>
          <div className="text-center rounded-lg bg-yellow-500/10 border border-yellow-500/30 py-1.5">
            <div className="text-[11px] text-yellow-200/70">별 (잔여)</div>
            <div className="text-yellow-300 font-black text-lg">⭐ {player.starCount} <span className="text-sm text-yellow-200/70">({player.starRemain})</span></div>
          </div>
          <div className="text-center rounded-lg bg-sky-500/10 border border-sky-500/30 py-1.5">
            <div className="text-[11px] text-sky-200/70">통산 출석</div>
            <div className="text-sky-300 font-black text-lg">{player.attendanceRate}%</div>
          </div>
        </div>

        <div className="overflow-y-auto" style={{ maxHeight: POPUP_MAX_HEIGHT - 150 }}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-800 z-10">
              <tr>
                <th className="text-left text-slate-400 font-medium px-3 py-2">시즌</th>
                <th className="text-center text-amber-300 font-medium px-3 py-2 w-14">⚽</th>
                <th className="text-center text-yellow-300 font-medium px-3 py-2">⭐</th>
                <th className="text-center text-sky-300 font-medium px-3 py-2 w-16">출석</th>
              </tr>
            </thead>
            <tbody>
              {seasons.map((s) => {
                const goals = player.bySeason[s] || 0;
                const starList = player.starsBySeason?.[s] || [];
                const att = player.attendanceBySeason?.[s];
                return (
                  <tr key={s} className="border-b border-slate-800/70 hover:bg-slate-800/40">
                    <td className="px-3 py-2 text-slate-300 whitespace-nowrap">{s}</td>
                    <td className={`px-3 py-2 text-center font-bold ${goals > 0 ? 'text-amber-300' : 'text-slate-600'}`}>
                      {goals}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {starList.length > 0 ? (
                        <button
                          onClick={(e) => handleStarClick(e, s, starList)}
                          className="text-yellow-300 font-bold whitespace-nowrap px-2 py-1 rounded-md hover:bg-yellow-500/20 active:bg-yellow-500/30 transition-colors cursor-pointer"
                          title="눌러서 상세 보기"
                        >
                          {starList.map((x, i) => (
                            <span key={i}>{reasonInfo(x.reason).icon}</span>
                          ))}
                          <span className="ml-1">{starList.length}</span>
                        </button>
                      ) : (
                        <span className="text-slate-600">-</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {att && att.total > 0 ? (
                        <span className={`font-bold ${att.rate >= 50 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {att.rate}%
                        </span>
                      ) : (
                        <span className="text-slate-600">-</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <StarDetailPopup data={starDetail} onClose={() => setStarDetail(null)} />
    </>
  );
}

// 정렬 기준별 값 추출
function metricOf(key, r) {
  if (key === 'star') return r.starCount;
  if (key === 'attendance') return r.attendanceRate;
  if (key === 'exchange') return r.exchangeTimes;
  return r.totalGoals;
}

export default function PersonalRecord() {
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [rawRows, setRawRows] = useState([]);
  const [seasons, setSeasons] = useState([]);
  const [hideZero, setHideZero] = useState(false);
  const [sortKey, setSortKey] = useState('goals');
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [anchor, setAnchor] = useState(null);

  // 스와이프 중 화면이 손가락/마우스를 따라오도록 하는 드래그 오프셋(px)
  const [dragX, setDragX] = useState(0);

  const swipeRef = useRef({ startX: 0, startY: 0, active: false, horizontal: null, moved: false });
  const suppressClickRef = useRef(false);
  const wheelLockRef = useRef(0);

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    if (!selectedPlayer) return;

    function closePopup() {
      setSelectedPlayer(null);
      setAnchor(null);
    }

    window.addEventListener('scroll', closePopup, { passive: true });
    window.addEventListener('resize', closePopup);
    return () => {
      window.removeEventListener('scroll', closePopup);
      window.removeEventListener('resize', closePopup);
    };
  }, [selectedPlayer]);

  async function fetchData() {
    setLoading(true);
    setLoadError('');

    try {
      const playerRes = await supabase.from('players').select('id, name, is_active');
      const goalData = await fetchAllRows('goals', 'player_id, player_name, season, match_id');
      const matchRes = await supabase.from('matches').select('id, game_date, season, is_champions');
      const starData = await fetchAllRows('player_stars', 'player_id, season, reason, note, used_at');
      const attendanceData = await fetchAllRows('attendance', 'player_id, game_date, status');
      const resvRes = await supabase.from('reservations').select('date, time, is_confirmed');

      if (playerRes.error) console.error('[PersonalRecord] players 조회 실패:', playerRes.error.message);
      if (matchRes.error) console.error('[PersonalRecord] matches 조회 실패:', matchRes.error.message);
      if (resvRes.error) console.error('[PersonalRecord] reservations 조회 실패:', resvRes.error.message);

      const playerData = Array.isArray(playerRes.data) ? playerRes.data : [];
      const matchData = Array.isArray(matchRes.data) ? matchRes.data : [];
      const reservationData = Array.isArray(resvRes.data) ? resvRes.data : [];
      const stars = Array.isArray(starData) ? starData : [];
      const attendances = Array.isArray(attendanceData) ? attendanceData : [];

      const activePlayers = playerData.filter((p) => p.is_active !== false);
      const inactiveIds = new Set(playerData.filter((p) => p.is_active === false).map((p) => p.id));
      const champsMatchIds = new Set(matchData.filter((m) => m.is_champions).map((m) => m.id));

      const isFinished = makeIsFinished(reservationData);
      const dateToSeason = {};
      const seasonGameCount = {};
      const leagueDateSet = new Set();

      matchData.forEach((m) => {
        if (m.is_champions) return;
        if (!isFinished(m.game_date)) return;
        if (leagueDateSet.has(m.game_date)) return;
        leagueDateSet.add(m.game_date);
        const s = normalizeSeason(m.season);
        if (s) {
          dateToSeason[m.game_date] = s;
          seasonGameCount[s] = (seasonGameCount[s] || 0) + 1;
        }
      });
      const totalLeagueGames = leagueDateSet.size;

      const attTotalByPlayer = {};
      const attBySeasonByPlayer = {};
      attendances.forEach((a) => {
        if (!leagueDateSet.has(a.game_date)) return;
        if (!PRESENT_STATUSES.includes(a.status)) return;
        attTotalByPlayer[a.player_id] = (attTotalByPlayer[a.player_id] || 0) + 1;
        const s = dateToSeason[a.game_date];
        if (s) {
          if (!attBySeasonByPlayer[a.player_id]) attBySeasonByPlayer[a.player_id] = {};
          attBySeasonByPlayer[a.player_id][s] = (attBySeasonByPlayer[a.player_id][s] || 0) + 1;
        }
      });

      const starTotalByPlayer = {};
      const starRemainByPlayer = {};
      const starBySeasonByPlayer = {};
      const starSeasonSet = new Set();
      stars.forEach((s) => {
        starTotalByPlayer[s.player_id] = (starTotalByPlayer[s.player_id] || 0) + 1;
        if (!s.used_at) {
          starRemainByPlayer[s.player_id] = (starRemainByPlayer[s.player_id] || 0) + 1;
        }
        const season = normalizeSeason(s.season);
        if (season) {
          starSeasonSet.add(season);
          if (!starBySeasonByPlayer[s.player_id]) starBySeasonByPlayer[s.player_id] = {};
          if (!starBySeasonByPlayer[s.player_id][season]) starBySeasonByPlayer[s.player_id][season] = [];
          starBySeasonByPlayer[s.player_id][season].push({ reason: s.reason, note: s.note });
        }
      });

      const makeBase = (id, name) => {
        const present = attTotalByPlayer[id] || 0;
        const remain = starRemainByPlayer[id] || 0;
        return {
          id,
          name,
          bySeason: {},
          starsBySeason: starBySeasonByPlayer[id] || {},
          attendanceBySeason: {},
          totalGoals: 0,
          starCount: starTotalByPlayer[id] || 0,
          starRemain: remain,
          exchangeTimes: Math.floor(remain / EXCHANGE_UNIT),
          attendanceRate: totalLeagueGames > 0 ? Math.round((present / totalLeagueGames) * 100) : 0,
        };
      };

      const agg = {};
      activePlayers.forEach((p) => {
        agg[p.id] = makeBase(p.id, p.name);
      });

      const seasonSet = new Set([...Object.keys(seasonGameCount), ...starSeasonSet]);

      for (const g of goalData) {
        if (isSpecialGoal(g)) continue;
        if (inactiveIds.has(g.player_id)) continue;
        if (g.match_id && champsMatchIds.has(g.match_id)) continue;
        const season = normalizeSeason(g.season);
        if (!season) continue;

        seasonSet.add(season);
        const pid = g.player_id;
        if (!agg[pid]) {
          agg[pid] = makeBase(pid, g.player_name || '알 수 없음');
        }
        agg[pid].bySeason[season] = (agg[pid].bySeason[season] || 0) + 1;
        agg[pid].totalGoals += 1;
      }

      Object.values(agg).forEach((row) => {
        const mine = attBySeasonByPlayer[row.id] || {};
        Object.keys(seasonGameCount).forEach((s) => {
          const total = seasonGameCount[s] || 0;
          const present = mine[s] || 0;
          row.attendanceBySeason[s] = {
            present,
            total,
            rate: total > 0 ? Math.round((present / total) * 100) : 0,
          };
        });
      });

      setSeasons(Array.from(seasonSet).sort(compareSeasonsDesc));
      setRawRows(Object.values(agg));
    } catch (e) {
      console.error('[PersonalRecord] fetchData 전체 실패:', e);
      setLoadError('데이터를 불러오는 중 오류가 발생했습니다. 콘솔(F12)을 확인해주세요.');
    } finally {
      setLoading(false);
    }
  }

  // 정렬 기준별 순위표를 모두 미리 계산 (스와이프 시 각 패널에 바로 보이도록)
  const rankedByKey = useMemo(() => {
    const result = {};
    for (const key of SORT_ORDER) {
      const sorted = [...rawRows].sort((a, b) => {
        const diff = metricOf(key, b) - metricOf(key, a);
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name, 'ko');
      });

      let lastVal = null;
      let lastRank = 0;
      result[key] = sorted.map((r, idx) => {
        const val = metricOf(key, r);
        if (val <= 0) return { ...r, rank: null };
        if (val !== lastVal) {
          lastRank = idx + 1;
          lastVal = val;
        }
        return { ...r, rank: lastRank };
      });
    }
    return result;
  }, [rawRows]);

  // 검색 · "기록 있는 선수만" 필터를 각 정렬 패널에 적용
  const filteredByKey = useMemo(() => {
    const keyword = search.trim();
    const result = {};
    for (const key of SORT_ORDER) {
      let list = rankedByKey[key] || [];
      if (hideZero) list = list.filter((r) => metricOf(key, r) > 0);
      if (keyword) list = list.filter((r) => r.name.includes(keyword));
      result[key] = list;
    }
    return result;
  }, [rankedByKey, search, hideZero]);

  const exchangeableCount = useMemo(
    () => rawRows.filter((r) => r.exchangeTimes > 0).length,
    [rawRows]
  );

  function handleRowClick(e, row) {
    if (selectedPlayer?.id === row.id) {
      setSelectedPlayer(null);
      setAnchor(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    setAnchor({ top: rect.top, bottom: rect.bottom, left: rect.left });
    setSelectedPlayer(row);
  }

  // ── 스와이프 처리 (마우스 / 터치 / 펜 공통 + 트랙패드) ──

  function switchSort(dir) {
    const idx = SORT_ORDER.indexOf(sortKey);
    const next = idx + dir;
    if (next < 0 || next >= SORT_ORDER.length) return;
    setSortKey(SORT_ORDER[next]);
  }

  function onSwipePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    suppressClickRef.current = false;
    swipeRef.current = { startX: e.clientX, startY: e.clientY, active: true, horizontal: null, moved: false };
  }

  function onSwipePointerMove(e) {
    const s = swipeRef.current;
    if (!s.active) return;
    const dx = e.clientX - s.startX;
    const dy = e.clientY - s.startY;

    if (s.horizontal === null && (Math.abs(dx) > DIRECTION_LOCK || Math.abs(dy) > DIRECTION_LOCK)) {
      s.horizontal = Math.abs(dx) > Math.abs(dy);
    }
    if (s.horizontal) {
      s.moved = true;
      const idx = SORT_ORDER.indexOf(sortKey);
      const atEdge = (idx === 0 && dx > 0) || (idx === SORT_ORDER.length - 1 && dx < 0);
      setDragX(atEdge ? dx * 0.3 : dx);
    }
  }

  function finishSwipe(clientX) {
    const s = swipeRef.current;
    if (!s.active) return;
    swipeRef.current = { ...s, active: false };
    const dx = clientX - s.startX;

    setDragX(0);
    if (s.horizontal && Math.abs(dx) >= SWIPE_THRESHOLD) {
      switchSort(dx < 0 ? 1 : -1);
    }
    if (s.moved) suppressClickRef.current = true;
  }

  function onSwipePointerUp(e) {
    finishSwipe(e.clientX);
  }

  function onSwipePointerLeave(e) {
    finishSwipe(e.clientX);
  }

  function onSwipePointerCancel() {
    swipeRef.current = { ...swipeRef.current, active: false };
    setDragX(0);
  }

  function onSwipeWheel(e) {
    if (Math.abs(e.deltaX) < WHEEL_THRESHOLD || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    const now = Date.now();
    if (now < wheelLockRef.current) return;
    wheelLockRef.current = now + WHEEL_LOCK_MS;
    switchSort(e.deltaX > 0 ? 1 : -1);
  }

  function onSwipeClickCapture(e) {
    // 드래그 직후 발생한 클릭은 무시 (행 펼치기 오작동 방지)
    if (suppressClickRef.current) {
      e.stopPropagation();
      e.preventDefault();
      suppressClickRef.current = false;
    }
  }

  // 정렬 키별 테이블 패널
  function renderTable(key) {
    const list = filteredByKey[key] || [];
    return (
      <div className="bg-slate-900/60 border border-slate-700 rounded-xl overflow-hidden">
        <table className="border-collapse" style={{ tableLayout: 'fixed', width: '100%', maxWidth: '480px' }}>
          <colgroup>
            <col style={{ width: '42px' }} />
            <col />
            <col style={{ width: '54px' }} />
            <col style={{ width: '50px' }} />
            <col style={{ width: '56px' }} />
            <col style={{ width: '52px' }} />
          </colgroup>
          <thead>
            <tr className="bg-slate-800/80">
              <th className="text-slate-300 font-semibold px-1.5 py-1.5 text-center text-xs">순위</th>
              <th className="text-slate-300 font-semibold px-1.5 py-1.5 text-left text-xs">이름</th>
              <th className="text-amber-300 font-bold px-1.5 py-1.5 text-center text-xs">득점</th>
              <th className="text-yellow-300 font-bold px-1.5 py-1.5 text-center text-xs">별</th>
              <th className="text-sky-300 font-bold px-1.5 py-1.5 text-center text-xs">출석율</th>
              <th className="text-amber-400 font-bold px-1.5 py-1.5 text-center text-xs">🎁</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="text-center text-slate-400 py-8 text-sm">
                  ⏳ 불러오는 중...
                </td>
              </tr>
            ) : list.length === 0 ? (
              <tr>
                <td colSpan={6} className="text-center text-slate-500 py-8 text-sm">
                  {search ? `'${search}' 검색 결과가 없습니다.` : '표시할 회원이 없습니다.'}
                </td>
              </tr>
            ) : (
              list.map((r, idx) => (
                <tr
                  key={r.id}
                  onClick={(e) => handleRowClick(e, r)}
                  className={`cursor-pointer transition-colors hover:bg-slate-700/50 ${
                    selectedPlayer?.id === r.id ? 'ring-1 ring-amber-500 bg-slate-700/40' : ''
                  } ${idx % 2 === 0 ? 'bg-slate-900/40' : 'bg-slate-900/20'}`}
                >
                  <td className="px-1.5 py-1 text-center font-semibold text-slate-300 text-sm">
                    {r.rank ? r.rank : '-'}
                  </td>
                  <td className="px-1.5 py-1 font-medium text-white truncate text-sm">{r.name}</td>
                  <td className="px-1.5 py-1 text-center font-bold text-amber-300 bg-slate-800/40">
                    <span className="text-sm">⚽ {r.totalGoals}</span>
                  </td>
                  <td className="px-1.5 py-1 text-center font-bold text-yellow-300">
                    <span className="text-sm">⭐ {r.starCount}</span>
                  </td>
                  <td className="px-1.5 py-1 text-center font-bold text-sky-300">
                    <span className="text-sm">{r.attendanceRate}%</span>
                  </td>
                  <td className="px-1.5 py-1 text-center">
                    {r.exchangeTimes > 0 ? (
                      <span
                        className="text-sm font-bold text-amber-400 whitespace-nowrap"
                        title={`잔여 별 ${r.starRemain}개 · 교환 ${r.exchangeTimes}회 가능`}
                      >
                        🎁×{r.exchangeTimes}
                      </span>
                    ) : (
                      <span className="text-slate-600 text-sm">-</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    );
  }

  const sortIdx = Math.max(0, SORT_ORDER.indexOf(sortKey));

  return (
    <div className="w-full">
      {/* 헤더 카드 */}
      <div className="bg-gradient-to-r from-amber-500/20 to-orange-500/10 border border-amber-500/30 rounded-xl px-3 py-2 mb-2">
        <h1 className="text-base font-bold text-white flex items-center gap-1.5">📋 개인 기록</h1>
        <p className="text-slate-400 text-xs mt-0.5">
          창단 이후 전체 통산 기록입니다. 이름을 누르면 시즌별 상세 기록을 볼 수 있습니다.
        </p>
      </div>

      {/* 🎁 교환 가능 안내 */}
      {exchangeableCount > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-3 py-2 mb-2 flex items-center gap-2">
          <span className="text-lg">🎁</span>
          <span className="text-amber-200 text-xs">
            <b className="text-amber-300">{exchangeableCount}명</b>이 별 {EXCHANGE_UNIT}개 이상 보유해 교환 가능합니다. (교환 칸의 🎁 표시)
          </span>
        </div>
      )}

      {/* 정렬 버튼 */}
      <div className="flex gap-1.5 mb-2 flex-wrap">
        {SORT_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            onClick={() => setSortKey(opt.key)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              sortKey === opt.key
                ? 'bg-amber-500 text-slate-900'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* 검색창 + 필터 */}
      <div className="flex flex-col sm:flex-row gap-1.5 mb-2">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="🔍 선수 이름 검색"
          className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900/80 border border-slate-600 text-white text-sm placeholder-slate-500 focus:outline-none focus:border-amber-500"
        />
        <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/80 border border-slate-600 text-slate-300 text-xs cursor-pointer whitespace-nowrap">
          <input
            type="checkbox"
            checked={hideZero}
            onChange={(e) => setHideZero(e.target.checked)}
            className="w-3.5 h-3.5 accent-amber-500"
          />
          기록 있는 선수만
        </label>
      </div>

      {loadError && (
        <div className="mb-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/40 text-red-300 text-xs">
          ⚠️ {loadError}
        </div>
      )}

      {/* 👆 스와이프 영역: 좌우로 밀면 정렬 기준 전환 (마우스 드래그 / 터치 / 트랙패드 지원) */}
      <div
        className="select-none"
        style={{ touchAction: 'pan-y' }}
        onPointerDown={onSwipePointerDown}
        onPointerMove={onSwipePointerMove}
        onPointerUp={onSwipePointerUp}
        onPointerLeave={onSwipePointerLeave}
        onPointerCancel={onSwipePointerCancel}
        onWheel={onSwipeWheel}
        onClickCapture={onSwipeClickCapture}
        onDragStart={(e) => e.preventDefault()}
      >
        <div className="overflow-hidden">
          <div
            className={`flex ${dragX === 0 ? 'transition-transform duration-300 ease-out' : ''}`}
            style={{ transform: `translateX(calc(-${sortIdx * 100}% + ${dragX}px))` }}
          >
            {SORT_ORDER.map((key) => (
              <div key={key} className="w-full flex-shrink-0 min-w-0">
                {renderTable(key)}
              </div>
            ))}
          </div>
        </div>

        {/* 점 인디케이터 */}
        <div className="flex items-center justify-center gap-2 mt-2">
          {SORT_OPTIONS.map((opt, i) => (
            <button
              key={opt.key}
              onClick={() => setSortKey(opt.key)}
              aria-label={`${opt.label} 보기`}
              className={`h-2 rounded-full transition-all ${i === sortIdx ? 'w-6 bg-amber-400' : 'w-2 bg-slate-600 hover:bg-slate-500'}`}
            />
          ))}
          <span className="text-slate-500 text-xs ml-2">‹ 좌우로 밀어서 전환 ›</span>
        </div>
      </div>

      {/* 상세 팝업 */}
      <DetailPopup
        player={selectedPlayer}
        seasons={seasons}
        anchor={anchor}
        onClose={() => {
          setSelectedPlayer(null);
          setAnchor(null);
        }}
      />

      {/* 하단 여백 */}
      <div style={{ height: '70px', width: '100%' }} aria-hidden="true"></div>
    </div>
  );
}