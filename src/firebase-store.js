import { isValidPostMedia } from './media-validation.js';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const paths = {
  profiles: 'picbattleProfiles',
  privateProfiles: 'picbattlePrivateProfiles',
  privateUsers: 'picbattlePrivateUsers',
  challenges: 'picbattleChallenges',
  posts: 'picbattlePosts',
  admins: 'picbattleAdminUsers',
  system: 'picbattleSystem',
  blockedUsers: 'picbattleBlockedUsers',
  appConfig: 'picbattleAppConfig',
  audit: 'picbattleAuditLog',
  follows: 'picbattleFollows',
  savedEntries: 'picbattleSavedEntries',
};

const defaultCategories = [
  'Nature Photography', 'Street Photography', 'Food Photography',
  'Fashion & Style', 'Pets', 'Architecture', 'Travel',
  'Art & Creativity', 'Daily Life', 'Photography Skills',
];

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function cleanText(value, maxLength, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLength);
}

function requireUser(auth, requireVerified = true) {
  const user = auth.currentUser;
  if (!user) fail('unauthenticated', 'Sign in to continue.');
  if (requireVerified && !user.emailVerified) {
    fail('permission-denied', 'Verify your email address before using PicBattle.');
  }
  return user;
}

function defaultUsername(user) {
  const localPart = (user.email || 'creator').split('@')[0];
  const cleaned = localPart.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 16);
  return `${cleaned || 'creator'}_${user.uid.slice(0, 6)}`;
}

function profileFromSnapshot(snapshot) {
  return { ...snapshot.data(), id: snapshot.id, uid: snapshot.id };
}

function postFromSnapshot(snapshot) {
  const data = snapshot.data();
  return {
    ...data,
    id: snapshot.id,
    image: data.photoData || '',
    imagePath: 'firestore',
    createdAt: data.createdAt?.toDate?.().toLocaleDateString() || '',
    comments: [],
  };
}

function challengeFromSnapshot(snapshot) {
  return { ...snapshot.data(), id: snapshot.id };
}

function safeChallenge(input, id) {
  const category = cleanText(input.category, 80);
  if (!defaultCategories.includes(category)) {
    fail('invalid-argument', 'Choose a supported photography category.');
  }
  const title = cleanText(input.title, 100);
  const description = cleanText(input.description, 1000);
  if (!title || !description) fail('invalid-argument', 'A title and description are required.');
  return {
    id,
    title,
    category,
    description,
    startDate: cleanText(input.startDate, 20) || new Date().toISOString().slice(0, 10),
    endDate: cleanText(input.endDate, 20),
    rules: Array.isArray(input.rules)
      ? input.rules.slice(0, 8).map(rule => cleanText(rule, 160)).filter(Boolean)
      : [],
    participants: 0,
    status: ['open', 'voting', 'closed'].includes(input.status) ? input.status : 'open',
    winnerId: null,
    ageTier: 'all',
  };
}

export function createPicBattleStore(db, auth) {
  const ref = (name, id) => doc(db, name, id);
  const col = name => collection(db, name);

  async function requireActiveUser() {
    const user = requireUser(auth);
    const blocked = await getDoc(ref(paths.blockedUsers, user.uid));
    if (blocked.exists()) fail('account-blocked', 'This account has been blocked from PicBattle.');
    return user;
  }

  async function requireAdmin() {
    const user = await requireActiveUser();
    const admin = await getDoc(ref(paths.admins, user.uid));
    if (!admin.exists()) fail('permission-denied', 'Administrator access is required.');
    return user;
  }

  async function ensureProfile(user, desired = {}) {
    const profileRef = ref(paths.profiles, user.uid);
    const privateRef = ref(paths.privateProfiles, user.uid);
    const [profileSnapshot, privateSnapshot] = await Promise.all([
      getDoc(profileRef),
      getDoc(privateRef),
    ]);

    if (!profileSnapshot.exists()) {
      await setDoc(profileRef, {
        uid: user.uid,
        username: defaultUsername(user),
        displayName: cleanText(desired.displayName, 60) || user.displayName || 'PicBattle Creator',
        avatarUrl: '',
        wins: 0,
        votesReceived: 0,
        entriesCount: 0,
        xp: 0,
        verified: false,
        isPrivate: false,
        createdAt: serverTimestamp(),
      });
    }

    if (!privateSnapshot.exists()) {
      await setDoc(privateRef, {
        uid: user.uid,
        bio: '',
        country: '',
        hobbies: [],
        privacy: { privateProfile: false, showCountry: true },
        updatedAt: serverTimestamp(),
      });
    }
  }

  async function writeAudit(user, action, details = {}) {
    await addDoc(col(paths.audit), {
      actorUid: user.uid,
      action: cleanText(action, 160),
      details,
      createdAt: serverTimestamp(),
    });
  }

  async function loadApp() {
    const user = auth.currentUser;
    let isAdmin = false;
    if (user?.emailVerified) {
      await requireActiveUser();
      isAdmin = (await getDoc(ref(paths.admins, user.uid))).exists();
    }

    const publicProfilesQuery = isAdmin
      ? query(col(paths.profiles), limit(500))
      : query(col(paths.profiles), where('isPrivate', '==', false), limit(500));
    const postsQuery = isAdmin
      ? query(col(paths.posts), limit(250))
      : query(col(paths.posts), where('status', '==', 'approved'), limit(250));
    const tasks = [
      getDocs(query(col(paths.challenges), limit(100))),
      getDocs(postsQuery),
      getDocs(publicProfilesQuery),
      getDoc(ref(paths.appConfig, 'banner')),
    ];

    if (user?.emailVerified && !isAdmin) {
      tasks.push(getDocs(query(col(paths.posts), where('userId', '==', user.uid), limit(100))));
    }

    const [challengeSnapshot, initialPosts, profileSnapshot, bannerSnapshot, ownPosts] = await Promise.all(tasks);
    const postSnapshots = new Map(initialPosts.docs.map(snapshot => [snapshot.id, snapshot]));
    if (ownPosts) {
      for (const snapshot of ownPosts.docs) postSnapshots.set(snapshot.id, snapshot);
    }

    let currentProfile = null;
    if (user?.emailVerified) {
      const [profileSnapshotForUser, privateSnapshot, privateUserSnapshot] = await Promise.all([
        getDoc(ref(paths.profiles, user.uid)),
        getDoc(ref(paths.privateProfiles, user.uid)),
        getDoc(ref(paths.privateUsers, user.uid)),
      ]);
      if (profileSnapshotForUser.exists()) {
        currentProfile = {
          ...profileFromSnapshot(profileSnapshotForUser),
          ...(privateSnapshot.exists() ? privateSnapshot.data() : {}),
          ...(privateUserSnapshot.exists() ? privateUserSnapshot.data() : {}),
          email: user.email || '',
          isAdmin,
          role: isAdmin ? 'admin' : 'user',
        };
      }
    }

    const users = profileSnapshot.docs.map(profileFromSnapshot);
    if (currentProfile && !users.some(profile => profile.uid === user.uid)) {
      users.unshift(currentProfile);
    }

    return {
      challenges: challengeSnapshot.docs.map(challengeFromSnapshot),
      posts: Array.from(postSnapshots.values()).map(postFromSnapshot),
      users,
      profile: currentProfile,
      isAdmin,
      banner: bannerSnapshot.exists() ? bannerSnapshot.data().message || '' : '',
    };
  }

  async function getAdminData() {
    const user = await requireAdmin();
    const [profilesSnapshot, blockedSnapshot, postSnapshot, challengeSnapshot, auditSnapshot, adminSnapshot] = await Promise.all([
      getDocs(query(col(paths.profiles), limit(500))),
      getDocs(query(col(paths.blockedUsers), limit(500))),
      getDocs(query(col(paths.posts), limit(500))),
      getDocs(query(col(paths.challenges), limit(100))),
      getDocs(query(col(paths.audit), limit(50))),
      getDocs(query(col(paths.admins), limit(500))),
    ]);
    const profiles = new Map(profilesSnapshot.docs.map(snapshot => [snapshot.id, snapshot.data()]));
    const blocked = new Map(blockedSnapshot.docs.map(snapshot => [snapshot.id, snapshot.data()]));
    const adminUids = new Set(adminSnapshot.docs.map(snapshot => snapshot.id));

    return {
      users: profilesSnapshot.docs.map(snapshot => {
        const profile = snapshot.data();
        return {
          uid: snapshot.id,
          email: '',
          username: profile.username || '',
          displayName: profile.displayName || 'PicBattle Creator',
          disabled: blocked.has(snapshot.id),
          verified: profile.verified === true,
          isAdmin: adminUids.has(snapshot.id),
          xp: Number(profile.xp) || 0,
        };
      }),
      blockedUsers: blockedSnapshot.docs.map(snapshot => ({
        uid: snapshot.id,
        username: profiles.get(snapshot.id)?.username || '',
        reason: snapshot.data().reason || '',
      })),
      pendingPosts: postSnapshot.docs
        .filter(snapshot => snapshot.data().status === 'pending')
        .map(postFromSnapshot),
      challenges: challengeSnapshot.docs.map(challengeFromSnapshot),
      auditLog: auditSnapshot.docs
        .map(snapshot => snapshot.data())
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))
        .map(item => ({ action: item.action || '', createdAt: item.createdAt?.toDate?.().toISOString() || '' })),
      currentAdminUid: user.uid,
    };
  }

  async function toggleLike(postId) {
    const user = await requireActiveUser();
    const postRef = ref(paths.posts, cleanText(postId, 128));
    const likeRef = doc(db, paths.posts, postRef.id, 'likes', user.uid);
    return runTransaction(db, async transaction => {
      const [postSnapshot, likeSnapshot] = await Promise.all([
        transaction.get(postRef),
        transaction.get(likeRef),
      ]);
      if (!postSnapshot.exists() || postSnapshot.data().status !== 'approved') {
        fail('not-found', 'This entry is not available.');
      }
      if (postSnapshot.data().userId === user.uid) {
        fail('permission-denied', 'You cannot like your own entry.');
      }
      const liked = likeSnapshot.exists();
      if (liked) transaction.delete(likeRef);
      else transaction.set(likeRef, { uid: user.uid, createdAt: serverTimestamp() });
      transaction.update(postRef, { likes: postSnapshot.data().likes + (liked ? -1 : 1) });
      return { liked: !liked };
    });
  }

  async function toggleSave(postId) {
    const user = await requireActiveUser();
    const cleanPostId = cleanText(postId, 128);
    const postSnapshot = await getDoc(ref(paths.posts, cleanPostId));
    if (!postSnapshot.exists() || postSnapshot.data().status !== 'approved') {
      fail('not-found', 'This entry is not available.');
    }
    const savedRef = doc(db, paths.savedEntries, user.uid, 'entries', cleanPostId);
    const savedSnapshot = await getDoc(savedRef);
    if (savedSnapshot.exists()) {
      await deleteDoc(savedRef);
      return { saved: false };
    }
    await setDoc(savedRef, { postId: cleanPostId, createdAt: serverTimestamp() });
    return { saved: true };
  }

  async function castVote(postId) {
    const user = await requireActiveUser();
    const postRef = ref(paths.posts, cleanText(postId, 128));
    const voteRef = doc(db, paths.posts, postRef.id, 'votes', user.uid);
    return runTransaction(db, async transaction => {
      const [postSnapshot, voteSnapshot] = await Promise.all([
        transaction.get(postRef),
        transaction.get(voteRef),
      ]);
      if (!postSnapshot.exists() || postSnapshot.data().status !== 'approved') {
        fail('not-found', 'This entry is not available for voting.');
      }
      if (postSnapshot.data().userId === user.uid) {
        fail('permission-denied', 'You cannot vote for your own entry.');
      }
      if (voteSnapshot.exists()) fail('already-exists', 'You have already voted for this entry.');
      transaction.set(voteRef, { uid: user.uid, createdAt: serverTimestamp() });
      transaction.update(postRef, { votes: postSnapshot.data().votes + 1 });
      return { voted: true };
    });
  }

  async function submitPost(payload) {
    const user = await requireActiveUser();
    const imageDataUrl = payload.imageDataUrl;
    const mediaType = payload.mediaType === 'video' ? 'video' : 'image';
    if (!isValidPostMedia(imageDataUrl, mediaType)) {
      fail('invalid-argument', mediaType === 'video'
        ? 'The MP4/WebM video must fit within PicBattle’s free Firestore reel limit.'
        : 'The compressed JPEG must fit within PicBattle’s free Firestore photo limit.');
    }
    await ensureProfile(user);
    const postRef = doc(col(paths.posts));
    const challengeRef = ref(paths.challenges, cleanText(payload.challengeId, 128));
    const profileRef = ref(paths.profiles, user.uid);
    const profileSnapshot = await getDoc(profileRef);
    if (!profileSnapshot.exists()) fail('failed-precondition', 'Your profile could not be loaded.');
    const profile = profileSnapshot.data();
    const caption = cleanText(payload.caption, 800);
    if (!caption) fail('invalid-argument', 'A caption is required.');
    const hashtags = Array.isArray(payload.hashtags)
      ? payload.hashtags.slice(0, 12).map(tag => cleanText(tag, 40)).filter(Boolean)
      : [];

    await runTransaction(db, async transaction => {
      const challengeSnapshot = await transaction.get(challengeRef);
      if (!challengeSnapshot.exists() || challengeSnapshot.data().status !== 'open') {
        fail('failed-precondition', 'Choose an open challenge before submitting.');
      }
      transaction.set(postRef, {
        userId: user.uid,
        username: profile.username,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl || '',
        challengeId: challengeRef.id,
        category: challengeSnapshot.data().category,
        photoData: imageDataUrl,
        mediaType,
        caption,
        hashtags,
        votes: 0,
        likes: 0,
        status: 'pending',
        createdAt: serverTimestamp(),
      });
    });

    const post = {
      id: postRef.id,
      userId: user.uid,
      username: profile.username,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl || '',
      challengeId: challengeRef.id,
      category: '',
      image: imageDataUrl,
      mediaType,
      imagePath: 'firestore',
      caption,
      hashtags,
      votes: 0,
      likes: 0,
      status: 'pending',
      createdAt: new Date().toISOString(),
      comments: [],
    };
    return { post, profile };
  }

  async function setUserStatus(uid, suspended) {
    const user = await requireAdmin();
    const targetUid = cleanText(uid, 128);
    if (!targetUid || targetUid === user.uid) fail('failed-precondition', 'You cannot block your own administrator account.');
    const blockRef = ref(paths.blockedUsers, targetUid);
    if (suspended) {
      await setDoc(blockRef, {
        uid: targetUid,
        reason: 'Blocked by a PicBattle administrator',
        actorUid: user.uid,
        createdAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(blockRef);
    }
    await writeAudit(user, suspended ? 'Blocked a user account' : 'Restored a user account', { targetUid });
    return { ok: true };
  }

  async function setAdminRole(uid, makeAdmin) {
    const user = await requireAdmin();
    const targetUid = cleanText(uid, 128);
    if (!targetUid || targetUid === user.uid) fail('failed-precondition', 'You cannot change your own administrator role.');
    const targetProfile = await getDoc(ref(paths.profiles, targetUid));
    if (!targetProfile.exists()) fail('not-found', 'The user profile could not be found.');
    const adminRef = ref(paths.admins, targetUid);
    const adminSnapshot = await getDoc(adminRef);
    if (makeAdmin && !adminSnapshot.exists()) {
      await setDoc(adminRef, { uid: targetUid, createdBy: user.uid, createdAt: serverTimestamp() });
    } else if (!makeAdmin && adminSnapshot.exists()) {
      await deleteDoc(adminRef);
    }
    await writeAudit(user, makeAdmin ? 'Promoted a user to admin' : 'Removed admin role', { targetUid });
    return { ok: true };
  }

  async function api(action, payload = {}) {
    switch (action) {
      case 'loadApp':
        return loadApp();
      case 'ensureProfile': {
        const user = await requireActiveUser();
        await ensureProfile(user, payload.profile || {});
        return { ok: true };
      }
      case 'savePhoneNumber': {
        const user = requireUser(auth, false);
        const phoneNumber = cleanText(payload.phoneNumber, 16);
        if (!/^\+[1-9]\d{7,14}$/.test(phoneNumber)) {
          fail('invalid-argument', 'Enter a phone number in international format.');
        }
        await setDoc(ref(paths.privateUsers, user.uid), {
          uid: user.uid,
          phoneNumber,
          phoneVerified: false,
          updatedAt: serverTimestamp(),
        }, { merge: true });
        return { ok: true };
      }
      case 'updateProfile': {
        const user = await requireActiveUser();
        const profileRef = ref(paths.profiles, user.uid);
        const privateRef = ref(paths.privateProfiles, user.uid);
        const batch = writeBatch(db);
        batch.update(profileRef, {
          displayName: cleanText(payload.profile?.displayName, 60) || user.displayName || 'PicBattle Creator',
        });
        batch.set(privateRef, {
          bio: cleanText(payload.profile?.bio, 300),
          country: cleanText(payload.profile?.country, 80),
          hobbies: Array.isArray(payload.profile?.hobbies)
            ? payload.profile.hobbies.slice(0, 12).map(item => cleanText(item, 40)).filter(Boolean)
            : [],
          updatedAt: serverTimestamp(),
        }, { merge: true });
        await batch.commit();
        return { profile: { displayName: cleanText(payload.profile?.displayName, 60) || user.displayName || 'PicBattle Creator' } };
      }
      case 'updatePrivacy': {
        const user = await requireActiveUser();
        if (typeof payload.privateProfile === 'boolean') {
          const privateRef = ref(paths.privateProfiles, user.uid);
          const privateSnapshot = await getDoc(privateRef);
          const privacy = { ...(privateSnapshot.data()?.privacy || {}), privateProfile: payload.privateProfile };
          const batch = writeBatch(db);
          batch.update(ref(paths.profiles, user.uid), { isPrivate: payload.privateProfile });
          batch.set(privateRef, { privacy, updatedAt: serverTimestamp() }, { merge: true });
          await batch.commit();
          return { profile: { isPrivate: payload.privateProfile, privacy } };
        }
        if (typeof payload.showCountry === 'boolean') {
          const privateRef = ref(paths.privateProfiles, user.uid);
          const privateSnapshot = await getDoc(privateRef);
          const privacy = { ...(privateSnapshot.data()?.privacy || {}), showCountry: payload.showCountry };
          await setDoc(privateRef, { privacy, updatedAt: serverTimestamp() }, { merge: true });
          return { profile: { privacy } };
        }
        fail('invalid-argument', 'Choose a supported privacy setting.');
      }
      case 'like':
        return toggleLike(payload.postId);
      case 'save':
        return toggleSave(payload.postId);
      case 'vote':
        return castVote(payload.postId);
      case 'follow': {
        const user = await requireActiveUser();
        const targetUid = cleanText(payload.targetUid, 128);
        if (!targetUid || targetUid === user.uid) fail('invalid-argument', 'Choose another creator.');
        const followRef = ref(paths.follows, `${user.uid}_${targetUid}`);
        const followSnapshot = await getDoc(followRef);
        if (followSnapshot.exists()) {
          await deleteDoc(followRef);
          return { following: false };
        }
        await setDoc(followRef, { uid: user.uid, targetUid, createdAt: serverTimestamp() });
        return { following: true };
      }
      case 'comment': {
        const user = await requireActiveUser();
        const postId = cleanText(payload.postId, 128);
        const text = cleanText(payload.text, 500);
        if (!text) fail('invalid-argument', 'Write a comment first.');
        const profileSnapshot = await getDoc(ref(paths.profiles, user.uid));
        if (!profileSnapshot.exists()) fail('failed-precondition', 'Your profile could not be loaded.');
        const comment = {
          uid: user.uid,
          username: profileSnapshot.data().username || 'Creator',
          text,
          createdAt: serverTimestamp(),
        };
        const commentRef = await addDoc(collection(db, paths.posts, postId, 'comments'), comment);
        return { id: commentRef.id, uid: user.uid, username: comment.username, text, createdAt: new Date().toISOString() };
      }
      case 'getComments': {
        const postId = cleanText(payload.postId, 128);
        const snapshot = await getDocs(query(collection(db, paths.posts, postId, 'comments'), limit(100)));
        return {
          comments: snapshot.docs.map(item => ({
            id: item.id,
            ...item.data(),
            createdAt: item.data().createdAt?.toDate?.().toISOString() || '',
          })),
        };
      }
      case 'submitPost':
        return submitPost(payload);
      case 'deletePost': {
        const user = await requireActiveUser();
        const postRef = ref(paths.posts, cleanText(payload.postId, 128));
        const snapshot = await getDoc(postRef);
        if (!snapshot.exists() || snapshot.data().userId !== user.uid) {
          fail('not-found', 'Your entry could not be found.');
        }
        await deleteDoc(postRef);
        return { ok: true };
      }
      case 'getAdminData':
        return getAdminData();
      case 'setUserStatus':
        return setUserStatus(payload.uid, payload.suspended === true);
      case 'setAdminRole':
        return setAdminRole(payload.uid, payload.admin === true);
      case 'verifyUser': {
        const user = await requireAdmin();
        const targetUid = cleanText(payload.uid, 128);
        if (!targetUid) fail('invalid-argument', 'Select a user.');
        await updateDoc(ref(paths.profiles, targetUid), { verified: payload.verified === true });
        await writeAudit(user, payload.verified ? 'Verified a creator' : 'Removed creator verification', { targetUid });
        return { ok: true };
      }
      case 'moderatePost': {
        const user = await requireAdmin();
        const postId = cleanText(payload.postId, 128);
        const postRef = ref(paths.posts, postId);
        const snapshot = await getDoc(postRef);
        if (!snapshot.exists() || snapshot.data().status !== 'pending') {
          fail('not-found', 'This pending entry could not be found.');
        }
        const approved = payload.approved === true;
        await updateDoc(postRef, {
          status: approved ? 'approved' : 'rejected',
          moderatedAt: serverTimestamp(),
          moderatorUid: user.uid,
        });
        await writeAudit(user, approved ? 'Approved an entry' : 'Rejected an entry', { postId });
        return { ok: true };
      }
      case 'createChallenge': {
        const user = await requireAdmin();
        const challengeRef = doc(col(paths.challenges));
        const challenge = safeChallenge(payload.challenge || {}, challengeRef.id);
        await setDoc(challengeRef, challenge);
        await writeAudit(user, 'Created a challenge', { challengeId: challengeRef.id });
        return { challenge };
      }
      case 'updateChallenge': {
        const user = await requireAdmin();
        const id = cleanText(payload.id, 128);
        if (!['open', 'voting', 'closed'].includes(payload.status)) {
          fail('invalid-argument', 'Choose a valid challenge status.');
        }
        await updateDoc(ref(paths.challenges, id), { status: payload.status });
        await writeAudit(user, 'Updated a challenge', { challengeId: id });
        return { challenge: { id, status: payload.status } };
      }
      case 'setBanner': {
        const user = await requireAdmin();
        const message = cleanText(payload.message, 240);
        const bannerRef = ref(paths.appConfig, 'banner');
        if (message) {
          await setDoc(bannerRef, { message, actorUid: user.uid, updatedAt: serverTimestamp() });
        } else {
          await deleteDoc(bannerRef);
        }
        await writeAudit(user, message ? 'Published a site announcement' : 'Cleared the site announcement');
        return { message };
      }
      case 'seedDefaults': {
        const user = await requireAdmin();
        if (!Array.isArray(payload.challenges)) fail('invalid-argument', 'Default challenges are required.');
        const existing = await getDocs(query(col(paths.challenges), limit(1)));
        if (!existing.empty) return { seeded: false };
        const batch = writeBatch(db);
        const seeds = payload.challenges.slice(0, 10);
        for (const seed of seeds) {
          const id = cleanText(seed.id, 128);
          if (id) batch.set(ref(paths.challenges, id), safeChallenge(seed, id));
        }
        await batch.commit();
        await writeAudit(user, 'Initialized the challenge catalog', { count: seeds.length });
        return { seeded: true };
      }
      case 'bootstrapFirstAdmin': {
        const user = requireUser(auth);
        if (!user.emailVerified || (user.email || '').toLowerCase() !== 'mral3x000@gmail.com') {
          fail('permission-denied', 'This verified account is not eligible for the first-admin setup.');
        }
        const lockRef = ref(paths.system, 'firstAdmin');
        const adminRef = ref(paths.admins, user.uid);
        await runTransaction(db, async transaction => {
          const lock = await transaction.get(lockRef);
          if (lock.exists()) fail('failed-precondition', 'The first-admin setup has already been claimed.');
          transaction.set(lockRef, {
            uid: user.uid,
            email: 'mral3x000@gmail.com',
            createdAt: serverTimestamp(),
          });
          transaction.set(adminRef, {
            uid: user.uid,
            createdAt: serverTimestamp(),
          });
        });
        await ensureProfile(user);
        await writeAudit(user, 'Completed first-admin bootstrap');
        return { ok: true };
      }
      default:
        fail('invalid-argument', 'Unsupported PicBattle operation.');
    }
  }

  return { api };
}
