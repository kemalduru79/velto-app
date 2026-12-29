"use client";
import type { MouseEventHandler } from "react";
import type { CreatorScript } from "@/lib/creator/creatorScript";
/** A generated candidate is not installed into the project or autosave state. */
export function CreatorScriptDraftPreview({
    script, onClose, onInstall, installing = false, language = "en",
}: {
    script: CreatorScript;
    onClose: () => void;
    onInstall?: MouseEventHandler<HTMLButtonElement>;
    installing?: boolean;
    language?: "en" | "tr";
}) {
    return <section aria-label="Unsaved script draft" className="rounded border p-6">
    <h2>Script draft — not installed</h2>
    <p>Your saved script, research history and production assets remain unchanged.
      This candidate has no script approval and cannot create scenes from this preview.</p>
    <p>Target: {script.targetDurationSec} seconds · {script.sections.length} sections</p>
    {script.sections.map(section => <article key={section.id}>
      <h3>{section.heading || section.id}</h3>
      <p style={{ whiteSpace: "pre-wrap" }}>{section.text}</p>
    </article>)}
    {onInstall && <>
      <p>{language === "en"
        ? "Installing saves this as the current script and archives any previous revision. Scene approval is a separate step."
        : "Kaydettiğinde bu taslak güncel metin olur ve varsa önceki sürüm arşivlenir. Sahne onayı ayrı bir adımdır."}</p>
      <button type="button" disabled={installing} onClick={onInstall}>
        {language === "en"
          ? installing ? "Installing script…" : "Accept and install script"
          : installing ? "Metin kaydediliyor…" : "Metni kabul et ve kaydet"}
      </button>
    </>}
    <button type="button" disabled={installing} onClick={onClose}>Close unsaved draft</button>
  </section>;
}
