// Validation du changement de mot de passe (v1.1.0, onglet Paramètres).
// Règles serveur (POST /api/me/password) : 8–256 caractères. La vérification
// de l'ancien mot de passe se fait côté serveur (401 wrong_password).
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 256;

/** Message d'erreur français, ou null si le formulaire est valide. */
export function validatePasswordChange(current: string, next: string, confirm: string): string | null {
  if (!current) return "Saisis ton mot de passe actuel.";
  if (next.length < PASSWORD_MIN_LENGTH || next.length > PASSWORD_MAX_LENGTH)
    return `Le nouveau mot de passe doit faire entre ${PASSWORD_MIN_LENGTH} et ${PASSWORD_MAX_LENGTH} caractères.`;
  if (next !== confirm) return "Les deux nouveaux mots de passe sont différents.";
  if (next === current) return "Le nouveau mot de passe doit être différent de l'actuel.";
  return null;
}
