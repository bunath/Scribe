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

export type PromptOptions = {
  /** Titre de la modale. */
  title: string;
  /** Message affiché sous le titre. */
  message?: string;
  /** Valeur pré-remplie dans le champ (chemin actuel pour un renommage). */
  initialValue?: string;
  /** Placeholder du champ. */
  placeholder?: string;
  /** Libellé du bouton de validation. Défaut : « Valider ». */
  confirmLabel?: string;
  /** Libellé du bouton d'annulation. Défaut : « Annuler ». */
  cancelLabel?: string;
  /** Champ multi-lignes (motif de refus) au lieu d'une ligne unique. */
  multiline?: boolean;
  /**
   * true = une valeur vide est acceptée (motif facultatif : le prompt
   * natif renvoyait alors "") ; false = Valider est désactivé tant que
   * le champ est vide ou inchangé (renommage : l'ancien code faisait
   * `if (n && n !== path)`). Défaut : false.
   */
  allowEmpty?: boolean;
};

/**
 * Remplace window.prompt() (déc. 2026) — mêmes raisons que useConfirm :
 * la fenêtre native mettait du temps à s'ouvrir et l'utilisateur pouvait
 * spammer le bouton déclencheur en attendant.
 *
 * - Annuler (Échap, clic en dehors, bouton « Annuler ») résout à `null`,
 *   exactement comme prompt() natif ; Valider résout à la valeur saisie.
 * - Focus sur le champ, texte pré-rempli sélectionné (renommage : taper
 *   remplace directement le nom) ; Entrée valide (champ simple ligne),
 *   Échap ou clic en dehors annule.
 * - Une seule modale à la fois : une seconde demande pendant qu'une
 *   modale est ouverte est refusée (promesse résolue à null).
 * - Le bouton déclencheur reste désactivé tant que la modale est ouverte :
 *   `prompting` vaut true entre l'appel à `prompt()` et la réponse.
 *
 * Usage :
 *   const { prompt, dialog, prompting } = usePrompt();
 *   // dans le JSX : {dialog}
 *   const name = await prompt({ title: "Renommer", initialValue: path });
 *   if (name === null || name === path) return;
 */
export function usePrompt() {
  const [request, setRequest] = useState<(PromptOptions & { resolve: (value: string | null) => void }) | null>(null);
  const pendingRef = useRef<(PromptOptions & { resolve: (value: string | null) => void }) | null>(null);

  const prompt = useCallback((options: PromptOptions) => new Promise<string | null>((resolve) => {
    if (pendingRef.current) { resolve(null); return; }
    const next = { ...options, resolve };
    pendingRef.current = next;
    setRequest(next);
  }), []);

  const close = useCallback((value: string | null) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setRequest(null);
    current?.resolve(value);
  }, []);

  const dialog = request ? <PromptDialog {...request} onConfirm={(value) => close(value)} onCancel={() => close(null)} /> : null;

  return { prompt, dialog, prompting: request !== null };
}

function PromptDialog({ title, message, initialValue = "", placeholder, confirmLabel = "Valider", cancelLabel = "Annuler", multiline, allowEmpty, onConfirm, onCancel }: PromptOptions & { onConfirm: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  // Focus sur le champ, texte pré-rempli sélectionné : taper remplace
  // directement la valeur (renommage), sans avoir à tout effacer.
  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onCancel(); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);
  // Valider est désactivé tant que le champ est vide ou inchangé, sauf
  // quand le vide est autorisé (motif facultatif).
  const valid = allowEmpty ? true : value.trim() !== "" && value !== initialValue;
  const submit = () => { if (valid) onConfirm(value); };

  return <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={onCancel}>
    <div className="box confirm-box" onClick={(event) => event.stopPropagation()}>
      <h2>{title}</h2>
      {message && <p>{message}</p>}
      <label className="create-name-label">{multiline
        ? <textarea ref={inputRef as React.RefObject<HTMLTextAreaElement>} rows={3} value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} />
        : <input ref={inputRef as React.RefObject<HTMLInputElement>} value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />}
      </label>
      <div className="create-modal-actions">
        <button onClick={onCancel}>{cancelLabel}</button>
        <button className="primary" disabled={!valid} onClick={submit}>{confirmLabel}</button>
      </div>
    </div>
  </div>;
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
