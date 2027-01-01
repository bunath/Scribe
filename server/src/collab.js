// Collaboration sans CRDT (issue #4) : présence + verrou d'édition à bail + sauvegarde conditionnée.
// S'applique aux documents WordScribe et aux montages vidéo (même registre, même verrou).
//
// Le registre est en mémoire : un seul processus serveur. Un verrou expire sans
// heartbeat ; la sauvegarde reste protégée par la vérification de version, même
// sans verrou. Le verrou sert l'interface (qui modifie, qui regarde) ; la
// vérification de version est la garde dure contre l'écrasement silencieux.
//
// Durées configurables pour les tests : LOCK_TTL_MS (défaut 30 s), PRESENCE_TTL_MS (défaut 60 s).
export const LOCK_TTL_MS = Number(process.env.LOCK_TTL_MS || 30_000);
export const PRESENCE_TTL_MS = Number(process.env.PRESENCE_TTL_MS || 60_000);

/** Clé d'un document : feuille + propriétaire du fichier + chemin relatif. */
export const docKey = (sheet, owner, rel) => `${sheet}\n${owner}\n${rel}`;

export function createCollabStore() {
  return {
    // docKey -> Map<userId, { userId, name, role, mode, since, lastSeen }>
    presence: new Map(),
    // docKey -> { userId, name, role, acquiredAt, expiresAt, baseMtime }
    locks: new Map(),
  };
}

const publicLock = (lock) => lock
  ? { userId: lock.userId, name: lock.name, role: lock.role, since: lock.acquiredAt, expiresAt: lock.expiresAt }
  : null;
const publicUser = (entry) => ({ userId: entry.userId, name: entry.name, role: entry.role, mode: entry.mode, since: entry.since });

function presenceOf(store, key) {
  let room = store.presence.get(key);
  if (!room) { room = new Map(); store.presence.set(key, room); }
  return room;
}

/** Supprime les présences et verrous expirés. Retourne les verrous expirés (pour le journal). */
export function pruneExpired(store, now = Date.now()) {
  const expiredLocks = [];
  for (const [key, lock] of store.locks) {
    if (lock.expiresAt <= now) { store.locks.delete(key); expiredLocks.push({ key, lock }); }
  }
  for (const [key, room] of store.presence) {
    for (const [userId, entry] of room) if (entry.lastSeen + PRESENCE_TTL_MS <= now) room.delete(userId);
    if (!room.size) store.presence.delete(key);
  }
  return expiredLocks;
}

/** Verrou vivant pour un document, ou null (un verrou expiré est supprimé). */
export function liveLock(store, key, now = Date.now()) {
  const lock = store.locks.get(key);
  if (!lock) return null;
  if (lock.expiresAt <= now) { store.locks.delete(key); return null; }
  return lock;
}

export function listPresence(store, key, now = Date.now()) {
  pruneExpired(store, now);
  const room = store.presence.get(key);
  // « Éditeur » = détenteur du verrou vivant, pas seulement le mode déclaré :
  // un verrou expiré ne doit plus afficher son ancien détenteur comme modifiant.
  const lock = liveLock(store, key, now);
  const editors = [], viewers = [], correctors = [];
  for (const entry of room?.values() || []) {
    const pub = publicUser(entry);
    if (lock && entry.userId === lock.userId) editors.push(pub);
    else if (entry.mode === "correction") correctors.push(pub);
    else viewers.push(pub);
  }
  return { editors, viewers, correctors };
}

/** Enregistre (ou rafraîchit) la présence d'un utilisateur sur un document. */
export function touchPresence(store, key, user, mode, now = Date.now()) {
  const room = presenceOf(store, key);
  const previous = room.get(user.id);
  room.set(user.id, {
    userId: user.id, name: user.name, role: user.role, mode,
    since: previous?.since || now, lastSeen: now,
  });
  return room.get(user.id);
}

/** Retire un utilisateur de la présence ; libère son verrou s'il le détenait. */
export function leavePresence(store, key, userId, now = Date.now()) {
  pruneExpired(store, now);
  const room = store.presence.get(key);
  if (room) { room.delete(userId); if (!room.size) store.presence.delete(key); }
  const lock = store.locks.get(key);
  if (lock && lock.userId === userId) { store.locks.delete(key); return { releasedLock: true, lock }; }
  return { releasedLock: false };
}

/**
 * Tente de prendre le verrou d'édition. Le même utilisateur peut le reprendre
 * (deuxième onglet) ; un autre utilisateur vivant le détenant bloque la prise.
 */
export function acquireLock(store, key, user, baseMtime, now = Date.now()) {
  const current = liveLock(store, key, now);
  if (current && current.userId !== user.id) return { ok: false, holder: publicLock(current) };
  const lock = {
    userId: user.id, name: user.name, role: user.role,
    acquiredAt: current?.acquiredAt || now, expiresAt: now + LOCK_TTL_MS,
    baseMtime: Number.isFinite(baseMtime) ? baseMtime : null,
  };
  store.locks.set(key, lock);
  return { ok: true, lock: publicLock(lock) };
}

/** Prolonge le verrou détenu par l'utilisateur (heartbeat). Ne reprend jamais un verrou pris par un autre. */
export function heartbeatLock(store, key, userId, now = Date.now()) {
  const lock = liveLock(store, key, now);
  if (!lock) return { ok: false, holder: null };
  if (lock.userId !== userId) return { ok: false, holder: publicLock(lock) };
  lock.expiresAt = now + LOCK_TTL_MS;
  return { ok: true, lock: publicLock(lock) };
}

/**
 * Garde dure avant écriture d'un document collaboratif (Word ou montage vidéo).
 * Retourne null si l'écriture est autorisée, sinon { message, details } avec
 * details.code = "locked" (verrou détenu par un autre utilisateur vivant) ou
 * "conflict" (le fichier a changé depuis la version chargée par l'auteur).
 */
export function checkSave(store, key, user, baseMtime, currentMtime, now = Date.now()) {
  const lock = liveLock(store, key, now);
  if (lock && lock.userId !== user.id) {
    return {
      message: `« ${lock.name} » est en train de modifier ce document`,
      details: { code: "locked", holder: publicLock(lock) },
    };
  }
  if (Number.isFinite(baseMtime) && Number.isFinite(currentMtime) && Math.abs(currentMtime - baseMtime) > 1) {
    return {
      message: "Ce document a été modifié depuis son ouverture : enregistre une copie ou recharge la dernière version",
      details: { code: "conflict", currentMtime },
    };
  }
  return null;
}
