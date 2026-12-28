import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

const bridge = window.picBattleBridge;
const state = bridge.state;
const previewUsers = state.users.slice();
const previewPosts = state.posts.slice();
const previewChallenges = state.challenges.slice();
const categories = [
  'Nature Photography', 'Street Photography', 'Food Photography',
  'Fashion & Style', 'Pets', 'Architecture', 'Travel',
  'Art & Creativity', 'Daily Life', 'Photography Skills',
];
const env = import.meta.env;
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};
const configured = Object.values(firebaseConfig).every(value =>
  typeof value === 'string' && value.length > 0 && !value.startsWith('YOUR_'),
);
const statusRoot = document.getElementById('firebase-status-root');
let app;
let auth;
let functions;
let apiCall;
let authLoadVersion = 0;
let imageLoadVersion = 0;

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[char]));

function showStatus(message, tone = 'info', action = null) {
  statusRoot.replaceChildren();
  if (!message) return;
  const styles = {
    info: 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-100',
    warning: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100',
    error: 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-100',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100',
  };
  const container = document.createElement('div');
  container.className = `mx-auto my-3 max-w-7xl rounded-xl border px-4 py-3 text-sm ${styles[tone] || styles.info}`;
  container.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  container.appendChild(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ml-3 font-bold underline underline-offset-2';
    button.textContent = action.label;
    button.addEventListener('click', action.run);
    container.appendChild(button);
  }
  statusRoot.appendChild(container);
}

function firebaseMessage(error) {
  const messages = {
    'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
    'auth/invalid-credential': 'The email or password is not correct.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/weak-password': 'Choose a stronger password with at least 6 characters.',
    'auth/popup-closed-by-user': 'The Google sign-in window was closed before sign-in completed.',
    'functions/permission-denied': error.message || 'This action is not permitted.',
    'functions/unauthenticated': 'Sign in with a verified account to continue.',
  };
  return messages[error.code] || error.message || 'The Firebase request could not be completed.';
}

function requireFirebase() {
  if (!configured || !apiCall || !auth) {
    throw new Error('Firebase is not configured. Add the public web-app values described in README.md.');
  }
}

async function callApi(action, payload = {}) {
  requireFirebase();
  const result = await apiCall({ action, ...payload });
  return result.data;
}

function makePreviewState() {
  state.previewMode = true;
  state.users = previewUsers.slice();
  state.posts = previewPosts.slice();
  state.challenges = previewChallenges.slice();
  state.currentUser = null;
  state.adminData = null;
}

function applyAppData(data, user) {
  const coverById = new Map(previewChallenges.map(challenge => [challenge.id, challenge.cover]));
  const hasLiveData = data.challenges.length > 0 || data.posts.length > 0;
  state.previewMode = !hasLiveData;
  state.challenges = hasLiveData
    ? data.challenges.map(challenge => ({
      ...challenge,
      cover: coverById.get(challenge.id) || previewChallenges[0]?.cover || '',
    }))
    : previewChallenges.slice();
  state.posts = hasLiveData
    ? data.posts.map(post => ({
      ...post,
      image: '',
      liked: false,
      saved: false,
      comments: [],
    }))
    : previewPosts.slice();
  state.votePair = null;
  state.users = hasLiveData
    ? data.users.map(profile => ({
      ...profile,
      color: '#7547F8',
      ageGroup: 'all',
      badges: profile.verified ? ['Verified Creator'] : [],
    }))
    : previewUsers.slice();
  state.globalBanner = data.banner || '';
  if (hasLiveData) state.notifications = [];
  state.adminData = null;
  if (data.profile && user) {
    const profile = {
      ...data.profile,
      id: user.uid,
      uid: user.uid,
      email: user.email || '',
      isAdmin: data.isAdmin === true,
      role: data.isAdmin === true ? 'admin' : 'user',
      color: '#7547F8',
      ageGroup: 'all',
      badges: data.profile.verified ? ['Verified Creator'] : [],
    };
    state.currentUser = profile;
    const existingIndex = state.users.findIndex(item => item.id === user.uid);
    if (existingIndex >= 0) state.users[existingIndex] = profile;
    else state.users.unshift(profile);
  }
}

function updateStatus() {
  if (!configured) {
    showStatus('Firebase is not configured. You are viewing read-only sample content; sign-in, uploads, voting, and admin controls are disabled until setup is complete.', 'warning');
    return;
  }
  if (auth?.currentUser && !auth.currentUser.emailVerified) {
    showStatus('Verify your email before using PicBattle. Check your inbox, then confirm below.', 'warning', {
      label: 'I verified my email',
      run: confirmEmailVerified,
    });
    return;
  }
  if (state.currentUser && state.currentUser.email?.toLowerCase() === 'mral3x000@gmail.com' && !state.currentUser.isAdmin) {
    showStatus('Your verified account can perform the one-time first-administrator setup.', 'warning', {
      label: 'Set up first administrator',
      run: bootstrapFirstAdmin,
    });
    return;
  }
  if (state.previewMode) {
    showStatus('Firebase is connected, but this project has no published challenges or entries yet. The sample gallery below is read-only.', 'info');
    return;
  }
  if (!state.currentUser) {
    showStatus('Firebase is connected. Sign in to upload, vote, and manage your profile.', 'info');
    return;
  }
  showStatus(state.currentUser.isAdmin
    ? 'Signed in with administrator access. User and network controls are enforced by trusted Firebase Functions.'
    : 'Signed in. New entries remain private until an administrator reviews them.', 'success');
}

async function hydrateImages(posts = state.posts) {
  const version = ++imageLoadVersion;
  const candidates = posts.filter(post => post.imagePath && !post.image).slice(0, 24);
  if (!candidates.length) return;
  const results = await Promise.allSettled(candidates.map(async post => {
    const result = await callApi('getImage', { postId: post.id });
    post.image = result.image;
  }));
  if (version !== imageLoadVersion) return;
  const failures = results.filter(result => result.status === 'rejected').length;
  if (failures) bridge.toast(`${failures} photo${failures === 1 ? '' : 's'} could not be loaded.`, 'warning');
  bridge.render();
}

async function refreshAuthState(user) {
  const version = ++authLoadVersion;
  if (!user) {
    makePreviewState();
    try {
      const data = await callApi('loadApp');
      if (version !== authLoadVersion) return;
      applyAppData(data, null);
    } catch (error) {
      if (version !== authLoadVersion) return;
      showStatus(firebaseMessage(error), 'error');
    }
    updateStatus();
    bridge.render();
    if (state.posts.some(post => post.imagePath)) await hydrateImages();
    return;
  }

  if (!user.emailVerified) {
    state.currentUser = null;
    updateStatus();
    bridge.render();
    return;
  }

  try {
    await callApi('ensureProfile', {
      profile: {
        username: user.displayName || '',
        displayName: user.displayName || '',
      },
    });
    let data = await callApi('loadApp');
    if (version !== authLoadVersion) return;
    applyAppData(data, user);
    if (data.isAdmin && data.challenges.length === 0) {
      await callApi('seedDefaults', {
        challenges: previewChallenges.map(challenge => ({
          id: challenge.id,
          title: challenge.title,
          category: challenge.category,
          description: challenge.description,
          startDate: challenge.startDate,
          endDate: challenge.endDate,
          rules: challenge.rules,
          status: challenge.status,
        })),
      });
      data = await callApi('loadApp');
      if (version !== authLoadVersion) return;
      applyAppData(data, user);
    }
    updateStatus();
    bridge.render();
    await hydrateImages();
  } catch (error) {
    if (version !== authLoadVersion) return;
    state.currentUser = null;
    showStatus(firebaseMessage(error), 'error');
    bridge.render();
    if (error.code === 'functions/permission-denied') await signOut(auth);
  }
}

async function handleSignUp(event) {
  event.preventDefault();
  if (!configured) return bridge.toast('Firebase is not configured yet.', 'warning');
  const username = document.getElementById('su-user').value.trim().toLowerCase();
  const email = document.getElementById('su-email').value.trim();
  const password = document.getElementById('su-pass').value;
  if (!/^[a-z0-9_]{3,24}$/.test(username)) {
    return bridge.toast('Use 3–24 lowercase letters, numbers, or underscores for your username.', 'error');
  }
  try {
    await setPersistence(auth, browserLocalPersistence);
    const credential = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(credential.user, { displayName: username });
    await sendEmailVerification(credential.user);
    await signOut(auth);
    bridge.toast('Account created. Verify your email before signing in.', 'success');
    window.navigate('login');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function handleLogin(event) {
  event.preventDefault();
  if (!configured) return bridge.toast('Firebase is not configured yet.', 'warning');
  const email = document.getElementById('li-id').value.trim();
  const password = document.getElementById('li-pass').value;
  try {
    await setPersistence(auth, browserLocalPersistence);
    const credential = await signInWithEmailAndPassword(auth, email, password);
    await credential.user.reload();
    if (!credential.user.emailVerified) {
      updateStatus();
      return;
    }
    await credential.user.getIdToken(true);
    await refreshAuthState(credential.user);
    if (state.currentUser) window.navigate(state.currentUser.isAdmin ? 'admin' : 'feed');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function handleGoogleSignIn() {
  if (!configured) return bridge.toast('Firebase is not configured yet.', 'warning');
  if (state.route === 'signup') {
    const terms = document.querySelector('#signup-terms');
    if (terms && !terms.checked) return bridge.toast('Agree to the Privacy Policy and Community Guidelines first.', 'warning');
  }
  try {
    await setPersistence(auth, browserLocalPersistence);
    const credential = await signInWithPopup(auth, new GoogleAuthProvider());
    if (credential.user.emailVerified) {
      await refreshAuthState(credential.user);
      if (state.currentUser) window.navigate(state.currentUser.isAdmin ? 'admin' : 'feed');
    }
    else updateStatus();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function confirmEmailVerified() {
  if (!auth.currentUser) return;
  try {
    await reload(auth.currentUser);
    if (!auth.currentUser.emailVerified) {
      await sendEmailVerification(auth.currentUser);
      bridge.toast('Email is not verified yet. A new verification email was sent.', 'warning');
      return;
    }
    await auth.currentUser.getIdToken(true);
    await refreshAuthState(auth.currentUser);
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function sendPasswordReset() {
  const email = document.getElementById('reset-email').value.trim();
  if (!email) return bridge.toast('Enter your account email first.', 'warning');
  if (!configured) return bridge.toast('Firebase is not configured yet.', 'warning');
  try {
    await sendPasswordResetEmail(auth, email);
    window.closeModal();
    bridge.toast('Password reset email sent.', 'success');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function signOutPicBattle() {
  if (auth) await signOut(auth);
  state.currentUser = null;
  state.adminData = null;
  makePreviewState();
  updateStatus();
  bridge.render();
  bridge.toast('Signed out.', 'info');
}

async function bootstrapFirstAdmin() {
  try {
    const bootstrapCall = httpsCallable(functions, 'bootstrapFirstAdmin');
    await bootstrapCall({});
    await auth.currentUser.getIdToken(true);
    await refreshAuthState(auth.currentUser);
    bridge.toast('First administrator setup completed.', 'success');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function loadAdminData() {
  if (!state.currentUser?.isAdmin) return;
  try {
    state.adminData = await callApi('getAdminData');
    const existing = new Set(state.posts.map(post => post.id));
    const pending = state.adminData.pendingPosts
      .filter(post => !existing.has(post.id))
      .map(post => ({ ...post, image: '', comments: [] }));
    state.posts.unshift(...pending);
    bridge.render();
    await hydrateImages(pending);
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

const adminTabs = [
  ['moderation', 'Moderation queue', 'shield-alert'],
  ['users', 'Users & access', 'users'],
  ['challenges', 'Challenges', 'trophy'],
  ['broadcast', 'Announcements', 'megaphone'],
];

function renderAdmin() {
  if (!state.currentUser?.isAdmin) {
    return `<div class="mx-auto max-w-3xl px-4 py-16 text-center"><h1 class="text-2xl font-extrabold">Administrator access required</h1><p class="mt-2 text-sm text-slate-500">Roles are verified by Firebase Functions, not by this page.</p></div>`;
  }
  const data = state.adminData;
  const tab = state.adminTab || 'moderation';
  const tabBar = adminTabs.map(([id, label, icon]) => `
    <button type="button" onclick="state.adminTab='${id}'; render();" class="shrink-0 rounded-xl px-4 py-2 text-xs font-bold ${tab === id ? 'grad-bg text-white' : 'border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}">
      <i data-lucide="${icon}" class="mr-1 inline h-4 w-4 align-middle"></i>${label}
    </button>`).join('');
  if (!data) {
    return `<div class="mx-auto max-w-7xl space-y-5 px-4 py-8"><div class="rounded-3xl grad-bg-tri p-7 text-white"><h1 class="text-3xl font-black">Admin dashboard</h1><p class="mt-2 text-sm">Loading trusted moderation and account data…</p></div>${tabBar}</div>`;
  }
  const content = tab === 'users' ? `
    <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#131826]">
      <div><h2 class="font-extrabold">User access</h2><p class="mt-1 text-xs text-slate-500">Latest observed IP only. Addresses are captured by Firebase Functions and visible only to administrators.</p></div>
      <div class="overflow-x-auto"><table class="w-full min-w-[780px] text-left text-xs">
        <thead class="text-slate-400"><tr><th class="p-2">Account</th><th class="p-2">Status</th><th class="p-2">Role</th><th class="p-2">Latest IP</th><th class="p-2">Actions</th></tr></thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800">${data.users.map(user => `
          <tr><td class="p-2"><strong>${escapeHtml(user.displayName)}</strong><div class="text-slate-500">${escapeHtml(user.email || user.username)}</div></td>
          <td class="p-2">${user.disabled ? 'Suspended' : 'Active'}</td>
          <td class="p-2">${user.isAdmin ? 'Admin' : 'Member'}</td>
          <td class="p-2 font-mono">${escapeHtml(user.latestIp || 'Not observed yet')}${user.lastSeenAt ? `<div class="font-sans text-slate-400">${escapeHtml(new Date(user.lastSeenAt).toLocaleString())}</div>` : ''}</td>
          <td class="space-x-1 whitespace-nowrap p-2">
            ${user.uid !== state.currentUser.uid ? `<button type="button" onclick="adminSetUserStatus('${escapeHtml(user.uid)}',${!user.disabled})" class="rounded-lg border px-2 py-1">${user.disabled ? 'Restore' : 'Suspend'}</button>` : ''}
            ${user.uid !== state.currentUser.uid ? `<button type="button" onclick="adminSetRole('${escapeHtml(user.uid)}',${!user.isAdmin})" class="rounded-lg border px-2 py-1">${user.isAdmin ? 'Remove admin' : 'Make admin'}</button>` : '<span class="text-slate-400">You</span>'}
            ${user.latestIp ? `<button type="button" onclick="adminSetIpBlocked('${escapeHtml(user.latestIp)}',true)" class="rounded-lg border border-rose-300 px-2 py-1 text-rose-700">Block IP</button>` : ''}
          </td></tr>`).join('')}</tbody>
      </table></div>
      <form onsubmit="adminBlockIpFromForm(event)" class="flex flex-wrap gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
        <input id="admin-ip-input" required placeholder="IPv4 or IPv6 address" class="min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
        <input id="admin-ip-reason" placeholder="Reason (optional)" class="min-w-[180px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
        <button class="rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white">Block IP</button>
      </form>
      <div class="space-y-2">${data.blockedIps.map(block => `<div class="flex items-center justify-between gap-3 rounded-xl bg-rose-50 p-3 text-xs dark:bg-rose-950/30"><span class="font-mono">${escapeHtml(block.ip)} ${block.reason ? `· ${escapeHtml(block.reason)}` : ''}</span><button type="button" onclick="adminSetIpBlocked('${escapeHtml(block.ip)}',false)" class="font-bold text-rose-700 underline">Unblock</button></div>`).join('') || '<p class="text-xs text-slate-500">No blocked IP addresses.</p>'}</div>
    </section>` : tab === 'moderation' ? `
    <section class="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#131826]">
      <div><h2 class="font-extrabold">Private review queue (${data.pendingPosts.length})</h2><p class="mt-1 text-xs text-slate-500">Entries are not public until you manually approve them.</p></div>
      ${data.pendingPosts.map(post => {
        const owner = data.users.find(user => user.uid === post.userId);
        return `<article class="flex flex-col gap-4 rounded-xl border border-amber-200 p-4 sm:flex-row dark:border-amber-900/50">
          ${post.image ? `<img src="${post.image}" alt="Entry awaiting review" class="h-40 w-full rounded-lg object-cover sm:w-44" />` : '<div class="h-40 w-full rounded-lg bg-slate-100 sm:w-44 dark:bg-slate-800"></div>'}
          <div class="min-w-0 flex-1"><strong>${escapeHtml(owner?.username || 'Creator')}</strong><p class="mt-1 text-sm">${escapeHtml(post.caption)}</p><p class="mt-2 text-xs text-slate-500">${escapeHtml(post.category || '')}</p>
            <div class="mt-4 flex gap-2"><button type="button" onclick="adminModeratePost('${escapeHtml(post.id)}',true)" class="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white">Approve</button><button type="button" onclick="adminModeratePost('${escapeHtml(post.id)}',false)" class="rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white">Reject</button></div>
          </div></article>`;
      }).join('') || '<p class="py-8 text-center text-sm text-slate-500">No entries awaiting review.</p>'}
      <div class="border-t border-slate-100 pt-4 dark:border-slate-800"><h3 class="mb-2 text-sm font-bold">Recent admin audit</h3>${data.auditLog.slice(0, 8).map(item => `<p class="py-1 text-xs text-slate-500">${escapeHtml(item.action)} ${item.createdAt ? `· ${escapeHtml(new Date(item.createdAt).toLocaleString())}` : ''}</p>`).join('') || '<p class="text-xs text-slate-500">No actions recorded.</p>'}</div>
    </section>` : tab === 'challenges' ? `
    <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#131826]">
      <h2 class="font-extrabold">Manage challenges</h2>
      <form onsubmit="adminCreateChallenge(event)" class="grid gap-2 sm:grid-cols-2">
        <input id="admin-challenge-title" required maxlength="100" placeholder="Challenge title" class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
        <select id="admin-challenge-category" class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900">${categories.map(category => `<option>${escapeHtml(category)}</option>`).join('')}</select>
        <textarea id="admin-challenge-description" required maxlength="1000" placeholder="Describe the challenge" class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm sm:col-span-2 dark:border-slate-700 dark:bg-slate-900"></textarea>
        <input id="admin-challenge-end" type="date" class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
        <button class="rounded-xl grad-bg px-4 py-2 text-sm font-bold text-white">Create challenge</button>
      </form>
      <div class="divide-y divide-slate-100 dark:divide-slate-800">${data.challenges.map(challenge => `<div class="flex flex-wrap items-center justify-between gap-3 py-3"><div><strong class="text-sm">${escapeHtml(challenge.title)}</strong><div class="text-xs text-slate-500">${escapeHtml(challenge.category)} · ${escapeHtml(challenge.status)}</div></div><select onchange="adminSetChallengeStatus('${escapeHtml(challenge.id)}',this.value)" class="rounded-lg border px-2 py-1 text-xs"><option value="open" ${challenge.status === 'open' ? 'selected' : ''}>Open</option><option value="voting" ${challenge.status === 'voting' ? 'selected' : ''}>Voting</option><option value="closed" ${challenge.status === 'closed' ? 'selected' : ''}>Closed</option></select></div>`).join('') || '<p class="py-6 text-sm text-slate-500">No challenges yet.</p>'}</div>
    </section>` : `
    <section class="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#131826]">
      <h2 class="font-extrabold">Site announcement</h2><p class="text-xs text-slate-500">Shown across the app to every visitor.</p>
      <form onsubmit="adminSetBanner(event)" class="flex flex-wrap gap-2"><input id="admin-broadcast-msg" maxlength="240" value="${escapeHtml(state.globalBanner)}" placeholder="Announcement" class="min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" /><button class="rounded-xl grad-bg px-4 py-2 text-sm font-bold text-white">Publish</button>      <button type="button" onclick="adminSetBanner(null,true)" class="rounded-xl border px-4 py-2 text-sm font-bold">Clear</button></form>
    </section>`;
  return `<div class="mx-auto max-w-7xl space-y-5 px-4 py-8 anim-fade"><div class="rounded-3xl grad-bg-tri p-6 text-white"><div class="text-xs font-bold uppercase">PicBattle moderation command center</div><h1 class="mt-1 text-3xl font-black">Admin dashboard</h1><p class="mt-2 text-sm">Server-verified moderation, account controls, and network blocks.</p><div class="mt-4 flex flex-wrap gap-4 text-sm"><span>${data.users.length} accounts</span><span>${data.pendingPosts.length} awaiting review</span><span>${data.blockedIps.length} blocked IPs</span></div></div><nav class="flex gap-2 overflow-x-auto">${tabBar}</nav>${content}</div>`;
}

async function refreshAdmin() {
  await loadAdminData();
}

async function adminSetUserStatus(uid, suspended) {
  try {
    await callApi('setUserStatus', { uid, suspended });
    bridge.toast(suspended ? 'Account suspended.' : 'Account restored.', 'success');
    await refreshAdmin();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function adminSetRole(uid, admin) {
  try {
    await callApi('setAdminRole', { uid, admin });
    if (uid === auth.currentUser?.uid) await auth.currentUser.getIdToken(true);
    bridge.toast(admin ? 'Administrator role granted.' : 'Administrator role removed.', 'success');
    await refreshAdmin();
    if (uid === auth.currentUser?.uid) await refreshAuthState(auth.currentUser);
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function adminSetIpBlocked(ip, blocked, reason = '') {
  try {
    await callApi('setIpBlock', { ip, blocked, reason });
    bridge.toast(blocked ? 'IP address blocked.' : 'IP address unblocked.', 'success');
    await refreshAdmin();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function adminBlockIpFromForm(event) {
  event.preventDefault();
  const ip = document.getElementById('admin-ip-input').value.trim();
  const reason = document.getElementById('admin-ip-reason').value.trim();
  await adminSetIpBlocked(ip, true, reason);
}

async function adminModeratePost(postId, approved) {
  try {
    await callApi('moderatePost', { postId, approved });
    bridge.toast(approved ? 'Entry approved and published.' : 'Entry rejected.', 'success');
    await refreshAdmin();
    await refreshAuthState(auth.currentUser);
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function adminCreateChallenge(event) {
  event.preventDefault();
  const challenge = {
    title: document.getElementById('admin-challenge-title').value.trim(),
    category: document.getElementById('admin-challenge-category').value,
    description: document.getElementById('admin-challenge-description').value.trim(),
    endDate: document.getElementById('admin-challenge-end').value,
    rules: ['Original photography only'],
  };
  try {
    await callApi('createChallenge', { challenge });
    bridge.toast('Challenge created.', 'success');
    await refreshAuthState(auth.currentUser);
    await refreshAdmin();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function adminSetChallengeStatus(id, status) {
  try {
    await callApi('updateChallenge', { id, status });
    bridge.toast('Challenge status updated.', 'success');
    await refreshAuthState(auth.currentUser);
    await refreshAdmin();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function adminSetBanner(event, clear = false) {
  if (event) event.preventDefault();
  const input = document.getElementById('admin-broadcast-msg');
  const message = clear ? '' : input?.value.trim() || '';
  try {
    const result = await callApi('setBanner', { message });
    state.globalBanner = result.message;
    bridge.toast(message ? 'Announcement published.' : 'Announcement cleared.', 'success');
    bridge.render();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

function exportAdminCsv() {
  if (!state.currentUser?.isAdmin || !state.adminData) return;
  const rows = [
    ['UID', 'Username', 'Email', 'Role', 'Status'],
    ...state.adminData.users.map(user => [
      user.uid,
      user.username,
      user.email,
      user.isAdmin ? 'Admin' : 'User',
      user.disabled ? 'Suspended' : 'Active',
    ]),
  ];
  const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'picbattle-users.csv';
  link.click();
  URL.revokeObjectURL(url);
}

async function publishUpload(event) {
  event.preventDefault();
  if (!state.currentUser) return bridge.toast('Sign in before submitting an entry.', 'warning');
  const draft = state.uploadDraft;
  if (!draft.processedDataUrl) return bridge.toast('Choose a photo first.', 'warning');
  const caption = draft.caption.trim();
  if (!caption) return bridge.toast('Add a caption before submitting.', 'warning');
  try {
    const result = await callApi('submitPost', {
      challengeId: draft.challengeId,
      caption,
      hashtags: draft.hashtags.split(/\s+/).filter(Boolean),
      imageDataUrl: draft.processedDataUrl,
    });
    const post = { ...result.post, liked: false, saved: false, comments: [] };
    state.posts.unshift(post);
    state.currentUser.entriesCount += 1;
    draft.rawImg = null;
    draft.processedDataUrl = null;
    draft.caption = '';
    draft.fileName = '';
    draft.hash = '';
    state.route = 'profile';
    bridge.render();
    bridge.toast('Entry submitted privately for administrator review.', 'success');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
}

async function requireLiveEntry(postId, action) {
  const post = state.posts.find(item => item.id === postId);
  if (!post?.imagePath) {
    bridge.toast('Sample gallery entries are read-only. Sign in and use a live entry instead.', 'info');
    return null;
  }
  if (!state.currentUser) {
    bridge.toast('Sign in to interact with entries.', 'warning');
    return null;
  }
  return action(post);
}

window.handleSignUp = handleSignUp;
window.handleLogin = handleLogin;
window.handleGoogleSignIn = handleGoogleSignIn;
window.sendPasswordReset = sendPasswordReset;
window.signOutPicBattle = signOutPicBattle;
window.bootstrapFirstAdmin = bootstrapFirstAdmin;
window.adminSetUserStatus = adminSetUserStatus;
window.adminSetRole = adminSetRole;
window.adminSetIpBlocked = adminSetIpBlocked;
window.adminBlockIpFromForm = adminBlockIpFromForm;
window.adminModeratePost = adminModeratePost;
window.adminCreateChallenge = adminCreateChallenge;
window.adminSetChallengeStatus = adminSetChallengeStatus;
window.adminSetBanner = adminSetBanner;
window.adminExportCsv = exportAdminCsv;
window.publishUpload = publishUpload;
window.viewAdmin = renderAdmin;

const originalNavigate = window.navigate;
window.navigate = function navigateWithAuth(route, params = {}) {
  const needsAuth = ['upload', 'vote', 'profile', 'settings', 'notifications'];
  if (route === 'admin' && !state.currentUser?.isAdmin) {
    bridge.toast(state.currentUser ? 'Administrator access is required.' : 'Sign in with an administrator account.', 'error');
    route = state.currentUser ? 'feed' : 'login';
  } else if (needsAuth.includes(route) && !state.currentUser) {
    bridge.toast('Sign in to use this feature.', 'warning');
    route = 'login';
  } else if (route === 'vote' && !state.posts.some(post => post.status === 'approved' && post.imagePath)) {
    bridge.toast('Voting opens when live entries are available.', 'info');
    route = 'feed';
  }
  originalNavigate(route, params);
  if (route === 'admin') void loadAdminData();
};

window.toggleLike = async function toggleLikeLive(postId) {
  await requireLiveEntry(postId, async post => {
    try {
      const result = await callApi('like', { postId });
      post.liked = result.liked;
      post.likes = Math.max(0, post.likes + (result.liked ? 1 : -1));
      bridge.render();
    } catch (error) {
      bridge.toast(firebaseMessage(error), 'error');
    }
  });
};

window.toggleSave = async function toggleSaveLive(postId) {
  await requireLiveEntry(postId, async post => {
    try {
      const result = await callApi('save', { postId });
      post.saved = result.saved;
      bridge.render();
    } catch (error) {
      bridge.toast(firebaseMessage(error), 'error');
    }
  });
};

window.quickVote = postId => window.castBattleVote(postId);
window.castBattleVote = async function castBattleVoteLive(postId) {
  await requireLiveEntry(postId, async post => {
    try {
      await callApi('vote', { postId });
      post.votes += 1;
      state.voteResult = postId;
      state.voteStreak += 1;
      state.votesCast += 1;
      if (state.currentUser) state.currentUser.xp += 15;
      bridge.toast('Vote recorded.', 'success');
      bridge.render();
    } catch (error) {
      bridge.toast(firebaseMessage(error), 'error');
    }
  });
};

window.toggleFollow = async function toggleFollowLive(uid) {
  if (!state.currentUser) return bridge.toast('Sign in to follow creators.', 'warning');
  try {
    const result = await callApi('follow', { targetUid: uid });
    const index = state.followingIds.indexOf(uid);
    if (result.following && index < 0) state.followingIds.push(uid);
    if (!result.following && index >= 0) state.followingIds.splice(index, 1);
    bridge.render();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
};

window.deletePost = async function deleteLivePost(postId) {
  if (!state.currentUser) return bridge.toast('Sign in to remove an entry.', 'warning');
  const post = state.posts.find(item => item.id === postId);
  if (!post?.imagePath) return bridge.toast('Sample entries cannot be removed.', 'info');
  try {
    await callApi('deletePost', { postId });
    state.posts = state.posts.filter(item => item.id !== postId);
    bridge.render();
    bridge.toast('Entry removed.', 'success');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
};

window.saveProfileEdit = async function saveProfileEditLive(event) {
  event.preventDefault();
  if (!state.currentUser) return bridge.toast('Sign in to edit your profile.', 'warning');
  try {
    const result = await callApi('updateProfile', {
      profile: {
        displayName: document.getElementById('ep-name').value.trim(),
        country: document.getElementById('ep-country').value.trim(),
        bio: document.getElementById('ep-bio').value.trim(),
        hobbies: document.getElementById('ep-hobbies').value.split(',').map(value => value.trim()).filter(Boolean),
      },
    });
    state.currentUser = { ...state.currentUser, ...result.profile };
    state.users = state.users.map(user => user.id === state.currentUser.id ? state.currentUser : user);
    window.closeModal();
    bridge.render();
    bridge.toast('Profile updated.', 'success');
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
};

window.setProfilePrivacy = async function setProfilePrivacy(key, value) {
  if (!state.currentUser || !['privateProfile', 'showCountry'].includes(key)) {
    bridge.toast('Sign in to update privacy settings.', 'warning');
    return;
  }
  try {
    const result = await callApi('updatePrivacy', { [key]: value });
    state.currentUser = { ...state.currentUser, ...result.profile };
    state.users = state.users.map(user => user.id === state.currentUser.id ? state.currentUser : user);
    bridge.toast('Privacy setting updated.', 'success');
    bridge.render();
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
};

window.openComments = async function openLiveComments(postId) {
  const post = state.posts.find(item => item.id === postId);
  if (!post) return;
  if (!post.imagePath) {
    renderComments(post);
    return;
  }
  try {
    const result = await callApi('getComments', { postId });
    post.comments = result.comments.map(comment => ({ ...comment, user: comment.username }));
    renderComments(post);
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
};

function renderComments(post) {
  const canComment = !!state.currentUser && !!post.imagePath;
  window.openModal(`
    <div class="space-y-4">
      <div class="flex items-center justify-between"><h2 class="text-lg font-extrabold">Comments (${post.comments.length})</h2><button type="button" onclick="closeModal()" class="rounded-lg p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"><i data-lucide="x" class="h-4 w-4"></i></button></div>
      <div class="max-h-60 space-y-2.5 overflow-y-auto">${post.comments.length ? post.comments.map(comment => `<div class="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/70"><span class="font-bold text-[#7547F8]">@${escapeHtml(comment.user || comment.username)}</span><p class="mt-0.5 text-slate-700 dark:text-slate-300">${escapeHtml(comment.text)}</p></div>`).join('') : '<p class="text-sm text-slate-400">No comments yet — leave constructive feedback!</p>'}</div>
      ${canComment ? `<form onsubmit="addComment(event,'${escapeHtml(post.id)}')" class="flex gap-2"><input id="new-comment" required maxlength="500" placeholder="Write a kind comment..." class="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" /><button class="grad-bg rounded-xl px-4 py-2 text-sm font-bold text-white">Post</button></form>` : '<p class="text-xs text-slate-500">Sign in to comment on live entries. Sample comments are read-only.</p>'}
    </div>`);
}

window.addComment = async function addLiveComment(event, postId) {
  event.preventDefault();
  const post = state.posts.find(item => item.id === postId);
  const input = document.getElementById('new-comment');
  const text = input?.value.trim();
  if (!post || !text || !state.currentUser) return;
  if (!post.imagePath) return bridge.toast('Sample entries are read-only.', 'info');
  try {
    const comment = await callApi('comment', { postId, text });
    post.comments.push({ ...comment, user: comment.username });
    renderComments(post);
  } catch (error) {
    bridge.toast(firebaseMessage(error), 'error');
  }
};

window.adminSendBroadcast = adminSetBanner;
window.adminToggleBan = uid => {
  const user = state.adminData?.users.find(item => item.uid === uid);
  if (user) void adminSetUserStatus(uid, !user.disabled);
};
window.adminToggleVerify = uid => {
  const user = state.adminData?.users.find(item => item.uid === uid);
  if (user) void callApi('verifyUser', { uid, verified: !user.verified }).then(refreshAdmin).catch(error => bridge.toast(firebaseMessage(error), 'error'));
};
window.openPasswordReset = function openFirebasePasswordReset() {
  const original = window.openModal;
  original(`
    <div class="space-y-4"><h2 class="text-lg font-extrabold">Reset Password</h2>
      <p class="text-sm text-slate-500 dark:text-slate-400">Enter your account email to receive a secure reset link.</p>
      <input id="reset-email" type="email" placeholder="you@example.com" class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-900" />
      <div class="flex justify-end gap-2"><button type="button" onclick="closeModal()" class="rounded-xl border px-4 py-2 text-sm font-semibold">Cancel</button><button type="button" onclick="sendPasswordReset()" class="rounded-xl grad-bg px-4 py-2 text-sm font-bold text-white">Send Link</button></div>
    </div>`);
};

if (configured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  functions = getFunctions(app, env.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1');
  apiCall = httpsCallable(functions, 'picbattleApi');
  if (env.VITE_USE_FIREBASE_EMULATORS === 'true') {
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  }
  onAuthStateChanged(auth, user => void refreshAuthState(user));
} else {
  makePreviewState();
  updateStatus();
}

bridge.render();
