const appContent = document.getElementById('app-content');

let adminToken = localStorage.getItem('adminToken') || '';
let currentView = 'home';
let currentTransactionStatus = 'all';
let currentPendingTab = 'deposit';
let currentUsersPage = 1;
let currentUsersSearch = '';
let currentUsersFilter = 'all';
let currentUsersData = [];
const REFRESH_INTERVAL = 30000;
let autoRefreshTimer = null;
const PAGE_SIZE = 8;

function apiUrl(path) {
  const configuredBase = String(window.__ADMIN_API_BASE_URL || '').trim();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (configuredBase) {
    return `${configuredBase.replace(/\/$/, '')}${normalizedPath}`;
  }
  if (window.location.port === '4001') {
    return `http://localhost:4000${normalizedPath}`;
  }
  return normalizedPath;
}

function fetchWithAuth(url, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (adminToken) headers.Authorization = `Bearer ${adminToken}`;
  return fetch(apiUrl(url), Object.assign({}, opts, { headers }));
}

function createToast(message, type = 'success') {
  const host = appContent.querySelector('.toasts') || document.createElement('div');
  if (!host.classList.contains('toasts')) {
    host.className = 'toasts';
    appContent.prepend(host);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  host.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

function showAlert(message, type = 'error') {
  const alertsHost = appContent.querySelector('.alerts') || document.createElement('div');
  if (!alertsHost.classList.contains('alerts')) {
    alertsHost.className = 'alerts';
    appContent.prepend(alertsHost);
  }

  alertsHost.innerHTML = '';
  const alert = document.createElement('div');
  alert.className = `alert ${type === 'ok' ? 'ok' : ''}`.trim();
  alert.textContent = message;
  alertsHost.appendChild(alert);
  setTimeout(() => alert.remove(), 6000);
}

function clearAlert() {
  const alert = appContent.querySelector('.alerts');
  if (alert) alert.innerHTML = '';
}

function formatDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatCurrency(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN')}`;
}

function setTheme(theme) {
  const isLight = theme === 'light';
  document.body.classList.toggle('light-theme', isLight);
  localStorage.setItem('adminTheme', theme);
}

function getInitialTheme() {
  return localStorage.getItem('adminTheme') || 'dark';
}

function renderLogin() {
  currentView = 'login';
  appContent.innerHTML = `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-badge">SECURE ADMIN ACCESS</div>
        <h1>Sign in to the finance control center</h1>
        <p>Manage approvals, users, balances, and payment configuration with a premium admin experience.</p>
        <div class="input-group">
          <label for="admin-email">Email</label>
          <input id="admin-email" type="email" placeholder="admin@example.com" />
        </div>
        <div class="input-group">
          <label for="admin-password">Password</label>
          <input id="admin-password" type="password" placeholder="••••••••" />
        </div>
        <button class="button full" id="admin-login">Sign in</button>
      </div>
    </div>
  `;

  document.getElementById('admin-login').addEventListener('click', async () => {
    const email = document.getElementById('admin-email').value.trim();
    const password = document.getElementById('admin-password').value.trim();
    if (!email || !password) return showAlert('Enter email and password');

    try {
      const response = await fetch(apiUrl('/api/admin/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Auth failed');
      adminToken = data.token;
      localStorage.setItem('adminToken', adminToken);
      renderApp();
      createToast('Welcome back, admin.', 'success');
    } catch (err) {
      showAlert(err.message || 'Login failed');
    }
  });
}

function updateNavActive() {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.getAttribute('data-nav') === currentView);
  });
}

function startAutoRefresh() {
  stopAutoRefresh();
  if (!['home', 'pending'].includes(currentView)) return;
  autoRefreshTimer = setInterval(() => {
    if (currentView === 'home') renderHome();
    if (currentView === 'pending') renderPending();
  }, REFRESH_INTERVAL);
}

function stopAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

function renderApp() {
  currentView = 'home';
  setTheme(getInitialTheme());
  appContent.innerHTML = `
    <div class="admin-shell">
      <aside class="sidebar">
        <div class="brand-block">
          <div class="brand-mark">U</div>
          <div>
            <p class="eyebrow">FINTECH ADMIN</p>
            <h2>Upward</h2>
          </div>
        </div>

        <nav class="sidebar-nav">
          <button class="nav-item active" data-nav="home">Dashboard</button>
          <button class="nav-item" data-nav="pending">Pending Approvals</button>
          <button class="nav-item" data-nav="users">App Users</button>
          <button class="nav-item" data-nav="wallet">Add Wallet Balance</button>
          <button class="nav-item" data-nav="payment">Payment Details</button>
        </nav>

        <div class="sidebar-card">
          <p class="eyebrow">Security</p>
          <h3>Protected operations</h3>
          <p>Every action requires admin confirmation and audit-ready logging.</p>
        </div>
      </aside>

      <div class="main-panel">
        <header class="topbar">
          <div class="topbar-left">
            <button class="icon-button" id="sidebar-toggle">☰</button>
            <div>
              <p class="eyebrow">Finance Command Center</p>
              <h3>Admin dashboard</h3>
            </div>
          </div>
          <div class="topbar-right">
            <label class="search-box" for="main-search">
              <span>⌕</span>
              <input id="main-search" type="text" placeholder="Search users or requests" />
            </label>
            <button class="icon-button" id="theme-toggle">☀︎</button>
            <button class="button secondary small" id="logout-btn">Logout</button>
          </div>
        </header>

        <div class="alerts"></div>
        <div class="toasts"></div>
        <section id="main-area"></section>
      </div>
    </div>
  `;

  document.getElementById('sidebar-toggle').addEventListener('click', () => {
    appContent.querySelector('.admin-shell').classList.toggle('sidebar-open');
  });

  document.getElementById('theme-toggle').addEventListener('click', () => {
    const nextTheme = document.body.classList.contains('light-theme') ? 'dark' : 'light';
    setTheme(nextTheme);
  });

  document.getElementById('logout-btn').addEventListener('click', () => {
    localStorage.removeItem('adminToken');
    adminToken = '';
    stopAutoRefresh();
    renderLogin();
  });

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => renderMain(button.getAttribute('data-nav')));
  });

  document.getElementById('main-search').addEventListener('input', (event) => {
    const value = event.target.value.trim();
    if (currentView === 'users') {
      currentUsersSearch = value;
      renderUsers(value);
    } else if (currentView === 'pending') {
      renderPending(value);
    }
  });

  renderMain('home');
}

function renderMain(view) {
  stopAutoRefresh();
  currentView = view;
  clearAlert();
  updateNavActive();
  if (view === 'home') return renderHome();
  if (view === 'users') return renderUsers();
  if (view === 'wallet') return renderWallet();
  if (view === 'payment') return renderPayment();
  if (view === 'pending') return renderPending();
}

async function renderHome() {
  const main = document.getElementById('main-area');
  main.innerHTML = `
    <div class="page-shell">
      <section class="hero-card">
        <div>
          <p class="eyebrow">OVERVIEW</p>
          <h2>Control center for deposits, users, and approvals</h2>
          <p>Monitor account activity, approve finance requests, and keep the platform healthy with a clear operational view.</p>
        </div>
        <div class="hero-actions">
          <button class="button" data-nav="pending">Review pending requests</button>
          <button class="button secondary" data-nav="users">View users</button>
        </div>
      </section>

      <section class="stats-grid">
        <article class="stat-card">
          <p class="eyebrow">Users</p>
          <h3 id="stat-users">—</h3>
          <span>Total app users</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Deposits</p>
          <h3 id="stat-deposits">—</h3>
          <span>Total deposits</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Withdrawals</p>
          <h3 id="stat-withdrawals">—</h3>
          <span>Total withdrawals</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Approvals</p>
          <h3 id="stat-pending">—</h3>
          <span>Pending approvals</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Wallet balance</p>
          <h3 id="stat-balance">—</h3>
          <span>Total wallet balance</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Portfolio</p>
          <h3 id="stat-portfolio">—</h3>
          <span>Portfolio value</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Today deposits</p>
          <h3 id="stat-today-deposits">—</h3>
          <span>Completed today</span>
        </article>
        <article class="stat-card">
          <p class="eyebrow">Today withdrawals</p>
          <h3 id="stat-today-withdrawals">—</h3>
          <span>Completed today</span>
        </article>
      </section>

      <section class="content-grid">
        <div class="panel-card wide">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Recent activity</p>
              <h3>Latest requests needing review</h3>
            </div>
            <button class="button secondary small" data-nav="pending">Open approvals</button>
          </div>
          <div id="activity-list" class="stack"></div>
        </div>
        <div class="panel-card">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Quick actions</p>
              <h3>Go directly</h3>
            </div>
          </div>
          <div class="stack compact">
            <button class="action-tile" data-nav="users">Manage users</button>
            <button class="action-tile" data-nav="wallet">Add or deduct balance</button>
            <button class="action-tile" data-nav="payment">Update deposit settings</button>
          </div>
        </div>
      </section>
    </div>
  `;

  document.querySelectorAll('[data-nav]').forEach((button) => {
    button.addEventListener('click', () => renderMain(button.getAttribute('data-nav')));
  });

  try {
    const summaryRes = await fetchWithAuth('/api/admin/summary');
    const summaryData = await summaryRes.json();
    if (!summaryRes.ok) throw new Error(summaryData.error || 'Failed to load summary');

    const txRes = await fetchWithAuth('/api/admin/transactions');
    const txData = await txRes.json();
    if (!txRes.ok) throw new Error(txData.error || 'Failed to load transactions');

    const transactions = Array.isArray(txData.transactions) ? txData.transactions : [];
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todaysDeposits = transactions.filter((tx) => tx.type === 'deposit' && tx.status === 'completed' && new Date(tx.createdAt) >= startOfToday);
    const todaysWithdrawals = transactions.filter((tx) => tx.type === 'withdraw' && tx.status === 'completed' && new Date(tx.createdAt) >= startOfToday);

    document.getElementById('stat-users').textContent = Number(summaryData.userCount || 0).toLocaleString('en-IN');
    document.getElementById('stat-deposits').textContent = formatCurrency(summaryData.totalDeposited || 0);
    document.getElementById('stat-withdrawals').textContent = formatCurrency(summaryData.totalWithdrawn || 0);
    document.getElementById('stat-pending').textContent = Number(summaryData.pendingCount || 0).toLocaleString('en-IN');
    document.getElementById('stat-balance').textContent = formatCurrency(summaryData.totalBalance || 0);
    document.getElementById('stat-portfolio').textContent = formatCurrency(summaryData.totalBalance || 0);
    document.getElementById('stat-today-deposits').textContent = formatCurrency(todaysDeposits.reduce((sum, tx) => sum + Number(tx.amount || 0), 0));
    document.getElementById('stat-today-withdrawals').textContent = formatCurrency(todaysWithdrawals.reduce((sum, tx) => sum + Number(tx.amount || 0), 0));

    const activityList = document.getElementById('activity-list');
    const recent = Array.isArray(summaryData.recentPending) ? summaryData.recentPending : [];
    if (!recent.length) {
      activityList.innerHTML = '<div class="empty-state">No pending requests at the moment.</div>';
    } else {
      activityList.innerHTML = recent.slice(0, 5).map((tx) => `
        <div class="activity-item">
          <div>
            <strong>${tx.user?.username || tx.userId || 'Guest'}</strong>
            <p>${tx.type} • ${formatCurrency(tx.amount)} • ${formatDate(tx.createdAt)}</p>
          </div>
          <span class="status-pill pending">${tx.status}</span>
        </div>
      `).join('');
    }

    startAutoRefresh();
  } catch (error) {
    showAlert(error.message || 'Unable to load dashboard');
  }
}

async function renderUsers(search = currentUsersSearch) {
  currentUsersSearch = search;
  const main = document.getElementById('main-area');
  main.innerHTML = `
    <div class="page-shell">
      <section class="page-header">
        <div>
          <p class="eyebrow">USER MANAGEMENT</p>
          <h2>Registered app users</h2>
        </div>
        <div class="toolbar">
          <label class="search-box compact" for="user-search">
            <span>⌕</span>
            <input id="user-search" type="text" value="${search}" placeholder="Search by name, email, or phone" />
          </label>
          <button class="button secondary small" id="refresh-users">Refresh</button>
          <button class="button secondary small" id="export-users">Export CSV</button>
        </div>
      </section>

      <section class="filter-row">
        <button class="filter-pill ${currentUsersFilter === 'all' ? 'active' : ''}" data-filter="all">All</button>
        <button class="filter-pill ${currentUsersFilter === 'active' ? 'active' : ''}" data-filter="active">Active</button>
        <button class="filter-pill ${currentUsersFilter === 'suspended' ? 'active' : ''}" data-filter="suspended">Suspended</button>
      </section>

      <section class="panel-card">
        <div id="users-table"></div>
      </section>
    </div>
  `;

  document.getElementById('refresh-users').addEventListener('click', () => renderUsers(search));
  document.getElementById('user-search').addEventListener('input', (event) => renderUsers(event.target.value.trim()));
  document.querySelectorAll('.filter-pill').forEach((button) => {
    button.addEventListener('click', () => {
      currentUsersFilter = button.getAttribute('data-filter');
      renderUsers(currentUsersSearch);
    });
  });
  document.getElementById('export-users').addEventListener('click', () => exportTable(currentUsersData, 'users.csv'));

  await loadUsers(search);
}

async function loadUsers(search = '') {
  try {
    const q = search ? `?search=${encodeURIComponent(search)}` : '';
    const res = await fetchWithAuth(`/api/admin/users${q}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load users');

    const users = Array.isArray(data.users) ? data.users : [];
    const filteredUsers = users.filter((user) => {
      if (currentUsersFilter === 'active') return true;
      if (currentUsersFilter === 'suspended') return false;
      return true;
    });

    currentUsersData = filteredUsers;
    currentUsersPage = 1;

    const tableContainer = document.getElementById('users-table');
    if (!filteredUsers.length) {
      tableContainer.innerHTML = '<div class="empty-state">No users found.</div>';
      return;
    }

    const pageUsers = filteredUsers.slice(0, PAGE_SIZE);
    tableContainer.innerHTML = `
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Profile</th>
              <th>User ID</th>
              <th>Name</th>
              <th>Email</th>
              <th>Phone</th>
              <th>Joined</th>
              <th>Status</th>
              <th>Wallet</th>
              <th>Portfolio</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${pageUsers.map((user) => `
              <tr>
                <td><div class="avatar">${(user.username || 'U').slice(0, 1).toUpperCase()}</div></td>
                <td>${user.id}</td>
                <td>${user.username || 'Unnamed user'}</td>
                <td>${user.email || '—'}</td>
                <td>${user.phoneNumber || '—'}</td>
                <td>${formatDate(user.createdAt)}</td>
                <td><span class="status-pill approved">Active</span></td>
                <td>${formatCurrency(user.balance || 0)}</td>
                <td>${formatCurrency(user.balance || 0)}</td>
                <td>
                  <div class="row-actions">
                    <button class="small-action" data-action="view" data-user-id="${user.id}" data-user-name="${encodeURIComponent(user.username || 'User')}">View</button>
                    <button class="small-action" data-action="edit" data-user-id="${user.id}">Edit</button>
                    <button class="small-action warn" data-action="suspend" data-user-id="${user.id}">Suspend</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;

    document.querySelectorAll('[data-action="view"]').forEach((button) => {
      button.addEventListener('click', () => {
        const userId = button.getAttribute('data-user-id');
        const userName = decodeURIComponent(button.getAttribute('data-user-name') || 'User');
        renderUserProfile({ id: userId, username: userName });
      });
    });

    document.querySelectorAll('[data-action="edit"]').forEach((button) => {
      button.addEventListener('click', () => createToast('Edit flow can be connected to the user management API next.', 'success'));
    });

    document.querySelectorAll('[data-action="suspend"]').forEach((button) => {
      button.addEventListener('click', () => createToast('Suspend action can be wired to a stricter user-management endpoint.', 'success'));
    });
  } catch (error) {
    showAlert(error.message || 'Could not load users');
  }
}

function renderUserProfile(user) {
  const main = document.getElementById('main-area');
  main.innerHTML = `
    <div class="page-shell">
      <section class="page-header">
        <div>
          <p class="eyebrow">USER PROFILE</p>
          <h2>${user.username || 'User profile'}</h2>
        </div>
        <button class="button secondary small" id="back-users">Back to users</button>
      </section>

      <section class="content-grid">
        <div class="panel-card">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Personal details</p>
              <h3>Identity and contact</h3>
            </div>
          </div>
          <div class="details-grid">
            <div><span class="detail-label">Full name</span><strong>${user.username || '—'}</strong></div>
            <div><span class="detail-label">Mobile number</span><strong>—</strong></div>
            <div><span class="detail-label">Email</span><strong>${user.email || '—'}</strong></div>
            <div><span class="detail-label">Registration date</span><strong>${formatDate(user.createdAt)}</strong></div>
          </div>
        </div>
        <div class="panel-card">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Financial details</p>
              <h3>Balances and activity</h3>
            </div>
          </div>
          <div class="details-grid">
            <div><span class="detail-label">Wallet balance</span><strong>${formatCurrency(user.balance || 0)}</strong></div>
            <div><span class="detail-label">Portfolio value</span><strong>${formatCurrency(user.balance || 0)}</strong></div>
            <div><span class="detail-label">Total deposits</span><strong>${formatCurrency(0)}</strong></div>
            <div><span class="detail-label">Total withdrawals</span><strong>${formatCurrency(0)}</strong></div>
          </div>
        </div>
      </section>

      <section class="panel-card">
        <div class="panel-header">
          <div>
            <p class="eyebrow">Transaction history</p>
            <h3>Deposit and withdrawal activity</h3>
          </div>
        </div>
        <div id="user-history"></div>
      </section>
    </div>
  `;

  document.getElementById('back-users').addEventListener('click', () => renderUsers(currentUsersSearch));
  loadUserHistory(user.id);
}

async function loadUserHistory(userId) {
  try {
    const res = await fetchWithAuth('/api/admin/transactions');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    const rows = Array.isArray(data.transactions) ? data.transactions.filter((tx) => tx.userId === userId) : [];
    const target = document.getElementById('user-history');
    if (!rows.length) {
      target.innerHTML = '<div class="empty-state">No transaction history for this user yet.</div>';
      return;
    }

    target.innerHTML = `
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Type</th><th>Amount</th><th>Status</th><th>Method</th><th>Date</th></tr></thead>
          <tbody>
            ${rows.map((tx) => `
              <tr>
                <td>${tx.type}</td>
                <td>${formatCurrency(tx.amount || 0)}</td>
                <td><span class="status-pill ${tx.status === 'completed' ? 'approved' : 'pending'}">${tx.status}</span></td>
                <td>${tx.paymentMethod || '—'}</td>
                <td>${formatDate(tx.createdAt)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  } catch (error) {
    showAlert(error.message || 'Unable to load transaction history');
  }
}

async function renderPending(search = '') {
  const main = document.getElementById('main-area');
  main.innerHTML = `
    <div class="page-shell">
      <section class="page-header">
        <div>
          <p class="eyebrow">PENDING APPROVALS</p>
          <h2>Review finance requests</h2>
        </div>
        <div class="toolbar">
          <label class="search-box compact" for="pending-search">
            <span>⌕</span>
            <input id="pending-search" type="text" value="${search}" placeholder="Search requests" />
          </label>
          <button class="button secondary small" id="refresh-pending">Refresh</button>
        </div>
      </section>

      <section class="filter-row">
        <button class="filter-pill ${currentPendingTab === 'deposit' ? 'active' : ''}" data-tab="deposit">Deposit approvals</button>
        <button class="filter-pill ${currentPendingTab === 'withdrawal' ? 'active' : ''}" data-tab="withdrawal">Withdrawal approvals</button>
      </section>

      <section class="panel-card">
        <div id="pending-table"></div>
      </section>
    </div>
  `;

  document.getElementById('refresh-pending').addEventListener('click', () => renderPending(search));
  document.getElementById('pending-search').addEventListener('input', (event) => renderPending(event.target.value.trim()));
  document.querySelectorAll('.filter-pill').forEach((button) => {
    button.addEventListener('click', () => {
      currentPendingTab = button.getAttribute('data-tab');
      renderPending(search);
    });
  });

  await loadPendingTransactions(search);
}

async function loadPendingTransactions(search = '') {
  try {
    const res = await fetchWithAuth('/api/admin/pending-transactions');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load pending requests');

    const transactions = Array.isArray(data.transactions) ? data.transactions : [];
    const filtered = transactions.filter((tx) => {
      const haystack = `${tx.user?.username || ''} ${tx.type || ''} ${tx.paymentMethod || ''} ${tx.utrNumber || ''}`.toLowerCase();
      return !search || haystack.includes(search.toLowerCase());
    });

    const subset = currentPendingTab === 'withdrawal'
      ? filtered.filter((tx) => tx.type === 'withdraw')
      : filtered.filter((tx) => tx.type === 'deposit');

    const table = document.getElementById('pending-table');
    if (!subset.length) {
      table.innerHTML = '<div class="empty-state">No requests match this view.</div>';
      return;
    }

    if (currentPendingTab === 'deposit') {
      table.innerHTML = `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>User</th><th>Amount</th><th>Screenshot</th><th>Submitted</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${subset.map((tx) => `
                <tr>
                  <td>${tx.user?.username || tx.userId}</td>
                  <td>${formatCurrency(tx.amount || 0)}</td>
                  <td>${tx.proofUrl ? `<a href="${tx.proofUrl}" target="_blank">View proof</a>` : '—'}</td>
                  <td>${formatDate(tx.createdAt)}</td>
                  <td><span class="status-pill pending">${tx.status}</span></td>
                  <td>
                    <div class="row-actions">
                      <button class="small-action" data-action="approve" data-id="${tx.id}">Approve</button>
                      <button class="small-action warn" data-action="reject" data-id="${tx.id}">Reject</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else {
      table.innerHTML = `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>User</th><th>Amount</th><th>Bank / UPI</th><th>Requested</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${subset.map((tx) => `
                <tr>
                  <td>${tx.user?.username || tx.userId}</td>
                  <td>${formatCurrency(tx.amount || 0)}</td>
                  <td>${tx.paymentMethod || '—'}</td>
                  <td>${formatDate(tx.createdAt)}</td>
                  <td><span class="status-pill pending">${tx.status}</span></td>
                  <td>
                    <div class="row-actions">
                      <button class="small-action" data-action="approve" data-id="${tx.id}">Approve</button>
                      <button class="small-action warn" data-action="reject" data-id="${tx.id}">Reject</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    document.querySelectorAll('[data-action="approve"]').forEach((button) => {
      button.addEventListener('click', () => handleVerify(button.getAttribute('data-id'), 'approve'));
    });
    document.querySelectorAll('[data-action="reject"]').forEach((button) => {
      button.addEventListener('click', () => handleVerify(button.getAttribute('data-id'), 'reject'));
    });
  } catch (error) {
    showAlert(error.message || 'Could not load pending requests');
  }
}

async function renderWallet(userId = null, username = '') {
  const main = document.getElementById('main-area');
  main.innerHTML = `
    <div class="page-shell">
      <section class="page-header">
        <div>
          <p class="eyebrow">WALLET MANAGEMENT</p>
          <h2>Add or deduct wallet balance</h2>
        </div>
      </section>

      <section class="content-grid">
        <div class="panel-card">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Select user</p>
              <h3>Find the account</h3>
            </div>
          </div>
          <label class="search-box compact" for="wallet-search">
            <span>⌕</span>
            <input id="wallet-search" type="text" placeholder="Search user" />
          </label>
          <div id="wallet-user-list" class="stack"></div>
        </div>
        <div class="panel-card">
          <div class="panel-header">
            <div>
              <p class="eyebrow">Adjustment form</p>
              <h3>Adjust account balance safely</h3>
            </div>
          </div>
          <div id="wallet-form"></div>
        </div>
      </section>
    </div>
  `;

  document.getElementById('wallet-search').addEventListener('input', (event) => fetchWalletUsers(event.target.value.trim()));
  if (userId) {
    await fetchWalletUsers('', { id: userId, username });
  } else {
    await fetchWalletUsers();
  }
}

async function fetchWalletUsers(filter = '', selectedUser = null) {
  try {
    const q = filter ? `?search=${encodeURIComponent(filter)}` : '';
    const res = await fetchWithAuth('/api/admin/users' + q);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');

    const list = document.getElementById('wallet-user-list');
    const users = Array.isArray(data.users) ? data.users : [];
    if (!users.length) {
      list.innerHTML = '<div class="empty-state">No users found.</div>';
      return;
    }

    list.innerHTML = users.map((user) => `
      <button class="activity-item action-item" data-wallet-user-id="${user.id}" data-wallet-username="${encodeURIComponent(user.username || 'User')}">
        <div>
          <strong>${user.username || 'User'}</strong>
          <p>${user.email || '—'} • ${formatCurrency(user.balance || 0)}</p>
        </div>
        <span class="status-pill approved">Select</span>
      </button>
    `).join('');

    document.querySelectorAll('[data-wallet-user-id]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.getAttribute('data-wallet-user-id');
        const username = decodeURIComponent(button.getAttribute('data-wallet-username') || 'User');
        showWalletForm({ id, username });
      });
    });

    if (selectedUser) {
      showWalletForm(selectedUser);
    }
  } catch (error) {
    showAlert(error.message || 'Failed to load users');
  }
}

function showWalletForm(user) {
  const container = document.getElementById('wallet-form');
  container.innerHTML = `
    <div class="input-group">
      <label>User</label>
      <input value="${user.username || ''}" readonly />
    </div>
    <div class="input-group">
      <label>User ID</label>
      <input value="${user.id || ''}" readonly />
    </div>
    <div class="input-group">
      <label>Amount</label>
      <input id="wallet-amount" type="number" min="1" value="1000" />
    </div>
    <div class="input-group">
      <label>Transaction type</label>
      <select id="wallet-type">
        <option value="add">Add balance</option>
        <option value="deduct">Deduct balance</option>
      </select>
    </div>
    <div class="input-group">
      <label>Reason</label>
      <input id="wallet-reason" value="Admin adjustment" />
    </div>
    <div class="input-group">
      <label>Remarks</label>
      <textarea id="wallet-remarks">Reviewed and approved by admin.</textarea>
    </div>
    <div class="toolbar">
      <button class="button" id="wallet-submit">Submit adjustment</button>
    </div>
  `;

  document.getElementById('wallet-submit').addEventListener('click', async () => {
    const amount = Number(document.getElementById('wallet-amount').value || 0);
    const txType = document.getElementById('wallet-type').value;
    const reason = document.getElementById('wallet-reason').value || 'Admin adjustment';
    const remarks = document.getElementById('wallet-remarks').value || '';

    if (!amount || amount <= 0) return showAlert('Enter a valid amount');

    const confirmed = window.confirm(`${txType === 'deduct' ? 'Deduct' : 'Add'} ₹${amount} to ${user.username || 'this user'}?`);
    if (!confirmed) return;

    try {
      const adjustedAmount = txType === 'deduct' ? -Math.abs(amount) : Math.abs(amount);
      const res = await fetchWithAuth('/api/admin/add-balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, website: 'default', amount: adjustedAmount, reason: `${reason} — ${remarks}` }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Adjustment failed');
      createToast('Wallet adjustment completed.', 'success');
      renderWallet(user.id, user.username);
    } catch (error) {
      showAlert(error.message || 'Wallet adjustment failed');
    }
  });
}

async function renderPayment() {
  const main = document.getElementById('main-area');
  main.innerHTML = `
    <div class="page-shell">
      <section class="page-header">
        <div>
          <p class="eyebrow">PAYMENT DETAILS</p>
          <h2>Manage deposit payment settings</h2>
        </div>
      </section>
      <section class="panel-card">
        <div id="settings-form"></div>
      </section>
    </div>
  `;

  try {
    const res = await fetchWithAuth('/api/admin/deposit-settings');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    const settings = data.settings || {};
    const form = document.getElementById('settings-form');
    form.innerHTML = `
      <form id="deposit-settings-form">
        <div class="content-grid">
          <div class="panel-card compact">
            <div class="panel-header">
              <div>
                <p class="eyebrow">Bank account</p>
                <h3>Bank details</h3>
              </div>
            </div>
            <div class="input-group"><label>Account holder name</label><input id="s-holder" value="${settings.bankAccountHolder || ''}" /></div>
            <div class="input-group"><label>Bank name</label><input id="s-bank" value="${settings.bankName || ''}" /></div>
            <div class="input-group"><label>Account number</label><input id="s-account" value="${settings.bankAccountNumber || ''}" /></div>
            <div class="input-group"><label>IFSC code</label><input id="s-ifsc" value="${settings.bankIfsc || ''}" /></div>
            <div class="input-group"><label>Branch name</label><input id="s-branch" value="${settings.bankBranch || ''}" /></div>
          </div>
          <div class="panel-card compact">
            <div class="panel-header">
              <div>
                <p class="eyebrow">UPI and QR</p>
                <h3>Instant payment setup</h3>
              </div>
            </div>
            <div class="input-group"><label>UPI ID</label><input id="s-upi" value="${settings.upiId || ''}" /></div>
            <div class="input-group"><label>Deposit instructions</label><textarea id="s-instructions">${settings.instructions || ''}</textarea></div>
            <div class="input-group">
              <label>QR Code</label>
              <div class="file-preview">
                ${settings.qrCodePath ? `<img id="qr-preview" src="${settings.qrCodePath}" alt="qr" />` : '<div class="empty-state">No QR uploaded</div>'}
                <input id="s-qr" type="file" accept="image/*" />
              </div>
            </div>
          </div>
        </div>
        <div class="toolbar top-space">
          <button class="button" type="submit">Save the updates</button>
        </div>
      </form>
    `;

    document.getElementById('s-qr').addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const preview = document.getElementById('qr-preview');
        if (preview) preview.src = reader.result;
        else {
          const previewBox = document.querySelector('.file-preview');
          previewBox.innerHTML = `<img id="qr-preview" src="${reader.result}" alt="qr" /><input id="s-qr" type="file" accept="image/*" />`;
        }
      };
      reader.readAsDataURL(file);
    });

    document.getElementById('deposit-settings-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        const formData = new FormData();
        formData.append('upiId', document.getElementById('s-upi').value || '');
        formData.append('bankAccountHolder', document.getElementById('s-holder').value || '');
        formData.append('bankAccountNumber', document.getElementById('s-account').value || '');
        formData.append('bankName', document.getElementById('s-bank').value || '');
        formData.append('bankBranch', document.getElementById('s-branch').value || '');
        formData.append('bankIfsc', document.getElementById('s-ifsc').value || '');
        formData.append('instructions', document.getElementById('s-instructions').value || '');
        const fileInput = document.getElementById('s-qr');
        if (fileInput && fileInput.files && fileInput.files[0]) {
          formData.append('qrFile', fileInput.files[0]);
        }
        const response = await fetchWithAuth('/api/admin/deposit-settings', { method: 'POST', body: formData });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Failed to save settings');
        createToast('Payment settings updated successfully.', 'success');
      } catch (error) {
        showAlert(error.message || 'Save failed');
      }
    });
  } catch (error) {
    showAlert(error.message || 'Failed to load payment settings');
  }
}

async function handleVerify(id, action) {
  const confirmed = window.confirm(`Are you sure you want to ${action} this request?`);
  if (!confirmed) return;

  try {
    const response = await fetchWithAuth('/api/admin/verify-transaction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transactionId: id, action, notes: `${action} by admin` }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Failed');
    createToast(data.message || 'Request updated.', 'success');
    renderPending(currentUsersSearch);
  } catch (error) {
    showAlert(error.message || 'Verification failed');
  }
}

function exportTable(rows, filename) {
  const headers = ['id', 'username', 'email', 'balance'];
  const csvRows = [headers.join(',')];
  rows.forEach((row) => {
    const cleaned = [row.id || '', row.username || '', row.email || '', row.balance || ''];
    csvRows.push(cleaned.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','));
  });

  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function verifyAdmin() {
  try {
    const response = await fetchWithAuth('/api/admin/verify');
    if (!response.ok) throw new Error('Not authorized');
    renderApp();
  } catch (err) {
    renderLogin();
  }
}

verifyAdmin();
