/* ================================================================
   NBA Stats App - 纯前端NBA球员数据统计网站
   数据来源: api.server.nbaapi.com
   支持 CORS，无需 API Key，免费使用
   ================================================================ */

// ==================== CONFIG ====================
const CONFIG = {
  API_BASE: 'https://api.server.nbaapi.com/api',
  CURRENT_SEASON: 2025,
  MIN_SEASON: 2000,
  CACHE_PREFIX: 'nba2_',
  REQUEST_TIMEOUT: 10000,
  SEARCH_DEBOUNCE: 200,
  MAX_COMPARE_PLAYERS: 5,
  PLAYER_LIST_KEY: 'player_list_v2',
};

// ==================== State Manager ====================
const State = {
  currentPlayer: null,       // { playerId, playerName, position, team }
  currentStats: null,        // per-game stats for current player/season
  currentAdvanced: null,     // advanced stats from API
  careerData: [],            // [{ season, pts, reb, ast, ... }]
  compareList: [],           // [{ playerId, playerName, team, stats }]
  allPlayers: [],            // [{ playerId, playerName, team }] - full player list
  playersLoaded: false,
  theme: 'light',
  activeMetric: 'pts',
  careerSort: { field: null, asc: false },
};

// ==================== Cache Helper ====================
function cacheGet(key) {
  try {
    const item = sessionStorage.getItem(CONFIG.CACHE_PREFIX + key);
    if (!item) return null;
    const parsed = JSON.parse(item);
    if (Date.now() > parsed.expiry) {
      sessionStorage.removeItem(CONFIG.CACHE_PREFIX + key);
      return null;
    }
    return parsed.data;
  } catch { return null; }
}

function cacheSet(key, data, ttlMinutes = 30) {
  try {
    sessionStorage.setItem(CONFIG.CACHE_PREFIX + key, JSON.stringify({
      data, expiry: Date.now() + ttlMinutes * 60 * 1000,
    }));
  } catch { /* ignore */ }
}

// ==================== API Service ====================
async function apiFetch(endpoint, useCache = true) {
  const url = CONFIG.API_BASE + endpoint;
  const cacheKey = endpoint.replace(/[?&=]/g, '_');

  if (useCache) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.REQUEST_TIMEOUT);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      if (res.status === 404) return null;
      throw new Error(`API 请求失败: ${res.status}`);
    }
    const json = await res.json();
    if (useCache) cacheSet(cacheKey, json);
    return json;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('请求超时，请检查网络连接');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ==================== Player List Loading ====================
async function loadAllPlayers(forceRefresh = false) {
  if (!forceRefresh && State.playersLoaded && State.allPlayers.length > 0) return;

  // Check cache
  const cached = cacheGet(CONFIG.PLAYER_LIST_KEY);
  if (!forceRefresh && cached && cached.length > 0) {
    State.allPlayers = cached;
    State.playersLoaded = true;
    return;
  }

  // Fetch first page to get total
  const firstPage = await apiFetch(`/playertotals?season=${CONFIG.CURRENT_SEASON}&pageSize=100&page=1`, false);
  if (!firstPage || !firstPage.data) throw new Error('无法加载球员列表');

  const totalPages = firstPage.pagination.pages;
  const allData = [...firstPage.data];

  // Fetch remaining pages in parallel batches of 3
  const BATCH_SIZE = 3;
  for (let i = 2; i <= totalPages; i += BATCH_SIZE) {
    const batch = [];
    for (let j = i; j < i + BATCH_SIZE && j <= totalPages; j++) {
      batch.push(apiFetch(`/playertotals?season=${CONFIG.CURRENT_SEASON}&pageSize=100&page=${j}`, false));
    }
    const results = await Promise.allSettled(batch);
    results.forEach(r => {
      if (r.status === 'fulfilled' && r.value && r.value.data) {
        allData.push(...r.value.data);
      }
    });
  }

  // Build player list (unique by playerId)
  const seen = new Set();
  State.allPlayers = allData
    .filter(p => {
      if (seen.has(p.playerId)) return false;
      seen.add(p.playerId);
      return true;
    })
    .map(p => ({
      playerId: p.playerId,
      playerName: p.playerName,
      team: p.team,
      position: p.position,
    }));

  State.playersLoaded = true;
  cacheSet(CONFIG.PLAYER_LIST_KEY, State.allPlayers, 60);
}

// ==================== Data Fetching ====================
async function fetchPlayerTotals(playerId, season) {
  const params = new URLSearchParams({ season, playerId });
  const result = await apiFetch(`/playertotals?${params}`);
  if (!result || !result.data || result.data.length === 0) return null;
  return result.data[0];
}

async function fetchPlayerAdvanced(playerId, season) {
  const params = new URLSearchParams({ season, playerId });
  const result = await apiFetch(`/playeradvancedstats?${params}`);
  if (!result || !result.data || result.data.length === 0) return null;
  return result.data[0];
}

// Convert season totals to per-game averages
function totalsToPerGame(totals) {
  if (!totals) return null;
  const gp = totals.games || 1;
  return {
    playerId: totals.playerId,
    playerName: totals.playerName,
    season: totals.season,
    team: totals.team,
    position: totals.position,
    age: totals.age,
    games_played: gp,
    min: gp > 0 ? (totals.minutesPg / gp) : 0,  // minutesPg is actually total min
    pts: gp > 0 ? +(totals.points / gp).toFixed(1) : 0,
    reb: gp > 0 ? +(totals.totalRb / gp).toFixed(1) : 0,
    ast: gp > 0 ? +(totals.assists / gp).toFixed(1) : 0,
    stl: gp > 0 ? +(totals.steals / gp).toFixed(1) : 0,
    blk: gp > 0 ? +(totals.blocks / gp).toFixed(1) : 0,
    fg_pct: totals.fieldPercent || 0,
    fg3_pct: totals.threePercent || 0,
    ft_pct: totals.ftPercent || 0,
    fga: gp > 0 ? +(totals.fieldAttempts / gp).toFixed(1) : 0,
    fgm: gp > 0 ? +(totals.fieldGoals / gp).toFixed(1) : 0,
    fg3a: gp > 0 ? +(totals.threeAttempts / gp).toFixed(1) : 0,
    fg3m: gp > 0 ? +(totals.threeFg / gp).toFixed(1) : 0,
    fta: gp > 0 ? +(totals.ftAttempts / gp).toFixed(1) : 0,
    ftm: gp > 0 ? +(totals.ft / gp).toFixed(1) : 0,
    turnover: gp > 0 ? +(totals.turnovers / gp).toFixed(1) : 0,
    oreb: gp > 0 ? +(totals.offensiveRb / gp).toFixed(1) : 0,
    dreb: gp > 0 ? +(totals.defensiveRb / gp).toFixed(1) : 0,
    // totals for reference
    total_pts: totals.points,
    total_reb: totals.totalRb,
    total_ast: totals.assists,
  };
}

// ==================== Search ====================
function searchPlayersLocal(query) {
  if (!query || query.trim().length < 1) return [];
  const q = query.toLowerCase().trim();
  return State.allPlayers
    .filter(p => p.playerName.toLowerCase().includes(q))
    .slice(0, 10);
}

// ==================== UI Helpers ====================
function el(id) { return document.getElementById(id); }

function showLoading(show) {
  el('loadingOverlay').style.display = show ? 'flex' : 'none';
}

function showEmptyState(show) {
  el('emptyState').style.display = show ? 'block' : 'none';
}

function showError(message, retryFn) {
  const existing = document.querySelector('.error-box');
  if (existing) existing.remove();

  const box = document.createElement('div');
  box.className = 'error-box';
  box.innerHTML = `
    <i class="fas fa-exclamation-triangle"></i>
    <p>${message}</p>
    ${retryFn ? '<button class="btn btn-outline retry-btn"><i class="fas fa-redo"></i> 重试</button>' : ''}
  `;
  el('loadingOverlay').insertAdjacentElement('afterend', box);

  if (retryFn) {
    box.querySelector('.retry-btn').addEventListener('click', () => {
      box.remove();
      retryFn();
    });
  }
}

// ==================== UI Renderer ====================
function renderCurrentPlayerMini() {
  const container = el('currentPlayerInfo');
  const p = State.currentPlayer;
  if (!p) {
    container.innerHTML = '<p class="placeholder-text">搜索并选择一名球员</p>';
    el('btnAddToCompare').disabled = true;
    return;
  }
  container.innerHTML = `
    <div class="mini-player-card">
      <div class="mini-avatar">${p.playerName.split(' ').map(n=>n[0]).join('').slice(0,2)}</div>
      <div>
        <div class="mini-name">${p.playerName}</div>
        <div class="mini-team">${p.team || ''} ${p.position ? '· ' + p.position : ''}</div>
      </div>
    </div>
  `;
  el('btnAddToCompare').disabled = false;
}

function renderPlayerProfile() {
  const p = State.currentPlayer;
  const stats = State.currentStats;
  if (!p) return;

  el('playerProfile').style.display = 'block';
  el('emptyState').style.display = 'none';

  el('profileInfo').innerHTML = `
    <h1>${p.playerName}</h1>
    <div class="meta">
      <span><i class="fas fa-users"></i> ${p.team || '未知球队'}</span>
      <span><i class="fas fa-map-pin"></i> ${p.position || '—'}</span>
      ${stats ? `<span><i class="fas fa-calendar-check"></i> ${stats.games_played} 场</span>` : ''}
      ${stats && stats.age ? `<span><i class="fas fa-calendar"></i> ${stats.age} 岁</span>` : ''}
    </div>
  `;

  if (stats) {
    const items = [
      { label: '场均得分', value: stats.pts, highlight: true },
      { label: '场均篮板', value: stats.reb },
      { label: '场均助攻', value: stats.ast },
      { label: '场均抢断', value: stats.stl },
      { label: '场均盖帽', value: stats.blk },
      { label: '投篮命中率', value: (stats.fg_pct * 100).toFixed(1) + '%' },
      { label: '三分命中率', value: (stats.fg3_pct * 100).toFixed(1) + '%' },
      { label: '罚球命中率', value: (stats.ft_pct * 100).toFixed(1) + '%' },
      { label: '场均时间', value: stats.min.toFixed(1) + ' min' },
      { label: '总得分', value: stats.total_pts, sub: stats.season + '赛季' },
    ];

    el('statsCards').innerHTML = items.map(item => `
      <div class="stat-card ${item.highlight ? 'highlight' : ''}">
        <div class="stat-value">${item.value}</div>
        <div class="stat-label">${item.label}</div>
        ${item.sub ? `<div class="stat-sub">${item.sub}</div>` : ''}
      </div>
    `).join('');
  }

  renderAdvancedStats(State.currentAdvanced, stats);
}

function renderAdvancedStats(advanced, perGame) {
  if (!advanced && !perGame) {
    el('advancedStats').style.display = 'none';
    return;
  }
  el('advancedStats').style.display = 'block';

  const items = [];
  if (advanced) {
    if (advanced.per != null) items.push({ value: advanced.per.toFixed(1), label: 'PER (效率值)', desc: '球员效率值，联盟平均15' });
    if (advanced.tsPercent != null) items.push({ value: (advanced.tsPercent * 100).toFixed(1) + '%', label: '真实命中率 (TS%)', desc: '综合两分、三分、罚球的效率' });
    if (advanced.usagePercent != null) items.push({ value: advanced.usagePercent.toFixed(1) + '%', label: '使用率 (USG%)', desc: '在场时消耗的进攻回合占比' });
  }
  if (perGame) {
    const astTo = perGame.turnover > 0 ? (perGame.ast / perGame.turnover).toFixed(2) : '∞';
    items.push({ value: astTo, label: '助攻失误比', desc: '衡量传球效率' });
    if (advanced && advanced.winShares != null) items.push({ value: advanced.winShares.toFixed(1), label: '胜利贡献值 (WS)', desc: '对球队胜利的贡献' });
    if (advanced && advanced.vorp != null) items.push({ value: advanced.vorp.toFixed(1), label: '不可替代值 (VORP)', desc: '相比替补球员的额外贡献' });
  }

  el('advancedStatsGrid').innerHTML = items.map(item => `
    <div class="advanced-card">
      <div class="adv-value">${item.value}</div>
      <div class="adv-label">${item.label}</div>
      <div class="adv-desc">${item.desc}</div>
    </div>
  `).join('');
}

// ==================== Career Table ====================
function renderCareerTable() {
  const data = State.careerData;
  if (!data || data.length === 0) {
    el('seasonTable').style.display = 'none';
    return;
  }
  el('seasonTable').style.display = 'block';

  const { field, asc } = State.careerSort;
  let sorted = [...data];
  if (field) {
    sorted.sort((a, b) => {
      const va = a[field] ?? 0;
      const vb = b[field] ?? 0;
      return asc ? va - vb : vb - va;
    });
  }

  el('careerTableBody').innerHTML = sorted.map(row => {
    const isCurrent = row.season === CONFIG.CURRENT_SEASON;
    return `
      <tr class="${isCurrent ? 'current-season' : ''}">
        <td>${row.season}-${String(row.season + 1).slice(2)}</td>
        <td>${row.team || '—'}</td>
        <td>${row.games_played ?? '—'}</td>
        <td>${row.pts ?? '—'}</td>
        <td>${row.reb ?? '—'}</td>
        <td>${row.ast ?? '—'}</td>
        <td>${row.stl ?? '—'}</td>
        <td>${row.blk ?? '—'}</td>
        <td>${row.fg_pct ? (row.fg_pct * 100).toFixed(1) + '%' : '—'}</td>
        <td>${row.fg3_pct ? (row.fg3_pct * 100).toFixed(1) + '%' : '—'}</td>
        <td>${row.ft_pct ? (row.ft_pct * 100).toFixed(1) + '%' : '—'}</td>
        <td>${row.min ? row.min.toFixed(1) : '—'}</td>
      </tr>
    `;
  }).join('');
}

// ==================== Compare List ====================
function renderCompareList() {
  const list = el('compareList');
  el('compareCount').textContent = `${State.compareList.length}/${CONFIG.MAX_COMPARE_PLAYERS}`;
  el('clearCompare').style.display = State.compareList.length > 0 ? 'inline-flex' : 'none';
  el('btnCompare').disabled = State.compareList.length < 2;

  if (State.compareList.length === 0) {
    list.innerHTML = '<li style="color:var(--text-muted);font-size:0.85rem;text-align:center;padding:10px;">尚未添加球员</li>';
    return;
  }

  list.innerHTML = State.compareList.map((p, i) => `
    <li class="compare-list-item">
      <span>${p.playerName} <small style="color:var(--text-secondary)">${p.team || ''}</small></span>
      <button class="remove-compare" data-index="${i}" title="移除"><i class="fas fa-times"></i></button>
    </li>
  `).join('');

  list.querySelectorAll('.remove-compare').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      State.compareList.splice(parseInt(btn.dataset.index), 1);
      renderCompareList();
      if (State.compareList.length < 2) el('compareCharts').style.display = 'none';
    });
  });
}

// ==================== Search Dropdown ====================
let searchTimeout = null;

function setupSearch() {
  const input = el('searchInput');
  const dropdown = el('searchDropdown');
  const clearBtn = el('searchClear');

  input.addEventListener('input', () => {
    clearTimeout(searchTimeout);
    const query = input.value.trim();
    clearBtn.style.display = query.length > 0 ? 'flex' : 'none';

    if (query.length < 1) {
      dropdown.classList.remove('show');
      return;
    }

    searchTimeout = setTimeout(() => {
      if (!State.playersLoaded) {
        dropdown.innerHTML = '<div class="search-dropdown-no-result"><i class="fas fa-spinner fa-spin"></i> 加载球员列表中...</div>';
        dropdown.classList.add('show');
        return;
      }

      const results = searchPlayersLocal(query);
      if (results.length === 0) {
        dropdown.innerHTML = '<div class="search-dropdown-no-result">未找到匹配的球员</div>';
      } else {
        dropdown.innerHTML = results.map(p => `
          <div class="search-dropdown-item" data-pid="${p.playerId}">
            <div class="player-thumb"><i class="fas fa-user"></i></div>
            <div>
              <div class="player-name">${highlightMatch(p.playerName, query)}</div>
              <div class="player-team">${p.team || ''} ${p.position ? '· ' + p.position : ''}</div>
            </div>
          </div>
        `).join('');

        dropdown.querySelectorAll('.search-dropdown-item').forEach(item => {
          item.addEventListener('click', () => {
            selectPlayerById(item.dataset.pid);
            dropdown.classList.remove('show');
            input.value = '';
            clearBtn.style.display = 'none';
          });
        });
      }
      dropdown.classList.add('show');
    }, CONFIG.SEARCH_DEBOUNCE);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { dropdown.classList.remove('show'); input.blur(); }
  });

  clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.style.display = 'none';
    dropdown.classList.remove('show');
    input.focus();
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrapper')) dropdown.classList.remove('show');
  });
}

function highlightMatch(name, query) {
  const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return name.replace(regex, '<mark>$1</mark>');
}

// ==================== Player Selection ====================
async function selectPlayerById(playerId) {
  showLoading(true);

  try {
    // Find player info from cached list
    const info = State.allPlayers.find(p => p.playerId === playerId);
    State.currentPlayer = info || { playerId, playerName: playerId, team: '', position: '' };

    // Fetch current season data in parallel
    const [totals, advanced] = await Promise.all([
      fetchPlayerTotals(playerId, CONFIG.CURRENT_SEASON),
      fetchPlayerAdvanced(playerId, CONFIG.CURRENT_SEASON),
    ]);

    State.currentStats = totalsToPerGame(totals);
    State.currentAdvanced = advanced;
    State.careerData = [];

    renderPlayerProfile();
    renderCurrentPlayerMini();
    showEmptyState(false);

    // Load career data
    await loadCareerData(playerId);
    renderCareerTable();
    renderTrendChart();
    State.activeMetric = 'pts';

  } catch (err) {
    showError('加载球员数据失败: ' + err.message, () => selectPlayerById(playerId));
  } finally {
    showLoading(false);
  }
}

async function loadCareerData(playerId) {
  State.careerData = [];
  let emptyCount = 0;

  for (let season = CONFIG.CURRENT_SEASON; season >= CONFIG.MIN_SEASON; season--) {
    try {
      const totals = await fetchPlayerTotals(playerId, season);
      if (totals) {
        const perGame = totalsToPerGame(totals);
        if (perGame) {
          State.careerData.push(perGame);
          emptyCount = 0;
          continue;
        }
      }
      emptyCount++;
      if (emptyCount >= 3) break;
    } catch {
      emptyCount++;
      if (emptyCount >= 3) break;
    }
  }

  State.careerData.sort((a, b) => b.season - a.season);
}

// ==================== Charts ====================
let trendChart = null;
let compareBarChart = null;
let compareRadarChart = null;

const METRIC_LABELS = { pts: '场均得分', reb: '场均篮板', ast: '场均助攻', stl: '场均抢断', blk: '场均盖帽' };
const METRIC_COLORS = { pts: '#e63946', reb: '#1d428a', ast: '#2ecc71', stl: '#f39c12', blk: '#9b59b6' };

function getChartColors() {
  const style = getComputedStyle(document.documentElement);
  return {
    text: style.getPropertyValue('--text-secondary').trim(),
    grid: style.getPropertyValue('--border').trim(),
  };
}

function renderTrendChart(metric = 'pts') {
  const data = State.careerData;
  if (!data || data.length === 0) {
    el('trendChart').style.display = 'none';
    return;
  }
  el('trendChart').style.display = 'block';
  State.activeMetric = metric;

  // Update buttons
  el('trendChart').querySelectorAll('.metric-btn').forEach(btn => {
    btn.classList.toggle('btn-active', btn.dataset.metric === metric);
  });

  const sorted = [...data].sort((a, b) => a.season - b.season);
  const labels = sorted.map(d => `${d.season}-${String(d.season + 1).slice(2)}`);
  const values = sorted.map(d => d[metric] ?? 0);

  if (trendChart) trendChart.destroy();
  const colors = getChartColors();

  trendChart = new Chart(el('trendCanvas').getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: METRIC_LABELS[metric],
        data: values,
        borderColor: METRIC_COLORS[metric],
        backgroundColor: METRIC_COLORS[metric] + '20',
        borderWidth: 2.5,
        pointRadius: 5,
        pointHoverRadius: 8,
        fill: true,
        tension: 0.3,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: false, grid: { color: colors.grid }, ticks: { color: colors.text } },
        x: { grid: { display: false }, ticks: { color: colors.text, maxTicksLimit: 10 } },
      },
    },
  });
}

function renderCompareCharts() {
  if (State.compareList.length < 2) { el('compareCharts').style.display = 'none'; return; }
  el('compareCharts').style.display = 'block';
  renderCompareBarChart();
  renderCompareRadarChart();
}

function renderCompareBarChart() {
  const players = State.compareList;
  const metrics = ['pts', 'reb', 'ast', 'stl', 'blk'];
  const colors = getChartColors();

  if (compareBarChart) compareBarChart.destroy();
  compareBarChart = new Chart(el('compareBarCanvas').getContext('2d'), {
    type: 'bar',
    data: {
      labels: metrics.map(m => METRIC_LABELS[m]),
      datasets: players.map((p, i) => ({
        label: p.playerName,
        data: metrics.map(m => p.stats?.[m] ?? 0),
        backgroundColor: Object.values(METRIC_COLORS)[i % 5] + '99',
        borderColor: Object.values(METRIC_COLORS)[i % 5],
        borderWidth: 1.5,
        borderRadius: 4,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { color: colors.text } } },
      scales: {
        y: { beginAtZero: true, grid: { color: colors.grid }, ticks: { color: colors.text } },
        x: { grid: { display: false }, ticks: { color: colors.text } },
      },
    },
  });
}

function renderCompareRadarChart() {
  const players = State.compareList;
  const metrics = ['pts', 'reb', 'ast', 'stl', 'blk'];

  const maxVals = {};
  metrics.forEach(m => {
    maxVals[m] = Math.max(...players.map(p => p.stats?.[m] || 0), 1);
  });

  if (compareRadarChart) compareRadarChart.destroy();
  const colors = getChartColors();

  compareRadarChart = new Chart(el('compareRadarCanvas').getContext('2d'), {
    type: 'radar',
    data: {
      labels: ['得分', '篮板', '助攻', '抢断', '盖帽'],
      datasets: players.map((p, i) => ({
        label: p.playerName,
        data: metrics.map(m => ((p.stats?.[m] || 0) / maxVals[m]) * 100),
        borderColor: Object.values(METRIC_COLORS)[i % 5],
        backgroundColor: Object.values(METRIC_COLORS)[i % 5] + '22',
        borderWidth: 2,
        pointRadius: 4,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { color: colors.text } } },
      scales: {
        r: {
          beginAtZero: true, max: 100,
          ticks: { display: false },
          grid: { color: colors.grid },
          pointLabels: { color: colors.text },
        },
      },
    },
  });
}

// ==================== Theme ====================
function initTheme() {
  const saved = localStorage.getItem('nba-theme');
  State.theme = saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme();
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', State.theme);
  localStorage.setItem('nba-theme', State.theme);
}

function toggleTheme() {
  State.theme = State.theme === 'light' ? 'dark' : 'light';
  applyTheme();
  const icon = el('themeToggle').querySelector('i');
  icon.className = State.theme === 'light' ? 'fas fa-moon' : 'fas fa-sun';
  if (trendChart) renderTrendChart(State.activeMetric);
  if (State.compareList.length >= 2) renderCompareCharts();
}

// ==================== Event Handlers ====================
function setupEventListeners() {
  el('themeToggle').addEventListener('click', toggleTheme);

  el('btnAddToCompare').addEventListener('click', () => {
    const p = State.currentPlayer;
    if (!p) return;
    if (State.compareList.some(x => x.playerId === p.playerId)) {
      alert('该球员已在对比列表中'); return;
    }
    if (State.compareList.length >= CONFIG.MAX_COMPARE_PLAYERS) {
      alert(`最多只能对比 ${CONFIG.MAX_COMPARE_PLAYERS} 名球员`); return;
    }
    State.compareList.push({
      playerId: p.playerId,
      playerName: p.playerName,
      team: p.team,
      stats: State.currentStats,
    });
    renderCompareList();
  });

  el('btnCompare').addEventListener('click', async () => {
    if (State.compareList.length < 2) return;
    showLoading(true);
    // Refresh stats for all compare players
    for (const p of State.compareList) {
      try {
        const totals = await fetchPlayerTotals(p.playerId, CONFIG.CURRENT_SEASON);
        p.stats = totalsToPerGame(totals);
        p.playerName = totals?.playerName || p.playerName;
        p.team = totals?.team || p.team;
      } catch { /* keep old data */ }
    }
    showLoading(false);
    renderCompareCharts();
    el('compareCharts').scrollIntoView({ behavior: 'smooth' });
  });

  el('clearCompare').addEventListener('click', () => {
    State.compareList = [];
    renderCompareList();
    el('compareCharts').style.display = 'none';
  });

  el('trendChart').addEventListener('click', (e) => {
    const btn = e.target.closest('.metric-btn');
    if (btn) renderTrendChart(btn.dataset.metric);
  });

  el('careerTable').addEventListener('click', (e) => {
    const th = e.target.closest('th');
    if (!th || !th.dataset.sort) return;
    if (State.careerSort.field === th.dataset.sort) {
      State.careerSort.asc = !State.careerSort.asc;
    } else {
      State.careerSort.field = th.dataset.sort;
      State.careerSort.asc = false;
    }
    el('careerTable').querySelectorAll('th').forEach(h => h.classList.remove('sorted'));
    th.classList.add('sorted');
    th.querySelector('i').className = State.careerSort.asc ? 'fas fa-sort-up' : 'fas fa-sort-down';
    renderCareerTable();
  });

  // Quick player buttons
  document.querySelectorAll('.quick-player').forEach(btn => {
    btn.addEventListener('click', async () => {
      showLoading(true);
      try {
        if (!State.playersLoaded) await loadAllPlayers();
        const results = searchPlayersLocal(btn.dataset.name);
        if (results.length > 0) {
          await selectPlayerById(results[0].playerId);
        } else {
          showError(`未找到球员: ${btn.dataset.name}`);
        }
      } catch (err) {
        showError(err.message);
      } finally {
        showLoading(false);
      }
    });
  });

  // Sidebar toggle (mobile)
  el('sidebarToggle').addEventListener('click', () => {
    el('sidebar').classList.toggle('open');
  });

  document.querySelector('.main-content').addEventListener('click', () => {
    if (window.innerWidth <= 768) el('sidebar').classList.remove('open');
  });
}

// ==================== App Init ====================
async function init() {
  initTheme();
  setupSearch();
  setupEventListeners();

  // Load player list in background
  loadAllPlayers().catch(err => {
    console.error('加载球员列表失败:', err);
  });

  // Auto-load LeBron James as demo
  try {
    // Wait a moment for player list to load
    await new Promise(r => setTimeout(r, 500));
    if (!State.playersLoaded) {
      await loadAllPlayers();
    }
    const bron = State.allPlayers.find(p => p.playerId === 'jamesle01');
    if (bron) {
      await selectPlayerById(bron.playerId);
    }
  } catch {
    showEmptyState(true);
  }
}

document.addEventListener('DOMContentLoaded', init);
