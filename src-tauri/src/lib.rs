use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use chrono::Utc;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const FORMAT_NAME: &str = "tagg-ed-project";
const FORMAT_VERSION: u32 = 1;
const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_METADATA_BYTES: u64 = 8 * 1024 * 1024;
const MAX_DOCUMENT_BYTES: u64 = 16 * 1024 * 1024;

struct AppState {
    project: Mutex<Option<OpenProject>>,
    history: Mutex<Vec<HistoryEntry>>,
    history_path: PathBuf,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryEntry {
    path: String,
    name: String,
    last_opened_at: String,
    #[serde(default)]
    document_count: usize,
    #[serde(default)]
    style_count: usize,
    #[serde(default)]
    bytes: u64,
}

#[derive(Serialize, Deserialize)]
struct HistoryFile {
    version: u32,
    projects: Vec<HistoryEntry>,
}

#[derive(Clone)]
struct OpenProject {
    path: PathBuf,
    bundle: ProjectBundle,
}

#[derive(Clone)]
struct ProjectBundle {
    project: ProjectMetadata,
    documents: Vec<ProjectDocument>,
    styles: Vec<StyleSummary>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectMetadata {
    id: String,
    name: String,
    created_at: String,
    updated_at: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentSummary {
    id: String,
    title: String,
    created_at: String,
    updated_at: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectDocument {
    #[serde(flatten)]
    summary: DocumentSummary,
    content: DocumentContent,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentContent {
    title: String,
    style_sheet: String,
    #[serde(default)]
    paragraphs: Vec<DocumentParagraph>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

#[derive(Clone, Serialize, Deserialize)]
struct DocumentParagraph {
    style: String,
    text: Vec<DocumentSpan>,
}

#[derive(Clone, Serialize, Deserialize)]
struct DocumentSpan {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    style: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StyleSummary {
    id: String,
    name: String,
    r#type: String,
    #[serde(default)]
    sort_order: usize,
    definition: Value,
    created_at: String,
    updated_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    version: u32,
    project: ProjectMetadata,
    styles: String,
    documents: Vec<ManifestDocument>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WrittenManifest<'a> {
    format: &'static str,
    version: u32,
    exported_at: String,
    project: &'a ProjectMetadata,
    styles: &'static str,
    documents: Vec<WrittenManifestDocument<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestDocument {
    #[serde(flatten)]
    summary: DocumentSummary,
    file: String,
}

#[derive(Serialize)]
struct WrittenManifestDocument<'a> {
    #[serde(flatten)]
    summary: &'a DocumentSummary,
    file: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSnapshot {
    path: String,
    project: ProjectMetadata,
    documents: Vec<ProjectDocument>,
    styles: Vec<StyleSummary>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RtfExportResult {
    count: usize,
    directory: String,
    files: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StyleExportResult {
    count: usize,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StyleImportSelection {
    count: usize,
    path: String,
}

impl OpenProject {
    fn snapshot(&self) -> ProjectSnapshot {
        ProjectSnapshot {
            path: self.path.to_string_lossy().into_owned(),
            project: self.bundle.project.clone(),
            documents: self.bundle.documents.clone(),
            styles: self.bundle.styles.clone(),
        }
    }
}

#[tauri::command]
async fn open_project(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ProjectSnapshot>, String> {
    let selected = app
        .dialog()
        .file()
        .add_filter("Tagg-ed project", &["tagg-ed", "zip"])
        .blocking_pick_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|error| error.to_string())?;
    let bundle = read_archive(&path)?;
    record_history(&state, &path, &bundle)?;
    let open = OpenProject { path, bundle };
    let snapshot = open.snapshot();
    *state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())? = Some(open);
    Ok(Some(snapshot))
}

#[tauri::command]
fn get_history(state: State<'_, AppState>) -> Result<Vec<HistoryEntry>, String> {
    Ok(state
        .history
        .lock()
        .map_err(|_| "Project history is unavailable.".to_owned())?
        .clone())
}

#[tauri::command]
fn open_history_project(
    state: State<'_, AppState>,
    path: String,
) -> Result<ProjectSnapshot, String> {
    let is_known = state
        .history
        .lock()
        .map_err(|_| "Project history is unavailable.".to_owned())?
        .iter()
        .any(|entry| entry.path == path);
    if !is_known {
        return Err("That project is not in the application history.".to_owned());
    }
    let path = PathBuf::from(path);
    let bundle = read_archive(&path)?;
    record_history(&state, &path, &bundle)?;
    let open = OpenProject { path, bundle };
    let snapshot = open.snapshot();
    *state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())? = Some(open);
    Ok(snapshot)
}

#[tauri::command]
async fn create_project(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    imported_styles_path: Option<String>,
) -> Result<Option<ProjectSnapshot>, String> {
    let name = validate_name(&name, "Project name")?;
    let imported_styles = imported_styles_path
        .as_deref()
        .map(Path::new)
        .map(read_styles_file)
        .transpose()?;
    let selected = app
        .dialog()
        .file()
        .add_filter("Tagg-ed project", &["tagg-ed"])
        .set_file_name(format!("{}.tagg-ed", safe_file_name(&name)))
        .blocking_save_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let mut path = selected.into_path().map_err(|error| error.to_string())?;
    if path.extension().and_then(|value| value.to_str()) != Some("tagg-ed") {
        path.set_extension("tagg-ed");
    }

    let now = Utc::now().to_rfc3339();
    let styles = imported_styles.unwrap_or_else(|| vec![base_style(&now)]);
    let initial_paragraph_style = styles
        .iter()
        .find(|style| style.r#type == "paragraph")
        .map(|style| style.name.clone())
        .ok_or_else(|| "The project must contain at least one paragraph style.".to_owned())?;
    let document = ProjectDocument {
        summary: DocumentSummary {
            id: Uuid::new_v4().to_string(),
            title: "Untitled document".to_owned(),
            created_at: now.clone(),
            updated_at: now.clone(),
        },
        content: DocumentContent {
            title: "Untitled document".to_owned(),
            style_sheet: "styles.json".to_owned(),
            paragraphs: vec![DocumentParagraph {
                style: initial_paragraph_style,
                text: vec![DocumentSpan {
                    text: String::new(),
                    style: None,
                }],
            }],
            extra: Map::new(),
        },
    };
    let bundle = ProjectBundle {
        project: ProjectMetadata {
            id: Uuid::new_v4().to_string(),
            name,
            created_at: now.clone(),
            updated_at: now,
        },
        documents: vec![document],
        styles,
    };
    write_archive(&path, &bundle)?;
    record_history(&state, &path, &bundle)?;
    let open = OpenProject { path, bundle };
    let snapshot = open.snapshot();
    *state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())? = Some(open);
    Ok(Some(snapshot))
}

#[tauri::command]
async fn select_style_file(app: AppHandle) -> Result<Option<StyleImportSelection>, String> {
    let selected = app
        .dialog()
        .file()
        .add_filter("Tagg-ed styles", &["json"])
        .blocking_pick_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|error| error.to_string())?;
    let styles = read_styles_file(&path)?;
    Ok(Some(StyleImportSelection {
        count: styles.len(),
        path: path.to_string_lossy().into_owned(),
    }))
}

#[tauri::command]
fn close_project(state: State<'_, AppState>) -> Result<(), String> {
    *state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())? = None;
    Ok(())
}

#[tauri::command]
fn create_document(state: State<'_, AppState>, title: String) -> Result<ProjectSnapshot, String> {
    let title = validate_name(&title, "Document name")?;
    mutate_project(&state, |bundle| {
        let paragraph_style = bundle
            .styles
            .iter()
            .find(|style| style.r#type == "paragraph")
            .map(|style| style.name.clone())
            .ok_or_else(|| "Create a paragraph style before adding a document.".to_owned())?;
        let now = Utc::now().to_rfc3339();
        bundle.documents.push(ProjectDocument {
            summary: DocumentSummary {
                id: Uuid::new_v4().to_string(),
                title: title.clone(),
                created_at: now.clone(),
                updated_at: now,
            },
            content: DocumentContent {
                title,
                style_sheet: "styles.json".to_owned(),
                paragraphs: vec![DocumentParagraph {
                    style: paragraph_style,
                    text: vec![DocumentSpan {
                        text: String::new(),
                        style: None,
                    }],
                }],
                extra: Map::new(),
            },
        });
        Ok(())
    })
}

#[tauri::command]
fn rename_document(
    state: State<'_, AppState>,
    document_id: String,
    title: String,
) -> Result<ProjectSnapshot, String> {
    let title = validate_name(&title, "Document name")?;
    mutate_project(&state, |bundle| {
        let document = bundle
            .documents
            .iter_mut()
            .find(|document| document.summary.id == document_id)
            .ok_or_else(|| "Document not found.".to_owned())?;
        document.summary.title = title.clone();
        document.summary.updated_at = Utc::now().to_rfc3339();
        document.content.title = title;
        Ok(())
    })
}

#[tauri::command]
fn update_document(
    state: State<'_, AppState>,
    document_id: String,
    paragraphs: Vec<DocumentParagraph>,
) -> Result<String, String> {
    let mut guard = state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())?;
    let current = guard
        .as_ref()
        .ok_or_else(|| "No project is open.".to_owned())?;
    let mut updated = current.clone();
    validate_paragraphs(&updated.bundle, &paragraphs)?;
    let document = updated
        .bundle
        .documents
        .iter_mut()
        .find(|document| document.summary.id == document_id)
        .ok_or_else(|| "Document not found.".to_owned())?;
    let timestamp = Utc::now().to_rfc3339();
    document.content.paragraphs = paragraphs;
    document.summary.updated_at = timestamp.clone();
    updated.bundle.project.updated_at = timestamp.clone();
    write_archive(&updated.path, &updated.bundle)?;
    refresh_history_cache(&state, &updated.path, &updated.bundle);
    *guard = Some(updated);
    Ok(timestamp)
}

#[tauri::command]
fn save_style(
    state: State<'_, AppState>,
    style_id: Option<String>,
    definition: Value,
) -> Result<ProjectSnapshot, String> {
    let (name, style_type) = validate_style_definition(&definition)?;
    mutate_project(&state, |bundle| {
        if bundle.styles.iter().any(|style| {
            style.id != style_id.as_deref().unwrap_or_default()
                && style.name.eq_ignore_ascii_case(&name)
        }) {
            return Err("A style with that name already exists.".to_owned());
        }
        let now = Utc::now().to_rfc3339();
        if let Some(style_id) = style_id {
            let style = bundle
                .styles
                .iter_mut()
                .find(|style| style.id == style_id)
                .ok_or_else(|| "Style not found.".to_owned())?;
            if style.r#type != style_type {
                return Err("A style's type cannot be changed.".to_owned());
            }
            let previous_name = style.name.clone();
            style.name = name.clone();
            style.definition = definition;
            style.updated_at = now;
            if previous_name != name {
                rename_style_references(bundle, &previous_name, &name);
            }
        } else {
            let sort_order = bundle
                .styles
                .iter()
                .filter(|style| style.r#type == style_type)
                .count();
            bundle.styles.push(StyleSummary {
                id: Uuid::new_v4().to_string(),
                name,
                r#type: style_type,
                sort_order,
                definition,
                created_at: now.clone(),
                updated_at: now,
            });
        }
        normalize_style_order(&mut bundle.styles);
        Ok(())
    })
}

#[tauri::command]
fn delete_style(state: State<'_, AppState>, style_id: String) -> Result<ProjectSnapshot, String> {
    mutate_project(&state, |bundle| {
        let style = bundle
            .styles
            .iter()
            .find(|style| style.id == style_id)
            .ok_or_else(|| "Style not found.".to_owned())?;
        if style_is_referenced(bundle, &style.id, &style.name) {
            return Err("This style is still referenced and cannot be deleted.".to_owned());
        }
        bundle.styles.retain(|style| style.id != style_id);
        normalize_style_order(&mut bundle.styles);
        Ok(())
    })
}

#[tauri::command]
fn move_style(
    state: State<'_, AppState>,
    style_id: String,
    direction: String,
) -> Result<ProjectSnapshot, String> {
    mutate_project(&state, |bundle| {
        normalize_style_order(&mut bundle.styles);
        let style_index = bundle
            .styles
            .iter()
            .position(|style| style.id == style_id)
            .ok_or_else(|| "Style not found.".to_owned())?;
        let style_type = bundle.styles[style_index].r#type.clone();
        let group_indices: Vec<usize> = bundle
            .styles
            .iter()
            .enumerate()
            .filter_map(|(index, style)| (style.r#type == style_type).then_some(index))
            .collect();
        let group_position = group_indices
            .iter()
            .position(|index| *index == style_index)
            .ok_or_else(|| "Style order is unavailable.".to_owned())?;
        let target_position = match direction.as_str() {
            "up" => group_position.checked_sub(1),
            "down" if group_position + 1 < group_indices.len() => Some(group_position + 1),
            "down" => None,
            _ => return Err("Style direction must be up or down.".to_owned()),
        };
        let Some(target_position) = target_position else {
            return Ok(());
        };
        let target_index = group_indices[target_position];
        let target_order = bundle.styles[target_index].sort_order;
        bundle.styles[target_index].sort_order = bundle.styles[style_index].sort_order;
        bundle.styles[style_index].sort_order = target_order;
        normalize_style_order(&mut bundle.styles);
        Ok(())
    })
}

#[tauri::command]
fn export_rtf(state: State<'_, AppState>) -> Result<RtfExportResult, String> {
    let guard = state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())?;
    let current = guard
        .as_ref()
        .ok_or_else(|| "No project is open.".to_owned())?;
    let parent = current
        .path
        .parent()
        .ok_or_else(|| "The project path has no parent directory.".to_owned())?;
    let export_directory = parent.join("export");
    fs::create_dir_all(&export_directory)
        .map_err(|error| format!("Could not create the RTF export directory: {error}"))?;

    let mut files = Vec::with_capacity(current.bundle.documents.len());
    for document in &current.bundle.documents {
        let short_id: String = document.summary.id.chars().take(8).collect();
        let file_name = format!(
            "{}--{}.rtf",
            safe_file_name(&document.summary.title),
            short_id
        );
        let rtf = create_rtf_document(&document.content.paragraphs, &current.bundle.styles);
        write_text_file(&export_directory.join(&file_name), &rtf, "RTF")?;
        files.push(file_name);
    }

    Ok(RtfExportResult {
        count: files.len(),
        directory: export_directory.to_string_lossy().into_owned(),
        files,
    })
}

#[tauri::command]
fn export_styles(state: State<'_, AppState>) -> Result<StyleExportResult, String> {
    let guard = state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())?;
    let current = guard
        .as_ref()
        .ok_or_else(|| "No project is open.".to_owned())?;
    let parent = current
        .path
        .parent()
        .ok_or_else(|| "The project path has no parent directory.".to_owned())?;
    let export_directory = parent.join("export");
    fs::create_dir_all(&export_directory)
        .map_err(|error| format!("Could not create the style export directory: {error}"))?;

    let file_name = format!(
        "{}--styles.json",
        safe_file_name(&current.bundle.project.name)
    );
    let path = export_directory.join(file_name);
    let mut contents = serde_json::to_string_pretty(&current.bundle.styles)
        .map_err(|error| format!("Could not serialize project styles: {error}"))?;
    contents.push('\n');
    write_text_file(&path, &contents, "style")?;

    Ok(StyleExportResult {
        count: current.bundle.styles.len(),
        path: path.to_string_lossy().into_owned(),
    })
}

fn mutate_project<F>(state: &State<'_, AppState>, mutate: F) -> Result<ProjectSnapshot, String>
where
    F: FnOnce(&mut ProjectBundle) -> Result<(), String>,
{
    let mut guard = state
        .project
        .lock()
        .map_err(|_| "Project state is unavailable.".to_owned())?;
    let current = guard
        .as_ref()
        .ok_or_else(|| "No project is open.".to_owned())?;
    let mut updated = current.clone();
    mutate(&mut updated.bundle)?;
    updated.bundle.project.updated_at = Utc::now().to_rfc3339();
    write_archive(&updated.path, &updated.bundle)?;
    refresh_history_cache(state, &updated.path, &updated.bundle);
    let snapshot = updated.snapshot();
    *guard = Some(updated);
    Ok(snapshot)
}

fn read_archive(path: &Path) -> Result<ProjectBundle, String> {
    let metadata =
        std::fs::metadata(path).map_err(|error| format!("Could not read project: {error}"))?;
    if metadata.len() > MAX_ARCHIVE_BYTES {
        return Err("The project archive is larger than 128 MiB.".to_owned());
    }
    let file = File::open(path).map_err(|error| format!("Could not open project: {error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("Invalid project archive: {error}"))?;
    let manifest: Manifest = read_json_entry(&mut archive, "manifest.json", MAX_METADATA_BYTES)?;
    if manifest.format != FORMAT_NAME || manifest.version != FORMAT_VERSION {
        return Err(format!(
            "Unsupported project format {} version {}.",
            manifest.format, manifest.version
        ));
    }
    if manifest.styles != "styles.json" {
        return Err("The project references an unsupported styles file.".to_owned());
    }
    let mut styles: Vec<StyleSummary> =
        read_json_entry(&mut archive, "styles.json", MAX_METADATA_BYTES)?;
    normalize_style_order(&mut styles);
    let mut seen = HashSet::new();
    let mut documents = Vec::with_capacity(manifest.documents.len());
    for entry in manifest.documents {
        let expected = format!("documents/{}.json", entry.summary.id);
        if entry.file != expected || !seen.insert(entry.summary.id.clone()) {
            return Err("The project manifest contains an invalid document entry.".to_owned());
        }
        let mut document: ProjectDocument =
            read_json_entry(&mut archive, &entry.file, MAX_DOCUMENT_BYTES)?;
        if document.summary.id != entry.summary.id {
            return Err("A document ID does not match the project manifest.".to_owned());
        }
        document.summary = entry.summary;
        document.content.title = document.summary.title.clone();
        documents.push(document);
    }
    let bundle = ProjectBundle {
        project: manifest.project,
        documents,
        styles,
    };
    for document in &bundle.documents {
        validate_paragraphs(&bundle, &document.content.paragraphs)?;
    }
    Ok(bundle)
}

fn read_json_entry<T: DeserializeOwned>(
    archive: &mut ZipArchive<File>,
    name: &str,
    max_bytes: u64,
) -> Result<T, String> {
    let mut entry = archive
        .by_name(name)
        .map_err(|_| format!("Project is missing {name}."))?;
    if entry.size() > max_bytes {
        return Err(format!("Project entry {name} is too large."));
    }
    let mut contents = String::new();
    entry
        .read_to_string(&mut contents)
        .map_err(|error| format!("Could not read {name}: {error}"))?;
    serde_json::from_str(&contents).map_err(|error| format!("Invalid JSON in {name}: {error}"))
}

fn write_archive(path: &Path, bundle: &ProjectBundle) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "The project path has no parent directory.".to_owned())?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| format!("Could not create a temporary project file: {error}"))?;
    {
        let mut archive = ZipWriter::new(temporary.as_file_mut());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let manifest = WrittenManifest {
            format: FORMAT_NAME,
            version: FORMAT_VERSION,
            exported_at: Utc::now().to_rfc3339(),
            project: &bundle.project,
            styles: "styles.json",
            documents: bundle
                .documents
                .iter()
                .map(|document| WrittenManifestDocument {
                    summary: &document.summary,
                    file: format!("documents/{}.json", document.summary.id),
                })
                .collect(),
        };
        write_json_entry(&mut archive, "manifest.json", &manifest, options)?;
        write_json_entry(&mut archive, "styles.json", &bundle.styles, options)?;
        for document in &bundle.documents {
            write_json_entry(
                &mut archive,
                &format!("documents/{}.json", document.summary.id),
                document,
                options,
            )?;
        }
        archive
            .finish()
            .map_err(|error| format!("Could not finish project archive: {error}"))?;
    }
    temporary
        .as_file_mut()
        .sync_all()
        .map_err(|error| format!("Could not flush project archive: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Could not replace project archive: {}", error.error))?;
    Ok(())
}

fn write_json_entry<W: Write + std::io::Seek, T: Serialize>(
    archive: &mut ZipWriter<W>,
    name: &str,
    value: &T,
    options: SimpleFileOptions,
) -> Result<(), String> {
    archive
        .start_file(name, options)
        .map_err(|error| format!("Could not add {name}: {error}"))?;
    serde_json::to_writer_pretty(&mut *archive, value)
        .map_err(|error| format!("Could not serialize {name}: {error}"))?;
    archive
        .write_all(b"\n")
        .map_err(|error| format!("Could not write {name}: {error}"))
}

fn read_styles_file(path: &Path) -> Result<Vec<StyleSummary>, String> {
    let metadata = fs::metadata(path)
        .map_err(|error| format!("Could not read the selected style file: {error}"))?;
    if metadata.len() > MAX_METADATA_BYTES {
        return Err("The selected style file is larger than 8 MiB.".to_owned());
    }
    let file = File::open(path)
        .map_err(|error| format!("Could not open the selected style file: {error}"))?;
    let mut styles: Vec<StyleSummary> = serde_json::from_reader(file).map_err(|error| {
        format!("The selected file does not contain valid Tagg-ed styles: {error}")
    })?;
    validate_imported_styles(&styles)?;
    normalize_style_order(&mut styles);
    Ok(styles)
}

fn normalize_style_order(styles: &mut [StyleSummary]) {
    styles.sort_by(|first, second| {
        style_type_rank(&first.r#type)
            .cmp(&style_type_rank(&second.r#type))
            .then(first.sort_order.cmp(&second.sort_order))
    });
    let mut paragraph_order = 0;
    let mut character_order = 0;
    for style in styles {
        let order = if style.r#type == "paragraph" {
            &mut paragraph_order
        } else {
            &mut character_order
        };
        style.sort_order = *order;
        *order += 1;
    }
}

fn style_type_rank(style_type: &str) -> u8 {
    if style_type == "paragraph" {
        0
    } else {
        1
    }
}

fn validate_imported_styles(styles: &[StyleSummary]) -> Result<(), String> {
    if styles.is_empty() {
        return Err("The selected style file contains no styles.".to_owned());
    }

    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for style in styles {
        if style.id.trim().is_empty() || !ids.insert(style.id.as_str()) {
            return Err(
                "The selected style file contains an invalid or duplicate style ID.".to_owned(),
            );
        }
        let (definition_name, definition_type) = validate_style_definition(&style.definition)?;
        if style.name != definition_name || style.r#type != definition_type {
            return Err(format!(
                "Style metadata does not match the definition for {}.",
                style.name
            ));
        }
        if !names.insert(style.name.to_lowercase()) {
            return Err(format!("The style name {} is duplicated.", style.name));
        }
    }

    let style_types: HashMap<&str, &str> = styles
        .iter()
        .map(|style| (style.name.as_str(), style.r#type.as_str()))
        .collect();
    for style in styles {
        if let Some(parent) = style.definition.get("basedOn").and_then(Value::as_str) {
            if style_types.get(parent) != Some(&style.r#type.as_str()) {
                return Err(format!(
                    "Style {} is based on an unknown or incompatible style.",
                    style.name
                ));
            }
        }
        if let Some(next_style) = style.definition.get("nextStyle").and_then(Value::as_str) {
            if style.r#type != "paragraph" || style_types.get(next_style) != Some(&"paragraph") {
                return Err(format!("Style {} has an invalid next style.", style.name));
            }
        }
    }

    if !styles.iter().any(|style| style.r#type == "paragraph") {
        return Err(
            "The selected style file must contain at least one paragraph style.".to_owned(),
        );
    }
    Ok(())
}

fn validate_name(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 120 {
        return Err(format!("{label} must contain 1–120 characters."));
    }
    Ok(trimmed.to_owned())
}

fn validate_style_definition(definition: &Value) -> Result<(String, String), String> {
    let object = definition
        .as_object()
        .ok_or_else(|| "Invalid style definition.".to_owned())?;
    let name = validate_name(
        object
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default(),
        "Style name",
    )?;
    let style_type = object
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if style_type != "paragraph" && style_type != "character" {
        return Err("Style type must be paragraph or character.".to_owned());
    }
    Ok((name, style_type.to_owned()))
}

fn validate_paragraphs(
    bundle: &ProjectBundle,
    paragraphs: &[DocumentParagraph],
) -> Result<(), String> {
    let style_types: HashMap<&str, &str> = bundle
        .styles
        .iter()
        .map(|style| (style.name.as_str(), style.r#type.as_str()))
        .collect();
    for paragraph in paragraphs {
        if style_types.get(paragraph.style.as_str()) != Some(&"paragraph") {
            return Err(format!("Unknown paragraph style: {}.", paragraph.style));
        }
        for span in &paragraph.text {
            if let Some(style) = &span.style {
                if style_types.get(style.as_str()) != Some(&"character") {
                    return Err(format!("Unknown character style: {style}."));
                }
            }
        }
    }
    Ok(())
}

fn rename_style_references(bundle: &mut ProjectBundle, previous: &str, replacement: &str) {
    for style in &mut bundle.styles {
        if let Some(definition) = style.definition.as_object_mut() {
            for field in ["basedOn", "nextStyle"] {
                if definition.get(field).and_then(Value::as_str) == Some(previous) {
                    definition.insert(field.to_owned(), Value::String(replacement.to_owned()));
                }
            }
        }
    }
    for document in &mut bundle.documents {
        for paragraph in &mut document.content.paragraphs {
            if paragraph.style == previous {
                paragraph.style = replacement.to_owned();
            }
            for span in &mut paragraph.text {
                if span.style.as_deref() == Some(previous) {
                    span.style = Some(replacement.to_owned());
                }
            }
        }
    }
}

fn style_is_referenced(bundle: &ProjectBundle, excluded_id: &str, name: &str) -> bool {
    bundle.styles.iter().any(|style| {
        style.id != excluded_id && {
            style.definition.get("basedOn").and_then(Value::as_str) == Some(name)
                || style.definition.get("nextStyle").and_then(Value::as_str) == Some(name)
        }
    }) || bundle.documents.iter().any(|document| {
        document.content.paragraphs.iter().any(|paragraph| {
            paragraph.style == name
                || paragraph
                    .text
                    .iter()
                    .any(|span| span.style.as_deref() == Some(name))
        })
    })
}

fn base_style(timestamp: &str) -> StyleSummary {
    StyleSummary {
        id: Uuid::new_v4().to_string(),
        name: "base".to_owned(),
        r#type: "paragraph".to_owned(),
        sort_order: 0,
        definition: json!({
            "name": "base",
            "type": "paragraph",
            "basedOn": null,
            "fontFamily": "sans-serif",
            "fontSize": 11,
            "bold": false,
            "underline": false,
            "nextStyle": "base",
            "justification": "left",
            "leftIndent": 0,
            "rightIndent": 0,
            "firstLineIndent": 0,
            "bullet": false,
            "numbering": false,
            "toc": false,
            "spaceBefore": 0,
            "spaceAfter": 0
        }),
        created_at: timestamp.to_owned(),
        updated_at: timestamp.to_owned(),
    }
}

fn safe_file_name(value: &str) -> String {
    let result: String = value
        .chars()
        .map(|character| {
            if character.is_alphanumeric() || "._-".contains(character) {
                character
            } else {
                '-'
            }
        })
        .take(80)
        .collect();
    let trimmed = result.trim_matches('-');
    if trimmed.is_empty() {
        "project".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn create_rtf_document(paragraphs: &[DocumentParagraph], styles: &[StyleSummary]) -> String {
    let style_numbers: HashMap<&str, usize> = styles
        .iter()
        .enumerate()
        .map(|(index, style)| (style.name.as_str(), index + 1))
        .collect();
    let stylesheet: String = styles
        .iter()
        .map(|style| {
            let number = style_numbers[style.name.as_str()];
            let kind = if style.r#type == "paragraph" {
                format!("\\s{number}")
            } else {
                format!("\\cs{number}")
            };
            let based_on = style
                .definition
                .get("basedOn")
                .and_then(Value::as_str)
                .and_then(|name| style_numbers.get(name))
                .map(|number| format!("\\sbasedon{number}"))
                .unwrap_or_default();
            let next_style = if style.r#type == "paragraph" {
                style
                    .definition
                    .get("nextStyle")
                    .and_then(Value::as_str)
                    .and_then(|name| style_numbers.get(name))
                    .map(|number| format!("\\snext{number}"))
                    .unwrap_or_default()
            } else {
                String::new()
            };
            format!(
                "{{{kind}{based_on}{next_style} {};}}",
                escape_rtf_style_name(&style.name)
            )
        })
        .collect();
    let content: String = paragraphs
        .iter()
        .map(|paragraph| {
            let paragraph_style = style_numbers
                .get(paragraph.style.as_str())
                .map(|number| format!("\\s{number}"))
                .unwrap_or_default();
            let text: String = paragraph
                .text
                .iter()
                .map(|span| {
                    let escaped = escape_rtf(&span.text);
                    span.style
                        .as_deref()
                        .and_then(|name| style_numbers.get(name))
                        .map(|number| format!("{{\\cs{number} {escaped}}}"))
                        .unwrap_or(escaped)
                })
                .collect();
            format!("\\pard{paragraph_style} {text}\\par\n")
        })
        .collect();
    format!(
        "{{\\rtf1\\ansi\\deff0\\uc1{{\\fonttbl{{\\f0 Arial;}}}}{{\\stylesheet{stylesheet}}}\n{content}}}"
    )
}

fn escape_rtf(value: &str) -> String {
    let mut result = String::new();
    for character in value.chars() {
        match character {
            '\\' | '{' | '}' => {
                result.push('\\');
                result.push(character);
            }
            '\t' => result.push_str("\\tab "),
            '\n' => result.push_str("\\line "),
            character if character.is_ascii() => result.push(character),
            character => {
                let mut encoded = [0_u16; 2];
                for unit in character.encode_utf16(&mut encoded) {
                    result.push_str(&format!("\\u{}?", *unit as i16));
                }
            }
        }
    }
    result
}

fn escape_rtf_style_name(value: &str) -> String {
    escape_rtf(value).replace(';', "\\u59?")
}

fn write_text_file(path: &Path, contents: &str, kind: &str) -> Result<(), String> {
    let directory = path
        .parent()
        .ok_or_else(|| format!("The {kind} export path has no parent directory."))?;
    let mut temporary = NamedTempFile::new_in(directory)
        .map_err(|error| format!("Could not create a temporary {kind} file: {error}"))?;
    temporary
        .write_all(contents.as_bytes())
        .map_err(|error| format!("Could not write {kind} file: {error}"))?;
    temporary
        .as_file_mut()
        .sync_all()
        .map_err(|error| format!("Could not flush {kind} file: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Could not replace {kind} file: {}", error.error))?;
    Ok(())
}

fn read_history(path: &Path) -> Result<Vec<HistoryEntry>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let metadata =
        fs::metadata(path).map_err(|error| format!("Could not read project history: {error}"))?;
    if metadata.len() > 1024 * 1024 {
        return Err("Project history is larger than 1 MiB.".to_owned());
    }
    let file =
        File::open(path).map_err(|error| format!("Could not open project history: {error}"))?;
    let history: HistoryFile = serde_json::from_reader(file)
        .map_err(|error| format!("Invalid project history: {error}"))?;
    if history.version != 1 {
        return Err(format!(
            "Unsupported project history version {}.",
            history.version
        ));
    }
    Ok(history.projects)
}

fn record_history(state: &AppState, path: &Path, bundle: &ProjectBundle) -> Result<(), String> {
    let normalized_path = normalized_project_path(path);
    let mut guard = state
        .history
        .lock()
        .map_err(|_| "Project history is unavailable.".to_owned())?;
    let mut projects = guard.clone();
    projects.retain(|entry| entry.path != normalized_path);
    projects.insert(0, history_entry(path, bundle, Utc::now().to_rfc3339()));
    projects.truncate(100);
    write_history(&state.history_path, &projects)?;
    *guard = projects;
    Ok(())
}

fn refresh_history_cache(state: &AppState, path: &Path, bundle: &ProjectBundle) {
    if let Err(error) = update_history_cache(state, path, bundle) {
        eprintln!("{error}");
    }
}

fn update_history_cache(
    state: &AppState,
    path: &Path,
    bundle: &ProjectBundle,
) -> Result<(), String> {
    let normalized_path = normalized_project_path(path);
    let mut guard = state
        .history
        .lock()
        .map_err(|_| "Project history is unavailable.".to_owned())?;
    let mut projects = guard.clone();
    if let Some(entry) = projects
        .iter_mut()
        .find(|entry| entry.path == normalized_path)
    {
        entry.name = bundle.project.name.clone();
        entry.document_count = bundle.documents.len();
        entry.style_count = bundle.styles.len();
        entry.bytes = project_bytes(path);
    } else {
        projects.insert(0, history_entry(path, bundle, Utc::now().to_rfc3339()));
        projects.truncate(100);
    }
    write_history(&state.history_path, &projects)?;
    *guard = projects;
    Ok(())
}

fn history_entry(path: &Path, bundle: &ProjectBundle, last_opened_at: String) -> HistoryEntry {
    HistoryEntry {
        path: normalized_project_path(path),
        name: bundle.project.name.clone(),
        last_opened_at,
        document_count: bundle.documents.len(),
        style_count: bundle.styles.len(),
        bytes: project_bytes(path),
    }
}

fn normalized_project_path(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn project_bytes(path: &Path) -> u64 {
    fs::metadata(path)
        .map(|metadata| metadata.len())
        .unwrap_or(0)
}

fn write_history(path: &Path, projects: &[HistoryEntry]) -> Result<(), String> {
    let directory = path
        .parent()
        .ok_or_else(|| "The project history path has no parent directory.".to_owned())?;
    fs::create_dir_all(directory)
        .map_err(|error| format!("Could not create the project history directory: {error}"))?;
    let mut temporary = NamedTempFile::new_in(directory)
        .map_err(|error| format!("Could not create temporary project history: {error}"))?;
    serde_json::to_writer_pretty(
        temporary.as_file_mut(),
        &HistoryFile {
            version: 1,
            projects: projects.to_vec(),
        },
    )
    .map_err(|error| format!("Could not serialize project history: {error}"))?;
    temporary
        .as_file_mut()
        .write_all(b"\n")
        .map_err(|error| format!("Could not write project history: {error}"))?;
    temporary
        .as_file_mut()
        .sync_all()
        .map_err(|error| format!("Could not flush project history: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Could not replace project history: {}", error.error))?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn system_spellcheck_languages() -> Vec<String> {
    let mut languages = Vec::new();
    let mut seen = HashSet::new();
    for variable in ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        let Ok(value) = std::env::var(variable) else {
            continue;
        };
        for locale in value.split(':') {
            let locale = locale
                .split('.')
                .next()
                .unwrap_or_default()
                .split('@')
                .next()
                .unwrap_or_default()
                .replace('-', "_");
            let language = locale.split('_').next().unwrap_or_default();
            if matches!(locale.as_str(), "" | "C" | "POSIX")
                || !(2..=3).contains(&language.len())
                || !language
                    .chars()
                    .all(|character| character.is_ascii_alphabetic())
            {
                continue;
            }
            if seen.insert(locale.clone()) {
                languages.push(locale);
            }
        }
    }
    if languages.is_empty() {
        languages.push("en_US".to_owned());
    }
    languages
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let history_path = app.path().home_dir()?.join(".tagg-ed").join("history.json");
            let history = match read_history(&history_path) {
                Ok(history) => history,
                Err(error) => {
                    eprintln!("{error}");
                    Vec::new()
                }
            };
            app.manage(AppState {
                project: Mutex::new(None),
                history: Mutex::new(history),
                history_path,
            });
            #[cfg(target_os = "linux")]
            if let Some(main_webview) = app.get_webview_window("main") {
                let languages = system_spellcheck_languages();
                main_webview.with_webview(move |webview| {
                    use webkit2gtk::{WebContextExt, WebViewExt};

                    if let Some(context) = webview.inner().context() {
                        let languages: Vec<&str> = languages.iter().map(String::as_str).collect();
                        context.set_spell_checking_languages(&languages);
                        context.set_spell_checking_enabled(true);
                    }
                })?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_history,
            open_project,
            open_history_project,
            select_style_file,
            create_project,
            close_project,
            create_document,
            rename_document,
            update_document,
            save_style,
            delete_style,
            move_style,
            export_rtf,
            export_styles
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tagg-ed");
}
