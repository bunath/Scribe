import { useCallback, useEffect, useRef, useState } from "react";

export type ConfirmOptions = {
  /** Titre de la modale. */
  title: string;
  /** Message affiché, tel quel (les retours à la ligne sont respectés). */
  message: string;
  /** Libellé du bouton de validation. Défaut : « Confirmer ». */
  confirmLabel?: string;
  /** Libellé du bouton d'annulation. Défaut : « Annuler ». */
  cancelLabel?: string;
  /** Action destructive (suppression…) : le bouton de validation est rouge. */
  danger?: boolean;
};

/**
 * Remplace window.confirm() (déc. 2026).
 *
 * La fenêtre native mettait du temps à s'ouvrir, et pendant ce temps
 * l'utilisateur pouvait spammer le bouton qui l'avait déclenchée (par ex.
 * « Reprendre » sur un import de 7 355 fichiers) en pensant que rien ne
 * se passait — avec le risque de lancer l'action deux fois. La modale
 * in-app s'ouvre immédiatement, dans le style de l'application
 * (mêmes `.modal` / `.box` que les autres modales), et le bouton
 * déclencheur reste désactivé tant qu'elle est ouverte : `confirming`
 * vaut true entre l'appel à `confirm()` et la réponse.
 *
 * - Échap ou clic en dehors = Annuler.
 * - Le focus est mis sur « Annuler » par défaut : une validation
 *   accidentelle (Entrée pressée trop vite) est impossible.
 * - Une seule modale à la fois : une seconde demande pendant qu'une
 *   modale est ouverte est refusée (promesse résolue à false) au lieu
 *   d'empiler deux modales.
 *
 * Usage :
 *   const { confirm, dialog, confirming } = useConfirm();
 *   // dans le JSX : {dialog}
 *   const ok = await confirm({ title: "Supprimer ?", message: "…" });
 *   if (!ok) return;
 */
export function useConfirm() {
  const [request, setRequest] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const pendingRef = useRef<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);

  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => {
    if (pendingRef.current) { resolve(false); return; }
    const next = { ...options, resolve };
    pendingRef.current = next;
    setRequest(next);
  }), []);

  const close = useCallback((ok: boolean) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setRequest(null);
    current?.resolve(ok);
  }, []);

  const dialog = request ? <ConfirmDialog
    title={request.title}
    message={request.message}
    confirmLabel={request.confirmLabel}
    cancelLabel={request.cancelLabel}
    danger={request.danger}
    onConfirm={() => close(true)}
    onCancel={() => close(false)}
  /> : null;

  return { confirm, dialog, confirming: request !== null };
}

function ConfirmDialog({ title, message, confirmLabel = "Confirmer", cancelLabel = "Annuler", danger, onConfirm, onCancel }: ConfirmOptions & { onConfirm: () => void; onCancel: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Focus sur « Annuler » par défaut : pas de validation accidentelle.
  useEffect(() => { cancelRef.current?.focus(); }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onCancel(); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={onCancel}>
    <div className="box confirm-box" onClick={(event) => event.stopPropagation()}>
      <h2>{title}</h2>
      <p>{message}</p>
      <div className="create-modal-actions">
        <button ref={cancelRef} onClick={onCancel}>{cancelLabel}</button>
        <button className={danger ? "danger primary" : "primary"} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </div>
  </div>;
}
