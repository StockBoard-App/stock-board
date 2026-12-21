(function () {
  var TOKEN_KEY = 'live_inventory_session_token';
  var FILTERS_KEY = 'live_inventory_filters_v1';
  var THEME_KEY = 'live_inventory_theme_v1';

  function getApiUrl() {
    return (window.APP_CONFIG && window.APP_CONFIG.apiUrl) ? String(window.APP_CONFIG.apiUrl).trim() : '';
  }

  function getCurrentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function syncThemeButtons() {
    var active = getCurrentTheme();
    var btns = document.querySelectorAll('[data-theme-set]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', String(btns[i].getAttribute('data-theme-set') === active));
    }
  }

  function applyTheme(theme, persist) {
    var resolved = theme === 'dark' ? 'dark' : 'light';
    if (resolved === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, resolved);
      } catch (e) {}
    }
    syncThemeButtons();
  }

  function switchTheme(theme, ev) {
    var next = theme === 'dark' ? 'dark' : 'light';
    if (next === getCurrentTheme()) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !reduce) {
      if (ev && ev.clientX != null) {
        document.documentElement.style.setProperty('--wipe-x', ev.clientX + 'px');
        document.documentElement.style.setProperty('--wipe-y', ev.clientY + 'px');
      }
      document.startViewTransition(function () { applyTheme(next, true); });
    } else {
      applyTheme(next, true);
    }
  }

  function loadSavedFilters() {
    try {
      var raw = localStorage.getItem(FILTERS_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  var savedFilters = loadSavedFilters() || {};

  var state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    user: null,
    freshness: null,
    lastUpdated: '',
    settings: null,
    vehicles: [],
    filterNewUsed: savedFilters.filterNewUsed || 'ALL',
    filterMake: savedFilters.filterMake || '',
    filterModel: savedFilters.filterModel || '',
    sortBy: savedFilters.sortBy || 'price_asc',
    searchQuery: savedFilters.searchQuery || '',
    currentVehicleId: null,
    refreshTimer: null,
    estDebounce: null,
    estReqSeq: 0,
    activeRequests: 0,
    pendingSoldPayload: null,
    historyExpanded: false,
    cachedHistory: [],
    dashboard: null,
    teamDashboard: null,
    dashboardMode: 'team',
    dashboardSelectedName: '',
    activeTab: 'dashboard',
    adminUsers: [],
    offline: !navigator.onLine,
    navHistoryDepth: 0,
    currentNav: null,
    openSheetId: null,
    isPoppingState: false
  };

  function saveFilters() {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify({
        filterNewUsed: state.filterNewUsed,
        filterMake: state.filterMake,
        filterModel: state.filterModel,
        sortBy: state.sortBy,
        searchQuery: state.searchQuery
      }));
    } catch (e) {}
  }

  function $(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtMoney(n) {
    if (n === null || n === undefined || n === '') return '';
    return '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
  }

  function fmtMoneyCents(n) {
    if (n === null || n === undefined || n === '') return '';
    return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtCommaInt(n) {
    var num = parseInt(String(n == null ? '0' : n).replace(/[^\d]/g, ''), 10);
    if (isNaN(num)) num = 0;
    return num.toLocaleString('en-US');
  }

  function parseMoneyInput(val) {
    var digits = String(val == null ? '' : val).replace(/[^\d]/g, '');
    if (!digits) return 0;
    return parseInt(digits, 10) || 0;
  }

  function fmtTimeShort(iso) {
    if (!iso) return 'Never';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function fmtTime(iso) {
    if (!iso) return 'Never';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function getInitials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
  }

  function setOfflineState(isOffline) {
    state.offline = Boolean(isOffline);
    var banner = $('offline-banner');
    if (banner) banner.classList.toggle('hidden', !state.offline);
  }

  function updateSpinner(delta, label) {
    state.activeRequests = Math.max(0, state.activeRequests + delta);
    var el = $('loading-spinner');
    if (!el) return;
    if (state.activeRequests > 0) {
      if (label) $('loading-text').textContent = label;
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  }

  function invokeApi(showSpinner, action, payload) {
    var url = getApiUrl();
    if (!url) {
      return Promise.reject(new Error('API endpoint is not configured'));
    }
    if (!navigator.onLine) {
      setOfflineState(true);
      var offlineErr = new Error('No connection');
      offlineErr.isNetwork = true;
      return Promise.reject(offlineErr);
    }

    if (showSpinner) updateSpinner(1, 'Loading...');
    var reqBody = Object.assign({ action: action, token: state.token }, payload || {});
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(reqBody),
      cache: 'no-store'
    }).then(function (resp) {
      if (!resp.ok) {
        throw new Error('Server error (' + resp.status + ')');
      }
      return resp.json();
    }).then(function (data) {
      if (showSpinner) updateSpinner(-1);
      setOfflineState(false);
      return data;
    }).catch(function (err) {
      if (showSpinner) updateSpinner(-1);
      if (err && (err.name === 'TypeError' || !navigator.onLine)) {
        setOfflineState(true);
        var netErr = new Error('No connection');
        netErr.isNetwork = true;
        throw netErr;
      }
      throw err;
    });
  }

  function callApi(action, payload) {
    return invokeApi(true, action, payload);
  }

  function callApiQuiet(action, payload) {
    return invokeApi(false, action, payload);
  }

  function showView(viewId) {
    var views = ['view-login', 'view-dashboard', 'view-search', 'view-detail', 'view-review', 'view-imports', 'view-admin'];
    for (var i = 0; i < views.length; i++) {
      $(views[i]).classList.toggle('hidden', views[i] !== viewId);
    }
  }

  function navKey(nav) {
    if (!nav) return '';
    return JSON.stringify({
      v: nav.view || '',
      t: nav.tab || '',
      dm: nav.dashboardMode || '',
      pn: nav.personName || '',
      vid: nav.vehicleId || '',
      sh: nav.sheet || ''
    });
  }

  function recordNav(nav, replace) {
    if (!window.history || !window.history.pushState) return;
    var entry = {
      view: (nav && nav.view) || '',
      tab: (nav && nav.tab) || '',
      dashboardMode: (nav && nav.dashboardMode) || '',
      personName: (nav && nav.personName) || '',
      vehicleId: (nav && nav.vehicleId) || '',
      sheet: (nav && nav.sheet) || ''
    };
    if (replace || state.isPoppingState) {
      try { window.history.replaceState(entry, ''); } catch (e) {}
      state.currentNav = entry;
      return;
    }
    if (state.currentNav && navKey(state.currentNav) === navKey(entry)) {
      return;
    }
    try {
      window.history.pushState(entry, '');
      state.navHistoryDepth++;
    } catch (e) {}
    state.currentNav = entry;
  }

  function hideSheetsDom() {
    $('sheet-backdrop').classList.add('hidden');
    $('sheet-account').classList.add('hidden');
    $('sheet-sort').classList.add('hidden');
    $('sheet-confirm-sold').classList.add('hidden');
    $('sheet-edit-user').classList.add('hidden');
    state.openSheetId = null;
  }

  function showSheetDom(sheetId) {
    hideSheetsDom();
    if (!sheetId || !$(sheetId)) return;
    $('sheet-backdrop').classList.remove('hidden');
    $(sheetId).classList.remove('hidden');
    state.openSheetId = sheetId;
  }

  function closeAllSheets(fromPopstate) {
    var hadSheet = Boolean(state.openSheetId);
    hideSheetsDom();
    if (fromPopstate !== true && hadSheet && !state.isPoppingState && state.navHistoryDepth > 0 && window.history && window.history.back) {
      window.history.back();
    }
  }

  function openSheet(sheetId) {
    showSheetDom(sheetId);
    if (!state.isPoppingState && state.currentNav) {
      recordNav(Object.assign({}, state.currentNav, { sheet: sheetId }), false);
    }
  }

  function restoreNavState(nav) {
    if (!state.token) {
      initLoginScreen();
      return;
    }
    if (!nav || !nav.view || nav.view === 'login') {
      return;
    }
    state.navHistoryDepth = Math.max(0, state.navHistoryDepth - 1);
    var prev = state.currentNav || {};
    var samePage = (
      prev.view === nav.view &&
      prev.tab === nav.tab &&
      prev.dashboardMode === nav.dashboardMode &&
      prev.personName === nav.personName &&
      prev.vehicleId === nav.vehicleId
    );
    state.isPoppingState = true;
    try {
      if (nav.sheet) showSheetDom(nav.sheet);
      else hideSheetsDom();
      state.currentNav = nav;
      if (samePage) return;

      if (nav.view === 'view-dashboard') {
        setActiveNav('dashboard');
        showView('view-dashboard');
        if (isManagerOrAdmin() && nav.dashboardMode === 'team') {
          state.dashboardMode = 'team';
          if (state.teamDashboard) renderTeamDashboard();
          else loadTeamDashboard(false);
        } else {
          state.dashboardMode = 'person';
          state.dashboardSelectedName = nav.personName || '';
          if (state.dashboard && (!isManagerOrAdmin() || state.dashboard.selectedName === nav.personName)) {
            renderDashboard();
          } else {
            loadDashboard(false, isManagerOrAdmin() ? nav.personName : '');
          }
        }
      } else if (nav.view === 'view-search') {
        setActiveNav('search');
        showView('view-search');
      } else if (nav.view === 'view-detail' && nav.vehicleId) {
        setActiveNav(nav.tab || 'search');
        openVehicleDetail(nav.vehicleId, true);
      } else if (nav.view === 'view-review' && isManagerOrAdmin()) {
        setActiveNav('review');
        showView('view-review');
        loadNeedsReview();
      } else if (nav.view === 'view-imports' && isManagerOrAdmin()) {
        setActiveNav('imports');
        showView('view-imports');
        loadImportsView();
      } else if (nav.view === 'view-admin' && isManagerOrAdmin()) {
        setActiveNav('admin');
        showView('view-admin');
        loadAdminView();
      }
    } finally {
      state.isPoppingState = false;
    }
  }

  function renderFreshness() {
    var f = state.freshness;
    var banner = $('freshness-banner');
    var textEl = $('freshness-text');
    if (!f) {
      textEl.textContent = 'Data status unavailable';
      banner.classList.remove('stale');
      return;
    }
    var latestIso = f.dms_at;
    var candidates = [f.dms_at, f.vauto_new_at, f.vauto_used_at].filter(Boolean);
    for (var i = 0; i < candidates.length; i++) {
      if (!latestIso || Date.parse(candidates[i]) > Date.parse(latestIso)) {
        latestIso = candidates[i];
      }
    }
    var vautoTime = f.vauto_new_at || f.vauto_used_at;
    if (f.vauto_new_at && f.vauto_used_at) {
      vautoTime = Date.parse(f.vauto_new_at) >= Date.parse(f.vauto_used_at) ? f.vauto_new_at : f.vauto_used_at;
    }
    textEl.textContent = latestIso ? ('Updated ' + fmtTimeShort(latestIso)) : 'No imports yet';
    banner.title = 'DMS: ' + fmtTime(f.dms_at) + ' | vAuto: ' + fmtTime(vautoTime);
    banner.classList.toggle('stale', Boolean(f.dms_stale));
  }

  function isManagerOrAdmin() {
    return state.user && (state.user.role === 'manager' || state.user.role === 'admin');
  }

  function showAlert(el, msg, isOk) {
    el.textContent = msg;
    el.classList.remove('hidden', 'alert-danger', 'alert-ok');
    el.classList.add(isOk ? 'alert-ok' : 'alert-danger');
  }

  function renderSkeletonCards() {
    var cards = [];
    for (var i = 0; i < 5; i++) {
      cards.push(
        '<div class="skeleton-card">' +
          '<div style="display:flex;justify-content:space-between;gap:12px;">' +
            '<div style="flex:1;">' +
              '<div class="skel-line" style="width:68%;height:16px;"></div>' +
              '<div class="skel-line" style="width:45%;height:12px;margin-top:8px;"></div>' +
            '</div>' +
            '<div class="skel-line" style="width:74px;height:20px;"></div>' +
          '</div>' +
          '<div style="display:flex;gap:6px;margin-top:14px;">' +
            '<div class="skel-line" style="width:62px;height:22px;"></div>' +
            '<div class="skel-line" style="width:72px;height:22px;"></div>' +
            '<div class="skel-line" style="width:58px;height:22px;"></div>' +
          '</div>' +
        '</div>'
      );
    }
    $('vehicle-list').innerHTML = cards.join('');
  }

  function renderOfflineCard(targetEl) {
    if (!targetEl) return;
    targetEl.innerHTML =
      '<div class="card">' +
        '<b>No connection</b>' +
        '<div class="muted small-text" style="margin-top:4px;">Live inventory requires an active connection so prices and availability are never stale.</div>' +
      '</div>';
  }

  function initLoginScreen(reasonMsg) {
    hideSheetsDom();
    showView('view-login');
    $('app').classList.remove('has-nav');
    $('top-bar').classList.add('hidden');
    $('freshness-wrap').classList.add('hidden');
    $('bottom-nav').classList.add('hidden');
    stopRefreshLoop();
    var errEl = $('login-error');
    if (reasonMsg) {
      showAlert(errEl, reasonMsg, false);
    } else {
      errEl.classList.add('hidden');
    }
  }

  function applyInventoryBundle(res) {
    var onSearchView = !$('view-search').classList.contains('hidden');
    var prevScrollY = onSearchView ? window.scrollY : 0;

    state.user = res.user;
    state.freshness = res.freshness;
    state.lastUpdated = res.updatedAt || '';
    state.settings = res.settings;
    state.vehicles = res.vehicles || [];
    if (state.settings && state.settings.sold_review_days != null) {
      $('needs-review-heading').textContent = 'Needs Review (Sold \u2265 ' + state.settings.sold_review_days + ' Days, Still in DMS)';
    }
    renderFreshness();
    syncFilterControlsFromState();
    updateFilterDropdowns();
    renderSearchList();

    if (onSearchView && prevScrollY > 0) {
      window.scrollTo(0, prevScrollY);
    }
  }

  function configureNavForRole() {
    var isMgr = isManagerOrAdmin();
    $('app').classList.add('has-nav');
    $('bottom-nav').classList.remove('hidden');
    var mgrBtns = $('bottom-nav').querySelectorAll('.mgr-only-nav');
    for (var i = 0; i < mgrBtns.length; i++) {
      mgrBtns[i].classList.toggle('hidden', !isMgr);
    }
    var lbl = $('nav-dashboard-label');
    if (lbl) lbl.textContent = isMgr ? 'Dashboard' : 'My Dashboard';
    var picker = $('dashboard-person-picker');
    if (picker && !isMgr) {
      picker.classList.add('hidden');
      picker.innerHTML = '';
    }
    var backBtn = $('btn-dash-back-team');
    if (backBtn && !isMgr) backBtn.classList.add('hidden');
  }

  function setActiveNav(tabName) {
    state.activeTab = tabName;
    var btns = $('bottom-nav').querySelectorAll('.nav-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-tab') === tabName);
    }
  }

  function fmtDashNum(n) {
    if (n === null || n === undefined || n === '') return '—';
    var num = Number(n);
    if (isNaN(num)) return String(n);
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(/\.0$/, '');
  }

  function renderDashboardSkeleton() {
    $('dashboard-content').innerHTML =
      '<div class="card">' +
        '<div class="skel-line" style="width:32%;height:13px;"></div>' +
        '<div class="skel-line" style="width:24%;height:42px;margin-top:10px;"></div>' +
        '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:16px;">' +
          '<div class="skel-line" style="height:64px;border-radius:8px;"></div>' +
          '<div class="skel-line" style="height:64px;border-radius:8px;"></div>' +
          '<div class="skel-line" style="height:64px;border-radius:8px;"></div>' +
        '</div>' +
        '<div class="skel-line" style="width:100%;height:10px;margin-top:16px;border-radius:99px;"></div>' +
      '</div>';
  }

  function renderDashboard() {
    var container = $('dashboard-content');
    var data = state.dashboard;
    var picker = $('dashboard-person-picker');
    var backBtn = $('btn-dash-back-team');
    var heading = $('dashboard-heading');
    var isMgr = isManagerOrAdmin();

    if (heading) heading.textContent = isMgr ? 'Salesperson View' : 'My Dashboard';
    if (backBtn) backBtn.classList.toggle('hidden', !isMgr);

    if (!data) {
      renderDashboardSkeleton();
      return;
    }

    if (isMgr && picker && Array.isArray(data.availablePeople) && data.availablePeople.length > 0) {
      picker.innerHTML = data.availablePeople.map(function (name) {
        return '<option value="' + escapeHtml(name) + '">' + escapeHtml(name) + '</option>';
      }).join('');
      if (data.selectedName) {
        picker.value = data.selectedName;
        state.dashboardSelectedName = data.selectedName;
      }
      picker.classList.remove('hidden');
    } else if (picker) {
      picker.classList.add('hidden');
      picker.innerHTML = '';
    }

    var wdLabel = (data.workdays && data.workdays.label) ? data.workdays.label : '';
    var asOfText = data.asOf ? ('as of ' + fmtTimeShort(data.asOf)) : '';
    var metaHtml = (wdLabel || asOfText)
      ? '<div class="dash-meta-row"><span>' + escapeHtml(wdLabel) + '</span><span class="mono">' + escapeHtml(asOfText) + '</span></div>'
      : '';

    var commHtml = renderCommissionSection(data.commission, data.commissionDeals);

    if (!data.configured || !data.person) {
      container.innerHTML =
        '<div class="card dash-empty-card">' +
          '<div class="dash-empty-title">' + escapeHtml(data.message || 'Scoreboard not set up for you yet') + '</div>' +
          '<div class="muted small-text" style="margin-top:6px;">Ask a manager to check your scoreboard name.</div>' +
          metaHtml +
        '</div>' +
        commHtml;
      return;
    }

    var p = data.person;
    var pct = Math.min(100, Math.max(0, Number(p.progress_pct) || 0));
    var paceNum = Number(p.pace);
    var paceText = (p.pace !== null && p.pace !== undefined && !isNaN(paceNum)) ? paceNum.toFixed(1) : '—';

    container.innerHTML =
      '<div class="card dash-card">' +
        '<div class="dash-hero-top">' +
          '<div>' +
            '<div class="stat-label">Units Sold</div>' +
            '<div class="dash-big-num">' + escapeHtml(fmtDashNum(p.units_sold)) + '</div>' +
          '</div>' +
          '<div class="dash-name-tag">' + escapeHtml(p.name) + '</div>' +
        '</div>' +
        '<div class="dash-metrics-grid">' +
          '<div class="dash-metric-box">' +
            '<div class="stat-label">Goal</div>' +
            '<div class="dash-metric-val">' + escapeHtml(fmtDashNum(p.goal)) + '</div>' +
          '</div>' +
          '<div class="dash-metric-box">' +
            '<div class="stat-label">Variance</div>' +
            '<div class="dash-metric-val">' + escapeHtml(fmtDashNum(p.variance)) + '</div>' +
            '<div class="dash-metric-sub">units to go</div>' +
          '</div>' +
          '<div class="dash-metric-box">' +
            '<div class="stat-label">Pace</div>' +
            '<div class="dash-metric-val">' + escapeHtml(paceText) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="dash-progress-wrap">' +
          '<div class="dash-progress-head">' +
            '<span>Goal Progress</span>' +
            '<span class="mono">' + escapeHtml(String(pct)) + '%</span>' +
          '</div>' +
          '<div class="dash-progress-track">' +
            '<div class="dash-progress-fill' + (pct >= 100 ? ' goal-hit' : '') + '" style="width:' + pct + '%;"></div>' +
          '</div>' +
        '</div>' +
        metaHtml +
      '</div>' +
      commHtml;
  }

  function fmtWholeDollar(n) {
    var num = Math.round(Number(n) || 0);
    if (num === 0) return '$0';
    var abs = Math.abs(num).toLocaleString('en-US', { maximumFractionDigits: 0 });
    return (num < 0 ? '-$' : '$') + abs;
  }

  function fmtShortDealDate(d) {
    if (d && d.deal_date_label) return String(d.deal_date_label);
    var m = String((d && d.deal_date) || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return String((d && d.deal_date) || '');
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return (months[parseInt(m[2], 10) - 1] || m[2]) + ' ' + parseInt(m[3], 10);
  }

  function fmtDealCountBadge(units) {
    var rounded = Math.round((Number(units) || 0) * 100) / 100;
    var label = Number.isInteger(rounded) ? String(rounded) : String(rounded);
    return label + (rounded === 1 ? ' DEAL' : ' DEALS');
  }

  function renderCommissionSection(comm, dealsList) {
    if (!comm || !comm.configured) {
      return '<div class="card comm-card">' +
        '<div class="comm-head"><h3 class="comm-title">Commission</h3></div>' +
        '<div class="muted small-text">Commission tracking is not linked yet.</div>' +
      '</div>';
    }
    var earnedText = fmtMoney(comm.earned || 0);
    var tierText = (comm.tier_pct !== null && comm.tier_pct !== undefined) ? (comm.tier_pct + '%') : '—';
    var paceText = comm.pace_display || 'No deals yet';
    var asOfText = comm.as_of_label ? ('As of ' + comm.as_of_label) : '';

    var cardHtml =
      '<div class="card comm-card">' +
        '<div class="comm-head">' +
          '<h3 class="comm-title">Commission</h3>' +
          (asOfText ? '<span class="comm-as-of">' + escapeHtml(asOfText) + '</span>' : '') +
        '</div>' +
        '<div class="dash-metrics-grid">' +
          '<div class="dash-metric-box">' +
            '<div class="stat-label">Earned so far</div>' +
            '<div class="dash-metric-val">' + escapeHtml(earnedText) + '</div>' +
          '</div>' +
          '<div class="dash-metric-box">' +
            '<div class="stat-label">Current tier</div>' +
            '<div class="dash-metric-val">' + escapeHtml(tierText) + '</div>' +
          '</div>' +
          '<div class="dash-metric-box">' +
            '<div class="stat-label">Pace est.</div>' +
            '<div class="dash-metric-val" style="font-size:16px;">' + escapeHtml(paceText) + '</div>' +
            '<div class="dash-metric-sub">if you keep this pace</div>' +
          '</div>' +
        '</div>' +
        (comm.next_tier_line ? '<div class="comm-next-line">' + escapeHtml(comm.next_tier_line) + '</div>' : '') +
        (comm.encouragement ? '<div class="comm-encourage">' + escapeHtml(comm.encouragement) + '</div>' : '') +
      '</div>';

    var dealsHtml = '';
    if (Array.isArray(dealsList) && dealsList.length > 0) {
      var dealsTitle = isManagerOrAdmin() ? 'Deals' : 'My Deals';
      var mobileRows = dealsList.map(function (d) {
        var shareText = (d.share === 1) ? '1.0' : (d.share === 0.5 ? '0.5' : Number(d.share).toFixed(2));
        var grossVal = Number(d.gross) || 0;
        var grossCls = grossVal < 0 ? 'mono comm-neg' : 'mono';
        return '<div class="comm-deal-row">' +
          '<div class="comm-deal-top">' +
            '<span class="comm-deal-date mono">' + escapeHtml(fmtShortDealDate(d)) + '</span>' +
            '<span class="comm-deal-stock mono"><strong>' + escapeHtml(d.stock_number || '') + '</strong></span>' +
            '<span class="comm-deal-model">' + escapeHtml(d.model || '') + '</span>' +
          '</div>' +
          '<div class="comm-deal-bot">' +
            '<span>Share <strong class="mono">' + escapeHtml(shareText) + '</strong></span>' +
            '<span>Gross <strong class="' + grossCls + '">' + escapeHtml(fmtWholeDollar(grossVal)) + '</strong></span>' +
            '<span class="comm-deal-comm">Comm <strong class="mono">' + escapeHtml(fmtWholeDollar(d.commission)) + '</strong></span>' +
          '</div>' +
        '</div>';
      }).join('');

      var tableRows = dealsList.map(function (d) {
        var shareText = (d.share === 1) ? '1.0' : (d.share === 0.5 ? '0.5' : Number(d.share).toFixed(2));
        var grossVal = Number(d.gross) || 0;
        var grossCls = grossVal < 0 ? ' class="num comm-neg"' : ' class="num"';
        return '<tr>' +
          '<td class="mono">' + escapeHtml(fmtShortDealDate(d)) + '</td>' +
          '<td class="mono"><strong>' + escapeHtml(d.stock_number || '') + '</strong></td>' +
          '<td>' + escapeHtml(d.model || '') + '</td>' +
          '<td class="num">' + escapeHtml(shareText) + '</td>' +
          '<td' + grossCls + '>' + escapeHtml(fmtWholeDollar(grossVal)) + '</td>' +
          '<td class="num"><strong>' + escapeHtml(fmtWholeDollar(d.commission)) + '</strong></td>' +
        '</tr>';
      }).join('');

      var dealUnits = (comm.units !== undefined && comm.units !== null)
        ? Number(comm.units)
        : dealsList.reduce(function (sum, item) { return sum + (Number(item && item.share) || 0); }, 0);
      var dealCountLabel = comm.deal_count_label || fmtDealCountBadge(dealUnits);

      dealsHtml =
        '<div class="card comm-deals-card">' +
          '<div class="comm-head">' +
            '<h3 class="comm-title">' + dealsTitle + '</h3>' +
            '<span class="badge-pill mono">' + escapeHtml(dealCountLabel) + '</span>' +
          '</div>' +
          '<div class="comm-deals-list">' + mobileRows + '</div>' +
          '<div class="comm-deals-wrap">' +
            '<table class="comm-deals-table">' +
              '<thead><tr>' +
                '<th>Date</th>' +
                '<th>Stock #</th>' +
                '<th>Model</th>' +
                '<th class="num">Share</th>' +
                '<th class="num">Gross</th>' +
                '<th class="num">Comm</th>' +
              '</tr></thead><tbody>' + tableRows + '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>';
    }
    return cardHtml + dealsHtml;
  }

  function renderTeamDashboardSkeleton() {
    $('dashboard-content').innerHTML =
      '<div class="store-totals-grid">' +
        '<div class="store-total-card"><div class="skel-line" style="width:60%;height:12px;"></div><div class="skel-line" style="width:45%;height:26px;margin-top:8px;"></div></div>' +
        '<div class="store-total-card"><div class="skel-line" style="width:60%;height:12px;"></div><div class="skel-line" style="width:45%;height:26px;margin-top:8px;"></div></div>' +
        '<div class="store-total-card"><div class="skel-line" style="width:60%;height:12px;"></div><div class="skel-line" style="width:45%;height:26px;margin-top:8px;"></div></div>' +
        '<div class="store-total-card"><div class="skel-line" style="width:60%;height:12px;"></div><div class="skel-line" style="width:45%;height:26px;margin-top:8px;"></div></div>' +
        '<div class="store-total-card"><div class="skel-line" style="width:60%;height:12px;"></div><div class="skel-line" style="width:55%;height:26px;margin-top:8px;"></div></div>' +
      '</div>' +
      '<div class="card"><div class="skel-line" style="width:100%;height:120px;"></div></div>';
  }

  function openPersonDashboard(personName) {
    if (!isManagerOrAdmin()) return;
    state.dashboardMode = 'person';
    state.dashboardSelectedName = personName;
    recordNav({ view: 'view-dashboard', tab: 'dashboard', dashboardMode: 'person', personName: personName }, false);
    loadDashboard(false, personName);
  }

  function renderTeamDashboard() {
    var container = $('dashboard-content');
    var data = state.teamDashboard;
    var picker = $('dashboard-person-picker');
    var backBtn = $('btn-dash-back-team');
    var heading = $('dashboard-heading');

    if (heading) heading.textContent = 'Team Dashboard';
    if (backBtn) backBtn.classList.add('hidden');
    if (picker) {
      picker.classList.add('hidden');
      picker.innerHTML = '';
    }

    if (!data) {
      renderTeamDashboardSkeleton();
      return;
    }

    var t = data.storeTotals || {};
    var gapText = (t.price_gap !== null && t.price_gap !== undefined) ? fmtMoney(t.price_gap) : '—';
    var totalsHtml =
      '<div class="store-totals-grid">' +
        '<div class="store-total-card"><div class="stat-label">Units Sold</div><div class="store-total-val">' + escapeHtml(fmtDashNum(t.units_sold)) + '</div></div>' +
        '<div class="store-total-card"><div class="stat-label"># of Appts</div><div class="store-total-val">' + escapeHtml(fmtDashNum(t.appts)) + '</div></div>' +
        '<div class="store-total-card"><div class="stat-label">Pacing to Sell</div><div class="store-total-val">' + escapeHtml(fmtDashNum(t.pacing_to_sell)) + '</div></div>' +
        '<div class="store-total-card"><div class="stat-label">Store Price Gap</div><div class="store-total-val">' + escapeHtml(gapText) + '</div></div>' +
        '<div class="store-total-card"><div class="stat-label">Days Worked</div><div class="store-total-val">' + escapeHtml(t.days_worked_short || '—') + '</div></div>' +
      '</div>';

    var team = Array.isArray(data.team) ? data.team : [];
    var ct = data.commissionTotals || {};
    var commTotalStrip = ct.has_data
      ? '<div class="team-comm-total-strip">' +
          '<span><strong>Commission Total</strong>' + (ct.as_of_label ? ' <span class="muted small-text">(as of ' + escapeHtml(ct.as_of_label) + ')</span>' : '') + '</span>' +
          '<span class="mono"><strong>' + escapeHtml(fmtMoney(ct.earned)) + '</strong> • Pace <strong>' + escapeHtml(fmtMoney(ct.pace_commission)) + '</strong></span>' +
        '</div>'
      : '';
    var cardsHtml = '';
    var tableHtml = '';

    if (team.length === 0) {
      cardsHtml = '<div class="card muted">No team entries found on scoreboard.</div>';
    } else {
      cardsHtml = commTotalStrip + '<div class="team-cards">' + team.map(function (p) {
        var pct = Math.min(100, Math.max(0, Number(p.progress_pct) || 0));
        var paceNum = Number(p.pace);
        var paceText = (p.pace !== null && p.pace !== undefined && !isNaN(paceNum)) ? paceNum.toFixed(1) : '—';
        var commRow = p.comm_linked
          ? '<div class="team-comm-row">' +
              '<span>Earned: <strong class="mono">' + escapeHtml(fmtMoney(p.earned)) + '</strong></span>' +
              '<span>Tier: <strong class="mono">' + escapeHtml(String(p.tier_pct) + '%') + '</strong></span>' +
              '<span style="margin-left:auto;">Pace: <strong class="mono">' + escapeHtml(p.pace_display || '—') + '</strong></span>' +
            '</div>'
          : '';
        return '<button type="button" class="team-person-card" data-person-name="' + escapeHtml(p.name) + '">' +
          '<div class="team-person-top">' +
            '<span class="team-person-name">' + escapeHtml(p.name) + '</span>' +
            '<span class="team-person-units">' + escapeHtml(fmtDashNum(p.units_sold)) + ' <span class="muted small-text">/ ' + escapeHtml(fmtDashNum(p.goal)) + '</span></span>' +
          '</div>' +
          '<div class="dash-progress-track">' +
            '<div class="dash-progress-fill' + (pct >= 100 ? ' goal-hit' : '') + '" style="width:' + pct + '%;"></div>' +
          '</div>' +
          '<div class="team-person-sub">' +
            '<span>Variance: <strong class="mono">' + escapeHtml(fmtDashNum(p.variance)) + '</strong></span>' +
            '<span>Pace: <strong class="mono">' + escapeHtml(paceText) + '</strong></span>' +
            '<span class="mono" style="margin-left:auto;">' + escapeHtml(String(pct)) + '%</span>' +
          '</div>' +
          commRow +
        '</button>';
      }).join('') + '</div>';

      var footerRow = ct.has_data
        ? '<tfoot><tr>' +
            '<td>Store Total</td>' +
            '<td class="num">' + escapeHtml(fmtDashNum(ct.units)) + '</td>' +
            '<td class="num">—</td>' +
            '<td></td>' +
            '<td class="num">—</td>' +
            '<td class="num">—</td>' +
            '<td class="num">' + escapeHtml(fmtMoney(ct.earned)) + '</td>' +
            '<td class="num">—</td>' +
            '<td class="num">' + escapeHtml(fmtMoney(ct.pace_commission)) + '</td>' +
          '</tr></tfoot>'
        : '';

      tableHtml = '<div class="team-table-wrap"><table class="team-table">' +
        '<thead><tr>' +
          '<th>Salesperson</th>' +
          '<th class="num">Units Sold</th>' +
          '<th class="num">Goal</th>' +
          '<th>Progress</th>' +
          '<th class="num">Variance</th>' +
          '<th class="num">Pace</th>' +
          '<th class="num">Earned</th>' +
          '<th class="num">Tier</th>' +
          '<th class="num">Pace $</th>' +
        '</tr></thead><tbody>' +
        team.map(function (p) {
          var pct = Math.min(100, Math.max(0, Number(p.progress_pct) || 0));
          var paceNum = Number(p.pace);
          var paceText = (p.pace !== null && p.pace !== undefined && !isNaN(paceNum)) ? paceNum.toFixed(1) : '—';
          var earnedCell = p.comm_linked ? fmtMoney(p.earned) : '—';
          var tierCell = p.comm_linked ? (p.tier_pct + '%') : '—';
          var paceCommCell = p.comm_linked ? (p.pace_display || '—') : '—';
          return '<tr data-person-name="' + escapeHtml(p.name) + '">' +
            '<td class="team-row-name">' + escapeHtml(p.name) + '</td>' +
            '<td class="num">' + escapeHtml(fmtDashNum(p.units_sold)) + '</td>' +
            '<td class="num">' + escapeHtml(fmtDashNum(p.goal)) + '</td>' +
            '<td><div class="team-table-prog"><div class="dash-progress-track"><div class="dash-progress-fill' + (pct >= 100 ? ' goal-hit' : '') + '" style="width:' + pct + '%;"></div></div><span class="mono small-text">' + escapeHtml(String(pct)) + '%</span></div></td>' +
            '<td class="num">' + escapeHtml(fmtDashNum(p.variance)) + '</td>' +
            '<td class="num">' + escapeHtml(paceText) + '</td>' +
            '<td class="num">' + escapeHtml(earnedCell) + '</td>' +
            '<td class="num">' + escapeHtml(tierCell) + '</td>' +
            '<td class="num">' + escapeHtml(paceCommCell) + '</td>' +
          '</tr>';
        }).join('') +
      '</tbody>' + footerRow + '</table></div>';
    }

    var wdLabel = (data.workdays && data.workdays.label) ? data.workdays.label : '';
    var asOfText = data.asOf ? ('as of ' + fmtTimeShort(data.asOf)) : '';
    var footerHtml = (wdLabel || asOfText)
      ? '<div class="dash-meta-row" style="border-top:0;padding-top:10px;margin-top:4px;"><span>' + escapeHtml(wdLabel) + '</span><span class="mono">' + escapeHtml(asOfText) + '</span></div>'
      : '';

    container.innerHTML = totalsHtml + cardsHtml + tableHtml + footerHtml;

    var triggers = container.querySelectorAll('[data-person-name]');
    for (var i = 0; i < triggers.length; i++) {
      triggers[i].addEventListener('click', function () {
        var name = this.getAttribute('data-person-name');
        if (name) openPersonDashboard(name);
      });
    }
  }

  function loadTeamDashboard(silent) {
    if (!state.token || !isManagerOrAdmin()) return Promise.resolve();
    if (!state.teamDashboard && !silent) renderTeamDashboardSkeleton();
    var caller = silent ? callApiQuiet : callApi;
    return caller('getTeamDashboard').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) {
        $('dashboard-content').innerHTML = '<div class="card alert alert-danger">' + escapeHtml((res && res.error) || 'Failed to load team dashboard') + '</div>';
        return;
      }
      state.teamDashboard = res;
      if (state.dashboardMode === 'team') renderTeamDashboard();
    }).catch(function (err) {
      if (err && err.isNetwork) {
        renderOfflineCard($('dashboard-content'));
        return;
      }
      if (!silent) {
        $('dashboard-content').innerHTML = '<div class="card alert alert-danger">' + escapeHtml(err.message) + '</div>';
      }
    });
  }

  function loadDashboard(silent, requestedName) {
    if (!state.token) return Promise.resolve();
    if (!state.dashboard && !silent) renderDashboardSkeleton();
    var payload = {};
    if (isManagerOrAdmin() && requestedName) {
      payload.name = requestedName;
    }
    var caller = silent ? callApiQuiet : callApi;
    return caller('getDashboard', payload).then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) {
        $('dashboard-content').innerHTML = '<div class="card alert alert-danger">' + escapeHtml((res && res.error) || 'Failed to load dashboard') + '</div>';
        return;
      }
      state.dashboard = res;
      if (isManagerOrAdmin() && res.selectedName) {
        state.dashboardSelectedName = res.selectedName;
      }
      renderDashboard();
    }).catch(function (err) {
      if (err && err.isNetwork) {
        renderOfflineCard($('dashboard-content'));
        return;
      }
      if (!silent) {
        $('dashboard-content').innerHTML = '<div class="card alert alert-danger">' + escapeHtml(err.message) + '</div>';
      }
    });
  }

  function onAuthSuccess(res) {
    state.token = res.token;
    state.user = res.user;
    state.dashboard = res.dashboard || null;
    state.teamDashboard = res.teamDashboard || null;
    localStorage.setItem(TOKEN_KEY, state.token);
    if (res.inventory) {
      applyInventoryBundle(res.inventory);
      enterAuthenticatedApp(true);
    } else {
      enterAuthenticatedApp(false);
    }
  }

  function enterAuthenticatedApp(skipFetch) {
    $('top-bar').classList.remove('hidden');
    $('freshness-wrap').classList.remove('hidden');
    $('user-avatar').textContent = getInitials(state.user.name || state.user.email);
    var r = String(state.user.role || '');
    $('user-role-pill').textContent = r ? (r.charAt(0).toUpperCase() + r.slice(1)) : '';
    $('account-name').textContent = state.user.name || 'Team Member';
    $('account-email').textContent = state.user.email || '';
    $('account-role-badge').textContent = state.user.role || '';
    configureNavForRole();

    var isMgr = isManagerOrAdmin();
    state.navHistoryDepth = 0;
    setActiveNav('dashboard');
    showView('view-dashboard');
    if (isMgr) {
      state.dashboardMode = 'team';
      recordNav({ view: 'view-dashboard', tab: 'dashboard', dashboardMode: 'team' }, true);
      if (state.teamDashboard) {
        renderTeamDashboard();
      } else {
        loadTeamDashboard(false);
      }
    } else {
      state.dashboardMode = 'person';
      recordNav({ view: 'view-dashboard', tab: 'dashboard', dashboardMode: 'person' }, true);
      if (state.dashboard) {
        renderDashboard();
      } else {
        loadDashboard(false);
      }
    }
    if (!skipFetch) {
      loadInventory(true).then(function () { startRefreshLoop(); });
    } else {
      startRefreshLoop();
    }
  }

  function logout(reasonMsg) {
    hideSheetsDom();
    state.token = '';
    state.user = null;
    state.freshness = null;
    state.lastUpdated = '';
    state.settings = null;
    state.vehicles = [];
    state.dashboard = null;
    state.teamDashboard = null;
    state.dashboardMode = 'team';
    state.dashboardSelectedName = '';
    state.navHistoryDepth = 0;
    state.currentNav = { view: 'login' };
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState({ view: 'login' }, '');
      }
    } catch (e) {}
    localStorage.removeItem(TOKEN_KEY);
    initLoginScreen(reasonMsg);
  }

  function isAuthError(res) {
    return Boolean(res && !res.ok && String(res.error || '').indexOf('AUTH_REQUIRED') !== -1);
  }

  function handleAuthFailure(res) {
    var msg = (res && res.error) ? String(res.error).replace(/^AUTH_REQUIRED:\s*/, '') : 'Session expired. Please sign in again.';
    logout(msg);
  }

  function startRefreshLoop() {
    stopRefreshLoop();
    var sec = (state.settings && state.settings.refresh_interval_seconds) ? Number(state.settings.refresh_interval_seconds) : 60;
    if (!sec || sec < 15) sec = 60;
    state.refreshTimer = setInterval(function () {
      if (!state.token) return;
      callApiQuiet('checkUpdated').then(function (res) {
        if (!res || !res.ok) {
          if (isAuthError(res)) handleAuthFailure(res);
          return;
        }
        if (res.updatedAt && res.updatedAt !== state.lastUpdated) {
          loadInventory(true);
        }
      }).catch(function () {});
    }, sec * 1000);
  }

  function stopRefreshLoop() {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  function loadInventory(silent) {
    var caller = silent ? callApiQuiet : callApi;
    return caller('getInventory').then(function (res) {
      if (!res || !res.ok) {
        if (isAuthError(res)) {
          handleAuthFailure(res);
        }
        return;
      }
      applyInventoryBundle(res);
    }).catch(function (err) {
      if (err && err.isNetwork) {
        if (!silent && state.vehicles.length === 0) {
          renderOfflineCard($('vehicle-list'));
        }
        return;
      }
      if (!silent) alert(err.message);
    });
  }

  function syncFilterControlsFromState() {
    var filterBtns = $('filter-new-used').querySelectorAll('.seg-btn');
    for (var i = 0; i < filterBtns.length; i++) {
      filterBtns[i].classList.toggle('active', filterBtns[i].getAttribute('data-filter') === state.filterNewUsed);
    }
    $('search-input').value = state.searchQuery;
    var sortOpts = $('sort-options-list').querySelectorAll('.sort-opt');
    for (var s = 0; s < sortOpts.length; s++) {
      sortOpts[s].classList.toggle('active', sortOpts[s].getAttribute('data-sort') === state.sortBy);
    }
    $('btn-open-sort').classList.toggle('active-sort', state.sortBy !== 'price_asc');
  }

  function updateFilterDropdowns() {
    var baseVehicles = state.vehicles.filter(function (v) {
      if (state.filterNewUsed === 'NEW' && v.new_used !== 'NEW') return false;
      if (state.filterNewUsed === 'USED' && v.new_used !== 'USED') return false;
      return true;
    });

    var makeCounts = {};
    for (var i = 0; i < baseVehicles.length; i++) {
      var mk = baseVehicles[i].make || 'Other';
      makeCounts[mk] = (makeCounts[mk] || 0) + 1;
    }

    var makes = Object.keys(makeCounts).sort(function (a, b) {
      if (a === 'Other') return 1;
      if (b === 'Other') return -1;
      return a.localeCompare(b);
    });

    if (state.filterMake && !makeCounts[state.filterMake]) {
      state.filterMake = '';
      state.filterModel = '';
      saveFilters();
    }

    var makeSel = $('filter-make');
    makeSel.innerHTML = '<option value="">All makes</option>' + makes.map(function (mk) {
      return '<option value="' + escapeHtml(mk) + '">' + escapeHtml(mk) + ' (' + makeCounts[mk] + ')</option>';
    }).join('');
    makeSel.value = state.filterMake;

    var effectiveMake = state.filterMake || (makes.length === 1 ? makes[0] : '');
    var modelSel = $('filter-model');

    if (!effectiveMake) {
      state.filterModel = '';
      modelSel.innerHTML = '<option value="">All models</option>';
      modelSel.value = '';
      modelSel.disabled = true;
      return;
    }

    var modelCounts = {};
    for (var j = 0; j < baseVehicles.length; j++) {
      var mv = baseVehicles[j];
      if ((mv.make || 'Other') !== effectiveMake) continue;
      var md = mv.model || 'Other';
      modelCounts[md] = (modelCounts[md] || 0) + 1;
    }
    var models = Object.keys(modelCounts).sort(function (a, b) { return a.localeCompare(b); });

    if (state.filterModel && !modelCounts[state.filterModel]) {
      state.filterModel = '';
      saveFilters();
    }

    modelSel.disabled = false;
    modelSel.innerHTML = '<option value="">All models</option>' + models.map(function (md) {
      return '<option value="' + escapeHtml(md) + '">' + escapeHtml(md) + ' (' + modelCounts[md] + ')</option>';
    }).join('');
    modelSel.value = state.filterModel;
  }

  function hasActiveFilters() {
    return state.filterNewUsed !== 'ALL' || Boolean(state.filterMake) || Boolean(state.filterModel) || Boolean(state.searchQuery.trim());
  }

  function filterAndSortLocal() {
    var tokens = state.searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    var out = state.vehicles.filter(function (v) {
      if (state.filterNewUsed !== 'ALL' && v.new_used !== state.filterNewUsed) return false;
      if (state.filterMake && (v.make || 'Other') !== state.filterMake) return false;
      if (state.filterModel && (v.model || 'Other') !== state.filterModel) return false;
      if (tokens.length > 0) {
        var hay = [v.make, v.model, v.trim, v.stock_no, v.vin, v.vin_last6, v.title, v.dms_description, v.color, v.year].join(' ').toLowerCase();
        for (var i = 0; i < tokens.length; i++) {
          if (hay.indexOf(tokens[i]) === -1) return false;
        }
      }
      return true;
    });

    out.sort(function (a, b) {
      var hasPriceA = a.selling_price !== null && a.selling_price !== undefined && Number(a.selling_price) > 0;
      var hasPriceB = b.selling_price !== null && b.selling_price !== undefined && Number(b.selling_price) > 0;
      var pA = hasPriceA ? Number(a.selling_price) : 0;
      var pB = hasPriceB ? Number(b.selling_price) : 0;

      if (state.sortBy === 'price_asc') {
        if (!hasPriceA && !hasPriceB) return 0;
        if (!hasPriceA) return 1;
        if (!hasPriceB) return -1;
        return pA - pB;
      }
      if (state.sortBy === 'price_desc') {
        if (!hasPriceA && !hasPriceB) return 0;
        if (!hasPriceA) return 1;
        if (!hasPriceB) return -1;
        return pB - pA;
      }
      if (state.sortBy === 'year_desc') return (b.year || 0) - (a.year || 0);
      if (state.sortBy === 'year_asc') return (a.year || 1e9) - (b.year || 1e9);
      if (state.sortBy === 'miles_asc') {
        var mA = (a.miles == null) ? 1e9 : Number(a.miles);
        var mB = (b.miles == null) ? 1e9 : Number(b.miles);
        return mA - mB;
      }
      if (state.sortBy === 'age_desc') {
        var ageDescA = (a.age_days == null) ? -1 : Number(a.age_days);
        var ageDescB = (b.age_days == null) ? -1 : Number(b.age_days);
        return ageDescB - ageDescA;
      }
      var ageAscA = (a.age_days == null) ? 1e9 : Number(a.age_days);
      var ageAscB = (b.age_days == null) ? 1e9 : Number(b.age_days);
      return ageAscA - ageAscB;
    });
    return out;
  }

  function badgeClass(tag) {
    if (tag === 'Sold' || tag === 'Hidden' || tag === 'No stock #') return 'badge-danger';
    if (tag === 'Pending') return 'badge-warn';
    return '';
  }

  function getCardMainTitle(v) {
    if (v.make && v.make !== 'Other' && v.model) {
      return (v.year ? v.year + ' ' : '') + v.make + ' ' + v.model;
    }
    return v.title || v.dms_description || 'Vehicle';
  }

  function renderColorChip(colorText) {
    var raw = String(colorText == null ? '' : colorText).trim();
    if (!raw) return '';
    var c = (window.CoreColorLookup && typeof window.CoreColorLookup.lookupColor === 'function')
      ? window.CoreColorLookup.lookupColor(raw)
      : null;
    if (!c) return '<span class="chip">' + escapeHtml(raw) + '</span>';
    var cls = 'chip chip-color' + (c.isLight ? ' chip-color--light' : '') + (c.isDark ? ' chip-color--dark' : '');
    return '<span class="' + cls + '" style="background:' + c.hex + ';color:' + c.text + ';">' + escapeHtml(raw) + '</span>';
  }

  function renderSearchList() {
    var items = filterAndSortLocal();
    $('search-count').textContent = items.length + ' car' + (items.length === 1 ? '' : 's');
    $('btn-clear-filters').classList.toggle('hidden', !hasActiveFilters());
    var wrap = $('vehicle-list');
    if (items.length === 0) {
      wrap.innerHTML = '<div class="card muted">No matching vehicles found.</div>';
      return;
    }

    var html = [];
    for (var i = 0; i < items.length; i++) {
      var v = items[i];
      var isNew = v.new_used === 'NEW';
      var priceHtml = v.price_pending
        ? '<div class="vc-price pending">Price pending</div>'
        : '<div class="vc-price">' + fmtMoney(v.selling_price) + '</div>';

      var newSub = '';
      if (isNew && !v.price_pending) {
        newSub = '<div class="vc-sub">MSRP ' + fmtMoney(v.msrp) + (v.rebate ? ' • Rebate ' + fmtMoney(v.rebate) : '') + '</div>';
      }

      var statusBadges = (v.tags || []).map(function (t) {
        return '<span class="badge-pill ' + badgeClass(t) + '">' + escapeHtml(t) + '</span>';
      }).join('');

      var ageLabel = v.age_days != null ? (v.age_days + ' ' + (Number(v.age_days) === 1 ? 'day' : 'days')) : 'Age N/A';
      var displayMiles = (!isNew && v.odometer != null) ? v.odometer : v.miles;
      var isCertified = !isNew && String(v.certified || '').trim().toLowerCase() === 'yes';

      html.push(
        '<div class="vehicle-card" data-id="' + escapeHtml(v.id) + '">' +
          '<div class="vc-top">' +
            '<div class="vc-head-left">' +
              '<div class="vc-title-row">' +
                '<span class="vc-title">' + escapeHtml(getCardMainTitle(v)) + '</span>' +
                '<span class="badge-pill ' + (isNew ? 'badge-new' : 'badge-used') + '">' + (isNew ? 'New' : 'Used') + '</span>' +
                statusBadges +
              '</div>' +
              (v.trim ? '<div class="vc-trim">' + escapeHtml(v.trim) + '</div>' : '') +
            '</div>' +
            '<div class="vc-price-col">' +
              priceHtml +
              newSub +
            '</div>' +
          '</div>' +
          '<div class="chip-row">' +
            '<span class="chip mono">Stock <strong>' + escapeHtml(v.stock_no || '—') + '</strong></span>' +
            '<span class="chip mono">' + (displayMiles != null ? Number(displayMiles).toLocaleString() + ' mi' : 'Mi N/A') + '</span>' +
            (isCertified ? '<span class="chip chip-certified">Certified</span>' : '') +
            renderColorChip(v.color) +
            '<span class="chip mono">' + ageLabel + '</span>' +
          '</div>' +
        '</div>'
      );
    }
    wrap.innerHTML = html.join('');
  }

  function findLocalVehicle(id) {
    var key = String(id || '').trim().toUpperCase();
    for (var i = 0; i < state.vehicles.length; i++) {
      var v = state.vehicles[i];
      if (String(v.id || '').toUpperCase() === key || String(v.stock_no || '').toUpperCase() === key || String(v.vin || '').toUpperCase() === key) {
        return v;
      }
    }
    return null;
  }

  function renderHistoryItems(history) {
    if (!history || history.length === 0) {
      return '<div class="muted small-text" style="margin-top:8px;">No status changes recorded yet.</div>';
    }
    return '<div class="timeline">' + history.map(function (h) {
      return '<div class="timeline-item">' +
        '<span class="timeline-dot"></span>' +
        '<div class="small-text"><b>' + escapeHtml(h.action) + '</b> • <span class="muted">' + escapeHtml(h.actor) + '</span></div>' +
        '<div class="muted small-text">' + fmtTime(h.timestamp) + '</div>' +
        (h.details ? '<div class="muted small-text" style="margin-top:2px;">' + escapeHtml(h.details) + '</div>' : '') +
      '</div>';
    }).join('') + '</div>';
  }

  function openVehicleDetail(id, fromPopstate) {
    state.currentVehicleId = id;
    state.historyExpanded = false;
    state.cachedHistory = [];
    if (!fromPopstate) {
      recordNav({ view: 'view-detail', tab: state.activeTab || 'search', vehicleId: id }, false);
    }
    showView('view-detail');
    window.scrollTo(0, 0);
    var localVehicle = findLocalVehicle(id);

    if (localVehicle) {
      renderVehicleDetail(localVehicle, []);
      if (isManagerOrAdmin()) {
        callApiQuiet('getVehicleDetail', { id: id }).then(function (res) {
          if (isAuthError(res)) { handleAuthFailure(res); return; }
          if (!res || !res.ok || state.currentVehicleId !== id) return;
          state.cachedHistory = res.history || [];
          var histBody = $('detail-history-body');
          if (histBody && state.historyExpanded) {
            histBody.innerHTML = renderHistoryItems(state.cachedHistory);
          }
        }).catch(function () {});
      }
      return;
    }

    $('detail-content').innerHTML = '<div class="card"><div class="inline-spinner"><span class="spinner-dot"></span><span>Loading vehicle...</span></div></div>';
    callApi('getVehicleDetail', { id: id }).then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) {
        $('detail-content').innerHTML = '<div class="card alert alert-danger">' + escapeHtml((res && res.error) || 'Could not load vehicle') + '</div>';
        return;
      }
      state.cachedHistory = res.history || [];
      renderVehicleDetail(res.vehicle, state.cachedHistory);
    }).catch(function (err) {
      $('detail-content').innerHTML = '<div class="card alert alert-danger">' + escapeHtml(err.message) + '</div>';
    });
  }

  function iconSvg(pathD) {
    return '<svg class="spec-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + pathD + '</svg>';
  }

  function submitManagerStatus(v, nextStatus, nextOverride, note) {
    callApi('updateVehicleStatus', {
      payload: {
        stock_no: v.stock_no,
        vin: v.vin,
        status: nextStatus,
        visibility_override: nextOverride,
        note: note
      }
    }).then(function (r) {
      if (isAuthError(r)) { handleAuthFailure(r); return; }
      var msgEl = $('mgr-status-msg');
      if (!r || !r.ok) {
        if (msgEl) showAlert(msgEl, (r && r.error) || 'Update failed', false);
        return;
      }
      if (msgEl) showAlert(msgEl, 'Status saved: ' + nextStatus + (nextOverride ? ' (' + nextOverride + ')' : ''), true);
      loadInventory(true).then(function () {
        openVehicleDetail(v.id);
      });
    }).catch(function (err) {
      var msgEl = $('mgr-status-msg');
      if (msgEl) showAlert(msgEl, err.message, false);
    });
  }

  function renderVehicleDetail(v) {
    var defaultDowns = (state.settings && Array.isArray(state.settings.default_down_payments) && state.settings.default_down_payments.length === 3)
      ? state.settings.default_down_payments
      : [0, 0, 0];
    var isNew = v.new_used === 'NEW';
    var mainTitle = getCardMainTitle(v);
    var statusBadges = (v.tags || []).map(function (t) {
      return '<span class="badge-pill ' + badgeClass(t) + '">' + escapeHtml(t) + '</span>';
    }).join('');

    var priceBlock = v.price_pending
      ? '<div class="stat-tile"><div class="stat-label">' + (isNew ? 'Dealer Discounted' : 'Price') + '</div><div><span class="vc-price pending">Price pending</span></div></div>'
      : '<div class="stat-tile">' +
          '<div class="stat-label">' + (isNew ? 'Dealer Discounted' : 'Price') + '</div>' +
          '<div class="stat-num">' + fmtMoney(v.selling_price) + '</div>' +
          (isNew ? '<div class="stat-sub">MSRP ' + fmtMoney(v.msrp) + ' • Rebate ' + fmtMoney(v.rebate || 0) + '</div>' : '') +
        '</div>';

    var costCard = '';
    if (isManagerOrAdmin() && v.cost !== undefined) {
      costCard =
        '<div class="manager-cost-card">' +
          '<div class="lock-header">' +
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' +
            '<span>Manager only</span>' +
          '</div>' +
          '<div class="cost-grid">' +
            '<div><div class="spec-label">DMS Cost</div><div class="cost-val">' + fmtMoney(v.cost) + '</div></div>' +
            (isNew && v.invoice != null ? '<div><div class="spec-label">vAuto Invoice</div><div class="cost-val">' + fmtMoney(v.invoice) + '</div></div>' : '') +
          '</div>' +
        '</div>';
    }

    var currentStatus = String(v.status || 'AVAILABLE').toUpperCase();
    var currentOverride = String(v.visibility_override || '').toUpperCase();
    var mgrControls = '';
    if (isManagerOrAdmin()) {
      mgrControls =
        '<div class="card" style="margin-top:14px;">' +
          '<h3 class="section-subtitle">Manager Controls</h3>' +
          '<div class="segmented mgr-seg">' +
            '<button type="button" class="seg-btn mgr-status-btn ' + (currentStatus === 'AVAILABLE' ? 'selected-avail' : '') + '" data-status="AVAILABLE">Available</button>' +
            '<button type="button" class="seg-btn mgr-status-btn ' + (currentStatus === 'PENDING' ? 'selected-pending' : '') + '" data-status="PENDING">Pending</button>' +
            '<button type="button" class="seg-btn mgr-status-btn ' + (currentStatus === 'SOLD' ? 'selected-sold' : '') + '" data-status="SOLD">Sold</button>' +
          '</div>' +
          '<input id="mgr-note" class="input" style="margin-top:10px;" placeholder="Optional status note" value="' + escapeHtml(v.status_note || '') + '">' +
          '<div class="mgr-secondary-row">' +
            '<button type="button" class="text-action-btn mgr-ovr-btn ' + (currentOverride === 'HIDE' ? 'active-override' : '') + '" data-override="HIDE">Force hide</button>' +
            '<button type="button" class="text-action-btn mgr-ovr-btn ' + (!currentOverride ? 'active-override' : '') + '" data-override="">Auto visibility</button>' +
          '</div>' +
          '<div id="mgr-status-msg" class="alert hidden"></div>' +
        '</div>';
    }

    var estSection = '';
    if (v.price_pending) {
      estSection = '<div class="card" style="margin-top:14px;"><h3 class="section-subtitle">Payment Estimator</h3><div class="alert alert-danger">Price pending — estimator unavailable until priced.</div></div>';
    } else {
      var zurichSub = 'Optional' + ((state.settings && state.settings.zurich_price != null) ? (' • ' + fmtMoney(state.settings.zurich_price)) : '');
      var zurichToggle = isNew
        ? '<label class="switch-row">' +
            '<div><div class="switch-title">Protection Package</div><div class="switch-sub">' + escapeHtml(zurichSub) + '</div></div>' +
            '<span class="toggle-switch"><input id="est-zurich" type="checkbox"><span class="toggle-slider"></span></span>' +
          '</label>'
        : '';
      estSection =
        '<div class="card" style="margin-top:14px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
            '<h3 class="section-subtitle" style="margin:0;">Payment Estimator</h3>' +
            '<span class="badge-pill">Estimate only</span>' +
          '</div>' +
          '<div class="spec-label">Down Payments</div>' +
          '<div class="est-downs-grid">' +
            '<div class="money-field"><span class="money-prefix">$</span><input id="est-down-0" class="input money-input est-in" type="text" inputmode="numeric" value="' + fmtCommaInt(defaultDowns[0]) + '"></div>' +
            '<div class="money-field"><span class="money-prefix">$</span><input id="est-down-1" class="input money-input est-in" type="text" inputmode="numeric" value="' + fmtCommaInt(defaultDowns[1]) + '"></div>' +
            '<div class="money-field"><span class="money-prefix">$</span><input id="est-down-2" class="input money-input est-in" type="text" inputmode="numeric" value="' + fmtCommaInt(defaultDowns[2]) + '"></div>' +
          '</div>' +
          '<div class="est-trade-grid">' +
            '<div><label class="spec-label">Trade Value</label><div class="money-field" style="margin-top:4px;"><span class="money-prefix">$</span><input id="est-trade-val" class="input money-input est-in" type="text" inputmode="numeric" value="0"></div></div>' +
            '<div><label class="spec-label">Trade Payoff</label><div class="money-field" style="margin-top:4px;"><span class="money-prefix">$</span><input id="est-trade-pay" class="input money-input est-in" type="text" inputmode="numeric" value="0"></div></div>' +
          '</div>' +
          zurichToggle +
          '<div id="est-grid-wrap"><div class="inline-spinner"><span class="spinner-dot"></span><span>Calculating payments...</span></div></div>' +
        '</div>';
    }

    var historySection = '';
    if (isManagerOrAdmin()) {
      historySection =
        '<div class="card" style="margin-top:14px;">' +
          '<button id="btn-toggle-history" type="button" class="history-toggle-btn">' +
            '<span>Status History</span>' +
            '<span id="history-toggle-label" class="small-text muted">Show history</span>' +
          '</button>' +
          '<div id="detail-history-body" class="hidden"></div>' +
        '</div>';
    }

    var isDetailCertified = !isNew && String(v.certified || '').trim().toLowerCase() === 'yes';
    var detailMiles = (!isNew && v.odometer != null) ? v.odometer : v.miles;

    $('detail-content').innerHTML =
      '<div class="card">' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
          '<span class="badge-pill ' + (isNew ? 'badge-new' : 'badge-used') + '">' + (isNew ? 'New' : 'Used') + '</span>' +
          (isDetailCertified ? '<span class="badge-pill badge-ok">Certified</span>' : '') +
          statusBadges +
        '</div>' +
        '<div class="hero-title">' + escapeHtml(mainTitle) + '</div>' +
        (v.trim ? '<div class="hero-trim">' + escapeHtml(v.trim) + '</div>' : '') +
        priceBlock +
        '<div class="kv-list">' +
          '<div class="kv-row"><span class="kv-key">' + iconSvg('<path d="M4 9h16"/><path d="M4 15h16"/><path d="M10 3L8 21"/><path d="M16 3l-2 18"/>') + '<span>Stock #</span></span><span class="kv-val mono">' + escapeHtml(v.stock_no || 'None') + '</span></div>' +
          '<div class="kv-row"><span class="kv-key">' + iconSvg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10"/><path d="M7 12h6"/>') + '<span>VIN (tap to copy)</span></span><button id="btn-copy-vin" type="button" class="vin-copy-btn" data-vin="' + escapeHtml(v.vin) + '"><span>' + escapeHtml(v.vin) + '</span><span id="vin-copied-msg" class="copied-pill hidden">Copied</span></button></div>' +
          '<div class="kv-row"><span class="kv-key">' + iconSvg('<circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>') + '<span>Color</span></span><span class="kv-val">' + (v.color ? renderColorChip(v.color) : '—') + '</span></div>' +
          '<div class="kv-row"><span class="kv-key">' + iconSvg('<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>') + '<span>Body</span></span><span class="kv-val">' + escapeHtml(v.body || '—') + '</span></div>' +
          '<div class="kv-row"><span class="kv-key">' + iconSvg('<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>') + '<span>Miles</span></span><span class="kv-val mono">' + (detailMiles != null ? Number(detailMiles).toLocaleString() : '—') + '</span></div>' +
          '<div class="kv-row"><span class="kv-key">' + iconSvg('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>') + '<span>Age</span></span><span class="kv-val mono">' + (v.age_days != null ? v.age_days + ' days' : '—') + '</span></div>' +
        '</div>' +
      '</div>' +
      costCard +
      mgrControls +
      estSection +
      historySection;

    var copyBtn = $('btn-copy-vin');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var vinText = this.getAttribute('data-vin');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(vinText).catch(function () {});
        }
        var msg = $('vin-copied-msg');
        if (msg) {
          msg.classList.remove('hidden');
          setTimeout(function () { msg.classList.add('hidden'); }, 1500);
        }
      });
    }

    if (isManagerOrAdmin()) {
      var stBtns = $('detail-content').querySelectorAll('.mgr-status-btn');
      for (var i = 0; i < stBtns.length; i++) {
        stBtns[i].addEventListener('click', function () {
          var nextStatus = this.getAttribute('data-status');
          var note = $('mgr-note').value;
          if (nextStatus === 'SOLD') {
            state.pendingSoldPayload = { vehicle: v, status: 'SOLD', override: '', note: note };
            $('confirm-sold-desc').textContent = mainTitle + ' (Stock #' + (v.stock_no || '—') + ') will be hidden from sales immediately.';
            openSheet('sheet-confirm-sold');
            return;
          }
          submitManagerStatus(v, nextStatus, currentOverride, note);
        });
      }

      var ovrBtns = $('detail-content').querySelectorAll('.mgr-ovr-btn');
      for (var k = 0; k < ovrBtns.length; k++) {
        ovrBtns[k].addEventListener('click', function () {
          var nextOvr = this.getAttribute('data-override');
          var note = $('mgr-note').value;
          submitManagerStatus(v, currentStatus, nextOvr, note);
        });
      }

      var histBtn = $('btn-toggle-history');
      if (histBtn) {
        histBtn.addEventListener('click', function () {
          state.historyExpanded = !state.historyExpanded;
          var bodyEl = $('detail-history-body');
          var lblEl = $('history-toggle-label');
          bodyEl.classList.toggle('hidden', !state.historyExpanded);
          lblEl.textContent = state.historyExpanded ? 'Hide history' : 'Show history';
          if (state.historyExpanded) {
            bodyEl.innerHTML = state.cachedHistory.length > 0
              ? renderHistoryItems(state.cachedHistory)
              : '<div class="inline-spinner"><span class="spinner-dot"></span><span>Loading status history...</span></div>';
          }
        });
      }
    }

    if (!v.price_pending) {
      var moneyInputs = $('detail-content').querySelectorAll('.money-input');
      for (var j = 0; j < moneyInputs.length; j++) {
        moneyInputs[j].addEventListener('blur', function () {
          this.value = fmtCommaInt(parseMoneyInput(this.value));
        });
        moneyInputs[j].addEventListener('input', function () { queueEstimate(v.id); });
      }
      var zEl = $('est-zurich');
      if (zEl) {
        zEl.addEventListener('change', function () { queueEstimate(v.id); });
      }
      fetchEstimate(v.id);
    }
  }

  function queueEstimate(vehicleId) {
    if (state.estDebounce) clearTimeout(state.estDebounce);
    state.estDebounce = setTimeout(function () { fetchEstimate(vehicleId); }, 600);
  }

  function fetchEstimate(vehicleId) {
    var d0 = parseMoneyInput($('est-down-0').value);
    var d1 = parseMoneyInput($('est-down-1').value);
    var d2 = parseMoneyInput($('est-down-2').value);
    var tradeVal = parseMoneyInput($('est-trade-val').value);
    var tradePay = parseMoneyInput($('est-trade-pay').value);
    var zEl = $('est-zurich');
    var zurich = zEl ? zEl.checked : false;

    var reqSeq = ++state.estReqSeq;
    var wrapEl = $('est-grid-wrap');
    if (wrapEl) {
      wrapEl.innerHTML = '<div class="inline-spinner"><span class="spinner-dot"></span><span>Calculating payments...</span></div>';
    }

    callApi('estimatePayment', {
      id: vehicleId,
      inputs: {
        down_payments: [d0, d1, d2],
        trade_value: tradeVal,
        trade_payoff: tradePay,
        zurich: zurich
      }
    }).then(function (res) {
      if (reqSeq !== state.estReqSeq) return;
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      var wrap = $('est-grid-wrap');
      if (!wrap) return;
      if (!res || !res.ok) {
        wrap.innerHTML = '<div class="alert alert-danger">' + escapeHtml((res && res.error) || 'Estimate failed') + '</div>';
        return;
      }
      var est = res.estimate;
      if (est.pricePending) {
        wrap.innerHTML = '<div class="alert alert-danger">Price pending</div>';
        return;
      }

      var terms = (est.terms && est.terms.length)
        ? est.terms
        : ((est.rows && est.rows[0] && est.rows[0].cells) ? est.rows[0].cells.map(function (c) { return c.term; }) : []);
      var headerCols = '<th>Down</th>' + terms.map(function (t) {
        return '<th>' + escapeHtml(t) + ' mo</th>';
      }).join('');

      var rowsHtml = est.rows.map(function (r) {
        var cellsHtml = '';
        if (r.paidInFull) {
          cellsHtml = '<td colspan="' + terms.length + '" class="est-paid-cell"><span class="est-paid-badge">Paid in full</span></td>';
        } else {
          cellsHtml = r.cells.map(function (c) {
            return '<td>' + escapeHtml(c.label) + '</td>';
          }).join('');
        }
        var ltvText = (r.ltv !== null && r.ltv !== undefined) ? ('LTV ' + r.ltv + '%') : (r.ltvLabel || 'LTV n/a');
        return '<tr><td><div class="est-down-val">' + fmtMoney(r.down) + '</div><div class="est-ltv-sub">' + escapeHtml(ltvText) + '</div></td>' + cellsHtml + '</tr>';
      }).join('');

      wrap.innerHTML =
        '<div class="est-table-wrap">' +
          '<table class="est-table">' +
            '<thead><tr>' + headerCols + '</tr></thead>' +
            '<tbody>' + rowsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="otd-stat">' +
          '<div class="otd-row"><span class="stat-label" style="margin:0;">Out the door (est.)</span><span class="otd-num">' + fmtMoneyCents(est.outTheDoor) + '</span></div>' +
          '<div class="muted small-text" style="margin-top:4px;">Estimate only. Subject to credit approval &amp; final desking.</div>' +
        '</div>';
    }).catch(function (err) {
      if (reqSeq !== state.estReqSeq) return;
      var wrap = $('est-grid-wrap');
      if (wrap) {
        wrap.innerHTML = '<div class="alert alert-danger">' + escapeHtml(err.message) + '</div>';
      }
    });
  }

  function loadNeedsReview() {
    $('vauto-not-in-dms-list').innerHTML = '<div class="card"><div class="inline-spinner"><span class="spinner-dot"></span><span>Loading...</span></div></div>';
    callApi('getVautoNotInDms').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      var wrap = $('vauto-not-in-dms-list');
      if (!res || !res.ok) {
        wrap.innerHTML = '<div class="card alert alert-danger">' + escapeHtml((res && res.error) || 'Error') + '</div>';
        return;
      }
      var list = res.items || [];
      if (list.length === 0) {
        wrap.innerHTML = '<div class="card muted">All vAuto vehicles are matched in DMS.</div>';
        return;
      }
      wrap.innerHTML = list.map(function (item) {
        var priceText = item.price_pending ? 'Price pending' : fmtMoney(item.selling_price);
        return '<div class="card" style="margin-bottom:10px;">' +
          '<div class="vc-top"><div class="vc-title">' + escapeHtml(item.title || 'Untitled') + '</div><span class="badge-pill badge-warn">' + escapeHtml(item.new_used) + ' • ' + escapeHtml(priceText) + '</span></div>' +
          '<div class="chip-row"><span class="chip mono">Stock <strong>' + escapeHtml(item.stock_no || '—') + '</strong></span>' + renderColorChip(item.color) + (item.age != null ? '<span class="chip mono">' + item.age + 'd</span>' : '') + '</div>' +
          '<div class="muted small-text mono" style="margin-top:6px;">VIN: ' + escapeHtml(item.vin) + '</div>' +
        '</div>';
      }).join('');
    }).catch(function (err) {
      $('vauto-not-in-dms-list').innerHTML = '<div class="card alert alert-danger">' + escapeHtml(err.message) + '</div>';
    });

    $('review-list').innerHTML = '<div class="card"><div class="inline-spinner"><span class="spinner-dot"></span><span>Loading...</span></div></div>';
    callApi('getNeedsReview').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) {
        $('review-list').innerHTML = '<div class="card alert alert-danger">' + escapeHtml((res && res.error) || 'Error') + '</div>';
        return;
      }
      var items = res.items || [];
      if (items.length === 0) {
        $('review-list').innerHTML = '<div class="card muted">No Sold cars currently need review.</div>';
        return;
      }
      $('review-list').innerHTML = items.map(function (item) {
        return '<div class="card" style="margin-bottom:10px;cursor:pointer;" data-review-id="' + escapeHtml(item.stock_no || item.vin) + '">' +
          '<div class="vc-top"><div class="vc-title">' + escapeHtml(item.title) + '</div><span class="badge-pill badge-danger">' + item.days_since_sold + 'd since Sold</span></div>' +
          '<div class="chip-row"><span class="chip mono">Stock <strong>' + escapeHtml(item.stock_no) + '</strong></span><span class="chip">' + escapeHtml(item.sold_set_by) + '</span></div>' +
          '<div class="muted small-text mono" style="margin-top:6px;">VIN: ' + escapeHtml(item.vin) + '</div>' +
        '</div>';
      }).join('');
      var cards = $('review-list').querySelectorAll('[data-review-id]');
      for (var i = 0; i < cards.length; i++) {
        cards[i].addEventListener('click', function () {
          openVehicleDetail(this.getAttribute('data-review-id'));
        });
      }
    }).catch(function (err) {
      $('review-list').innerHTML = '<div class="card alert alert-danger">' + escapeHtml(err.message) + '</div>';
    });
  }

  function loadImportsView() {
    callApi('getImports').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      var wrap = $('imports-table-wrap');
      if (!res || !res.ok) {
        wrap.innerHTML = '<div class="alert alert-danger">' + escapeHtml((res && res.error) || 'Error') + '</div>';
        return;
      }
      var list = res.imports || [];
      if (list.length === 0) {
        wrap.innerHTML = '<div class="muted small-text">No imports recorded yet.</div>';
        return;
      }
      wrap.innerHTML = list.map(function (r) {
        var badge = r.result === 'SUCCESS' ? 'badge-ok' : (r.result === 'SKIPPED' ? 'badge-warn' : 'badge-danger');
        return '<div class="setting-row small-text">' +
          '<div style="display:flex;align-items:center;gap:6px;"><b>' + escapeHtml(r.source) + '</b><span class="badge-pill ' + badge + '">' + escapeHtml(r.result) + '</span><span class="muted mono">(' + r.rows + ' rows)</span></div>' +
          '<div class="muted" style="margin-top:3px;">' + escapeHtml(r.file_name) + ' • ' + fmtTime(r.imported_at) + '</div>' +
          (r.errors ? '<div style="color:var(--neg);margin-top:3px;">' + escapeHtml(r.errors) + '</div>' : '') +
        '</div>';
      }).join('');
    }).catch(function (err) {
      $('imports-table-wrap').innerHTML = '<div class="alert alert-danger">' + escapeHtml(err.message) + '</div>';
    });
  }

  function syncEditCostState() {
    var roleSel = $('edit-user-role');
    var isAdmin = Boolean(state.user && state.user.role === 'admin');
    var opts = roleSel.options;
    for (var o = 0; o < opts.length; o++) {
      opts[o].disabled = !isAdmin && opts[o].value !== 'sales';
    }
    if (!isAdmin) roleSel.value = 'sales';
    var isSales = roleSel.value === 'sales';
    $('edit-user-cost').disabled = isSales || !isAdmin;
    if (isSales) $('edit-user-cost').checked = false;
  }

  function syncNewUserRoleOptions() {
    var roleSel = $('new-user-role');
    var costEl = $('new-user-cost');
    var isAdmin = Boolean(state.user && state.user.role === 'admin');
    var opts = roleSel.options;
    for (var o = 0; o < opts.length; o++) {
      opts[o].disabled = !isAdmin && opts[o].value !== 'sales';
    }
    if (!isAdmin) {
      roleSel.value = 'sales';
      costEl.checked = false;
      costEl.disabled = true;
    } else {
      var isSales = roleSel.value === 'sales';
      costEl.disabled = isSales;
      if (isSales) costEl.checked = false;
    }
  }

  function openEditUserSheet(user) {
    if (!user) return;
    $('edit-user-original-email').value = user.email || '';
    $('edit-user-name').value = user.name || '';
    $('edit-user-email').value = user.email || '';
    $('edit-user-role').value = user.role || 'sales';
    $('edit-user-scoreboard').value = user.scoreboard_name || '';
    $('edit-user-dms-num').value = user.dms_salesperson_number || '';
    $('edit-user-cost').checked = Boolean(user.can_see_cost);
    $('edit-user-active').checked = user.active !== false;
    $('edit-user-error').classList.add('hidden');
    syncEditCostState();
    openSheet('sheet-edit-user');
  }

  function canManageUserRow(u) {
    if (!state.user || !u) return false;
    if (state.user.role === 'admin') return true;
    if (state.user.role === 'manager') {
      return String(u.role || '').trim().toLowerCase() === 'sales';
    }
    return false;
  }

  function loadAdminView() {
    var isAdmin = Boolean(state.user && state.user.role === 'admin');
    callApi('getSettings').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) return;
      $('settings-editor').innerHTML = (res.settings || []).map(function (s) {
        var locked = Boolean(s.admin_only) && !isAdmin;
        return '<div class="setting-row">' +
          '<div class="spec-label" style="margin-bottom:4px;">' + escapeHtml(s.key) + (s.admin_only ? ' <span class="badge-pill">Admin only</span>' : '') + ' — ' + escapeHtml(s.description) + '</div>' +
          '<input class="input setting-input" data-key="' + escapeHtml(s.key) + '" value="' + escapeHtml(s.value) + '"' + (locked ? ' disabled' : '') + '>' +
        '</div>';
      }).join('');
    }).catch(function () {});

    var canManage = isManagerOrAdmin();
    $('admin-add-user-box').classList.toggle('hidden', !canManage);
    if (canManage) syncNewUserRoleOptions();
    callApi('getUsers').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) return;
      state.adminUsers = res.users || [];
      $('users-list').innerHTML = state.adminUsers.map(function (u) {
        var isInactive = u.active === false;
        var isSelf = state.user && String(u.email || '').toLowerCase() === String(state.user.email || '').toLowerCase();
        var allowed = canManageUserRow(u);
        var editBtn = allowed
          ? '<button type="button" class="btn btn-secondary edit-user-btn" style="min-height:40px;padding:6px 12px;font-size:13px;" data-email="' + escapeHtml(u.email) + '">Edit</button>'
          : '';
        var resetBtn = allowed
          ? '<button type="button" class="btn btn-secondary reset-pin-btn" style="min-height:40px;padding:6px 12px;font-size:13px;" data-email="' + escapeHtml(u.email) + '">Reset PIN</button>'
          : '';
        var stateBtn = '';
        if (allowed) {
          if (isInactive) {
            stateBtn = '<button type="button" class="btn btn-primary reactivate-user-btn" style="min-height:40px;padding:6px 12px;font-size:13px;" data-email="' + escapeHtml(u.email) + '">Reactivate</button>';
          } else if (!isSelf) {
            stateBtn = '<button type="button" class="btn btn-danger deactivate-user-btn" style="min-height:40px;padding:6px 10px;font-size:13px;" data-email="' + escapeHtml(u.email) + '">Deactivate</button>';
          }
        }
        var delBtn = (allowed && isInactive && !isSelf)
          ? '<button type="button" class="btn btn-danger delete-user-btn" style="min-height:40px;padding:6px 10px;font-size:13px;" data-email="' + escapeHtml(u.email) + '" data-name="' + escapeHtml(u.name || u.email) + '">Delete</button>'
          : '';
        var sbTag = u.scoreboard_name ? (' <span class="badge-pill">' + escapeHtml(u.scoreboard_name) + '</span>') : '';
        var dmsTag = u.dms_salesperson_number ? (' <span class="badge-pill mono">#' + escapeHtml(u.dms_salesperson_number) + '</span>') : '';
        return '<div class="user-row">' +
          '<div><b>' + escapeHtml(u.name) + '</b> <span class="badge-pill">' + escapeHtml(u.role) + '</span>' + sbTag + dmsTag + (isInactive ? ' <span class="badge-pill badge-danger">Inactive</span>' : '') + '<div class="muted small-text">' + escapeHtml(u.email) + (u.locked_until ? ' • LOCKED' : '') + '</div></div>' +
          (allowed ? '<div class="user-actions">' + editBtn + resetBtn + stateBtn + delBtn + '</div>' : '') +
        '</div>';
      }).join('');

      var editBtns = $('users-list').querySelectorAll('.edit-user-btn');
      for (var eIdx = 0; eIdx < editBtns.length; eIdx++) {
        editBtns[eIdx].addEventListener('click', function () {
          var targetEmail = String(this.getAttribute('data-email') || '').toLowerCase();
          var found = null;
          for (var uIdx = 0; uIdx < state.adminUsers.length; uIdx++) {
            if (String(state.adminUsers[uIdx].email || '').toLowerCase() === targetEmail) {
              found = state.adminUsers[uIdx];
              break;
            }
          }
          if (found) openEditUserSheet(found);
        });
      }

      var btns = $('users-list').querySelectorAll('.reset-pin-btn');
      for (var i = 0; i < btns.length; i++) {
        btns[i].addEventListener('click', function () {
          var email = this.getAttribute('data-email');
          var newPin = prompt('Enter new 6-digit PIN for ' + email + ':');
          if (!newPin) return;
          callApi('resetUserPin', { email: email, newPin: newPin }).then(function (r) {
            if (isAuthError(r)) { handleAuthFailure(r); return; }
            if (!r || !r.ok) showAlert($('users-status'), (r && r.error) || 'Reset failed', false);
            else {
              showAlert($('users-status'), 'PIN reset for ' + email, true);
              loadAdminView();
            }
          }).catch(function (err) {
            showAlert($('users-status'), err.message, false);
          });
        });
      }

      var deactBtns = $('users-list').querySelectorAll('.deactivate-user-btn');
      for (var d = 0; d < deactBtns.length; d++) {
        deactBtns[d].addEventListener('click', function () {
          var email = this.getAttribute('data-email');
          if (!confirm('Deactivate ' + email + '? Their active sessions will end immediately.')) return;
          callApi('deactivateUser', { email: email }).then(function (r) {
            if (isAuthError(r)) { handleAuthFailure(r); return; }
            if (!r || !r.ok) showAlert($('users-status'), (r && r.error) || 'Deactivate failed', false);
            else {
              showAlert($('users-status'), 'Deactivated ' + email, true);
              loadAdminView();
            }
          }).catch(function (err) {
            showAlert($('users-status'), err.message, false);
          });
        });
      }

      var reactBtns = $('users-list').querySelectorAll('.reactivate-user-btn');
      for (var ra = 0; ra < reactBtns.length; ra++) {
        reactBtns[ra].addEventListener('click', function () {
          var email = this.getAttribute('data-email');
          callApi('reactivateUser', { email: email }).then(function (r) {
            if (isAuthError(r)) { handleAuthFailure(r); return; }
            if (!r || !r.ok) showAlert($('users-status'), (r && r.error) || 'Reactivate failed', false);
            else {
              showAlert($('users-status'), 'Reactivated ' + email, true);
              loadAdminView();
            }
          }).catch(function (err) {
            showAlert($('users-status'), err.message, false);
          });
        });
      }

      var delBtns = $('users-list').querySelectorAll('.delete-user-btn');
      for (var dl = 0; dl < delBtns.length; dl++) {
        delBtns[dl].addEventListener('click', function () {
          var email = this.getAttribute('data-email');
          var name = this.getAttribute('data-name') || email;
          if (!confirm('Delete ' + name + ' for good? This can\'t be undone.')) return;
          callApi('deleteUser', { email: email }).then(function (r) {
            if (isAuthError(r)) { handleAuthFailure(r); return; }
            if (!r || !r.ok) showAlert($('users-status'), (r && r.error) || 'Delete failed', false);
            else {
              showAlert($('users-status'), 'Deleted ' + name, true);
              loadAdminView();
            }
          }).catch(function (err) {
            showAlert($('users-status'), err.message, false);
          });
        });
      }
    }).catch(function () {});
  }

  // Wire UI events
  $('btn-pin-login').addEventListener('click', function () {
    var identifier = $('login-identifier-input').value.trim();
    var pin = $('login-pin-input').value.trim();
    var errEl = $('login-error');
    errEl.classList.add('hidden');
    if (!identifier) {
      showAlert(errEl, 'Enter your email or name', false);
      return;
    }
    callApi('login', { identifier: identifier, pin: pin }).then(function (res) {
      if (!res || !res.ok) {
        showAlert(errEl, (res && res.error) || 'Login failed', false);
        return;
      }
      $('login-pin-input').value = '';
      onAuthSuccess(res);
    }).catch(function (err) {
      showAlert(errEl, err.message, false);
    });
  });

  syncThemeButtons();
  document.addEventListener('click', function (ev) {
    var tb = ev.target && ev.target.closest ? ev.target.closest('[data-theme-set]') : null;
    if (tb) switchTheme(tb.getAttribute('data-theme-set'), ev);
  });

  $('btn-account').addEventListener('click', function () {
    syncThemeButtons();
    openSheet('sheet-account');
  });
  $('btn-close-account').addEventListener('click', closeAllSheets);
  $('sheet-backdrop').addEventListener('click', closeAllSheets);
  $('btn-logout').addEventListener('click', function () { logout(); });
  $('btn-refresh').addEventListener('click', function () {
    if (state.activeTab === 'dashboard') {
      if (isManagerOrAdmin() && state.dashboardMode === 'team') {
        loadTeamDashboard(false);
      } else {
        loadDashboard(false, isManagerOrAdmin() ? state.dashboardSelectedName : '');
      }
    } else {
      loadInventory(false);
    }
  });
  $('btn-dash-back-team').addEventListener('click', function () {
    if (!isManagerOrAdmin()) return;
    if (state.navHistoryDepth > 0 && state.currentNav && state.currentNav.dashboardMode === 'person') {
      window.history.back();
      return;
    }
    state.dashboardMode = 'team';
    recordNav({ view: 'view-dashboard', tab: 'dashboard', dashboardMode: 'team' }, true);
    if (state.teamDashboard) renderTeamDashboard();
    else loadTeamDashboard(false);
  });
  $('dashboard-person-picker').addEventListener('change', function () {
    if (!isManagerOrAdmin()) return;
    state.dashboardMode = 'person';
    state.dashboardSelectedName = this.value;
    recordNav({ view: 'view-dashboard', tab: 'dashboard', dashboardMode: 'person', personName: this.value }, false);
    loadDashboard(false, this.value);
  });
  $('new-user-role').addEventListener('change', syncNewUserRoleOptions);
  $('btn-retry-connection').addEventListener('click', function () {
    if (state.token) loadInventory(false);
    else setOfflineState(!navigator.onLine);
  });
  $('btn-back-search').addEventListener('click', function () {
    if (state.navHistoryDepth > 0 && window.history && window.history.back) {
      window.history.back();
      return;
    }
    setActiveNav('search');
    showView('view-search');
    recordNav({ view: 'view-search', tab: 'search' }, true);
  });

  $('btn-open-sort').addEventListener('click', function () { openSheet('sheet-sort'); });
  var sortOptBtns = $('sort-options-list').querySelectorAll('.sort-opt');
  for (var sIdx = 0; sIdx < sortOptBtns.length; sIdx++) {
    sortOptBtns[sIdx].addEventListener('click', function () {
      state.sortBy = this.getAttribute('data-sort');
      saveFilters();
      syncFilterControlsFromState();
      closeAllSheets();
      renderSearchList();
    });
  }

  $('btn-confirm-sold-cancel').addEventListener('click', function () {
    state.pendingSoldPayload = null;
    closeAllSheets();
  });
  $('btn-confirm-sold-yes').addEventListener('click', function () {
    var p = state.pendingSoldPayload;
    state.pendingSoldPayload = null;
    closeAllSheets();
    if (p) {
      submitManagerStatus(p.vehicle, p.status, p.override, p.note);
    }
  });

  $('search-input').addEventListener('input', function () {
    state.searchQuery = this.value;
    saveFilters();
    renderSearchList();
  });

  $('filter-make').addEventListener('change', function () {
    state.filterMake = this.value;
    state.filterModel = '';
    saveFilters();
    updateFilterDropdowns();
    renderSearchList();
  });

  $('filter-model').addEventListener('change', function () {
    state.filterModel = this.value;
    saveFilters();
    renderSearchList();
  });

  $('btn-clear-filters').addEventListener('click', function () {
    state.filterNewUsed = 'ALL';
    state.filterMake = '';
    state.filterModel = '';
    state.searchQuery = '';
    saveFilters();
    syncFilterControlsFromState();
    updateFilterDropdowns();
    renderSearchList();
  });

  var filterBtns = $('filter-new-used').querySelectorAll('.seg-btn');
  for (var i = 0; i < filterBtns.length; i++) {
    filterBtns[i].addEventListener('click', function () {
      for (var k = 0; k < filterBtns.length; k++) filterBtns[k].classList.remove('active');
      this.classList.add('active');
      state.filterNewUsed = this.getAttribute('data-filter');
      state.filterMake = '';
      state.filterModel = '';
      saveFilters();
      updateFilterDropdowns();
      renderSearchList();
    });
  }

  $('vehicle-list').addEventListener('click', function (e) {
    var card = e.target.closest('.vehicle-card');
    if (card) openVehicleDetail(card.getAttribute('data-id'));
  });

  var navBtns = $('bottom-nav').querySelectorAll('.nav-btn');
  for (var n = 0; n < navBtns.length; n++) {
    navBtns[n].addEventListener('click', function () {
      var tab = this.getAttribute('data-tab');
      if (!isManagerOrAdmin() && tab !== 'dashboard' && tab !== 'search') return;
      setActiveNav(tab);
      if (tab === 'dashboard') {
        var mode = isManagerOrAdmin() ? 'team' : 'person';
        recordNav({ view: 'view-dashboard', tab: 'dashboard', dashboardMode: mode }, false);
        showView('view-dashboard');
        if (isManagerOrAdmin()) {
          state.dashboardMode = 'team';
          loadTeamDashboard(false);
        } else {
          loadDashboard(false, '');
        }
      }
      else if (tab === 'search') {
        recordNav({ view: 'view-search', tab: 'search' }, false);
        showView('view-search');
        loadInventory(true);
      }
      else if (tab === 'review') {
        recordNav({ view: 'view-review', tab: 'review' }, false);
        showView('view-review');
        loadNeedsReview();
      }
      else if (tab === 'imports') {
        recordNav({ view: 'view-imports', tab: 'imports' }, false);
        showView('view-imports');
        loadImportsView();
      }
      else if (tab === 'admin') {
        recordNav({ view: 'view-admin', tab: 'admin' }, false);
        showView('view-admin');
        loadAdminView();
      }
    });
  }

  var uploadInFlight = false;
  $('btn-upload-report').addEventListener('click', function () {
    if (uploadInFlight) return;
    var btn = $('btn-upload-report');
    var fileInput = $('upload-file-input');
    var statusEl = $('upload-status');
    if (!fileInput.files || !fileInput.files[0]) {
      showAlert(statusEl, 'Pick a .pdf, .xlsx, or .csv file first', false);
      return;
    }
    var file = fileInput.files[0];
    var uploadId = 'up_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
    uploadInFlight = true;
    btn.disabled = true;
    var reader = new FileReader();
    reader.onerror = function () {
      uploadInFlight = false;
      btn.disabled = false;
      showAlert(statusEl, 'Could not read file', false);
    };
    reader.onload = function () {
      var b64 = String(reader.result || '').split(',')[1] || '';
      showAlert(statusEl, 'Uploading ' + file.name + '...', true);
      callApi('uploadReport', {
        payload: {
          fileName: file.name,
          mimeType: file.type,
          base64Data: b64,
          uploadId: uploadId
        }
      }).then(function (res) {
        if (isAuthError(res)) { handleAuthFailure(res); return; }
        if (!res || !res.ok) {
          showAlert(statusEl, (res && (res.error || res.reason)) || 'Import failed', false);
          loadImportsView();
        } else {
          showAlert(statusEl, 'Imported ' + res.rows + ' rows (' + res.source + ')', true);
          fileInput.value = '';
          loadImportsView();
          loadInventory(true);
        }
      }).catch(function (err) {
        showAlert(statusEl, err.message, false);
        loadImportsView();
      }).finally(function () {
        uploadInFlight = false;
        btn.disabled = false;
      });
    };
    reader.readAsDataURL(file);
  });

  $('btn-run-gmail').addEventListener('click', function () {
    var statusEl = $('upload-status');
    showAlert(statusEl, 'Checking email...', true);
    callApi('runImportNow').then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) showAlert(statusEl, (res && res.error) || 'Failed', false);
      else {
        var s = res.summary;
        showAlert(statusEl, 'Email check done: ' + s.succeeded + ' imported, ' + s.skipped + ' skipped, ' + s.failed + ' failed', s.failed === 0);
        loadImportsView();
        loadInventory(true);
      }
    }).catch(function (err) {
      showAlert(statusEl, err.message, false);
    });
  });

  $('btn-save-settings').addEventListener('click', function () {
    var inputs = $('settings-editor').querySelectorAll('.setting-input');
    var updates = [];
    for (var i = 0; i < inputs.length; i++) {
      if (inputs[i].disabled) continue;
      updates.push({ key: inputs[i].getAttribute('data-key'), value: inputs[i].value });
    }
    callApi('updateSettings', { updates: updates }).then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      var el = $('settings-status');
      if (!res || !res.ok) showAlert(el, (res && res.error) || 'Failed', false);
      else {
        showAlert(el, 'Settings saved', true);
        loadInventory(true);
      }
    }).catch(function (err) {
      showAlert($('settings-status'), err.message, false);
    });
  });

  $('btn-save-user').addEventListener('click', function () {
    var el = $('users-status');
    callApi('saveUser', {
      user: {
        name: $('new-user-name').value,
        email: $('new-user-email').value,
        role: $('new-user-role').value,
        can_see_cost: $('new-user-cost').checked,
        scoreboard_name: $('new-user-scoreboard').value.trim(),
        dms_salesperson_number: $('new-user-dms-num').value.trim(),
        pin: $('new-user-pin').value
      }
    }).then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) showAlert(el, (res && res.error) || 'Save failed', false);
      else {
        showAlert(el, 'User saved', true);
        $('new-user-name').value = '';
        $('new-user-email').value = '';
        $('new-user-scoreboard').value = '';
        $('new-user-dms-num').value = '';
        $('new-user-pin').value = '';
        loadAdminView();
      }
    }).catch(function (err) {
      showAlert(el, err.message, false);
    });
  });

  $('edit-user-role').addEventListener('change', syncEditCostState);
  $('btn-cancel-edit-user').addEventListener('click', closeAllSheets);
  $('btn-save-edit-user').addEventListener('click', function () {
    var errEl = $('edit-user-error');
    errEl.classList.add('hidden');
    var origEmail = $('edit-user-original-email').value;
    callApi('editUser', {
      original_email: origEmail,
      user: {
        name: $('edit-user-name').value,
        email: $('edit-user-email').value,
        role: $('edit-user-role').value,
        scoreboard_name: $('edit-user-scoreboard').value.trim(),
        dms_salesperson_number: $('edit-user-dms-num').value.trim(),
        can_see_cost: $('edit-user-cost').checked,
        active: $('edit-user-active').checked
      }
    }).then(function (res) {
      if (isAuthError(res)) { handleAuthFailure(res); return; }
      if (!res || !res.ok) {
        showAlert(errEl, (res && res.error) || 'Update failed', false);
        return;
      }
      closeAllSheets();
      showAlert($('users-status'), res.sessionsCleared ? 'User updated (sessions cleared)' : 'User updated', true);
      loadAdminView();
    }).catch(function (err) {
      showAlert(errEl, err.message, false);
    });
  });

  // Pull-down refresh on touch devices
  var touchStartY = 0;
  window.addEventListener('touchstart', function (e) {
    if (window.scrollY === 0 && e.touches && e.touches[0]) {
      touchStartY = e.touches[0].clientY;
    } else {
      touchStartY = 0;
    }
  }, { passive: true });
  window.addEventListener('touchmove', function (e) {
    if (touchStartY && e.touches && e.touches[0] && (e.touches[0].clientY - touchStartY) > 70) {
      $('pull-indicator').classList.remove('hidden');
    }
  }, { passive: true });
  window.addEventListener('touchend', function () {
    if (!$('pull-indicator').classList.contains('hidden')) {
      $('pull-indicator').classList.add('hidden');
      if (state.token) loadInventory(false);
    }
    touchStartY = 0;
  }, { passive: true });

  window.addEventListener('online', function () {
    setOfflineState(false);
    if (state.token) loadInventory(true);
  });
  window.addEventListener('offline', function () {
    setOfflineState(true);
  });

  window.addEventListener('popstate', function (ev) {
    restoreNavState(ev.state);
  });

  if ('serviceWorker' in navigator) {
    var swRefreshing = false;
    var swReg = null;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (swRefreshing) return;
      swRefreshing = true;
      window.location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(function (reg) {
        swReg = reg;
        if (reg && typeof reg.update === 'function') reg.update().catch(function () {});
      }).catch(function () {});
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && swReg && typeof swReg.update === 'function') {
        swReg.update().catch(function () {});
      }
    });
  }

  setOfflineState(!navigator.onLine);

  // Bootstrap session if token exists
  if (state.token) {
    $('top-bar').classList.remove('hidden');
    $('freshness-wrap').classList.remove('hidden');
    showView('');
    callApi('getInventory').then(function (res) {
      if (res && res.ok) {
        applyInventoryBundle(res);
        enterAuthenticatedApp(true);
      } else {
        handleAuthFailure(res);
      }
    }).catch(function (err) {
      if (err && err.isNetwork) {
        showView('view-search');
        renderOfflineCard($('vehicle-list'));
      } else {
        logout();
      }
    });
  } else {
    initLoginScreen();
  }
})();
