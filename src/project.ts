import { invoke } from "@tauri-apps/api/core";

import { StyleDefinition } from "./StyleEditor";

export interface DocumentSpan {
  text: string;
  style?: string;
}

export interface DocumentParagraph {
  style: string;
  text: DocumentSpan[];
}

export interface ProjectDocument {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  content: {
    title: string;
    styleSheet: string;
    paragraphs: DocumentParagraph[];
  };
}

export interface StyleSummary {
  id: string;
  name: string;
  type: "paragraph" | "character";
  sortOrder: number;
  definition: StyleDefinition;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSnapshot {
  path: string;
  project: {
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
  };
  documents: ProjectDocument[];
  styles: StyleSummary[];
}

export interface HistoryEntry {
  path: string;
  name: string;
  lastOpenedAt: string;
  documentCount: number;
  styleCount: number;
  bytes: number;
}

export interface RtfExportResult {
  count: number;
  directory: string;
  files: string[];
}

export interface StyleExportResult {
  count: number;
  path: string;
}

export interface StyleImportSelection {
  count: number;
  path: string;
}

export const projectCommands = {
  history: () => invoke<HistoryEntry[]>("get_history"),
  open: () => invoke<ProjectSnapshot | null>("open_project"),
  openHistory: (path: string) => invoke<ProjectSnapshot>("open_history_project", { path }),
  selectStyleFile: () => invoke<StyleImportSelection | null>("select_style_file"),
  create: (name: string, importedStylesPath: string | null) =>
    invoke<ProjectSnapshot | null>("create_project", { name, importedStylesPath }),
  close: () => invoke<void>("close_project"),
  createDocument: (title: string) => invoke<ProjectSnapshot>("create_document", { title }),
  renameDocument: (documentId: string, title: string) =>
    invoke<ProjectSnapshot>("rename_document", { documentId, title }),
  updateDocument: (documentId: string, paragraphs: DocumentParagraph[]) =>
    invoke<string>("update_document", { documentId, paragraphs }),
  saveStyle: (styleId: string | null, definition: StyleDefinition) =>
    invoke<ProjectSnapshot>("save_style", { styleId, definition }),
  deleteStyle: (styleId: string) => invoke<ProjectSnapshot>("delete_style", { styleId }),
  moveStyle: (styleId: string, direction: "up" | "down") =>
    invoke<ProjectSnapshot>("move_style", { styleId, direction }),
  exportRtf: () => invoke<RtfExportResult>("export_rtf"),
  exportStyles: () => invoke<StyleExportResult>("export_styles"),
};

export function messageFromError(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : typeof cause === "string" ? cause : fallback;
}
