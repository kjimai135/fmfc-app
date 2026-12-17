import { useState, useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'

const TEAM_SORT_ORDER = ['winrate', 'titles']
const SWIPE_THRESHOLD = 25   // 이 거리(px) 이상 가로로 밀면 전환 (기존 50)
const DIRECTION_LOCK = 5     // 이 거리(px) 이상 움직이면 가로/세로 방향 판별 (기존 8)
const WHEEL_THRESHOLD = 10   // 트랙패드 가로 스크롤 감도 (기존 20)
const WHEEL_LOCK_MS = 400    // 트랙패드 연속 스크롤로 여러 번 넘어가는 것 방지 (기존 500)

function SeasonArchive() {
  const { role } = useAuth()
  const canEdit = role === 'admin' || role === 'executive'

  const [teams, setTeams] = useState([])
  const [archives, setArchives] = useState([])
  const [selected, setSelected] = useState(null)
  const [loading, setLoading] = useState(true)
  const [openYears, setOpenYears] = useState({})

  const [standingsCache, setStandingsCache] = useState({})

  const [searchType, setSearchType] = useState('player')
  const [search, setSearch] = useState('')
  const [expandedTeamSeason, setExpandedTeamSeason] = useState(null)

  const [teamSummary, setTeamSummary] = useState(null)
  const [teamSort, setTeamSort] = useState('winrate')
  const [openSummaryTeam, setOpenSummaryTeam] = useState(null)

  // 스와이프 중 화면이 손가락/마우스를 따라오도록 하는 드래그 오프셋(px)
  const [dragX, setDragX] = useState(0)

  const swipeRef = useRef({ startX: 0, startY: 0, active: false, horizontal: null, moved: false })
  const suppressClickRef = useRef(false)
  const wheelLockRef = useRef(0)

  useEffect(() => {
    init()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function init() {
    setLoading(true)
    const { data: teamData } = await supabase.from('teams').select('*').order('display_order')
    setTeams(teamData || [])
    await fetchArchives()
    setLoading(false)
  }

  async function fetchArchives() {
    const { data } = await supabase
      .from('season_archives')
      .select('*')
      .order('season', { ascending: false })
    const list = data || []
    setArchives(list)

    const years = [...new Set(list.map((a) => (a.season || '').split('-')[0] || '기타'))]
      .sort((a, b) => b.localeCompare(a))
    if (years.length > 0) {
      setOpenYears((prev) => {
        if (Object.keys(prev).length > 0) return prev
        return { [years[0]]: true }
      })
    }
  }

  async function computeStandingsForSeason(season) {
    if (standingsCache[season]) return standingsCache[season]

    const archive = archives.find(a => a.season === season)
    if (archive?.standings_records && archive.standings_records.length > 0) {
      const saved = archive.standings_records
        .map(s => ({
          name: s.team,
          rank: s.rank,
          points: s.points || 0,
          wins: s.wins || 0,
          draws: s.draws || 0,
          losses: s.losses || 0,
          goalsFor: s.gf || 0,
          goalsAgainst: s.ga || 0,
          gd: s.gd != null ? s.gd : (s.gf || 0) - (s.ga || 0),
        }))
        .sort((a, b) => (a.rank || 999) - (b.rank || 999))
      setStandingsCache((prev) => ({ ...prev, [season]: saved }))
      return saved
    }

    const { data: matchData } = await supabase
      .from('matches')
      .select('*')
      .eq('season', season)

    const matches = (matchData || []).filter((m) => !m.is_champions)

    const dates = [...new Set(matches.map((m) => m.game_date))]
    const allMatchups = []
    for (const date of dates) {
      const dayMatches = matches.filter((m) => m.game_date === date).sort((a, b) => a.match_number - b.match_number)
      if (dayMatches.length >= 6) {
        const pairs = [
          { first: dayMatches[0], second: dayMatches[3] },
          { first: dayMatches[1], second: dayMatches[4] },
          { first: dayMatches[2], second: dayMatches[5] },
        ]
        for (const pair of pairs) {
          if (!pair.first || !pair.second) continue
          const teamA = pair.first.team_a, teamB = pair.first.team_b
          let totalA = pair.first.score_a, totalB = pair.first.score_b
          if (pair.second.team_a === teamA) { totalA += pair.second.score_a; totalB += pair.second.score_b }
          else { totalA += pair.second.score_b; totalB += pair.second.score_a }
          allMatchups.push({ teamA, teamB, totalA, totalB })
        }
      }
    }

    const st = {}
    const ensure = (n) => {
      if (!st[n]) st[n] = { name: n, points: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0 }
    }
    for (const m of allMatchups) {
      ensure(m.teamA); ensure(m.teamB)
      st[m.teamA].goalsFor += m.totalA; st[m.teamA].goalsAgainst += m.totalB
      st[m.teamB].goalsFor += m.totalB; st[m.teamB].goalsAgainst += m.totalA
      if (m.totalA > m.totalB) { st[m.teamA].points += 3; st[m.teamA].wins++; st[m.teamB].losses++ }
      else if (m.totalA < m.totalB) { st[m.teamB].points += 3; st[m.teamB].wins++; st[m.teamA].losses++ }
      else { st[m.teamA].points += 1; st[m.teamB].points += 1; st[m.teamA].draws++; st[m.teamB].draws++ }
    }

    const sorted = Object.values(st).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points
      const gdA = a.goalsFor - a.goalsAgainst, gdB = b.goalsFor - b.goalsAgainst
      if (gdB !== gdA) return gdB - gdA
      if (b.wins !== a.wins) return b.wins - a.wins
      return b.goalsFor - a.goalsFor
    }).map((s, i) => ({ ...s, rank: i + 1, gd: s.goalsFor - s.goalsAgainst }))

    setStandingsCache((prev) => ({ ...prev, [season]: sorted }))
    return sorted
  }

  async function deleteArchive(season) {
    if (!canEdit) return
    if (!window.confirm(`"${season}" 아카이브를 삭제할까요?`)) return
    await supabase.from('season_archives').delete().eq('season', season)
    if (selected?.season === season) setSelected(null)
    fetchArchives()
  }

  function getTeamColor(teamName) {
    const t = teams.find((x) => x.name === teamName)
    const color = t?.color || '#ffffff'
    const c = color.toLowerCase()
    if (c === '#1d4ed8' || c === '#2563eb' || c === '#1e40af' || c === '#1e3a8a') return '#60a5fa'
    return color
  }

  function displayColor(color) {
    if (!color) return '#e2e8f0'
    const c = color.toLowerCase()
    if (c === '#ffffff' || c === '#fff') return '#e2e8f0'
    if (c === '#1d4ed8' || c === '#2563eb' || c === '#1e40af' || c === '#1e3a8a') return '#60a5fa'
    return color
  }

  function withRank(records) {
    let lastGoals = null
    let lastRank = 0
    return records.map((s, idx) => {
      if (s.goals !== lastGoals) {
        lastRank = idx + 1
        lastGoals = s.goals
      }
      return { ...s, rank: lastRank }
    })
  }

  function groupByYear(list) {
    const groups = {}
    for (const a of list) {
      const year = (a.season || '').split('-')[0] || '기타'
      if (!groups[year]) groups[year] = []
      groups[year].push(a)
    }
    Object.values(groups).forEach((arr) =>
      arr.sort((x, y) => (y.season || '').localeCompare(x.season || ''))
    )
    return Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0]))
  }

  const archivesByYear = groupByYear(archives)

  function toggleYear(year) {
    setOpenYears((prev) => ({ ...prev, [year]: !prev[year] }))
  }

  // ── 스와이프 처리 (마우스 / 터치 / 펜 공통 + 트랙패드) ──

  function switchTeamSort(dir) {
    const idx = TEAM_SORT_ORDER.indexOf(teamSort)
    const next = idx + dir
    if (next < 0 || next >= TEAM_SORT_ORDER.length) return
    setTeamSort(TEAM_SORT_ORDER[next])
  }

  function onSwipePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    suppressClickRef.current = false
    swipeRef.current = { startX: e.clientX, startY: e.clientY, active: true, horizontal: null, moved: false }
  }

  function onSwipePointerMove(e) {
    const s = swipeRef.current
    if (!s.active) return
    const dx = e.clientX - s.startX
    const dy = e.clientY - s.startY

    // 처음 조금 움직인 방향으로 가로/세로 제스처를 판별
    if (s.horizontal === null && (Math.abs(dx) > DIRECTION_LOCK || Math.abs(dy) > DIRECTION_LOCK)) {
      s.horizontal = Math.abs(dx) > Math.abs(dy)
    }
    if (s.horizontal) {
      s.moved = true
      const idx = TEAM_SORT_ORDER.indexOf(teamSort)
      const atEdge = (idx === 0 && dx > 0) || (idx === TEAM_SORT_ORDER.length - 1 && dx < 0)
      setDragX(atEdge ? dx * 0.3 : dx)
    }
  }

  function finishSwipe(clientX) {
    const s = swipeRef.current
    if (!s.active) return
    swipeRef.current = { ...s, active: false }
    const dx = clientX - s.startX

    setDragX(0)
    if (s.horizontal && Math.abs(dx) >= SWIPE_THRESHOLD) {
      switchTeamSort(dx < 0 ? 1 : -1)
    }
    if (s.moved) suppressClickRef.current = true
  }

  function onSwipePointerUp(e) {
    finishSwipe(e.clientX)
  }

  function onSwipePointerLeave(e) {
    // 마우스가 영역 밖으로 나가도 드래그가 끝나도록 처리 (터치는 이미 up 후라 무시됨)
    finishSwipe(e.clientX)
  }

  function onSwipePointerCancel() {
    // 브라우저가 세로 스크롤로 가져간 경우: 전환 없이 원위치
    swipeRef.current = { ...swipeRef.current, active: false }
    setDragX(0)
  }

  function onSwipeWheel(e) {
    // 트랙패드 두 손가락 가로 스크롤 지원
    if (Math.abs(e.deltaX) < WHEEL_THRESHOLD || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const now = Date.now()
    if (now < wheelLockRef.current) return
    wheelLockRef.current = now + WHEEL_LOCK_MS
    switchTeamSort(e.deltaX > 0 ? 1 : -1)
  }

  function onSwipeClickCapture(e) {
    // 드래그 직후 발생한 클릭은 무시 (팀 펼치기 오작동 방지)
    if (suppressClickRef.current) {
      e.stopPropagation()
      e.preventDefault()
      suppressClickRef.current = false
    }
  }

  function searchPlayer(keyword) {
    const kw = keyword.trim()
    if (!kw) return []
    const results = []
    for (const a of archives) {
      let team = null
      for (const r of (a.roster_records || [])) {
        if ((r.players || []).some(n => n.includes(kw))) {
          team = r.team
          break
        }
      }
      const scorer = (a.scorer_records || []).find(s => s.name && s.name.includes(kw))
      const goals = scorer ? scorer.goals : 0
      if (!team && !scorer) continue

      const awards = []
      if (a.league_top_scorer && a.league_top_scorer.includes(kw)) awards.push({ icon: '👟', label: '득점왕', color: '#10b981' })
      if (a.champs_mvp && a.champs_mvp.includes(kw)) awards.push({ icon: '⭐', label: '챔스 MVP', color: '#a78bfa' })
      if (team && a.league_champion === team) awards.push({ icon: '🏆', label: '리그 우승', color: '#fbbf24' })
      if (team && a.champs_champion === team) awards.push({ icon: '👑', label: '챔스 우승', color: '#f59e0b' })

      results.push({ season: a.season, team, goals, awards })
    }
    return results.sort((a, b) => b.season.localeCompare(a.season))
  }

  function searchTeam(keyword) {
    const kw = keyword.trim()
    if (!kw) return []
    const results = []
    for (const a of archives) {
      const rosterMatch = (a.roster_records || []).find(r => r.team && r.team.includes(kw))
      const standingsMatch = (a.standings_records || []).find(s => s.team && s.team.includes(kw))
      const leagueMatch = a.league_champion && a.league_champion.includes(kw) ? a.league_champion : null
      const champsMatch = a.champs_champion && a.champs_champion.includes(kw) ? a.champs_champion : null

      const matchedTeam = rosterMatch?.team || standingsMatch?.team || leagueMatch || champsMatch
      if (!matchedTeam) continue

      const awards = []
      if (a.league_champion === matchedTeam) awards.push({ icon: '🏆', label: '리그 우승', color: '#fbbf24' })
      if (a.champs_champion === matchedTeam) awards.push({ icon: '👑', label: '챔스 우승', color: '#f59e0b' })

      const roster = (a.roster_records || []).find(r => r.team === matchedTeam)
      const standingsRecord = (a.standings_records || []).find(s => s.team === matchedTeam)
      const rank = roster?.rank || standingsRecord?.rank || null

      results.push({
        season: a.season,
        team: matchedTeam,
        players: roster?.players || [],
        memberCount: (roster?.players || []).length,
        rank,
        awards,
        hasRoster: !!roster,
      })
    }
    return results.sort((a, b) => b.season.localeCompare(a.season))
  }

  async function buildTeamSummary() {
    const teamSet = new Set()
    for (const a of archives) {
      for (const r of (a.roster_records || [])) {
        if (r.team) teamSet.add(r.team)
      }
      for (const s of (a.standings_records || [])) {
        if (s.team) teamSet.add(s.team)
      }
      if (a.league_champion) teamSet.add(a.league_champion)
      if (a.champs_champion) teamSet.add(a.champs_champion)
    }

    const summary = {}
    for (const name of teamSet) {
      summary[name] = { name, seasonList: [], leagueTitles: 0, champsTitles: 0, wins: 0, draws: 0, losses: 0 }
    }

    for (const a of archives) {
      const seasonTeams = new Set()
      for (const r of (a.roster_records || [])) {
        if (r.team && summary[r.team]) {
          summary[r.team].seasonList.push(a.season)
          seasonTeams.add(r.team)
        }
      }
      for (const s of (a.standings_records || [])) {
        if (s.team && summary[s.team] && !seasonTeams.has(s.team)) {
          summary[s.team].seasonList.push(a.season)
          seasonTeams.add(s.team)
        }
      }
      if (a.league_champion && summary[a.league_champion]) {
        summary[a.league_champion].leagueTitles++
        if (!seasonTeams.has(a.league_champion)) {
          summary[a.league_champion].seasonList.push(a.season)
          seasonTeams.add(a.league_champion)
        }
      }
      if (a.champs_champion && summary[a.champs_champion]) {
        summary[a.champs_champion].champsTitles++
        if (!seasonTeams.has(a.champs_champion)) {
          summary[a.champs_champion].seasonList.push(a.season)
          seasonTeams.add(a.champs_champion)
        }
      }
    }

    const seasons = [...new Set(archives.map((a) => a.season).filter(Boolean))]
    const matchesBySeason = {}
    let from = 0
    const pageSize = 1000
    while (seasons.length > 0) {
      const { data, error } = await supabase
        .from('matches')
        .select('season, game_date, match_number, team_a, team_b, score_a, score_b, is_champions')
        .in('season', seasons)
        .range(from, from + pageSize - 1)

      if (error) {
        console.error('Failed to load matches for team summary:', error)
        break
      }
      if (!data || data.length === 0) break
      for (const match of data) {
        if (match.is_champions) continue
        if (!matchesBySeason[match.season]) matchesBySeason[match.season] = {}
        if (!matchesBySeason[match.season][match.game_date]) matchesBySeason[match.season][match.game_date] = []
        matchesBySeason[match.season][match.game_date].push(match)
      }
      if (data.length < pageSize) break
      from += pageSize
    }

    for (const a of archives) {
      const dateGroups = Object.values(matchesBySeason[a.season] || {})
      const matchups = []
      for (const dayMatches of dateGroups) {
        dayMatches.sort((x, y) => x.match_number - y.match_number)
        if (dayMatches.length < 6) continue
        for (const [firstIdx, secondIdx] of [[0, 3], [1, 4], [2, 5]]) {
          const first = dayMatches[firstIdx]
          const second = dayMatches[secondIdx]
          const teamA = first.team_a, teamB = first.team_b
          let totalA = first.score_a || 0, totalB = first.score_b || 0
          if (second.team_a === teamA) {
            totalA += second.score_a || 0
            totalB += second.score_b || 0
          } else {
            totalA += second.score_b || 0
            totalB += second.score_a || 0
          }
          matchups.push({ teamA, teamB, totalA, totalB })
        }
      }

      if (matchups.length > 0) {
        for (const matchup of matchups) {
          const teamA = summary[matchup.teamA]
          const teamB = summary[matchup.teamB]
          if (!teamA || !teamB) continue
          if (matchup.totalA > matchup.totalB) {
            teamA.wins++
            teamB.losses++
          } else if (matchup.totalA < matchup.totalB) {
            teamB.wins++
            teamA.losses++
          } else {
            teamA.draws++
            teamB.draws++
          }
        }
      } else {
        for (const s of (a.standings_records || [])) {
          if (summary[s.team]) {
            summary[s.team].wins += (s.wins || 0)
            summary[s.team].draws += (s.draws || 0)
            summary[s.team].losses += (s.losses || 0)
          }
        }
      }
    }

    return Object.values(summary)
  }

  useEffect(() => {
    if (searchType === 'team' && !teamSummary && archives.length > 0) {
      let alive = true
      buildTeamSummary().then((res) => { if (alive) setTeamSummary(res) })
      return () => { alive = false }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchType, archives])

  // ── 공통 UI ────────────────────────────────

  function StandingsTable({ standings }) {
    if (!standings || standings.length === 0) {
      return <p className="text-slate-600 text-sm">순위 기록 없음</p>
    }
    return (
      <div className="rounded-xl overflow-hidden border border-slate-700/50">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-slate-900/60 text-slate-400 text-xs">
              <th className="px-2 py-2 text-center w-10">순위</th>
              <th className="px-2 py-2 text-left">팀</th>
              <th className="px-1 py-2 text-center w-10">승점</th>
              <th className="px-1 py-2 text-center w-8">승</th>
              <th className="px-1 py-2 text-center w-8">무</th>
              <th className="px-1 py-2 text-center w-8">패</th>
              <th className="px-1 py-2 text-center w-12">득실</th>
            </tr>
          </thead>
          <tbody>
            {standings.map((s, idx) => {
              const color = displayColor(teams.find(t => t.name === s.name)?.color)
              return (
                <tr key={s.name} className="border-t border-slate-700/40" style={{ background: idx % 2 === 0 ? 'rgba(30,41,59,0.4)' : 'transparent' }}>
                  <td className="px-2 py-2 text-center font-black text-amber-300">{s.rank}</td>
                  <td className="px-2 py-2 font-bold truncate" style={{ color }}>{s.name}</td>
                  <td className="px-1 py-2 text-center font-black text-white">{s.points}</td>
                  <td className="px-1 py-2 text-center text-slate-300">{s.wins}</td>
                  <td className="px-1 py-2 text-center text-slate-300">{s.draws}</td>
                  <td className="px-1 py-2 text-center text-slate-300">{s.losses}</td>
                  <td className="px-1 py-2 text-center text-slate-300">{s.gd > 0 ? `+${s.gd}` : s.gd}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  function RosterTiles({ roster, standings }) {
    if (!roster || roster.length === 0) return <p className="text-slate-600 text-sm">명단 없음</p>
    const rankMap = {}
    if (standings) standings.forEach((s) => { rankMap[s.name] = s.rank })

    return (
      <div className="grid grid-cols-3 gap-3">
        {roster.map((r, idx) => {
          const rawColor = r.color || teams.find(t => t.name === r.team)?.color || '#94a3b8'
          const color = displayColor(rawColor)
          const rank = r.rank || rankMap[r.team] || null
          return (
            <div key={idx} className="rounded-xl border overflow-hidden" style={{ borderColor: `${color}66`, background: `${color}14` }}>
              <div className="px-3 py-2 border-b border-slate-700/50 flex items-center gap-2">
                {rank && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-slate-900/60 text-amber-300 flex-shrink-0">{rank}위</span>
                )}
                <span className="inline-block w-3 h-3 rounded-full flex-shrink-0" style={{ background: rawColor, border: '1px solid rgba(255,255,255,0.3)' }}></span>
                <span className="font-bold text-sm truncate" style={{ color }}>{r.team}</span>
                <span className="text-slate-500 text-xs flex-shrink-0">({r.players.length})</span>
              </div>
              <div className="p-2 flex flex-wrap gap-1.5">
                {r.players.map((name, i) => (
                  <span key={i} className="text-xs font-medium rounded-md px-2 py-1" style={{ background: 'rgba(15,23,42,0.6)', color }}>{name}</span>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  function ScorerRows({ records }) {
    if (!records || records.length === 0) return <p className="text-slate-600 text-sm">득점 기록 없음</p>
    const ranked = withRank(records)
    return (
      <div className="rounded-xl overflow-hidden border border-slate-700/50">
        {ranked.map((s, idx) => (
          <div key={`${s.name}-${idx}`} className="grid grid-cols-[36px_1fr_48px] items-center px-3 py-1.5 text-sm border-t border-slate-700/40 first:border-t-0" style={{ background: idx % 2 === 0 ? 'rgba(30,41,59,0.4)' : 'transparent' }}>
            <span className="text-center font-bold text-slate-300 text-xs">{s.rank === 1 ? '🥇' : s.rank}</span>
            <span className="font-semibold truncate" style={{ color: getTeamColor(s.team) }}>
              {s.name} <span className="text-slate-500 text-[11px] font-normal">({s.team})</span>
            </span>
            <span className="text-center font-black text-white tabular-nums">{s.goals}</span>
          </div>
        ))}
      </div>
    )
  }

  function TrophyCard({ emoji, label, value, sub, color }) {
    return (
      <div className="rounded-xl p-4 border text-center" style={{ background: 'linear-gradient(135deg, rgba(250,204,21,0.10) 0%, rgba(15,23,42,0.6) 100%)', borderColor: 'rgba(250,204,21,0.3)' }}>
        <div className="text-2xl mb-1">{emoji}</div>
        <p className="text-slate-400 text-xs mb-1">{label}</p>
        <p className="text-lg font-extrabold leading-tight" style={{ color: color || '#fde68a' }}>{value || '-'}</p>
        {sub && <p className="text-slate-300 text-xs mt-0.5">{sub}</p>}
      </div>
    )
  }

  function ArchiveCard({ a }) {
    const isOpen = selected?.season === a.season
    const [rosterOpen, setRosterOpen] = useState(false)
    const [scorerOpen, setScorerOpen] = useState(false)
    const [standingsOpen, setStandingsOpen] = useState(false)
    const standings = standingsCache[a.season] || null

    useEffect(() => {
      if (isOpen && !standingsCache[a.season]) {
        computeStandingsForSeason(a.season)
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen])

    return (
      <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-hidden">
        <button onClick={() => setSelected(isOpen ? null : a)} className="w-full flex items-center justify-between px-4 py-3 hover:bg-slate-700/40 transition-colors">
          <div className="flex items-center gap-2.5 flex-wrap text-left">
            <span className="text-white font-bold text-base">{a.season}</span>
            {a.league_champion && (
              <span className="text-sm font-semibold" style={{ color: getTeamColor(a.league_champion) }}>🏆 리그 {a.league_champion}</span>
            )}
            {a.champs_champion && (
              <span className="text-sm font-semibold" style={{ color: getTeamColor(a.champs_champion) }}>👑 챔스 {a.champs_champion}</span>
            )}
          </div>
          <span className="text-slate-400 text-sm flex-shrink-0 ml-2">{isOpen ? '▲' : '▼'}</span>
        </button>

        {isOpen && (
          <div className="px-4 pb-4 pt-1 border-t border-slate-700/50 space-y-3">
            <div className="grid grid-cols-2 gap-3 mt-3">
              <TrophyCard emoji="🏆" label="리그 우승팀" value={a.league_champion} color={getTeamColor(a.league_champion)} />
              <TrophyCard emoji="👟" label="리그 득점왕" value={a.league_top_scorer} sub={a.league_top_scorer_goals ? `${a.league_top_scorer_goals}골` : ''} color="#fde68a" />
              <TrophyCard emoji="👑" label="챔스 우승팀" value={a.champs_champion} color={getTeamColor(a.champs_champion)} />
              <TrophyCard emoji="⭐" label="챔스 MVP" value={a.champs_mvp} color="#fde68a" />
            </div>

            {a.note && (
              <div className="bg-slate-900/60 rounded-xl px-3 py-2"><p className="text-slate-200 text-sm">📝 {a.note}</p></div>
            )}

            <div>
              <button onClick={() => setStandingsOpen((v) => !v)} className="w-full flex items-center justify-between bg-slate-900/60 hover:bg-slate-700/60 rounded-lg px-3 py-2 transition-colors">
                <span className="text-slate-300 text-sm font-medium">🏆 리그 순위</span>
                <span className="text-slate-400 text-sm">{standingsOpen ? '▲' : '▼'}</span>
              </button>
              {standingsOpen && (
                <div className="mt-2">
                  {standings ? <StandingsTable standings={standings} /> : <p className="text-slate-500 text-xs text-center py-3">⏳ 순위 계산 중...</p>}
                </div>
              )}
            </div>

            {(a.roster_records || []).length > 0 && (
              <div>
                <button onClick={() => setRosterOpen((v) => !v)} className="w-full flex items-center justify-between bg-slate-900/60 hover:bg-slate-700/60 rounded-lg px-3 py-2 transition-colors">
                  <span className="text-slate-300 text-sm font-medium">👥 팀 명단 ({(a.roster_records || []).length}팀)</span>
                  <span className="text-slate-400 text-sm">{rosterOpen ? '▲' : '▼'}</span>
                </button>
                {rosterOpen && <div className="mt-2"><RosterTiles roster={a.roster_records || []} standings={standings} /></div>}
              </div>
            )}

            {(a.scorer_records || []).length > 0 && (
              <div>
                <button onClick={() => setScorerOpen((v) => !v)} className="w-full flex items-center justify-between bg-slate-900/60 hover:bg-slate-700/60 rounded-lg px-3 py-2 transition-colors">
                  <span className="text-slate-300 text-sm font-medium">📋 개인 득점기록 ({(a.scorer_records || []).length}명)</span>
                  <span className="text-slate-400 text-sm">{scorerOpen ? '▲' : '▼'}</span>
                </button>
                {scorerOpen && <div className="mt-2"><ScorerRows records={a.scorer_records || []} /></div>}
              </div>
            )}

            {canEdit && (
              <button onClick={() => deleteArchive(a.season)} className="w-full mt-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 py-2.5 rounded-xl text-sm font-semibold transition-colors border border-red-500/20">
                🗑️ 이 시즌 데이터 제거
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  function TeamResultCard({ r }) {
    const isOpen = expandedTeamSeason === r.season
    const color = displayColor(teams.find(t => t.name === r.team)?.color)
    const standings = standingsCache[r.season] || null
    const myRecord = standings ? standings.find(s => s.name === r.team) : null

    useEffect(() => {
      if (isOpen && !standingsCache[r.season]) {
        computeStandingsForSeason(r.season)
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen])

    return (
      <div className="bg-slate-800 border border-slate-700 rounded-xl overflow-hidden">
        <button onClick={() => setExpandedTeamSeason(isOpen ? null : r.season)} className="w-full px-4 py-3 flex items-center gap-3 flex-wrap hover:bg-slate-700/40 transition-colors">
          <span className="text-white font-bold text-sm flex-shrink-0 w-20 text-left">{r.season}</span>
          <span className="font-bold text-sm flex-shrink-0" style={{ color }}>{r.team}</span>
          {r.rank && <span className="text-xs font-black px-2 py-0.5 rounded-full bg-slate-900/60 text-amber-300 flex-shrink-0">{r.rank}위</span>}
          <span className="text-slate-400 text-sm flex-shrink-0">👥 {r.memberCount}명</span>
          {r.awards.map((aw, i) => (
            <span key={i} className="text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0" style={{ background: `${aw.color}22`, color: aw.color, border: `1px solid ${aw.color}55` }}>
              {aw.icon} {aw.label}
            </span>
          ))}
          <span className="ml-auto text-slate-400 text-sm flex-shrink-0">{isOpen ? '▲' : '▼'}</span>
        </button>

        {isOpen && (
          <div className="px-4 pb-4 pt-1 border-t border-slate-700/50 space-y-3">
            {myRecord && myRecord.points + myRecord.goalsFor > 0 && (() => {
              const totalGames = myRecord.wins + myRecord.draws + myRecord.losses
              const winRate = totalGames > 0 ? Math.round((myRecord.wins / totalGames) * 100) : 0
              return (
                <div>
                  <p className="text-slate-400 text-xs font-medium mb-2">📊 전적</p>
                  {/* ✅ 수정된 전적 카드: 득점/실점 분리 표시 */}
                  <div className="bg-slate-900/60 rounded-xl px-4 py-3 flex items-center gap-3">
                    {/* 승률 */}
                    <div className="text-center flex-shrink-0">
                      <p className="text-purple-300 font-black text-3xl leading-none">{winRate}%</p>
                      <p className="text-slate-500 text-[11px] mt-1">승률</p>
                    </div>
                    <div className="w-px self-stretch bg-slate-700/60"></div>
                    {/* 승점/승/무/패 */}
                    <div className="flex-1 flex items-center justify-around text-center">
                      <div><p className="text-amber-300 font-bold text-sm">{myRecord.points}</p><p className="text-slate-500 text-[10px]">승점</p></div>
                      <div><p className="text-emerald-400 font-bold text-sm">{myRecord.wins}</p><p className="text-slate-500 text-[10px]">승</p></div>
                      <div><p className="text-slate-300 font-bold text-sm">{myRecord.draws}</p><p className="text-slate-500 text-[10px]">무</p></div>
                      <div><p className="text-red-400 font-bold text-sm">{myRecord.losses}</p><p className="text-slate-500 text-[10px]">패</p></div>
                    </div>
                    <div className="w-px self-stretch bg-slate-700/60"></div>
                    {/* ✅ 득점 / 실점 / 득실 분리 */}
                    <div className="flex items-center justify-around text-center gap-2">
                      <div>
                        <p className="text-sky-300 font-bold text-sm">{myRecord.goalsFor ?? '-'}</p>
                        <p className="text-slate-500 text-[10px]">득점</p>
                      </div>
                      <div className="text-slate-600 text-xs">:</div>
                      <div>
                        <p className="text-rose-400 font-bold text-sm">{myRecord.goalsAgainst ?? '-'}</p>
                        <p className="text-slate-500 text-[10px]">실점</p>
                      </div>
                      <div>
                        <p className="text-slate-300 font-bold text-sm">{myRecord.gd > 0 ? `+${myRecord.gd}` : myRecord.gd}</p>
                        <p className="text-slate-500 text-[10px]">득실</p>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })()}

            <div>
              <p className="text-slate-400 text-xs font-medium mb-2">👥 팀원 ({r.players.length}명)</p>
              {r.players.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {r.players.map((name, i) => (
                    <span key={i} className="text-xs font-medium rounded-md px-2 py-1" style={{ background: 'rgba(15,23,42,0.6)', color }}>{name}</span>
                  ))}
                </div>
              ) : (
                <p className="text-slate-500 text-xs">팀 명단이 저장되지 않은 시즌입니다.</p>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }

  // sortMode를 prop으로 받아 승률순/우승순 패널을 각각 렌더링
  function TeamSummaryList({ sortMode }) {
    if (!teamSummary) return <p className="text-slate-500 text-sm text-center py-8">⏳ 집계 중...</p>

    const winRateOf = (t) => {
      const g = t.wins + t.draws + t.losses
      return g > 0 ? t.wins / g : -1
    }

    const sorted = [...teamSummary].sort((a, b) => {
      if (sortMode === 'titles') {
        if (b.leagueTitles !== a.leagueTitles) return b.leagueTitles - a.leagueTitles
        if (b.champsTitles !== a.champsTitles) return b.champsTitles - a.champsTitles
        return winRateOf(b) - winRateOf(a)
      } else {
        const wrA = winRateOf(a), wrB = winRateOf(b)
        if (wrB !== wrA) return wrB - wrA
        if (b.wins !== a.wins) return b.wins - a.wins
        return (b.leagueTitles + b.champsTitles) - (a.leagueTitles + a.champsTitles)
      }
    })

    return (
      <div className="space-y-2">
        {sorted.map((t, idx) => {
          const color = displayColor(teams.find(x => x.name === t.name)?.color)
          const totalGames = t.wins + t.draws + t.losses
          const winRate = totalGames > 0 ? Math.round((t.wins / totalGames) * 100) : 0
          const openKey = `${sortMode}|${t.name}`
          const isOpen = openSummaryTeam === openKey
          const hasRecord = totalGames > 0

          return (
            <div key={t.name} className="bg-slate-800 border border-slate-700 rounded-xl overflow-hidden">
              <button
                onClick={() => hasRecord && setOpenSummaryTeam(isOpen ? null : openKey)}
                className={`w-full flex items-center gap-2 flex-wrap px-4 py-3 text-left transition-colors ${hasRecord ? 'hover:bg-slate-700/40 cursor-pointer' : 'cursor-default'}`}
              >
                <span className="text-slate-500 font-bold text-sm w-5 flex-shrink-0">{idx + 1}</span>
                <span className="font-black text-base" style={{ color }}>{t.name}</span>

                {sortMode === 'winrate' && hasRecord && (
                  <span className="text-purple-300 text-sm font-bold">· 승률 {winRate}%</span>
                )}

                {sortMode === 'titles' && (
                  <>
                    {t.leagueTitles > 0 && (
                      <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: '#fbbf2422', color: '#fbbf24', border: '1px solid #fbbf2455' }}>🏆 리그 {t.leagueTitles}회</span>
                    )}
                    {t.champsTitles > 0 && (
                      <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: '#f59e0b22', color: '#f59e0b', border: '1px solid #f59e0b55' }}>👑 챔스 {t.champsTitles}회</span>
                    )}
                    {t.leagueTitles === 0 && t.champsTitles === 0 && (
                      <span className="text-slate-600 text-xs">· 우승 기록 없음</span>
                    )}
                  </>
                )}

                {hasRecord && <span className="ml-auto text-slate-400 text-sm flex-shrink-0">{isOpen ? '▲' : '▼'}</span>}
              </button>

              {isOpen && hasRecord && (
                <div className="px-4 pb-3 pt-1 border-t border-slate-700/50 space-y-2">
                  <div className="flex items-center gap-3 text-sm text-slate-400 pt-2">
                    <span className="text-purple-300 font-bold">승률 {winRate}%</span>
                    <span>·</span>
                    <span className="text-emerald-400 font-semibold">{t.wins}승</span>
                    <span className="text-slate-300 font-semibold">{t.draws}무</span>
                    <span className="text-red-400 font-semibold">{t.losses}패</span>
                  </div>
                  {t.seasonList && t.seasonList.length > 0 && (
                    <div className="flex items-start gap-2 text-xs">
                      <span className="text-slate-500 flex-shrink-0">📅 참고 시즌</span>
                      <div className="flex flex-wrap gap-1">
                        {[...t.seasonList].sort((a, b) => b.localeCompare(a)).map((s, i) => (
                          <span key={i} className="px-1.5 py-0.5 rounded bg-slate-900/60 text-slate-300">{s}</span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  const playerResults = searchType === 'player' ? searchPlayer(search) : []
  const teamResults = searchType === 'team' ? searchTeam(search) : []
  const totalGoals = playerResults.reduce((s, r) => s + (r.goals || 0), 0)
  const isSearching = search.trim().length > 0
  const teamSortIdx = Math.max(0, TEAM_SORT_ORDER.indexOf(teamSort))

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6">
        <h1 className="text-3xl font-bold text-white flex items-center gap-2">🏆 아카이브</h1>
        <p className="text-slate-400 mt-1">시즌별 우승팀 · 득점왕 · 순위 · 팀 명단 · 챔스 기록</p>
      </div>

      {/* 🔍 검색 */}
      <div className="bg-slate-800/60 border border-slate-700 rounded-xl p-3 mb-4">
        <div className="flex gap-2 mb-2">
          <button
            onClick={() => { setSearchType('player'); setSearch(''); setExpandedTeamSeason(null) }}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${searchType === 'player' ? 'bg-emerald-500 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'}`}
          >
            👤 선수 검색
          </button>
          <button
            onClick={() => { setSearchType('team'); setSearch(''); setExpandedTeamSeason(null) }}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${searchType === 'team' ? 'bg-emerald-500 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'}`}
          >
            🛡️ 팀 검색
          </button>
        </div>
        <div className="relative">
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setExpandedTeamSeason(null) }}
            placeholder={searchType === 'player' ? '🔍 선수 이름 (예: 정태연)' : '🔍 팀명 검색 (비우면 전체 팀 순위)'}
            className="w-full bg-slate-900/80 border border-slate-600 rounded-lg pl-3.5 pr-9 py-2.5 text-white text-sm placeholder-slate-500 focus:outline-none focus:border-emerald-500"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white text-base leading-none">✕</button>
          )}
        </div>

        {searchType === 'team' && !isSearching && (
          <div className="flex gap-2 mt-2">
            <span className="text-slate-400 text-xs py-1">정렬:</span>
            <button
              onClick={() => setTeamSort('winrate')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${teamSort === 'winrate' ? 'bg-purple-500 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'}`}
            >
              📊 승률순
            </button>
            <button
              onClick={() => setTeamSort('titles')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${teamSort === 'titles' ? 'bg-amber-500 text-slate-900' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'}`}
            >
              🏆 우승순
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="text-center py-20 text-slate-400">⏳ 불러오는 중...</div>
      ) : searchType === 'team' && !isSearching ? (
        <div>
          <h2 className="text-lg font-bold text-white mb-3">
            🏆 전체 팀 {teamSort === 'titles' ? '우승' : '승률'} 순위
          </h2>

          {/* 👆 스와이프 영역: 가로로 밀면 승률순 ↔ 우승순 전환 (마우스 드래그 / 터치 / 트랙패드 지원) */}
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
                style={{ transform: `translateX(calc(-${teamSortIdx * 100}% + ${dragX}px))` }}
              >
                {TEAM_SORT_ORDER.map((mode) => (
                  <div key={mode} className="w-full flex-shrink-0 min-w-0">
                    <TeamSummaryList sortMode={mode} />
                  </div>
                ))}
              </div>
            </div>

            {/* 점 인디케이터 */}
            <div className="flex items-center justify-center gap-2 mt-4">
              {TEAM_SORT_ORDER.map((mode, i) => (
                <button
                  key={mode}
                  onClick={() => setTeamSort(mode)}
                  aria-label={mode === 'winrate' ? '승률순 보기' : '우승순 보기'}
                  className={`h-2 rounded-full transition-all ${i === teamSortIdx ? 'w-6 bg-emerald-400' : 'w-2 bg-slate-600 hover:bg-slate-500'}`}
                />
              ))}
              <span className="text-slate-500 text-xs ml-2">‹ 좌우로 밀어서 전환 ›</span>
            </div>
          </div>
        </div>
      ) : isSearching ? (
        <div>
          {searchType === 'player' ? (
            playerResults.length === 0 ? (
              <div className="text-center py-16 text-slate-400 bg-slate-800/40 border border-dashed border-slate-700 rounded-2xl">
                <p className="text-4xl mb-3">🔍</p>
                <p>'{search}' 선수의 기록이 없습니다</p>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-lg font-bold text-white">👤 {search} 통산 기록</h2>
                  <span className="text-amber-300 font-bold text-sm">통산 ⚽ {totalGoals}골 · {playerResults.length}시즌</span>
                </div>
                <div className="space-y-2">
                  {playerResults.map((r, idx) => {
                    const color = displayColor(teams.find(t => t.name === r.team)?.color)
                    return (
                      <div key={idx} className="bg-slate-800 border border-slate-700 rounded-xl px-4 py-3 flex items-center gap-3 flex-wrap">
                        <span className="text-white font-bold text-sm flex-shrink-0 w-20">{r.season}</span>
                        {r.team && <span className="font-bold text-sm flex-shrink-0" style={{ color }}>{r.team}</span>}
                        <span className="text-amber-300 font-bold text-sm flex-shrink-0">⚽ {r.goals}골</span>
                        {r.awards.map((aw, i) => (
                          <span key={i} className="text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0" style={{ background: `${aw.color}22`, color: aw.color, border: `1px solid ${aw.color}55` }}>
                            {aw.icon} {aw.label}
                          </span>
                        ))}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          ) : (
            teamResults.length === 0 ? (
              <div className="text-center py-16 text-slate-400 bg-slate-800/40 border border-dashed border-slate-700 rounded-2xl">
                <p className="text-4xl mb-3">🔍</p>
                <p>'{search}' 팀의 기록이 없습니다</p>
              </div>
            ) : (
              <div>
                <h2 className="text-lg font-bold text-white mb-3">🛡️ {search} 시즌별 기록 ({teamResults.length}시즌)</h2>
                <p className="text-slate-500 text-xs mb-2">※ 각 시즌을 눌러 전적·팀원을 확인하세요.</p>
                <div className="space-y-2">
                  {teamResults.map((r, idx) => (<TeamResultCard key={idx} r={r} />))}
                </div>
              </div>
            )
          )}
        </div>
      ) : (
        <>
          <h2 className="text-xl font-bold text-white mb-3">📚 저장된 시즌</h2>
          {archives.length === 0 ? (
            <div className="text-center py-16 text-slate-400 bg-slate-800/40 border border-dashed border-slate-700 rounded-2xl">
              <p className="text-4xl mb-3">🏆</p>
              <p>저장된 아카이브가 없습니다</p>
              {canEdit && <p className="text-sm mt-2">시즌 전환 1단계에서 시즌 기록을 저장해 주세요.</p>}
            </div>
          ) : (
            <div className="space-y-4">
              {archivesByYear.map(([year, items]) => {
                const yearOpen = !!openYears[year]
                return (
                  <div key={year}>
                    <button onClick={() => toggleYear(year)} className={`w-full flex items-center justify-between px-4 py-3 rounded-xl transition-colors ${yearOpen ? 'bg-emerald-500/15 border border-emerald-500/40' : 'bg-slate-700/60 border border-slate-600 hover:bg-slate-700'}`}>
                      <div className="flex items-center gap-2">
                        <span className="text-emerald-300 text-lg font-extrabold">📅 {year}년</span>
                        <span className="text-slate-400 text-sm">· {items.length}개 시즌</span>
                      </div>
                      <span className="text-slate-300 text-base">{yearOpen ? '▲' : '▼'}</span>
                    </button>
                    {yearOpen && (
                      <div className="mt-2 ml-3 pl-3 border-l-2 border-emerald-500/30 space-y-2">
                        {items.map((a) => (<ArchiveCard key={a.id} a={a} />))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      <div style={{ height: '40px', width: '100%' }} aria-hidden="true"></div>
    </div>
  )
}

export default SeasonArchive