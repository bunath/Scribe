import type { PresenceInfo, PresenceUser } from "./api";

/** Personnes présentes sur le montage, hors l'utilisateur courant. */
export function othersPresent(presence: PresenceInfo | null, meId: string): PresenceUser[] {
  if (!presence) return [];
  return [...presence.editors, ...presence.viewers, ...presence.correctors]
    .filter((u) => u.userId !== meId);
}

/** Libellé d'une personne présente : modifie (détient le verrou), corrige, ou regarde. */
export function presenceLabel(user: PresenceUser, lockUserId: string | null | undefined): string {
  if (user.mode === "correction") return `${user.name} corrige`;
  if (lockUserId && user.userId === lockUserId) return `${user.name} modifie`;
  return `${user.name} regarde`;
}

/** Nom libre pour la copie d'un projet dans « Mes dossiers » : premier nom sans collision. */
export function copyProjectName(title: string, meName: string, suffix: string, existing: string[]): string {
  let name = `${title} (copie de ${meName})${suffix}`;
  let n = 2;
  while (existing.includes(name)) name = `${title} (copie de ${meName} ${n++})${suffix}`;
  return name;
}
