import { FormEvent, PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { DocumentEditor, DocumentEditorHandle, DocumentOutlineEntry } from "./DocumentEditor";
import {
  DocumentParagraph,
  HistoryEntry,
  messageFromError,
  ProjectDocument,
  ProjectSnapshot,
  projectCommands,
  StyleImportSelection,
  StyleSummary,
} from "./project";
import { createStyleBasedOn, StyleDefinition, StyleEditor } from "./StyleEditor";

type SaveState = "saved" | "pending" | "saving" | "error";
const SAVE_IDLE_DELAY_MS = 10_000;
const SAVE_MAX_DELAY_MS = 60_000;

export function App() {
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [opening, setOpening] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [useImportedStyles, setUseImportedStyles] = useState(false);
  const [importedStyleFile, setImportedStyleFile] = useState<StyleImportSelection | null>(null);
  const [selectingStyles, setSelectingStyles] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadHistory() {
    try {
      setHistory(await projectCommands.history());
    } catch (cause) {
      setError(messageFromError(cause, "Could not load project history."));
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => {
    void loadHistory();
  }, []);

  async function openProject() {
    try {
      setOpening(true);
      setError(null);
      const opened = await projectCommands.open();
      if (opened) setSnapshot(opened);
    } catch (cause) {
      setError(messageFromError(cause, "Could not open the project."));
    } finally {
      setOpening(false);
    }
  }

  async function createProject(event: FormEvent) {
    event.preventDefault();
    if (!newProjectName.trim()) return;
    if (useImportedStyles && !importedStyleFile) {
      setCreateError("Choose a previously exported style file.");
      return;
    }
    try {
      setOpening(true);
      setCreateError(null);
      const created = await projectCommands.create(
        newProjectName,
        useImportedStyles ? importedStyleFile?.path ?? null : null,
      );
      if (created) {
        setSnapshot(created);
        setNewProjectName("");
        setCreateDialogOpen(false);
      }
    } catch (cause) {
      setCreateError(messageFromError(cause, "Could not create the project."));
    } finally {
      setOpening(false);
    }
  }

  function openCreateDialog() {
    setNewProjectName("");
    setUseImportedStyles(false);
    setImportedStyleFile(null);
    setCreateError(null);
    setCreateDialogOpen(true);
  }

  async function browseForStyles() {
    try {
      setSelectingStyles(true);
      setCreateError(null);
      const selected = await projectCommands.selectStyleFile();
      if (selected) setImportedStyleFile(selected);
    } catch (cause) {
      setImportedStyleFile(null);
      setCreateError(messageFromError(cause, "Could not use the selected style file."));
    } finally {
      setSelectingStyles(false);
    }
  }

  async function openHistoryProject(path: string) {
    try {
      setOpening(true);
      setError(null);
      setSnapshot(await projectCommands.openHistory(path));
    } catch (cause) {
      setError(messageFromError(cause, "Could not open the recent project."));
      await loadHistory();
    } finally {
      setOpening(false);
    }
  }

  if (snapshot) {
    return (
      <ProjectWorkspace
        initialSnapshot={snapshot}
        onClose={() => {
          setSnapshot(null);
          void loadHistory();
        }}
      />
    );
  }

  return (
    <main className="page-shell">
      <header className="masthead">
        <div>
          <p className="eyebrow">Desktop document editor</p>
          <h1>Tagg-ed</h1>
        </div>
        <span className="local-badge">Archive-backed</span>
      </header>

      <section className="workspace" aria-labelledby="projects-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Project file</p>
            <h2 id="projects-heading">Open or create a project</h2>
          </div>
        </div>

        <div className="archive-start-actions">
          <div className="archive-start-buttons">
            <button className="primary-button" disabled={opening} onClick={() => void openProject()} type="button">
              {opening ? "Opening…" : "Open .tagg-ed project"}
            </button>
            <button className="secondary-button" disabled={opening} onClick={openCreateDialog} type="button">
              Create project
            </button>
          </div>
          <p>Projects are portable ZIP archives containing the manifest, stylesheet, and document JSON files.</p>
        </div>

        <section className="recent-projects" aria-labelledby="recent-projects-heading">
          <div className="recent-projects-heading">
            <h3 id="recent-projects-heading">Recent projects</h3>
            <span>{history.length}</span>
          </div>
          {loadingHistory ? (
            <p className="state-message">Loading project history…</p>
          ) : history.length === 0 ? (
            <p className="state-message">No projects have been opened yet.</p>
          ) : (
            <ul>
              {history.map((entry) => (
                <li key={entry.path}>
                  <button disabled={opening} onClick={() => void openHistoryProject(entry.path)} type="button">
                    <strong className="recent-project-card-title">{entry.name}</strong>
                    <span className="recent-project-path">{entry.path}</span>
                    <div className="recent-project-stats">
                      <span><b>{entry.documentCount}</b> documents</span>
                      <span><b>{entry.styleCount}</b> styles</span>
                      <span><b>{formatBytes(entry.bytes)}</b></span>
                    </div>
                    <small>Last opened {new Date(entry.lastOpenedAt).toLocaleString()}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {error && <div className="error-message" role="alert">{error}</div>}

        {createDialogOpen && (
          <div
            className="modal-backdrop"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !opening && !selectingStyles) setCreateDialogOpen(false);
            }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !opening && !selectingStyles) {
                setCreateDialogOpen(false);
              }
            }}
          >
            <dialog
              aria-labelledby="create-project-title"
              aria-modal="true"
              className="create-project-dialog"
              open
            >
              <header className="style-editor-header">
                <div>
                  <p className="eyebrow">Project archive</p>
                  <h2 id="create-project-title">Create project</h2>
                </div>
                <button
                  aria-label="Close create project dialog"
                  className="modal-close"
                  disabled={opening || selectingStyles}
                  onClick={() => setCreateDialogOpen(false)}
                  type="button"
                >×</button>
              </header>
              <form onSubmit={createProject}>
                <div className="create-project-body">
                  {createError && <div className="error-message editor-error" role="alert">{createError}</div>}
                  <label className="create-project-name" htmlFor="new-project-name">
                    <span>Project name</span>
                    <input
                      autoFocus
                      disabled={opening}
                      id="new-project-name"
                      maxLength={120}
                      onChange={(event) => setNewProjectName(event.target.value)}
                      placeholder="Project name"
                      required
                      value={newProjectName}
                    />
                  </label>

                  <label className="import-styles-choice">
                    <input
                      checked={useImportedStyles}
                      disabled={opening || selectingStyles}
                      onChange={(event) => {
                        setUseImportedStyles(event.target.checked);
                        if (!event.target.checked) {
                          setImportedStyleFile(null);
                          setCreateError(null);
                        }
                      }}
                      type="checkbox"
                    />
                    <span>
                      <strong>Use imported styles</strong>
                      <small>Use only the styles from a previously exported Tagg-ed style file.</small>
                    </span>
                  </label>

                  {useImportedStyles && (
                    <div className="style-file-picker">
                      <button
                        className="secondary-button"
                        disabled={opening || selectingStyles}
                        onClick={() => void browseForStyles()}
                        type="button"
                      >
                        {selectingStyles ? "Browsing…" : importedStyleFile ? "Choose another file" : "Browse for styles…"}
                      </button>
                      {importedStyleFile ? (
                        <div className="selected-style-file">
                          <strong>{importedStyleFile.count} style{importedStyleFile.count === 1 ? "" : "s"}</strong>
                          <span title={importedStyleFile.path}>{importedStyleFile.path}</span>
                        </div>
                      ) : (
                        <p>No style file selected.</p>
                      )}
                    </div>
                  )}
                </div>
                <footer className="style-editor-footer create-project-footer">
                  <div />
                  <div>
                    <button
                      className="secondary-button"
                      disabled={opening || selectingStyles}
                      onClick={() => setCreateDialogOpen(false)}
                      type="button"
                    >
                      Cancel
                    </button>
                    <button
                      className="primary-button"
                      disabled={
                        opening ||
                        selectingStyles ||
                        !newProjectName.trim() ||
                        (useImportedStyles && !importedStyleFile)
                      }
                      type="submit"
                    >
                      {opening ? "Creating…" : "Create project file"}
                    </button>
                  </div>
                </footer>
              </form>
            </dialog>
          </div>
        )}
      </section>
    </main>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
}

function ProjectWorkspace({
  initialSnapshot,
  onClose,
}: {
  initialSnapshot: ProjectSnapshot;
  onClose: () => void;
}) {
  const editorRef = useRef<DocumentEditorHandle>(null);
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(
    initialSnapshot.documents[0]?.id ?? null,
  );
  const [openDocumentIds, setOpenDocumentIds] = useState<string[]>(
    initialSnapshot.documents[0] ? [initialSnapshot.documents[0].id] : [],
  );
  const [outline, setOutline] = useState<DocumentOutlineEntry[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [spellCheck, setSpellCheck] = useState(() => localStorage.getItem("tagg-ed-spell-check") !== "false");
  const [searchReplaceOpen, setSearchReplaceOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchReplacement, setSearchReplacement] = useState("");
  const [styleEditorOpen, setStyleEditorOpen] = useState(false);
  const [editingStyle, setEditingStyle] = useState<StyleSummary | null>(null);
  const [newStyleDefinition, setNewStyleDefinition] = useState<StyleDefinition | null>(null);
  const [documentsDialogOpen, setDocumentsDialogOpen] = useState(false);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameDocumentName, setRenameDocumentName] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renamingDocument, setRenamingDocument] = useState(false);
  const [exportingRtf, setExportingRtf] = useState(false);
  const [exportingStyles, setExportingStyles] = useState(false);
  const [documentViewport, setDocumentViewport] = useState({ top: 0, height: 1 });
  const pendingDocuments = useRef(new Map<string, DocumentParagraph[]>());
  const saveTimer = useRef<number | null>(null);
  const maxSaveTimer = useRef<number | null>(null);
  const saveRun = useRef<Promise<boolean> | null>(null);
  const closingWindow = useRef(false);

  const handleDocumentViewportChange = useCallback((top: number, height: number) => {
    setDocumentViewport({ top, height });
  }, []);

  function scrollFromNavigation(event: ReactPointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientY - bounds.top) / bounds.height;
    editorRef.current?.scrollToFraction(fraction);
  }

  function closeSearch() {
    setSearchReplaceOpen(false);
    setSearchQuery("");
    setSearchCaseSensitive(false);
    setSearchRegex(false);
    setSearchReplacement("");
  }

  const activeDocument = snapshot.documents.find((document) => document.id === activeDocumentId) ?? null;
  const openDocuments = openDocumentIds
    .map((documentId) => snapshot.documents.find((document) => document.id === documentId))
    .filter((document): document is ProjectDocument => Boolean(document));
  const paragraphStyles = snapshot.styles
    .filter((style) => style.type === "paragraph")
    .sort((first, second) => first.sortOrder - second.sortOrder);
  const characterStyles = snapshot.styles
    .filter((style) => style.type === "character")
    .sort((first, second) => first.sortOrder - second.sortOrder);
  const styleVersion = snapshot.styles.map((style) => `${style.id}:${style.updatedAt}`).join("|");
  const navigationFontSizes = useMemo(() => resolveNavigationFontSizes(snapshot.styles), [snapshot.styles]);
  const searchResultCount = useMemo(
    () => countSearchResults(activeDocument?.content.paragraphs ?? [], searchQuery, searchCaseSensitive, searchRegex),
    [activeDocument, searchCaseSensitive, searchQuery, searchRegex],
  );

  useEffect(() => {
    localStorage.setItem("tagg-ed-spell-check", String(spellCheck));
  }, [spellCheck]);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void appWindow
      .onCloseRequested(async (event) => {
        event.preventDefault();
        if (closingWindow.current) return;
        closingWindow.current = true;
        if (await flushChanges()) {
          await appWindow.destroy();
        } else {
          closingWindow.current = false;
        }
      })
      .then((removeListener) => {
        if (disposed) removeListener();
        else unlisten = removeListener;
      })
      .catch((cause: unknown) => {
        setSaveError(messageFromError(cause, "Could not register the window close handler."));
        setSaveState("error");
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  function drainSaves(): Promise<boolean> {
    if (saveRun.current) return saveRun.current;
    saveRun.current = (async () => {
      try {
        while (pendingDocuments.current.size > 0) {
          setSaveState("saving");
          setSaveError(null);
          const next = pendingDocuments.current.entries().next().value as
            | [string, DocumentParagraph[]]
            | undefined;
          if (!next) break;
          const [documentId, paragraphs] = next;
          const updatedAt = await projectCommands.updateDocument(documentId, paragraphs);
          if (pendingDocuments.current.get(documentId) === paragraphs) {
            pendingDocuments.current.delete(documentId);
            setSnapshot((current) => ({
              ...current,
              project: { ...current.project, updatedAt },
              documents: current.documents.map((document) =>
                document.id === documentId ? { ...document, updatedAt } : document,
              ),
            }));
          }
        }
        if (saveTimer.current !== null) {
          window.clearTimeout(saveTimer.current);
          saveTimer.current = null;
        }
        if (maxSaveTimer.current !== null) {
          window.clearTimeout(maxSaveTimer.current);
          maxSaveTimer.current = null;
        }
        setSaveState("saved");
        return true;
      } catch (cause) {
        setSaveError(messageFromError(cause, "Could not save the project archive."));
        setSaveState("error");
        return false;
      } finally {
        saveRun.current = null;
      }
    })();
    return saveRun.current;
  }

  function documentChanged(documentId: string, paragraphs: DocumentParagraph[]) {
    setSnapshot((current) => ({
      ...current,
      documents: current.documents.map((document) =>
        document.id === documentId
          ? { ...document, content: { ...document.content, paragraphs } }
          : document,
      ),
    }));
    pendingDocuments.current.set(documentId, paragraphs);
    setSaveState("pending");
    setSaveError(null);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void drainSaves();
    }, SAVE_IDLE_DELAY_MS);
    if (maxSaveTimer.current === null) {
      maxSaveTimer.current = window.setTimeout(() => {
        maxSaveTimer.current = null;
        void drainSaves();
      }, SAVE_MAX_DELAY_MS);
    }
  }

  async function flushChanges() {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (maxSaveTimer.current !== null) {
      window.clearTimeout(maxSaveTimer.current);
      maxSaveTimer.current = null;
    }
    return drainSaves();
  }

  async function openDocument(documentId: string) {
    if (documentId !== activeDocumentId && !(await flushChanges())) return false;
    setOpenDocumentIds((current) =>
      current.includes(documentId) ? current : [...current, documentId],
    );
    setActiveDocumentId(documentId);
    if (documentId !== activeDocumentId) setOutline([]);
    return true;
  }

  async function closeDocument(documentId: string) {
    if (documentId === activeDocumentId && !(await flushChanges())) return;
    setOpenDocumentIds((current) => {
      const closingIndex = current.indexOf(documentId);
      const remaining = current.filter((id) => id !== documentId);
      if (documentId === activeDocumentId) {
        setActiveDocumentId(remaining[Math.min(closingIndex, remaining.length - 1)] ?? null);
        setOutline([]);
      }
      return remaining;
    });
  }

  async function addDocument() {
    const title = window.prompt("Document name", "Untitled document")?.trim();
    if (!title || !(await flushChanges())) return;
    try {
      const updated = await projectCommands.createDocument(title);
      const createdDocumentId = updated.documents.at(-1)?.id ?? null;
      setSnapshot(updated);
      if (createdDocumentId) {
        setOpenDocumentIds((current) =>
          current.includes(createdDocumentId) ? current : [...current, createdDocumentId],
        );
      }
      setActiveDocumentId(createdDocumentId);
      setOutline([]);
    } catch (cause) {
      setSaveError(messageFromError(cause, "Could not create the document."));
      setSaveState("error");
    }
  }

  function openRenameDocumentDialog() {
    if (!activeDocument) return;
    setRenameDocumentName(activeDocument.title);
    setRenameError(null);
    setRenameDialogOpen(true);
  }

  async function renameCurrentDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeDocument) return;
    const title = renameDocumentName.trim();
    if (!title) {
      setRenameError("Enter a document name.");
      return;
    }
    if (title === activeDocument.title) {
      setRenameDialogOpen(false);
      return;
    }
    setRenamingDocument(true);
    setRenameError(null);
    if (!(await flushChanges())) {
      setRenameError("Could not save pending document changes before renaming.");
      setRenamingDocument(false);
      return;
    }
    try {
      setSnapshot(await projectCommands.renameDocument(activeDocument.id, title));
      setRenameDialogOpen(false);
    } catch (cause) {
      const message = messageFromError(cause, "Could not rename the document.");
      setRenameError(message);
    } finally {
      setRenamingDocument(false);
    }
  }

  async function saveStyle(definition: StyleDefinition) {
    if (!(await flushChanges())) throw new Error("Save the current document before changing styles.");
    const updated = await projectCommands.saveStyle(editingStyle?.id ?? null, definition);
    setSnapshot(updated);
    setStyleEditorOpen(false);
  }

  async function deleteStyle() {
    if (!editingStyle || !window.confirm(`Delete the “${editingStyle.name}” style?`)) return;
    if (!(await flushChanges())) throw new Error("Save the current document before changing styles.");
    setSnapshot(await projectCommands.deleteStyle(editingStyle.id));
    setStyleEditorOpen(false);
  }

  async function moveStyle(styleId: string, direction: "up" | "down") {
    if (!(await flushChanges())) return;
    try {
      setSnapshot(await projectCommands.moveStyle(styleId, direction));
    } catch (cause) {
      setSaveError(messageFromError(cause, "Could not move the style."));
      setSaveState("error");
    }
  }

  async function closeProject() {
    if (!(await flushChanges())) return;
    await projectCommands.close();
    onClose();
  }

  async function exportRtf() {
    if (!(await flushChanges())) return;
    try {
      setExportingRtf(true);
      const result = await projectCommands.exportRtf();
      window.alert(
        `${result.count} RTF file${result.count === 1 ? "" : "s"} exported to ${result.directory}`,
      );
    } catch (cause) {
      setSaveError(messageFromError(cause, "Could not export RTF files."));
      setSaveState("error");
    } finally {
      setExportingRtf(false);
    }
  }

  async function exportStyles() {
    if (!(await flushChanges())) return;
    try {
      setExportingStyles(true);
      const result = await projectCommands.exportStyles();
      window.alert(
        `${result.count} style${result.count === 1 ? "" : "s"} exported to ${result.path}`,
      );
    } catch (cause) {
      setSaveError(messageFromError(cause, "Could not export project styles."));
      setSaveState("error");
    } finally {
      setExportingStyles(false);
    }
  }

  function positionStyleMenu(details: HTMLDetailsElement) {
    if (!details.open) return;
    window.requestAnimationFrame(() => {
      const summary = details.querySelector("summary");
      const menu = details.querySelector<HTMLElement>(".style-menu-popover");
      if (!summary || !menu || !details.open) return;
      const triggerBounds = summary.getBoundingClientRect();
      const menuHeight = menu.getBoundingClientRect().height;
      const space = 5;
      const top = triggerBounds.bottom + space + menuHeight <= window.innerHeight
        ? triggerBounds.bottom + space
        : Math.max(8, triggerBounds.top - menuHeight - space);
      menu.style.top = `${top}px`;
      menu.style.right = `${Math.max(8, window.innerWidth - triggerBounds.right)}px`;
    });
  }

  function renderStyle(style: StyleSummary) {
    const styleGroup = style.type === "paragraph" ? paragraphStyles : characterStyles;
    const stylePosition = styleGroup.findIndex((candidate) => candidate.id === style.id);
    return (
      <li className="style-card" key={style.id}>
        <button
          className="style-item"
          disabled={!activeDocument}
          onClick={() => editorRef.current?.applyStyle(style.name, style.type)}
          title={`Apply ${style.name}`}
          type="button"
        >
          <span className="item-icon style-icon" aria-hidden="true">{style.type === "paragraph" ? "¶" : "A"}</span>
          <span><strong>{style.name}</strong><small>{style.type}</small></span>
        </button>
        <details className="style-menu" onToggle={(event) => positionStyleMenu(event.currentTarget)}>
          <summary aria-label={`Open menu for ${style.name}`} title="Style menu">☰</summary>
          <div className="style-menu-popover">
            {style.type === "paragraph" && (
              <button
                disabled={!activeDocument}
                onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  editorRef.current?.assignParagraphStyleAndClearCharacterStyles(style.name);
                }}
                type="button"
              >
                Set style and clear character styles
              </button>
            )}
            <button
              disabled={stylePosition <= 0}
              onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                void moveStyle(style.id, "up");
              }}
              type="button"
            >
              Move up
            </button>
            <button
              disabled={stylePosition === -1 || stylePosition >= styleGroup.length - 1}
              onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                void moveStyle(style.id, "down");
              }}
              type="button"
            >
              Move down
            </button>
            <button
              onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                setEditingStyle(null);
                setNewStyleDefinition(createStyleBasedOn(style));
                setStyleEditorOpen(true);
              }}
              type="button"
            >
              Create new styles based on this
            </button>
            <button
              onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                setEditingStyle(style);
                setNewStyleDefinition(null);
                setStyleEditorOpen(true);
              }}
              type="button"
            >
              Edit
            </button>
          </div>
        </details>
      </li>
    );
  }

  return (
    <main className="page-shell project-shell">
      <section className="workspace project-page">
        <div className="project-page-heading">
          <div className="project-app-identity">
            <p className="eyebrow">Tagg-ed desktop</p>
            <h1>{snapshot.project.name}</h1>
          </div>
          <div className="project-file-identity" title={snapshot.path}>{snapshot.path}</div>
          <div className={`archive-save-state ${saveState}`} role={saveState === "error" ? "alert" : "status"}>
            {saveState === "saved" && "Saved to archive"}
            {saveState === "pending" && "Unsaved changes"}
            {saveState === "saving" && "Saving archive…"}
            {saveState === "error" && (saveError ?? "Save failed")}
          </div>
          <button
            aria-pressed={spellCheck}
            className={`spell-check-toggle${spellCheck ? " active" : ""}`}
            onClick={() => setSpellCheck((enabled) => !enabled)}
            type="button"
          >
            <span className="spell-check-indicator" aria-hidden="true" />
            Spell-check {spellCheck ? "on" : "off"}
          </button>
          <button
            aria-pressed={searchReplaceOpen}
            className={`search-replace-toggle${searchReplaceOpen ? " active" : ""}`}
            onClick={() => {
              if (searchReplaceOpen) closeSearch();
              else setSearchReplaceOpen(true);
            }}
            type="button"
          >
            Search and replace
          </button>
          <button
            className="rename-current-document-button"
            disabled={!activeDocument}
            onClick={openRenameDocumentDialog}
            type="button"
          >
            Rename document
          </button>
          <button
            className="project-export-button"
            disabled={exportingRtf || exportingStyles}
            onClick={() => void exportRtf()}
            title="Export every document as RTF beside the project file"
            type="button"
          >
            {exportingRtf ? "Exporting…" : "Export RTF"}
          </button>
          <button
            className="project-export-button"
            disabled={exportingRtf || exportingStyles}
            onClick={() => void exportStyles()}
            title="Export the project stylesheet into the export folder beside the project file"
            type="button"
          >
            {exportingStyles ? "Exporting…" : "Export styles"}
          </button>
          <button className="back-link" onClick={() => void closeProject()} type="button">Close project</button>
        </div>

        <div className="workspace-grid">
          <aside className="side-panel documents-panel">
            <div className="panel-heading">
              <button
                className="documents-dialog-trigger"
                onClick={() => setDocumentsDialogOpen(true)}
                title="Open a document"
                type="button"
              >
                <span aria-hidden="true" className="documents-dialog-icon">☰</span>
                Documents
              </button>
              <div className="panel-heading-actions">
                <span>{snapshot.documents.length}</span>
              </div>
            </div>
            <section className="document-outline" aria-label="Current document table of contents">
              <div className="document-outline-heading"><p className="eyebrow">Current document</p><h3>Contents</h3></div>
              {outline.length ? (
                <ol>{outline.map((entry) => (
                  <li key={`${entry.style}-${entry.paragraphIndex}`}>
                    <button onClick={() => editorRef.current?.focusParagraph(entry.paragraphIndex)} type="button">{entry.text}</button>
                  </li>
                ))}</ol>
              ) : <p className="document-outline-empty">No TOC paragraphs</p>}
            </section>
          </aside>

          <section
            className={`editor-panel${searchReplaceOpen ? " search-replace-open" : ""}`}
            aria-label="Open documents"
          >
            {searchReplaceOpen && (
              <section className="search-replace-panel" aria-label="Search and replace">
                <div className="search-controls">
                  <div className="search-control-row">
                    <div className="search-heading">
                      <strong>Search</strong>
                      <span>{searchResultCount} found</span>
                    </div>
                    <input
                      aria-label="Search the current document"
                      autoFocus
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Search this document"
                      type="search"
                      value={searchQuery}
                    />
                    <label className="case-sensitive-option">
                      <input
                        checked={searchCaseSensitive}
                        onChange={(event) => {
                          setSearchCaseSensitive(event.target.checked);
                          if (event.target.checked) setSearchRegex(false);
                        }}
                        type="checkbox"
                      />
                      <span>Case sensitive</span>
                    </label>
                    <label className="case-sensitive-option">
                      <input
                        checked={searchRegex}
                        onChange={(event) => {
                          setSearchRegex(event.target.checked);
                          if (event.target.checked) setSearchCaseSensitive(false);
                        }}
                        type="checkbox"
                      />
                      <span>Regex</span>
                    </label>
                    <div className="search-result-navigation">
                      <button
                        aria-label="Previous search result"
                        disabled={searchResultCount === 0}
                        onClick={() => editorRef.current?.goToSearchResult("previous")}
                        title="Previous result"
                        type="button"
                      >↑</button>
                      <button
                        aria-label="Next search result"
                        disabled={searchResultCount === 0}
                        onClick={() => editorRef.current?.goToSearchResult("next")}
                        title="Next result"
                        type="button"
                      >↓</button>
                    </div>
                  </div>
                  <div className="search-control-row replace-control-row">
                    <strong>Replace</strong>
                    <input
                      aria-label="Replacement text"
                      onChange={(event) => setSearchReplacement(event.target.value)}
                      placeholder="Replace with"
                      type="text"
                      value={searchReplacement}
                    />
                    <button
                      disabled={searchResultCount === 0}
                      onClick={() => editorRef.current?.replaceNextSearchResult(searchReplacement)}
                      type="button"
                    >Replace next</button>
                    <button
                      disabled={searchResultCount === 0}
                      onClick={() => editorRef.current?.goToSearchResult("next")}
                      type="button"
                    >Skip</button>
                    <button
                      disabled={searchResultCount === 0}
                      onClick={() => editorRef.current?.replaceAllSearchResults(searchReplacement)}
                      type="button"
                    >Replace all</button>
                  </div>
                </div>
                <button
                  aria-label="Close search and replace"
                  onClick={closeSearch}
                  type="button"
                >×</button>
              </section>
            )}
            <div className="document-tabs" role="tablist" aria-label="Open documents">
              {openDocuments.map((document) => (
                <div
                  className={activeDocumentId === document.id ? "document-tab active" : "document-tab"}
                  key={document.id}
                  role="presentation"
                >
                  <button
                    aria-selected={activeDocumentId === document.id}
                    onClick={() => void openDocument(document.id)}
                    role="tab"
                    type="button"
                  >
                    {document.title}
                  </button>
                  <button
                    aria-label={`Close ${document.title}`}
                    className="close-tab"
                    onClick={() => void closeDocument(document.id)}
                    type="button"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <div className="editor-surface">
              {activeDocument ? (
                <DocumentEditor
                  documentId={activeDocument.id}
                  key={`${activeDocument.id}:${styleVersion}`}
                  onChange={documentChanged}
                  onOutlineChange={(_documentId, entries) => setOutline(entries)}
                  onViewportChange={handleDocumentViewportChange}
                  paragraphs={activeDocument.content.paragraphs}
                  ref={editorRef}
                  searchCaseSensitive={searchCaseSensitive}
                  searchQuery={searchQuery}
                  searchRegex={searchRegex}
                  spellCheck={spellCheck}
                  styles={snapshot.styles}
                  title={activeDocument.title}
                />
              ) : <div className="no-document"><h3>No document open</h3></div>}
            </div>
          </section>

          <aside className="side-panel navigation-panel">
            <div className="panel-heading">
              <div><h3>Navigation</h3></div>
            </div>
            <div className="navigation-preview" aria-label="Current document overview">
              <div
                className="navigation-document"
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  event.preventDefault();
                  scrollFromNavigation(event);
                }}
                onPointerMove={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) scrollFromNavigation(event);
                }}
              >
                {activeDocument?.content.paragraphs.map((paragraph, index) => (
                  <p
                    key={index}
                    style={{
                      fontSize: `${(navigationFontSizes.get(paragraph.style) ?? 11) / 5}px`,
                      lineHeight: `${(navigationFontSizes.get(paragraph.style) ?? 11) / 5}px`,
                    }}
                  >
                    {paragraph.text.map((span, spanIndex) => (
                      <span
                        key={spanIndex}
                        style={span.style ? {
                          fontSize: `${(navigationFontSizes.get(span.style) ?? 11) / 5}px`,
                          lineHeight: `${(navigationFontSizes.get(span.style) ?? 11) / 5}px`,
                        } : undefined}
                      >
                        {span.text}
                      </span>
                    ))}
                  </p>
                ))}
                {activeDocument && (
                  <div
                    aria-hidden="true"
                    className="navigation-viewport"
                    style={{
                      height: `${documentViewport.height * 100}%`,
                      top: `${documentViewport.top * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>
          </aside>

          <aside className="side-panel styles-panel">
            <div className="panel-heading">
              <div><h3>Styles</h3></div>
              <div className="panel-heading-actions">
                <span>{snapshot.styles.length}</span>
                <button
                  aria-label="Add style"
                  className="add-style-button"
                  onClick={() => {
                    setEditingStyle(null);
                    setNewStyleDefinition(null);
                    setStyleEditorOpen(true);
                  }}
                  type="button"
                >+</button>
              </div>
            </div>
            <ul className="panel-list">
              {paragraphStyles.map(renderStyle)}
              {paragraphStyles.length > 0 && characterStyles.length > 0 && <li className="style-type-divider"><span>Character styles</span></li>}
              {characterStyles.map(renderStyle)}
            </ul>
          </aside>
        </div>

        {documentsDialogOpen && (
          <div
            className="modal-backdrop"
            onMouseDown={(event) => event.target === event.currentTarget && setDocumentsDialogOpen(false)}
          >
            <section
              aria-labelledby="documents-dialog-title"
              aria-modal="true"
              className="documents-dialog"
              role="dialog"
            >
              <header className="style-editor-header">
                <div>
                  <p className="eyebrow">Project files</p>
                  <h2 id="documents-dialog-title">Documents</h2>
                </div>
                <div className="documents-dialog-header-actions">
                  <button className="primary-button" onClick={() => void addDocument()} type="button">
                    + Add document
                  </button>
                  <button
                    aria-label="Close documents dialog"
                    className="modal-close"
                    onClick={() => setDocumentsDialogOpen(false)}
                    type="button"
                  >×</button>
                </div>
              </header>
              <div className="documents-dialog-body">
                {snapshot.documents.length > 0 ? (
                  <div className="documents-grid">
                    {snapshot.documents.map((document) => {
                      const paragraphCount = document.content.paragraphs.length;
                      return (
                        <button
                          aria-pressed={activeDocumentId === document.id}
                          className={activeDocumentId === document.id ? "document-grid-item active" : "document-grid-item"}
                          key={document.id}
                          onClick={async () => {
                            if (await openDocument(document.id)) setDocumentsDialogOpen(false);
                          }}
                          type="button"
                        >
                          <span className="document-grid-icon" aria-hidden="true">▤</span>
                          <strong>{document.title}</strong>
                          <small>
                            {paragraphCount} paragraph{paragraphCount === 1 ? "" : "s"}
                            {activeDocumentId === document.id ? " · Currently open" : ""}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                ) : <p className="state-message">This project has no documents.</p>}
              </div>
            </section>
          </div>
        )}

        {renameDialogOpen && activeDocument && (
          <div
            className="modal-backdrop"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !renamingDocument) setRenameDialogOpen(false);
            }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !renamingDocument) setRenameDialogOpen(false);
            }}
          >
            <dialog
              aria-labelledby="rename-document-title"
              aria-modal="true"
              className="rename-document-dialog"
              open
            >
              <header className="style-editor-header">
                <div>
                  <p className="eyebrow">Current document</p>
                  <h2 id="rename-document-title">Rename document</h2>
                </div>
                <button
                  aria-label="Close rename dialog"
                  className="modal-close"
                  disabled={renamingDocument}
                  onClick={() => setRenameDialogOpen(false)}
                  type="button"
                >×</button>
              </header>
              <form onSubmit={renameCurrentDocument}>
                <div className="rename-document-body">
                  {renameError && <div className="error-message editor-error" role="alert">{renameError}</div>}
                  <label htmlFor="rename-document-name">Document name</label>
                  <input
                    autoFocus
                    id="rename-document-name"
                    maxLength={120}
                    onChange={(event) => setRenameDocumentName(event.target.value)}
                    required
                    value={renameDocumentName}
                  />
                </div>
                <footer className="style-editor-footer rename-document-footer">
                  <div />
                  <div>
                    <button
                      className="secondary-button"
                      disabled={renamingDocument}
                      onClick={() => setRenameDialogOpen(false)}
                      type="button"
                    >
                      Cancel
                    </button>
                    <button className="primary-button" disabled={renamingDocument} type="submit">
                      {renamingDocument ? "Renaming…" : "Rename"}
                    </button>
                  </div>
                </footer>
              </form>
            </dialog>
          </div>
        )}

        {styleEditorOpen && (
          <StyleEditor
            availableStyles={snapshot.styles}
            initialDefinition={newStyleDefinition}
            key={editingStyle?.id ?? newStyleDefinition?.basedOn ?? "new-style"}
            onClose={() => setStyleEditorOpen(false)}
            onDelete={editingStyle ? deleteStyle : undefined}
            onSave={saveStyle}
            style={editingStyle}
          />
        )}
      </section>
    </main>
  );
}

function resolveNavigationFontSizes(styles: StyleSummary[]) {
  const byName = new Map(styles.map((style) => [style.name, style]));
  const resolved = new Map<string, number>();

  function resolve(styleName: string, visiting = new Set<string>()): number {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return 11;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const fontSize = typeof style?.definition.fontSize === "number"
      ? style.definition.fontSize
      : style?.definition.basedOn
        ? resolve(style.definition.basedOn, visiting)
        : 11;
    resolved.set(styleName, fontSize);
    return fontSize;
  }

  for (const style of styles) resolve(style.name);
  return resolved;
}

function countSearchResults(
  paragraphs: DocumentParagraph[],
  query: string,
  caseSensitive: boolean,
  regex: boolean,
) {
  const searchSource = regex ? query : query.trim();
  if (!searchSource) return 0;
  let pattern: RegExp;
  try {
    const escapedQuery = regex ? searchSource : searchSource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(escapedQuery, caseSensitive ? "gu" : "giu");
  } catch {
    return 0;
  }
  return paragraphs.reduce(
    (count, paragraph) => count + Array.from(
      paragraph.text.map((span) => span.text).join("").matchAll(pattern),
    ).filter((match) => match[0].length > 0).length,
    0,
  );
}
