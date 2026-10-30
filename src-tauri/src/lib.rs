mod storage;
mod codec;
use std::{collections::BTreeSet, fs, path::{Path, PathBuf}, sync::Mutex};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;
use storage::{atomic_write, validate_id as validate_project_id, MAX_IMPORT_SIZE};

static PROJECT_IO: Mutex<()> = Mutex::new(());

fn projects_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|error| format!("无法确定应用数据目录：{error}"))?.join("projects");
    fs::create_dir_all(&dir).map_err(|error| format!("无法创建项目目录：{error}"))?;
    Ok(dir)
}

#[tauri::command]
fn save_project(app: tauri::AppHandle, project_id: String, contents: String) -> Result<(), String> {
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    validate_project_id(&project_id)?;
    let value = storage::validate(&contents)?;
    if value["id"].as_str() != Some(&project_id) { return Err("项目 ID 与文件不匹配".into()); }
    atomic_write(&projects_dir(&app)?.join(format!("{project_id}.json")), &contents)
}

#[tauri::command]
fn read_project(app: tauri::AppHandle, project_id: String) -> Result<Option<storage::ReadResult>, String> {
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    validate_project_id(&project_id)?;
    let target = projects_dir(&app)?.join(format!("{project_id}.json"));
    storage::read_project(&target, true)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSummary { id: String, title: String, updated_at: f64, node_count: usize, error: Option<String>, notice: Option<String> }
#[tauri::command]
fn list_projects(app: tauri::AppHandle) -> Result<Vec<ProjectSummary>, String> {
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    let dir = projects_dir(&app)?; let mut ids = BTreeSet::new();
    for entry in fs::read_dir(&dir).map_err(|error| format!("无法列出项目：{error}"))? {
        let name = entry.map_err(|error| format!("无法读取项目条目：{error}"))?.file_name();
        let name = name.to_string_lossy();
        if let Some(id) = name.strip_suffix(".json.bak").or_else(|| name.strip_suffix(".json")) {
            if validate_project_id(id).is_ok() { ids.insert(id.to_string()); }
        }
    }
    let mut projects = Vec::new();
    for id in ids {
        let mut summary = ProjectSummary { title: id.clone(), id: id.clone(), updated_at: 0.0, node_count: 0, error: None, notice: None };
        match storage::read_project(&dir.join(format!("{id}.json")), false) {
            Ok(Some(result)) => { let value = storage::validate_read(&result.contents)?;
                if value["id"].as_str() != Some(&id) { summary.error = Some("项目 ID 与文件不匹配".into()); }
                else { summary.title = value["title"].as_str().unwrap_or(&id).into(); summary.updated_at = value["updatedAt"].as_f64().unwrap_or(0.0); summary.node_count = value["guide"]["nodes"].as_array().map_or(0, Vec::len);
                    if result.recovered { summary.notice = Some("正式文件不可读；打开时将从有效备份恢复".into()); }
                    if value["schemaVersion"] == 1 && storage::validate(&result.contents).is_err() {
                        summary.notice = Some(format!("{}旧版进度含失效引用；打开时将备份并修复受影响会话", if result.recovered { "正式文件不可读；将从有效备份恢复；" } else { "" }));
                    }
                }
            },
            Ok(None) => continue,
            Err(error) => summary.error = Some(error),
        }
        projects.push(summary);
    }
    projects.sort_by(|a, b| b.updated_at.total_cmp(&a.updated_at));
    Ok(projects)
}

#[tauri::command]
fn delete_project(app: tauri::AppHandle, project_id: String) -> Result<(), String> {
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    validate_project_id(&project_id)?;
    let target = projects_dir(&app)?.join(format!("{project_id}.json"));
    let prefix = format!("{project_id}.json.");
    for entry in fs::read_dir(target.parent().ok_or("项目目录无效")?).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?; let name = entry.file_name(); let name = name.to_string_lossy();
        if name == format!("{project_id}.json") || name.starts_with(&prefix) { fs::remove_file(entry.path()).map_err(|error| format!("无法删除项目文件：{error}"))?; }
    }
    Ok(())
}

#[tauri::command]
fn backup_project(app: tauri::AppHandle, project_id: String, reason: String) -> Result<(), String> {
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    validate_project_id(&project_id)?;
    if !["migration", "replacement"].contains(&reason.as_str()) { return Err("备份原因无效".into()); }
    storage::independent_backup(&projects_dir(&app)?.join(format!("{project_id}.json")), &reason)
}

#[tauri::command]
fn open_github(app: tauri::AppHandle) -> Result<(), String> {
    // Only this fixed repository URL is exposed; no arbitrary URL/path capability.
    app.opener().open_url(include_str!("../../project-url.txt").trim(), None::<&str>).map_err(|_| "无法启动系统浏览器，请复制项目地址后打开".into())
}

fn validate_external_json_path(path: &Path) -> Result<(), String> {
    if path.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("json")) != Some(true) {
        return Err("只能读写 .json 文件".into());
    }
    Ok(())
}

#[tauri::command]
fn read_external_json(path: PathBuf) -> Result<String, String> {
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    validate_external_json_path(&path)?;
    let metadata = fs::metadata(&path).map_err(|error| format!("无法读取所选文件：{error}"))?;
    if metadata.len() > MAX_IMPORT_SIZE { return Err("项目文件超过 32 MiB 限制".into()); }
    fs::read_to_string(path).map_err(|error| format!("无法读取所选文件：{error}"))
}

#[tauri::command]
fn write_external_json(path: PathBuf, contents: String) -> Result<(), String> {
    validate_external_json_path(&path)?;
    serde_json::from_str::<serde_json::Value>(&contents).map_err(|_| "拒绝导出无效 JSON".to_string())?;
    let _lock = PROJECT_IO.lock().map_err(|_| "项目存储锁不可用")?;
    atomic_write(&path, &contents)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![save_project, read_project, list_projects, delete_project, backup_project, open_github, read_external_json, write_external_json])
        .run(tauri::generate_context!())
        .expect("GalNavi failed to start");
}
