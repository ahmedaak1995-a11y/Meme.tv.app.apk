import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import {
  BLUEPRINT_LIMITS,
  clampString,
  normalizeAuthorizedStreamUrl,
  normalizeOptionalHttpUrl,
  normalizeQuality,
  sanitizeDocId,
  type SyncQualityTier,
} from './firebaseValidation.ts';
import type { BroadcastChannel, BroadcastKind } from '../types/broadcast.ts';

export type { SyncQualityTier };
export { sanitizeDocId };

export interface AuthorizedPlaylistRecord {
  playlistId: string;
  title: string;
  streamUrl: string;
  qualityTier: SyncQualityTier;
}

export interface WatchHistoryRecord {
  itemId: string;
  title: string;
  kind: 'tv' | 'radio' | 'series' | 'movie';
  logoUrl: string;
}

export async function ensureUserProfile(
  user: User,
  preferredQuality: SyncQualityTier = 'auto'
): Promise<void> {
  if (!user.uid || !user.emailVerified) return;
  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  const safeEmail =
    clampString(user.email, BLUEPRINT_LIMITS.emailMaxLen) || 'user@example.com';
  const safeDisplayName = clampString(
    user.displayName,
    BLUEPRINT_LIMITS.displayNameMaxLen
  );
  const safeQuality = normalizeQuality(preferredQuality);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        email: safeEmail,
        displayName: safeDisplayName,
        preferredQuality: safeQuality,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingData = snap.data();
      if (
        existingData.email !== safeEmail ||
        (safeDisplayName && existingData.displayName !== safeDisplayName)
      ) {
        await updateDoc(userRef, {
          email: safeEmail,
          displayName: safeDisplayName || existingData.displayName || '',
          preferredQuality: existingData.preferredQuality || safeQuality,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function loadUserFavorites(
  uid: string
): Promise<BroadcastChannel[]> {
  const favCollectionPath = `users/${uid}/favorites`;
  try {
    const q = query(
      collection(db, 'users', uid, 'favorites'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data();
      const channelType: BroadcastKind = d.channelType === 'radio' ? 'radio' : 'tv';
      return {
        id: String(d.channelId || docSnap.id),
        name: String(d.name || ''),
        topicId: String(d.topicId || 'hot_now'),
        type: channelType,
        logoUrl: String(d.logoUrl || ''),
        rawUrl: '',
        agent: '',
        backupRaw: '',
        sources: [],
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, favCollectionPath);
  }
}

export async function syncLocalFavoritesToCloud(
  uid: string,
  localFavorites: BroadcastChannel[]
): Promise<BroadcastChannel[]> {
  if (!uid) return localFavorites;
  const cloudFavorites = await loadUserFavorites(uid);
  const cloudIds = new Set(cloudFavorites.map((c) => sanitizeDocId(c.id)));
  const missingLocal = localFavorites
    .filter((c) => !cloudIds.has(sanitizeDocId(c.id)))
    .slice(0, 40);

  if (missingLocal.length > 0) {
    const batchPath = `users/${uid}/favorites`;
    try {
      const batch = writeBatch(db);
      for (const ch of missingLocal) {
        const docId = sanitizeDocId(ch.id);
        const ref = doc(db, 'users', uid, 'favorites', docId);
        batch.set(ref, {
          ownerId: uid,
          channelId: docId,
          name: clampString(ch.name, BLUEPRINT_LIMITS.titleMaxLen) || docId,
          topicId:
            clampString(ch.topicId, BLUEPRINT_LIMITS.topicIdMaxLen) || 'hot_now',
          channelType: ch.type === 'radio' ? 'radio' : 'tv',
          logoUrl: normalizeOptionalHttpUrl(ch.logoUrl),
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return [...missingLocal, ...cloudFavorites];
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, batchPath);
    }
  }

  return cloudFavorites;
}

export async function saveFavoriteChannel(
  uid: string,
  channel: BroadcastChannel
): Promise<void> {
  const docId = sanitizeDocId(channel.id);
  const path = `users/${uid}/favorites/${docId}`;
  const ref = doc(db, 'users', uid, 'favorites', docId);
  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) return;
    await setDoc(ref, {
      ownerId: uid,
      channelId: docId,
      name: clampString(channel.name, BLUEPRINT_LIMITS.titleMaxLen) || docId,
      topicId:
        clampString(channel.topicId, BLUEPRINT_LIMITS.topicIdMaxLen) ||
        'hot_now',
      channelType: channel.type === 'radio' ? 'radio' : 'tv',
      logoUrl: normalizeOptionalHttpUrl(channel.logoUrl),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeFavoriteChannel(
  uid: string,
  channelId: string
): Promise<void> {
  const docId = sanitizeDocId(channelId);
  const path = `users/${uid}/favorites/${docId}`;
  const ref = doc(db, 'users', uid, 'favorites', docId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function recordWatchHistory(
  uid: string,
  entry: WatchHistoryRecord
): Promise<void> {
  const docId = sanitizeDocId(entry.itemId);
  const path = `users/${uid}/watchHistory/${docId}`;
  const ref = doc(db, 'users', uid, 'watchHistory', docId);
  const payload = {
    ownerId: uid,
    itemId: docId,
    title: clampString(entry.title, BLUEPRINT_LIMITS.titleMaxLen) || docId,
    kind: entry.kind,
    logoUrl: normalizeOptionalHttpUrl(entry.logoUrl),
    watchedAt: serverTimestamp(),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, {
        title: payload.title,
        kind: payload.kind,
        logoUrl: payload.logoUrl,
        watchedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadUserWatchHistory(
  uid: string
): Promise<WatchHistoryRecord[]> {
  const path = `users/${uid}/watchHistory`;
  try {
    const q = query(
      collection(db, 'users', uid, 'watchHistory'),
      where('ownerId', '==', uid),
      limit(25)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs
      .map((docSnap) => {
        const d = docSnap.data();
        const rawKind = String(d.kind || 'tv');
        const kind: WatchHistoryRecord['kind'] =
          rawKind === 'radio' || rawKind === 'series' || rawKind === 'movie'
            ? rawKind
            : 'tv';
        const watchedAtMs =
          typeof d.watchedAt?.toMillis === 'function' ? d.watchedAt.toMillis() : 0;
        return {
          itemId: String(d.itemId || docSnap.id),
          title: String(d.title || ''),
          kind,
          logoUrl: String(d.logoUrl || ''),
          watchedAtMs,
        };
      })
      .sort((a, b) => b.watchedAtMs - a.watchedAtMs)
      .slice(0, 12)
      .map(({ itemId, title, kind, logoUrl }) => ({
        itemId,
        title,
        kind,
        logoUrl,
      }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadUserPlaylists(
  uid: string
): Promise<AuthorizedPlaylistRecord[]> {
  const path = `users/${uid}/playlists`;
  try {
    const q = query(
      collection(db, 'users', uid, 'playlists'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        playlistId: String(d.playlistId || docSnap.id),
        title: String(d.title || ''),
        streamUrl: String(d.streamUrl || ''),
        qualityTier: normalizeQuality(d.qualityTier),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAuthorizedPlaylistItem(
  uid: string,
  input: {
    playlistId?: string;
    title: string;
    streamUrl: string;
    qualityTier: SyncQualityTier;
  }
): Promise<AuthorizedPlaylistRecord> {
  const safeUrl = normalizeAuthorizedStreamUrl(input.streamUrl);
  if (!safeUrl) {
    throw new Error('يجب أن يبدأ رابط البث المرخص بـ http:// أو https://');
  }
  const title = clampString(input.title, BLUEPRINT_LIMITS.titleMaxLen);
  if (!title) {
    throw new Error('يرجى إدخال اسم القناة أو البث');
  }
  const docId = input.playlistId
    ? sanitizeDocId(input.playlistId)
    : `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const qualityTier = normalizeQuality(input.qualityTier);
  const path = `users/${uid}/playlists/${docId}`;
  const ref = doc(db, 'users', uid, 'playlists', docId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        playlistId: docId,
        title,
        streamUrl: safeUrl,
        qualityTier,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title,
        streamUrl: safeUrl,
        qualityTier,
        updatedAt: serverTimestamp(),
      });
    }
    return { playlistId: docId, title, streamUrl: safeUrl, qualityTier };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteAuthorizedPlaylistItem(
  uid: string,
  playlistId: string
): Promise<void> {
  const docId = sanitizeDocId(playlistId);
  const path = `users/${uid}/playlists/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'playlists', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
