/**
 * Vérification finale d'un téléchargement (déc. 2026).
 *
 * Constat : `downloadStreamed` vérifiait chaque morceau reçu (longueur
 * Range attendue), mais rien ne vérifiait que le fichier *écrit sur le
 * disque* avait la bonne taille à la fin. Une écriture tronquée, un
 * morceau partiel non retiré, ou une reprise à un offset périmé pouvaient
 * donc produire un fichier incomplet déclaré « terminé » avec un accusé
 * de réception — l'utilisateur ne s'en apercevait qu'en ouvrant le fichier.
 *
 * La vérification compare la taille réelle du fichier final avec la taille
 * attendue (Content-Length du HEAD, ou `size` de /api/file-info), octet
 * par octet en taille. En cas d'écart, le téléchargement n'est PAS déclaré
 * terminé : l'erreur dit combien d'octets manquent (ou sont en trop) et
 * l'interface propose de reprendre (re-télécharger uniquement les octets
 * manquants) au lieu d'afficher un accusé de réception.
 *
 * Pourquoi pas un hash (SHA-256) ? Le serveur ne fournit aucun hash :
 * GET /api/file n'envoie ni ETag ni Content-MD5, et /api/file-info ne
 * renvoie que `size` et `mtime` (server/src/index.js). Calculer un SHA-256
 * côté client exigerait de relire tout le fichier (110 Go = relecture
 * complète, plusieurs minutes, et un hash serveur avec lequel comparer
 * n'existe pas). La taille exacte + les contrôles par morceau sont donc
 * la vérification disponible ; un hash serveur (ETag fort sur /api/file)
 * reste une piste documentée pour plus tard, pas implémentée ici.
 */

export type DownloadVerification = {
  /** Taille attendue (null = inconnue, vérification impossible). */
  expectedSize: number | null;
  /** Taille réelle du fichier final (null = non mesurable). */
  actualSize: number | null;
  /** La vérification a-t-elle pu être faite (les deux tailles connues) ? */
  verified: boolean;
  /** Les tailles correspondent-elles exactement ? */
  ok: boolean;
  /** Octets manquants (> 0), en trop (< 0), ou 0 si exact. null si non vérifiable. */
  missingBytes: number | null;
  /** Message français, lisible tel quel dans l'interface. */
  message: string;
};

const fmt = (n: number): string => {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} Go`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} Mo`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} Ko`;
  return `${n} o`;
};

/** Compare la taille finale avec la taille attendue, octet par octet en taille. */
export function verifyDownloadSize(expectedSize: number | null, actualSize: number | null): DownloadVerification {
  if (expectedSize === null || actualSize === null) {
    return {
      expectedSize, actualSize, verified: false, ok: false, missingBytes: null,
      message: "Taille attendue inconnue : impossible de vérifier que le fichier est complet. Vérifie-le en l'ouvrant.",
    };
  }
  const missingBytes = expectedSize - actualSize;
  if (missingBytes === 0) {
    return {
      expectedSize, actualSize, verified: true, ok: true, missingBytes: 0,
      message: `Taille vérifiée : ${fmt(actualSize)} reçus, exactement la taille attendue.`,
    };
  }
  if (missingBytes > 0) {
    return {
      expectedSize, actualSize, verified: true, ok: false, missingBytes,
      message: `Fichier incomplet : ${fmt(actualSize)} reçus sur ${fmt(expectedSize)} attendus — il manque ${fmt(missingBytes)} (${missingBytes} octets). Reprends le téléchargement pour récupérer les octets manquants, sans tout re-télécharger.`,
    };
  }
  return {
    expectedSize, actualSize, verified: true, ok: false, missingBytes,
    message: `Fichier trop gros de ${fmt(-missingBytes)} (${-missingBytes} octets) : ${fmt(actualSize)} reçus pour ${fmt(expectedSize)} attendus. Le fichier a probablement été modifié sur le serveur pendant le téléchargement — re-télécharge-le depuis le début.`,
  };
}

/** Message court pour l'accusé de réception / le bandeau d'erreur. */
export function formatVerification(v: DownloadVerification): string {
  return v.message;
}
