//! Report history: what was generated, where the files were saved, and everything needed to
//! make the same report again.
//!
//! File actions (open, show in folder, save a copy, delete) take a history id and a format;
//! the path always comes from the history, never from the UI.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::lang::variables::VariableDef;
use crate::report::GeneratedFile;

/// Most reports the Reports page lists (newest first).
pub const LIST_LIMIT: i64 = 1000;

/// A generated file and whether it is still where it was saved.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFile {
    #[serde(flatten)]
    pub file: GeneratedFile,
    pub exists: bool,
}

/// One generated report.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportRun {
    pub id: String,
    pub title: String,
    /// The saved query it came from, if it was saved (it may have changed or been deleted).
    pub query_id: Option<String>,
    pub query_name: String,
    pub sql: String,
    pub variables: Vec<VariableDef>,
    pub values: BTreeMap<String, Value>,
    pub template_name: String,
    /// The template exactly as used, including the orientation chosen.
    pub template: Value,
    pub connection_id: Option<String>,
    pub connection_name: String,
    pub database_name: String,
    pub rows: u64,
    pub files: Vec<HistoryFile>,
    pub warnings: Vec<String>,
    pub duration_ms: u64,
    pub created_at: String,
}

/// A report file format, as the UI names it.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FileFormat {
    Pdf,
    Xlsx,
}

impl FileFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Xlsx => "xlsx",
        }
    }
}

/// History ids are UUIDs we generated; anything else is rejected before touching storage.
pub fn validate_id(id: &str) -> AppResult<()> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| AppError::invalid("Unknown report."))
}

/// Marks which files are still where they were saved.
pub fn check_files(run: &mut ReportRun) {
    for f in &mut run.files {
        f.exists = is_report_file(Path::new(&f.file.path), &f.file.format);
    }
}

/// The path is an existing file with the extension of its format (so a history entry can
/// only ever point the app at a report file, not at a folder or another kind of file).
fn is_report_file(path: &Path, format: &str) -> bool {
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(format));
    ext_ok && path.is_file()
}

/// The saved file of one format, checked to still be there.
pub fn existing_file(run: &ReportRun, format: FileFormat) -> AppResult<PathBuf> {
    let file = run
        .files
        .iter()
        .find(|f| f.file.format == format.as_str())
        .ok_or_else(|| AppError::not_found("This report has no file in that format."))?;
    let path = PathBuf::from(&file.file.path);
    if !is_report_file(&path, format.as_str()) {
        return Err(AppError::not_found("The report file was moved or deleted.")
            .with_hint("Use Run again to make it again."));
    }
    Ok(path)
}

/// Deletes the report's files that are still on disk. Stops at the first file that can't be
/// deleted (for example, open in Excel), so the history entry can be kept.
pub fn delete_files(run: &ReportRun) -> AppResult<()> {
    for f in &run.files {
        let path = Path::new(&f.file.path);
        if !is_report_file(path, &f.file.format) {
            continue;
        }
        std::fs::remove_file(path).map_err(|e| {
            AppError::invalid(format!("{} could not be deleted.", f.file.name)).with_hint(format!(
                "If it is open in another program, close it and try again. ({e})"
            ))
        })?;
    }
    Ok(())
}

/// Copies a report file to `target` through a temporary file.
pub fn copy_file(source: &Path, target: &Path) -> AppResult<()> {
    let same = match (source.canonicalize(), target.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    if same {
        return Ok(());
    }
    let partial = super::partial_path(target);
    if let Err(e) = std::fs::copy(source, &partial) {
        let _ = std::fs::remove_file(&partial);
        return Err(AppError::invalid(format!(
            "{} could not be saved.",
            super::display_name(target)
        ))
        .with_hint(e.to_string()));
    }
    super::commit(&partial, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_with(path: &Path, format: &str) -> ReportRun {
        ReportRun {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Sales".into(),
            query_id: None,
            query_name: "Sales".into(),
            sql: "SELECT 1".into(),
            variables: vec![],
            values: BTreeMap::new(),
            template_name: "Corporate".into(),
            template: serde_json::json!({}),
            connection_id: None,
            connection_name: "Local".into(),
            database_name: "db".into(),
            rows: 1,
            files: vec![HistoryFile {
                file: GeneratedFile {
                    format: format.into(),
                    path: path.to_string_lossy().into_owned(),
                    name: "r".into(),
                    size_bytes: 1,
                    pages: None,
                },
                exists: false,
            }],
            warnings: vec![],
            duration_ms: 1,
            created_at: "2026-11-14T00:00:00Z".into(),
        }
    }

    #[test]
    fn files_are_checked_copied_and_deleted() {
        let dir = std::env::temp_dir().join(format!("intalix-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let pdf = dir.join("r.pdf");
        std::fs::write(&pdf, b"%PDF").unwrap();

        let mut run = run_with(&pdf, "pdf");
        check_files(&mut run);
        assert!(run.files[0].exists);
        assert_eq!(existing_file(&run, FileFormat::Pdf).unwrap(), pdf);
        assert!(existing_file(&run, FileFormat::Xlsx).is_err());

        let copy = dir.join("copy.pdf");
        copy_file(&pdf, &copy).unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), b"%PDF");
        // Copying onto itself leaves the file alone.
        copy_file(&pdf, &pdf).unwrap();
        assert_eq!(std::fs::read(&pdf).unwrap(), b"%PDF");

        delete_files(&run).unwrap();
        assert!(!pdf.exists());
        check_files(&mut run);
        assert!(!run.files[0].exists);
        assert!(existing_file(&run, FileFormat::Pdf).is_err());
        // Deleting again is not an error.
        delete_files(&run).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_report_files_count() {
        let dir = std::env::temp_dir().join(format!("intalix-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let other = dir.join("notes.txt");
        std::fs::write(&other, b"x").unwrap();
        // A history entry pointing at another kind of file (or a folder) is treated as missing
        // and is never opened or deleted.
        let mut run = run_with(&other, "pdf");
        check_files(&mut run);
        assert!(!run.files[0].exists);
        delete_files(&run).unwrap();
        assert!(other.exists());
        let mut run = run_with(&dir, "pdf");
        check_files(&mut run);
        assert!(!run.files[0].exists);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(validate_id("../x").is_err());
    }
}
