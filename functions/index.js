'use strict';

const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const crypto = require('node:crypto');
const { hashIp, normalizeIp } = require('./security');

initializeApp();
setGlobalOptions({ region: 'us-central1', maxInstances: 10 });

const db = getFirestore();
const auth = getAuth();
const storage = getStorage().bucket();
const FIRST_ADMIN_EMAIL = 'mral3x000@gmail.com';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const DEFAULT_CATEGORIES = [
  'Nature Photography', 'Street Photography', 'Food Photography',
  'Fashion & Style', 'Pets', 'Architecture', 'Travel',
  'Art & Creativity', 'Daily Life', 'Photography Skills',
];

function fail(code, message) {
  throw new HttpsError(code, message);
}

function cleanText(value, maxLength, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLength);
}

function safeProfile(profile, uid) {
  return {
    id: uid,
    uid,
    username: profile.username || 'creator',
    displayName: profile.displayName || 'PicBattle Creator',
    bio: profile.bio || '',
    country: profile.country || '',
    hobbies: Array.isArray(profile.hobbies) ? profile.hobbies : [],
    avatarUrl: profile.avatarUrl || null,
    wins: Number(profile.wins) || 0,
    votesReceived: Number(profile.votesReceived) || 0,
    entriesCount: Number(profile.entriesCount) || 0,
    xp: Number(profile.xp) || 0,
    verified: profile.verified === true,
    role: profile.role === 'admin' ? 'admin' : 'user',
    privacy: profile.privacy || { privateProfile: false, showCountry: true },
  };
}

function toClientPost(snapshot) {
  const post = snapshot.data();
  return {
    id: snapshot.id,
    userId: post.userId,
    challengeId: post.challengeId,
    category: post.category,
    imagePath: post.imagePath,
    caption: post.caption,
    hashtags: Array.isArray(post.hashtags) ? post.hashtags : [],
    votes: Number(post.votes) || 0,
    likes: Number(post.likes) || 0,
    status: post.status,
    flagged: post.status === 'pending',
    createdAt: post.createdAt && typeof post.createdAt.toDate === 'function'
      ? post.createdAt.toDate().toISOString()
      : '',
    camera: 'EXIF-stripped upload',
    comments: [],
  };
}

function toClientChallenge(snapshot) {
  return { id: snapshot.id, ...snapshot.data() };
}

function safeChallenge(input, id) {
  const category = cleanText(input.category, 80);
  if (!DEFAULT_CATEGORIES.includes(category)) {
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

async function authorize(request, options = {}) {
  const ip = normalizeIp(request.rawRequest && request.rawRequest.ip);
  if (!ip) fail('failed-precondition', 'The server could not securely determine your IP address.');

  const ipKey = hashIp(ip);
  const ipBlock = await db.doc(`blockedIps/${ipKey}`).get();
  if (ipBlock.exists) fail('permission-denied', 'Access from this network has been blocked.');

  const uid = request.auth && request.auth.uid;
  if (!uid && !options.optional) fail('unauthenticated', 'Sign in to continue.');

  let userRecord = null;
  let isAdmin = false;
  if (uid) {
    userRecord = await auth.getUser(uid);
    const userBlock = await db.doc(`blockedUsers/${uid}`).get();
    if (userRecord.disabled || userBlock.exists) {
      fail('permission-denied', 'This account has been suspended.');
    }
    if (options.requireVerified && !userRecord.emailVerified) {
      fail('permission-denied', 'Verify your email address before using PicBattle.');
    }
    if (options.requirePhone && !userRecord.phoneNumber) {
      fail('failed-precondition', 'Verify your phone number by SMS before using PicBattle.');
    }
    await db.doc(`privateUsers/${uid}`).set({
      latestIp: ip,
      lastSeenAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (userRecord.customClaims && userRecord.customClaims.admin === true) {
      isAdmin = (await db.doc(`adminUsers/${uid}`).get()).exists;
    }
  }

  if (options.admin && !isAdmin) {
    fail('permission-denied', 'Administrator access is required.');
  }
  return { uid: uid || null, ip, userRecord, isAdmin };
}

function defaultUsername(userRecord) {
  const localPart = (userRecord.email || 'creator').split('@')[0];
  const cleaned = localPart.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 16);
  return `${cleaned || 'creator'}_${userRecord.uid.slice(0, 6)}`;
}

async function ensureProfile(uid, userRecord, desired = {}) {
  const profileRef = db.doc(`profiles/${uid}`);
  const existing = await profileRef.get();
  if (existing.exists) return safeProfile(existing.data(), uid);

  const requestedName = cleanText(desired.username, 24)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '');
  let username = requestedName || defaultUsername(userRecord);
  let usernameRef = db.doc(`usernameIndex/${username}`);
  const explicitUsername = !!(requestedName && userRecord.providerData.some(provider => provider.providerId === 'password'));
  const profile = {
    uid,
    username,
    displayName: cleanText(desired.displayName, 60) || userRecord.displayName || username,
    bio: '',
    country: '',
    hobbies: [],
    avatarUrl: userRecord.photoURL || null,
    wins: 0,
    votesReceived: 0,
    entriesCount: 0,
    xp: 0,
    verified: false,
    role: 'user',
    privacy: { privateProfile: false, showCountry: true },
    createdAt: FieldValue.serverTimestamp(),
  };

  await db.runTransaction(async transaction => {
    const [profileSnapshot, usernameSnapshot] = await Promise.all([
      transaction.get(profileRef),
      transaction.get(usernameRef),
    ]);
    if (profileSnapshot.exists) return;
    if (usernameSnapshot.exists && usernameSnapshot.data().uid !== uid) {
      if (explicitUsername) fail('already-exists', 'That username is already in use.');
      username = defaultUsername(userRecord);
      usernameRef = db.doc(`usernameIndex/${username}`);
      const fallbackSnapshot = await transaction.get(usernameRef);
      if (fallbackSnapshot.exists && fallbackSnapshot.data().uid !== uid) {
        fail('already-exists', 'A unique username could not be created for this account.');
      }
      profile.username = username;
    }
    transaction.set(profileRef, profile);
    transaction.set(usernameRef, { uid });
  });
  if (approved) {
    await db.doc(`challenges/${postSnapshot.data().challengeId}`).set({
      participants: FieldValue.increment(1),
    }, { merge: true });
  } else {
    await storage.file(postSnapshot.data().imagePath).delete({ ignoreNotFound: true });
    await postRef.update({ imagePath: '' });
  }
  return safeProfile((await profileRef.get()).data(), uid);
}

async function loadApp(uid, userRecord, isAdmin) {
  const [challengeSnapshot, postSnapshot, profileSnapshot, bannerSnapshot] = await Promise.all([
    db.collection('challenges').limit(100).get(),
    db.collection('posts').limit(250).get(),
    db.collection('profiles').limit(500).get(),
    db.doc('appConfig/banner').get(),
  ]);
  const profiles = profileSnapshot.docs.map(doc => {
    const data = doc.data();
    const privacy = data.privacy || {};
    const profile = { ...data };
    if (uid !== doc.id && privacy.privateProfile === true) {
      profile.bio = '';
      profile.hobbies = [];
    }
    if (uid !== doc.id && privacy.showCountry === false) profile.country = '';
    return safeProfile(profile, doc.id);
  });
  const profileById = new Map(profiles.map(profile => [profile.id, profile]));
  const posts = postSnapshot.docs
    .filter(doc => doc.data().status === 'approved' || (uid && doc.data().userId === uid))
    .map(toClientPost);
  const currentProfile = uid
    ? await ensureProfile(uid, userRecord, {
      username: userRecord.displayName || '',
      displayName: userRecord.displayName || '',
    })
    : null;

  if (currentProfile && !profileById.has(uid)) {
    profiles.push(currentProfile);
  }
  return {
    challenges: challengeSnapshot.docs.map(toClientChallenge),
    posts,
    users: profiles,
    profile: currentProfile,
    isAdmin: isAdmin === true,
    banner: bannerSnapshot.exists ? bannerSnapshot.data().message || '' : '',
  };
}

async function writeAudit(actorUid, action, details = {}) {
  await db.collection('auditLog').add({
    actorUid,
    action: cleanText(action, 160),
    details,
    createdAt: FieldValue.serverTimestamp(),
  });
}

async function listAllAuthUsers() {
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken && users.length < 5000);
  return users;
}

async function getAdminData() {
  const [authUsers, profilesSnapshot, privateSnapshot, blockedSnapshot, pendingSnapshot, challengeSnapshot, auditSnapshot, adminSnapshot] = await Promise.all([
    listAllAuthUsers(),
    db.collection('profiles').limit(5000).get(),
    db.collection('privateUsers').limit(5000).get(),
    db.collection('blockedIps').limit(500).get(),
    db.collection('posts').limit(500).get(),
    db.collection('challenges').limit(100).get(),
    db.collection('auditLog').orderBy('createdAt', 'desc').limit(50).get(),
    db.collection('adminUsers').limit(5000).get(),
  ]);
  const profiles = new Map(profilesSnapshot.docs.map(doc => [doc.id, doc.data()]));
  const privateUsers = new Map(privateSnapshot.docs.map(doc => [doc.id, doc.data()]));
  const adminUids = new Set(adminSnapshot.docs.map(doc => doc.id));
  return {
    users: authUsers.map(user => {
      const profile = profiles.get(user.uid) || {};
      const privateData = privateUsers.get(user.uid) || {};
      return {
        uid: user.uid,
        email: user.email || '',
        username: profile.username || '',
        displayName: profile.displayName || user.displayName || 'PicBattle Creator',
        disabled: user.disabled === true,
        verified: profile.verified === true,
        isAdmin: adminUids.has(user.uid) && !!(user.customClaims && user.customClaims.admin === true),
        latestIp: privateData.latestIp || '',
        lastSeenAt: privateData.lastSeenAt && typeof privateData.lastSeenAt.toDate === 'function'
          ? privateData.lastSeenAt.toDate().toISOString()
          : '',
        xp: Number(profile.xp) || 0,
      };
    }),
    blockedIps: blockedSnapshot.docs.map(doc => ({
      ip: doc.data().ip || '',
      reason: doc.data().reason || '',
    })),
    pendingPosts: pendingSnapshot.docs
      .filter(doc => doc.data().status === 'pending')
      .map(toClientPost),
    challenges: challengeSnapshot.docs.map(toClientChallenge),
    auditLog: auditSnapshot.docs.map(doc => ({
      action: doc.data().action || '',
      createdAt: doc.data().createdAt && typeof doc.data().createdAt.toDate === 'function'
        ? doc.data().createdAt.toDate().toISOString()
        : '',
    })),
  };
}

async function toggleLike(uid, postId) {
  const postRef = db.doc(`posts/${postId}`);
  const likeRef = db.doc(`posts/${postId}/likes/${uid}`);
  return db.runTransaction(async transaction => {
    const [postSnapshot, likeSnapshot] = await Promise.all([
      transaction.get(postRef),
      transaction.get(likeRef),
    ]);
    if (!postSnapshot.exists || postSnapshot.data().status !== 'approved') {
      fail('not-found', 'This entry is not available.');
    }
    const liked = likeSnapshot.exists;
    if (liked) transaction.delete(likeRef);
    else transaction.create(likeRef, { uid, createdAt: FieldValue.serverTimestamp() });
    transaction.update(postRef, { likes: FieldValue.increment(liked ? -1 : 1) });
    return { liked: !liked };
  });
}

async function castVote(uid, postId) {
  const postRef = db.doc(`posts/${postId}`);
  const voteRef = db.doc(`posts/${postId}/votes/${uid}`);
  return db.runTransaction(async transaction => {
    const [postSnapshot, voteSnapshot] = await Promise.all([
      transaction.get(postRef),
      transaction.get(voteRef),
    ]);
    if (!postSnapshot.exists || postSnapshot.data().status !== 'approved') {
      fail('not-found', 'This entry is not available for voting.');
    }
    if (postSnapshot.data().userId === uid) fail('permission-denied', 'You cannot vote for your own entry.');
    if (voteSnapshot.exists) fail('already-exists', 'You have already voted for this entry.');
    transaction.create(voteRef, { uid, createdAt: FieldValue.serverTimestamp() });
    transaction.update(postRef, { votes: FieldValue.increment(1) });
    transaction.set(db.doc(`profiles/${uid}`), { xp: FieldValue.increment(15) }, { merge: true });
    transaction.set(db.doc(`profiles/${postSnapshot.data().userId}`), {
      votesReceived: FieldValue.increment(1),
    }, { merge: true });
    return { voted: true };
  });
}

async function saveImage(dataUrl, uid, postId) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) {
    fail('invalid-argument', 'Upload a JPEG processed by the PicBattle image editor.');
  }
  const encoded = dataUrl.slice('data:image/jpeg;base64,'.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    fail('invalid-argument', 'The processed photo is not valid JPEG data.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 4 || bytes.length > MAX_IMAGE_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    fail('invalid-argument', 'The processed photo must be smaller than 2 MB.');
  }
  const path = `entries/${uid}/${postId}.jpg`;
  await storage.file(path).save(bytes, {
    resumable: false,
    metadata: {
      contentType: 'image/jpeg',
      cacheControl: 'private, max-age=0, no-transform',
    },
  });
  return { path, bytes };
}

async function apiHandler(request) {
  const data = request.data || {};
  const action = cleanText(data.action, 48);
  const publicActions = new Set(['loadApp', 'getComments', 'getImage']);
  const adminActions = new Set([
    'getAdminData', 'setUserStatus', 'setAdminRole', 'verifyUser',
    'setIpBlock', 'moderatePost', 'createChallenge', 'updateChallenge',
    'setBanner', 'seedDefaults',
  ]);
  const context = await authorize(request, {
    optional: publicActions.has(action),
    requireVerified: true,
    requirePhone: true,
    admin: adminActions.has(action),
  });
  const uid = context.uid;

  switch (action) {
    case 'loadApp':
      return loadApp(uid, context.userRecord, context.isAdmin);

    case 'ensureProfile': {
      const profile = await ensureProfile(uid, context.userRecord, data.profile || {});
      return { profile };
    }

    case 'updateProfile': {
      const profileRef = db.doc(`profiles/${uid}`);
      const current = await profileRef.get();
      if (!current.exists) await ensureProfile(uid, context.userRecord);
      const updates = {
        displayName: cleanText(data.profile && data.profile.displayName, 60),
        bio: cleanText(data.profile && data.profile.bio, 300),
        country: cleanText(data.profile && data.profile.country, 80),
        hobbies: Array.isArray(data.profile && data.profile.hobbies)
          ? data.profile.hobbies.slice(0, 12).map(item => cleanText(item, 40)).filter(Boolean)
          : [],
      };
      await profileRef.set(updates, { merge: true });
      return { profile: safeProfile((await profileRef.get()).data(), uid) };
    }

    case 'updatePrivacy': {
      const updates = {};
      if (typeof data.privateProfile === 'boolean') updates['privacy.privateProfile'] = data.privateProfile;
      if (typeof data.showCountry === 'boolean') updates['privacy.showCountry'] = data.showCountry;
      if (!Object.keys(updates).length) fail('invalid-argument', 'Choose a supported privacy setting.');
      await db.doc(`profiles/${uid}`).update(updates);
      return { profile: safeProfile((await db.doc(`profiles/${uid}`).get()).data(), uid) };
    }

    case 'like':
      return toggleLike(uid, cleanText(data.postId, 128));

    case 'save': {
      const postId = cleanText(data.postId, 128);
      const postSnapshot = await db.doc(`posts/${postId}`).get();
      if (!postSnapshot.exists || postSnapshot.data().status !== 'approved') {
        fail('not-found', 'This entry is not available.');
      }
      const ref = db.doc(`profiles/${uid}/savedEntries/${postId}`);
      const snapshot = await ref.get();
      if (snapshot.exists) {
        await ref.delete();
        return { saved: false };
      }
      await ref.set({ postId, createdAt: FieldValue.serverTimestamp() });
      return { saved: true };
    }

    case 'vote':
      return castVote(uid, cleanText(data.postId, 128));

    case 'follow': {
      const targetUid = cleanText(data.targetUid, 128);
      if (!targetUid || targetUid === uid) fail('invalid-argument', 'Choose another creator.');
      const ref = db.doc(`follows/${uid}_${targetUid}`);
      const snapshot = await ref.get();
      if (snapshot.exists) {
        await ref.delete();
        return { following: false };
      }
      await ref.set({ uid, targetUid, createdAt: FieldValue.serverTimestamp() });
      return { following: true };
    }

    case 'comment': {
      const postId = cleanText(data.postId, 128);
      const text = cleanText(data.text, 500);
      if (!text) fail('invalid-argument', 'Write a comment first.');
      const postRef = db.doc(`posts/${postId}`);
      const postSnapshot = await postRef.get();
      if (!postSnapshot.exists || postSnapshot.data().status !== 'approved') {
        fail('not-found', 'This entry is not available.');
      }
      const profile = await ensureProfile(uid, context.userRecord);
      const comment = {
        uid,
        username: profile.username,
        text,
        createdAt: FieldValue.serverTimestamp(),
      };
      const ref = await postRef.collection('comments').add(comment);
      return { id: ref.id, uid, username: profile.username, text, createdAt: new Date().toISOString() };
    }

    case 'getComments': {
      const postId = cleanText(data.postId, 128);
      const postSnapshot = await db.doc(`posts/${postId}`).get();
      if (!postSnapshot.exists || postSnapshot.data().status !== 'approved') {
        fail('not-found', 'This entry is not available.');
      }
      const comments = await db.collection(`posts/${postId}/comments`).limit(100).get();
      return {
        comments: comments.docs.map(doc => ({
          id: doc.id,
          uid: doc.data().uid,
          username: doc.data().username || 'Creator',
          text: doc.data().text || '',
          createdAt: doc.data().createdAt && typeof doc.data().createdAt.toDate === 'function'
            ? doc.data().createdAt.toDate().toISOString()
            : '',
        })),
      };
    }

    case 'submitPost': {
      const postId = db.collection('posts').doc().id;
      const challengeId = cleanText(data.challengeId, 128);
      const challengeRef = db.doc(`challenges/${challengeId}`);
      const challengeSnapshot = await challengeRef.get();
      if (!challengeSnapshot.exists || challengeSnapshot.data().status !== 'open') {
        fail('failed-precondition', 'Choose an open challenge before submitting.');
      }
      const caption = cleanText(data.caption, 800);
      if (!caption) fail('invalid-argument', 'A caption is required.');
      const hashtags = Array.isArray(data.hashtags)
        ? data.hashtags.slice(0, 12).map(tag => cleanText(tag, 40)).filter(Boolean)
        : [];
      const image = await saveImage(data.imageDataUrl, uid, postId);
      const imageHash = crypto.createHash('sha256').update(image.bytes).digest('hex');
      try {
        const duplicate = await db.collection('posts').where('imageHash', '==', imageHash).limit(1).get();
        if (!duplicate.empty) fail('already-exists', 'This photo has already been submitted.');
        const profile = await ensureProfile(uid, context.userRecord);
        const post = {
          userId: uid,
          challengeId,
          category: challengeSnapshot.data().category,
          imagePath: image.path,
          imageHash,
          caption,
          hashtags,
          votes: 0,
          likes: 0,
          status: 'pending',
          createdAt: FieldValue.serverTimestamp(),
        };
        await db.runTransaction(async transaction => {
          const currentChallenge = await transaction.get(challengeRef);
          if (!currentChallenge.exists || currentChallenge.data().status !== 'open') {
            fail('failed-precondition', 'This challenge is no longer accepting entries.');
          }
          transaction.create(db.doc(`posts/${postId}`), post);
          transaction.set(db.doc(`profiles/${uid}`), {
            entriesCount: FieldValue.increment(1),
          }, { merge: true });
        });
        await writeAudit(uid, 'Submitted an entry for review', { postId, challengeId });
        return {
          post: {
            id: postId,
            ...post,
            image: data.imageDataUrl,
            createdAt: new Date().toISOString(),
            comments: [],
          },
          profile,
        };
      } catch (error) {
        await storage.file(image.path).delete({ ignoreNotFound: true });
        throw error;
      }
    }

    case 'getImage': {
      const postId = cleanText(data.postId, 128);
      const snapshot = await db.doc(`posts/${postId}`).get();
      if (!snapshot.exists) fail('not-found', 'This photo is no longer available.');
      const post = snapshot.data();
      const admin = !!(context.userRecord && context.userRecord.customClaims && context.userRecord.customClaims.admin === true);
      if (post.status !== 'approved' && post.userId !== uid && !admin) {
        fail('permission-denied', 'This photo is not available.');
      }
      const [bytes] = await storage.file(post.imagePath).download();
      return { image: `data:image/jpeg;base64,${bytes.toString('base64')}` };
    }

    case 'deletePost': {
      const postId = cleanText(data.postId, 128);
      const postRef = db.doc(`posts/${postId}`);
      const postSnapshot = await postRef.get();
      if (!postSnapshot.exists || postSnapshot.data().userId !== uid) {
        fail('not-found', 'Your entry could not be found.');
      }
      await postRef.delete();
      await storage.file(postSnapshot.data().imagePath).delete({ ignoreNotFound: true });
      await writeAudit(uid, 'Removed their entry', { postId });
      return { ok: true };
    }

    case 'getAdminData':
      return getAdminData();

    case 'setUserStatus': {
      const targetUid = cleanText(data.uid, 128);
      if (!targetUid || targetUid === uid) fail('failed-precondition', 'You cannot suspend your own administrator account.');
      if (data.suspended === true) {
        await auth.updateUser(targetUid, { disabled: true });
        await db.doc(`blockedUsers/${targetUid}`).set({
          blockedAt: FieldValue.serverTimestamp(),
          actorUid: uid,
        });
        await auth.revokeRefreshTokens(targetUid);
      } else {
        await db.doc(`blockedUsers/${targetUid}`).delete();
        await auth.updateUser(targetUid, { disabled: false });
      }
      await writeAudit(uid, data.suspended ? 'Suspended a user' : 'Restored a user', { targetUid });
      return { ok: true };
    }

    case 'setAdminRole': {
      const targetUid = cleanText(data.uid, 128);
      const promote = data.admin === true;
      if (!targetUid) fail('invalid-argument', 'Select a user.');
      if (targetUid === uid) fail('failed-precondition', 'You cannot change your own administrator role.');
      const target = await auth.getUser(targetUid);
      const claims = { ...(target.customClaims || {}) };
      const rosterRef = db.doc(`adminUsers/${targetUid}`);
      if (promote) {
        claims.admin = true;
        await auth.setCustomUserClaims(targetUid, claims);
        await rosterRef.set({ uid: targetUid, updatedAt: FieldValue.serverTimestamp() });
      } else {
        const rosterSnapshot = await rosterRef.get();
        if (rosterSnapshot.exists) {
          await db.runTransaction(async transaction => {
            const roster = await transaction.get(db.collection('adminUsers'));
            if (roster.size <= 1) {
              fail('failed-precondition', 'Promote another administrator before removing the last admin.');
            }
            transaction.delete(rosterRef);
          });
        }
        delete claims.admin;
        await auth.setCustomUserClaims(targetUid, claims);
      }
      await db.doc(`profiles/${targetUid}`).set({
        role: promote ? 'admin' : 'user',
      }, { merge: true });
      await writeAudit(uid, promote ? 'Promoted a user to admin' : 'Removed admin role', { targetUid });
      return { ok: true };
    }

    case 'verifyUser': {
      const targetUid = cleanText(data.uid, 128);
      if (!targetUid) fail('invalid-argument', 'Select a user.');
      await db.doc(`profiles/${targetUid}`).set({ verified: data.verified === true }, { merge: true });
      await writeAudit(uid, data.verified ? 'Verified a creator' : 'Removed creator verification', { targetUid });
      return { ok: true };
    }

    case 'setIpBlock': {
      const ip = normalizeIp(data.ip);
      if (!ip) fail('invalid-argument', 'Enter a valid IPv4 or IPv6 address.');
      if (data.blocked === true && ip === context.ip) {
        fail('failed-precondition', 'You cannot block the network address you are currently using.');
      }
      const ref = db.doc(`blockedIps/${hashIp(ip)}`);
      if (data.blocked === true) {
        await ref.set({
          ip,
          reason: cleanText(data.reason, 160),
          actorUid: uid,
          createdAt: FieldValue.serverTimestamp(),
        });
      } else {
        await ref.delete();
      }
      await writeAudit(uid, data.blocked ? 'Blocked an IP address' : 'Unblocked an IP address', { ip });
      return { ok: true };
    }

    case 'moderatePost': {
      const postId = cleanText(data.postId, 128);
      const approved = data.approved === true;
      const postRef = db.doc(`posts/${postId}`);
      const postSnapshot = await postRef.get();
      if (!postSnapshot.exists || postSnapshot.data().status !== 'pending') {
        fail('not-found', 'This pending entry could not be found.');
      }
      await postRef.update({
        status: approved ? 'approved' : 'rejected',
        moderatedAt: FieldValue.serverTimestamp(),
        moderatorUid: uid,
      });
      await writeAudit(uid, approved ? 'Approved an entry' : 'Rejected an entry', { postId });
      return { ok: true };
    }

    case 'createChallenge': {
      const ref = db.collection('challenges').doc();
      const challenge = safeChallenge(data.challenge || {}, ref.id);
      await ref.set(challenge);
      await writeAudit(uid, 'Created a challenge', { challengeId: ref.id });
      return { challenge };
    }

    case 'updateChallenge': {
      const id = cleanText(data.id, 128);
      const ref = db.doc(`challenges/${id}`);
      const snapshot = await ref.get();
      if (!snapshot.exists) fail('not-found', 'Challenge not found.');
      const existing = snapshot.data();
      if (data.status) {
        if (!['open', 'voting', 'closed'].includes(data.status)) {
          fail('invalid-argument', 'Choose a valid challenge status.');
        }
        await ref.update({ status: data.status });
      } else {
        const replacement = safeChallenge({ ...existing, ...(data.challenge || {}) }, id);
        replacement.participants = Number(existing.participants) || 0;
        await ref.set(replacement);
      }
      await writeAudit(uid, 'Updated a challenge', { challengeId: id });
      return { challenge: toClientChallenge(await ref.get()) };
    }

    case 'setBanner': {
      const message = cleanText(data.message, 240);
      const ref = db.doc('appConfig/banner');
      if (message) {
        await ref.set({ message, actorUid: uid, updatedAt: FieldValue.serverTimestamp() });
      } else {
        await ref.delete();
      }
      await writeAudit(uid, message ? 'Published a site announcement' : 'Cleared the site announcement');
      return { message };
    }

    case 'seedDefaults': {
      if (!Array.isArray(data.challenges)) fail('invalid-argument', 'Default challenges are required.');
      const existing = await db.collection('challenges').limit(1).get();
      if (!existing.empty) return { seeded: false };
      const seeds = data.challenges.slice(0, 10);
      const batch = db.batch();
      for (const seed of seeds) {
        const id = cleanText(seed.id, 128);
        if (!id) continue;
        batch.set(db.doc(`challenges/${id}`), safeChallenge(seed, id));
      }
      await batch.commit();
      await writeAudit(uid, 'Initialized the challenge catalog', { count: seeds.length });
      return { seeded: true };
    }

    default:
      fail('invalid-argument', 'Unsupported PicBattle operation.');
  }
}

exports.picbattleApi = onCall({ timeoutSeconds: 60 }, apiHandler);

exports.bootstrapFirstAdmin = onCall({ timeoutSeconds: 60 }, async request => {
  const context = await authorize(request, { requireVerified: true, requirePhone: true });
  if ((context.userRecord.email || '').toLowerCase() !== FIRST_ADMIN_EMAIL) {
    fail('permission-denied', 'This account is not eligible for the first-admin setup.');
  }

  const lockRef = db.doc('system/firstAdmin');
  await db.runTransaction(async transaction => {
    const lock = await transaction.get(lockRef);
    if (!lock.exists) {
      transaction.create(lockRef, {
        uid: context.uid,
        email: FIRST_ADMIN_EMAIL,
        startedAt: FieldValue.serverTimestamp(),
      });
    } else if (lock.data().uid !== context.uid) {
      fail('failed-precondition', 'The first-admin setup has already been claimed.');
    }
  });

  const current = await auth.getUser(context.uid);
  await auth.setCustomUserClaims(context.uid, {
    ...(current.customClaims || {}),
    admin: true,
  });
  await db.doc(`adminUsers/${context.uid}`).set({
    uid: context.uid,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  await ensureProfile(context.uid, current);
  await db.doc(`profiles/${context.uid}`).set({ role: 'admin' }, { merge: true });
  await lockRef.set({ completedAt: FieldValue.serverTimestamp() }, { merge: true });
  await writeAudit(context.uid, 'Completed first-admin bootstrap');
  return { ok: true };
});
