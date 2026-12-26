/**
 * Optional Firebase Firestore Real-Time Cloud Sync for Thoma BLOOMS.
 * - Keeps IndexedDB 100% primary & offline-first.
 * - Firebase JS SDK loads lazily only when user enables/connects Cloud Sync.
 * - Firestore document strips base64 receipt images to stay comfortably below 1 MiB/doc
 *   while preserving local receipt photos on the device that captured them.
 */
import { createId } from './format.js';
import { migrateDatabase } from './schema.js';

export const ALLOWED_EMAIL = 'harish.foviz@gmail.com';

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyANaH6NDocXb5B04Btlu21EVclcx89RRV8',
  authDomain: 'thoma-7360a.firebaseapp.com',
  projectId: 'thoma-7360a',
  storageBucket: 'thoma-7360a.firebasestorage.app',
  messagingSenderId: '478146635731',
  appId: '1:478146635731:web:74982be976e9b397f9b126',
  measurementId: 'G-N80YY5W7XB'
};

const FIREBASE_VERSION = '10.14.1';
const SYNC_PREF_KEY = 'thoma-blooms-cloud-sync-enabled';
const CLIENT_ID_KEY = 'thoma-blooms-client-id';

function getClientId() {
  try {
    let cid = localStorage.getItem(CLIENT_ID_KEY);
    if (!cid) {
      cid = createId('dev');
      localStorage.setItem(CLIENT_ID_KEY, cid);
    }
    return cid;
  } catch {
    return createId('dev');
  }
}

export function isSyncEnabledPref() {
  try {
    return localStorage.getItem(SYNC_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setSyncEnabledPref(enabled) {
  try {
    localStorage.setItem(SYNC_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

/**
 * Strips heavy base64 receipt image blobs before sending state to Firestore.
 * Keeps receiptName so other devices know a receipt photo exists on the capture device.
 */
export function stripStateForCloud(state) {
  const cloned = JSON.parse(JSON.stringify(state));
  if (Array.isArray(cloned.transactions)) {
    cloned.transactions = cloned.transactions.map((t) => {
      if (t.receiptImage) {
        return {
          ...t,
          hasLocalReceipt: true,
          receiptImage: ''
        };
      }
      return t;
    });
  }
  return cloned;
}

/**
 * Re-attaches any local base64 receipt images onto incoming remote state
 * so pulling updates from another device never wipes local photos.
 */
export function reattachLocalReceipts(incomingState, currentState) {
  const localImgMap = new Map();
  for (const t of currentState?.transactions || []) {
    if (t.receiptImage) {
      localImgMap.set(t.id, { receiptImage: t.receiptImage, receiptName: t.receiptName || '' });
    }
  }
  if (!localImgMap.size || !Array.isArray(incomingState?.transactions)) return incomingState;

  return {
    ...incomingState,
    transactions: incomingState.transactions.map((t) => {
      const local = localImgMap.get(t.id);
      if (local && !t.receiptImage) {
        return {
          ...t,
          receiptImage: local.receiptImage,
          receiptName: t.receiptName || local.receiptName
        };
      }
      return t;
    })
  };
}

/**
 * Smart conflict-aware merge used ONLY on initial sign-in when both local and cloud have data.
 * Prefers whichever record has the newer updatedAt timestamp.
 */
export function smartMergeStates(localState, cloudState) {
  const pickNewerById = (arrA = [], arrB = []) => {
    const map = new Map();
    for (const item of arrA) {
      if (item && item.id) map.set(item.id, item);
    }
    for (const item of arrB) {
      if (!item || !item.id) continue;
      const existing = map.get(item.id);
      if (!existing) {
        map.set(item.id, item);
      } else {
        const tA = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
        const tB = Date.parse(item.updatedAt || item.createdAt || '') || 0;
        if (tB >= tA) {
          // Preserve local receipt image if cloud version stripped it
          const receiptImage = item.receiptImage || existing.receiptImage || '';
          const receiptName = item.receiptName || existing.receiptName || '';
          map.set(item.id, { ...item, receiptImage, receiptName });
        }
      }
    }
    return Array.from(map.values());
  };

  const merged = {
    ...localState,
    updatedAt: new Date().toISOString(),
    pools: pickNewerById(localState.pools, cloudState.pools),
    transactions: pickNewerById(localState.transactions, cloudState.transactions),
    products: pickNewerById(localState.products, cloudState.products),
    orders: pickNewerById(localState.orders || [], cloudState.orders || []),
    catalogOverrides: {
      ...(cloudState.catalogOverrides || {}),
      ...(localState.catalogOverrides || {})
    }
  };

  return reattachLocalReceipts(migrateDatabase(merged).state, localState);
}

export function hasUserData(state) {
  return (
    (state?.transactions?.length || 0) > 0 ||
    (state?.products?.length || 0) > 0 ||
    (state?.orders?.length || 0) > 0 ||
    Object.keys(state?.catalogOverrides || {}).length > 0
  );
}

let sdkPromise = null;
let fbApp = null;
let fbAuth = null;
let fbDb = null;
let sdkModules = null;

async function loadFirebaseSDK() {
  if (sdkPromise) return sdkPromise;
  sdkPromise = (async () => {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`)
    ]);
    fbApp = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
    fbAuth = authMod.getAuth(fbApp);
    fbDb = fsMod.getFirestore(fbApp);
    sdkModules = { appMod, authMod, fsMod };
    return sdkModules;
  })();
  try {
    return await sdkPromise;
  } catch (err) {
    sdkPromise = null;
    throw new Error('Could not reach Firebase. You can keep using Thoma BLOOMS offline.');
  }
}

export class CloudSyncManager {
  constructor({ getState, onRemoteState, onStatusChange }) {
    this.getState = getState;
    this.onRemoteState = onRemoteState;
    this.onStatusChange = onStatusChange;
    this.clientId = getClientId();
    this.user = null;
    this.unsubscribeSnap = null;
    this.unsubscribeAuth = null;
    this.pushTimer = null;
    this.initialSynced = false;
    this.status = 'disconnected'; // disconnected | connecting | synced | syncing | offline | error
    this.lastSyncedAt = null;
    this.lastError = '';
  }

  emitStatus(status, extra = {}) {
    this.status = status;
    if (extra.lastSyncedAt) this.lastSyncedAt = extra.lastSyncedAt;
    if (extra.error !== undefined) this.lastError = extra.error;
    this.onStatusChange({
      status: this.status,
      userEmail: this.user?.email || '',
      lastSyncedAt: this.lastSyncedAt,
      error: this.lastError
    });
  }

  async initIfEnabled() {
    if (!isSyncEnabledPref()) {
      this.emitStatus('disconnected');
      return;
    }
    if (!navigator.onLine) {
      this.emitStatus('offline');
      return;
    }
    try {
      const { authMod } = await loadFirebaseSDK();
      // Complete any pending mobile redirect sign-in
      await authMod.getRedirectResult(fbAuth).catch(() => null);
      this.attachAuthListener(authMod);
    } catch (err) {
      this.emitStatus('offline', { error: err.message });
    }
  }

  attachAuthListener(authMod) {
    if (this.unsubscribeAuth) return;
    this.unsubscribeAuth = authMod.onAuthStateChanged(fbAuth, async (user) => {
      if (!user) {
        this.user = null;
        this.stopSnapshot();
        this.initialSynced = false;
        this.emitStatus('disconnected');
        return;
      }

      const email = String(user.email || '').toLowerCase();
      if (email !== ALLOWED_EMAIL.toLowerCase()) {
        await authMod.signOut(fbAuth);
        setSyncEnabledPref(false);
        this.emitStatus('error', {
          error: `Access denied for ${email}. Only ${ALLOWED_EMAIL} is authorized.`
        });
        return;
      }

      this.user = user;
      setSyncEnabledPref(true);
      await this.startRealtimeSync();
    });
  }

  async signIn() {
    if (!navigator.onLine) {
      this.emitStatus('offline', { error: 'Connect to internet to sign in with Google.' });
      throw new Error('Connect to internet to sign in with Google.');
    }

    this.emitStatus('connecting', { error: '' });
    const { authMod } = await loadFirebaseSDK();
    this.attachAuthListener(authMod);

    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account', login_hint: ALLOWED_EMAIL });

    try {
      await authMod.signInWithPopup(fbAuth, provider);
    } catch (err) {
      if (err?.code === 'auth/popup-blocked') {
        await authMod.signInWithRedirect(fbAuth, provider);
        return;
      }
      if (err?.code === 'auth/unauthorized-domain') {
        const host = window.location.hostname;
        const msg = `Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains.`;
        this.emitStatus('error', { error: msg });
        throw new Error(msg);
      }
      const msg = err?.message || 'Google Sign-In cancelled or failed.';
      this.emitStatus('error', { error: msg });
      throw new Error(msg);
    }
  }

  async signOut() {
    this.stopSnapshot();
    clearTimeout(this.pushTimer);
    setSyncEnabledPref(false);
    this.initialSynced = false;
    if (fbAuth && sdkModules) {
      await sdkModules.authMod.signOut(fbAuth).catch(() => {});
    }
    this.user = null;
    this.emitStatus('disconnected', { error: '' });
  }

  stopSnapshot() {
    if (this.unsubscribeSnap) {
      this.unsubscribeSnap();
      this.unsubscribeSnap = null;
    }
  }

  async getWorkspaceDocRef() {
    const { fsMod } = await loadFirebaseSDK();
    return fsMod.doc(fbDb, 'workspaces', this.user.uid);
  }

  async startRealtimeSync() {
    if (!this.user) return;
    this.stopSnapshot();
    this.emitStatus('syncing', { error: '' });

    const { fsMod } = await loadFirebaseSDK();
    const docRef = await this.getWorkspaceDocRef();

    try {
      // One-time initial reconciliation so neither device loses offline entries
      const snap = await fsMod.getDoc(docRef);
      const localState = this.getState();

      if (!snap.exists()) {
        await this.pushNow(localState);
      } else {
        const data = snap.data() || {};
        const remoteRaw = data.state || null;
        if (!remoteRaw) {
          await this.pushNow(localState);
        } else {
          const remoteState = migrateDatabase(remoteRaw).state;
          const localHas = hasUserData(localState);
          const remoteHas = hasUserData(remoteState);

          if (!localHas && remoteHas) {
            const applied = reattachLocalReceipts(remoteState, localState);
            await this.onRemoteState(applied, 'Pulled latest data from cloud.');
          } else if (localHas && !remoteHas) {
            await this.pushNow(localState);
          } else if (data.updatedBy !== this.clientId) {
            const merged = smartMergeStates(localState, remoteState);
            await this.onRemoteState(merged, 'Synced & merged with cloud.');
            await this.pushNow(merged);
          }
        }
      }

      this.initialSynced = true;
      this.emitStatus('synced', { lastSyncedAt: new Date().toISOString(), error: '' });

      // Live real-time listener for changes made on the other device
      this.unsubscribeSnap = fsMod.onSnapshot(
        docRef,
        async (liveSnap) => {
          if (!liveSnap.exists()) return;
          const payload = liveSnap.data() || {};
          if (payload.updatedBy === this.clientId) return; // ignore our own echo
          if (!payload.state) return;

          const current = this.getState();
          const remoteTime = Date.parse(payload.updatedAt || payload.state.updatedAt || '') || 0;
          const localTime = Date.parse(current.updatedAt || '') || 0;
          if (remoteTime <= localTime) return;

          const migrated = migrateDatabase(payload.state).state;
          const withLocalReceipts = reattachLocalReceipts(migrated, current);
          await this.onRemoteState(withLocalReceipts, 'Synced live from another device.');
          this.emitStatus('synced', { lastSyncedAt: new Date().toISOString(), error: '' });
        },
        (err) => {
          const msg =
            err?.code === 'permission-denied'
              ? 'Firestore rules blocked access. Paste the rules from Pools & Backup into Firebase Console.'
              : err?.message || 'Sync paused (offline).';
          this.emitStatus(navigator.onLine ? 'error' : 'offline', { error: msg });
        }
      );
    } catch (err) {
      const msg =
        err?.code === 'permission-denied'
          ? 'Firestore rules blocked access. Paste the security rules in Firebase Console → Firestore → Rules.'
          : err?.message || 'Could not sync right now.';
      this.emitStatus(navigator.onLine ? 'error' : 'offline', { error: msg });
    }
  }

  schedulePush(state) {
    if (!this.user || !this.initialSynced) return;
    if (!navigator.onLine) {
      this.emitStatus('offline');
      return;
    }
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushNow(state).catch(() => {});
    }, 900);
  }

  async pushNow(state = this.getState()) {
    if (!this.user) return false;
    if (!navigator.onLine) {
      this.emitStatus('offline');
      return false;
    }

    this.emitStatus('syncing', { error: '' });
    try {
      const { fsMod } = await loadFirebaseSDK();
      const docRef = await this.getWorkspaceDocRef();
      const stripped = stripStateForCloud(state);
      const serializedSize = new Blob([JSON.stringify(stripped)]).size;
      if (serializedSize > 950_000) {
        const msg = 'Cloud snapshot exceeds ~950 KB limit. Export a JSON backup for full archival.';
        this.emitStatus('error', { error: msg });
        return false;
      }

      const nowIso = new Date().toISOString();
      await fsMod.setDoc(docRef, {
        ownerEmail: this.user.email,
        updatedAt: nowIso,
        updatedBy: this.clientId,
        schemaVersion: stripped.schemaVersion,
        state: stripped
      });

      this.emitStatus('synced', { lastSyncedAt: nowIso, error: '' });
      return true;
    } catch (err) {
      const msg =
        err?.code === 'permission-denied'
          ? 'Firestore rules blocked write. Paste the security rules in Firebase Console.'
          : err?.message || 'Sync upload failed (saved locally).';
      this.emitStatus(navigator.onLine ? 'error' : 'offline', { error: msg });
      return false;
    }
  }
}
