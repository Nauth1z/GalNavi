//! Local project validation, recovery and durable replacement. Never log source text.
use serde_json::Value;
use std::{collections::{HashMap, HashSet}, fs, io::Write, path::Path, time::{SystemTime, UNIX_EPOCH}};

pub const MAX_IMPORT_SIZE: u64 = 10 * 1024 * 1024;
pub fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 100 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) { return Err("项目 ID 不合法".into()); }
    Ok(())
}
fn invalid() -> String { "项目数据校验失败：结构或引用损坏".into() }
fn string<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> { value.get(key).and_then(Value::as_str).ok_or_else(invalid) }
fn array<'a>(value: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> { value.get(key).and_then(Value::as_array).ok_or_else(invalid) }
fn number(value: &Value, key: &str) -> Result<f64, String> { value.get(key).and_then(Value::as_f64).filter(|n| n.is_finite()).ok_or_else(invalid) }
fn optional_string(value: &Value, key: &str) -> Result<(), String> { if value.get(key).is_some() { string(value, key)?; } Ok(()) }
fn strings<'a>(value: &'a Value, key: &str) -> Result<Vec<&'a str>, String> { array(value, key)?.iter().map(|v| v.as_str().ok_or_else(invalid)).collect() }
fn source_range(value: &Value) -> Result<(), String> {
    let start = number(value, "startLine")?; let end = number(value, "endLine")?;
    if start <= 0.0 || start.fract() != 0.0 || end.fract() != 0.0 || end < start || end > 9_007_199_254_740_991.0 { return Err(invalid()); } Ok(())
}
fn ids(items: &[Value]) -> Result<HashSet<&str>, String> {
    let mut result = HashSet::new();
    for item in items { let id = string(item, "id")?; if id.is_empty() || !result.insert(id) { return Err(invalid()); } }
    Ok(result)
}

/// Versions 1 and 2 share this validation; v1's only migration adds an unknown source association.
pub fn validate(contents: &str) -> Result<Value, String> {
    if contents.len() as u64 > MAX_IMPORT_SIZE { return Err("项目文件超过 10 MB 限制".into()); }
    let value: Value = serde_json::from_str(contents).map_err(|_| "项目 JSON 已损坏".to_string())?;
    let version = number(&value, "schemaVersion")?;
    if version > 2.0 { return Err("需要较新版本的 GalNavi，禁止覆盖此项目".into()); }
    if version != 1.0 && version != 2.0 { return Err("不支持的项目版本".into()); }
    validate_id(string(&value, "id")?)?;
    if string(&value, "title")?.is_empty() { return Err(invalid()); }
    number(&value, "createdAt")?; number(&value, "updatedAt")?;
    let source = &value["source"]; string(source, "rawText")?;
    if string(source, "format")? != "plain_text" { return Err(invalid()); }
    if version == 2.0 && !source.get("parsedRawText").is_some_and(|v| v.is_null() || v.is_string()) { return Err(invalid()); }
    optional_string(source, "historicalRawText")?;
    let guide = &value["guide"]; let nodes = array(guide, "nodes")?; let edges = array(guide, "edges")?;
    let node_ids = ids(nodes)?; let edge_ids = ids(edges)?;
    let nodes_by_id: HashMap<_, _> = nodes.iter().map(|node| Ok((string(node, "id")?, node))).collect::<Result<_, String>>()?;
    let edges_by_id: HashMap<_, _> = edges.iter().map(|edge| Ok((string(edge, "id")?, edge))).collect::<Result<_, String>>()?;
    let require_node = |id: &str| if node_ids.contains(id) { Ok(()) } else { Err(invalid()) };
    let require_edge = |id: &str| if edge_ids.contains(id) { Ok(()) } else { Err(invalid()) };
    let mut endings = HashSet::new();
    for node in nodes {
        let kind = string(node, "kind")?;
        if !["root", "section", "step", "choice_group", "choice", "save", "load", "ending", "condition", "note"].contains(&kind) || string(node, "label")?.is_empty() { return Err(invalid()); }
        if kind == "ending" { endings.insert(string(node, "id")?); }
        let confidence = number(node, "parseConfidence")?;
        if !(0.0..=1.0).contains(&confidence) || !node.get("userEdited").is_some_and(Value::is_boolean) { return Err(invalid()); }
        strings(node, "parseWarnings")?;
        for key in ["detail", "saveSlot"] { optional_string(node, key)?; }
        if let Some(content) = node.get("sourceContent") {
            string(content, "rawText")?;
            if string(content, "label")?.is_empty() { return Err(invalid()); }
            optional_string(content, "detail")?;
            optional_string(content, "manualDetail")?; optional_string(content, "derivedDetail")?;
        }
        if let Some(v) = node.get("endingType") { if !["good", "bad", "normal", "true", "unknown"].contains(&v.as_str().ok_or_else(invalid)?) { return Err(invalid()); } }
        if let Some(v) = node.get("ignored") { if !v.is_boolean() { return Err(invalid()); } }
        if let Some(v) = node.get("source") { source_range(v)?; }
        if let Some(v) = node.get("position") { number(v, "x")?; number(v, "y")?; }
    }
    for edge in edges {
        require_node(string(edge, "source")?)?; require_node(string(edge, "target")?)?;
        if !["progress", "choice", "load_reference", "unlock"].contains(&string(edge, "kind")?) { return Err(invalid()); }
        optional_string(edge, "label")?; optional_string(edge, "condition")?;
    }
    let sessions = array(&value, "sessions")?; let session_ids = ids(sessions)?;
    if let Some(id) = value.get("activeSessionId") { if !session_ids.contains(id.as_str().ok_or_else(invalid)?) { return Err(invalid()); } }
    for session in sessions {
        if string(session, "name")?.is_empty() { return Err(invalid()); }
        number(session, "createdAt")?; number(session, "updatedAt")?;
        if let Some(id) = session.get("currentNodeId") { require_node(id.as_str().ok_or_else(invalid)?)?; }
        for id in strings(session, "visitedNodeIds")? { require_node(id)?; }
        for id in strings(session, "chosenEdgeIds")? { require_edge(id)?; }
        for id in strings(session, "completedEndingNodeIds")? { if !endings.contains(id) { return Err(invalid()); } }
        let history = array(session, "history")?; ids(history)?;
        for event in history {
            number(event, "timestamp")?;
            match string(event, "type")? {
                "start" => require_node(string(event, "nodeId")?)?,
                "advance" => { require_node(string(event, "fromNodeId")?)?; require_node(string(event, "toNodeId")?)?; let id = string(event, "edgeId")?; require_edge(id)?; let edge = edges_by_id.get(id).ok_or_else(invalid)?;
                    if edge["source"] != event["fromNodeId"] || edge["target"] != event["toNodeId"] || edge["kind"] == "load_reference" { return Err(invalid()); }
                },
                "load" => { let from = string(event, "fromNodeId")?; let save = string(event, "saveNodeId")?; require_node(from)?; require_node(save)?;
                    if nodes_by_id.get(from).ok_or_else(invalid)?["kind"] != "load" || nodes_by_id.get(save).ok_or_else(invalid)?["kind"] != "save" { return Err(invalid()); }
                },
                "rollback" => { let id = string(event, "toNodeId")?; if !id.is_empty() { require_node(id)?; } },
                _ => return Err(invalid()),
            }
        }
    }
    if value.get("ignoredDiagnosticIds").is_some() { strings(&value, "ignoredDiagnosticIds")?; }
    if value.get("diagnostics").is_some() { for d in array(&value, "diagnostics")? {
        for key in ["id", "code", "message"] { string(d, key)?; }
        if !["info", "warning", "error"].contains(&string(d, "severity")?) { return Err(invalid()); }
        if let Some(range) = d.get("sourceRange") { source_range(range)?; }
        if d.get("relatedNodeIds").is_some() { strings(d, "relatedNodeIds")?; }
        optional_string(d, "suggestedFix")?;
    } }
    Ok(value)
}

pub fn read_text(path: &Path) -> Result<String, String> {
    if fs::metadata(path).map_err(|e| format!("无法读取项目：{e}"))?.len() > MAX_IMPORT_SIZE { return Err("项目文件超过 10 MB 限制".into()); }
    fs::read_to_string(path).map_err(|e| format!("无法读取项目：{e}"))
}
fn future(contents: &str) -> bool { serde_json::from_str::<Value>(contents).ok().and_then(|v| v["schemaVersion"].as_f64()).is_some_and(|v| v > 2.0) }

// Oversized files are probed without loading their payload. Normal reads keep
// the size limit; this streaming probe only prevents a schema downgrade.
fn future_on_disk(path: &Path) -> Result<bool, String> {
    use serde::de::{Deserialize, IgnoredAny, MapAccess, Visitor};
    struct Probe;
    impl<'de> Visitor<'de> for Probe {
        type Value = bool;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("project object") }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<bool, M::Error> {
            while let Some(key) = map.next_key::<String>()? {
                if key == "schemaVersion" { if map.next_value::<f64>()? > 2.0 { return Ok(true); } }
                else { map.next_value::<IgnoredAny>()?; }
            }
            Ok(false)
        }
    }
    struct Header(bool);
    impl<'de> Deserialize<'de> for Header {
        fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> { d.deserialize_map(Probe).map(Header) }
    }
    let file = fs::File::open(path).map_err(|e| format!("无法核对正式项目版本：{e}"))?;
    let mut reader = serde_json::Deserializer::from_reader(std::io::BufReader::new(file));
    match Header::deserialize(&mut reader) { Ok(header) => Ok(header.0), Err(e) if e.is_io() => Err(format!("无法核对正式项目版本：{e}")), Err(_) => Ok(false) }
}

fn restore_verified_backup(target: &Path, contents: &str) -> Result<(), String> {
    validate_for_path(contents, target)?;
    if target.exists() {
        if future_on_disk(target)? { return Err("需要较新版本的 GalNavi，禁止使用旧备份覆盖".into()); }
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "系统时间无效")?.as_nanos();
        let evidence = target.with_extension(format!("json.corrupt-{stamp}"));
        fs::copy(target, &evidence).map_err(|e| format!("无法保留损坏文件，恢复未提交：{e}"))?;
        fs::OpenOptions::new().write(true).open(&evidence).and_then(|f| f.sync_all()).map_err(|e| format!("无法保存损坏原件，恢复未提交：{e}"))?;
    }
    let temporary = target.with_extension("json.restore.tmp");
    sync_write(&temporary, contents.as_bytes())?;
    if target.exists() { fs::remove_file(target).map_err(|e| format!("无法替换损坏项目，备份未变：{e}"))?; }
    fs::rename(temporary, target).map_err(|e| format!("无法提交恢复项目，备份仍可恢复：{e}"))
}
fn sync_write(path: &Path, contents: &[u8]) -> Result<(), String> {
    let mut file = fs::File::create(path).map_err(|e| format!("无法创建临时文件：{e}"))?;
    file.write_all(contents).and_then(|_| file.sync_all()).map_err(|e| format!("无法写入文件：{e}"))
}
pub fn independent_backup(target: &Path, reason: &str) -> Result<(), String> {
    if !target.exists() { return Ok(()); }
    let contents = read_text(target)?; validate(&contents)?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "系统时间无效")?.as_nanos();
    let path = target.with_extension(format!("json.{reason}-{stamp}.bak"));
    sync_write(&path, contents.as_bytes())
}
pub fn atomic_write(target: &Path, contents: &str) -> Result<(), String> {
    let candidate = validate(contents)?;
    let temporary = target.with_extension("json.tmp"); let backup = target.with_extension("json.bak");
    let previous = if target.exists() { Some(read_text(target)?) } else { None };
    if previous.as_deref().is_some_and(future) { return Err("需要较新版本，禁止覆盖".into()); }
    sync_write(&temporary, contents.as_bytes())?;
    // Copy, never move the only verified file. An invalid primary must not rotate a valid backup.
    let local_name = target.file_stem().and_then(|name| name.to_str()) == candidate["id"].as_str();
    if let Some(previous) = previous.filter(|p| validate(p).is_ok_and(|value| !local_name || value["id"] == candidate["id"])) {
        let next_backup = target.with_extension("json.bak.next"); sync_write(&next_backup, previous.as_bytes())?;
        if backup.exists() { fs::remove_file(&backup).map_err(|e| format!("无法轮换备份：{e}"))?; }
        fs::rename(next_backup, &backup).map_err(|e| format!("无法创建备份：{e}"))?;
    }
    if target.exists() { fs::remove_file(target).map_err(|e| format!("无法替换项目：{e}"))?; }
    fs::rename(&temporary, target).map_err(|e| format!("无法提交项目，旧备份仍可恢复：{e}"))
}

#[derive(serde::Serialize)]
pub struct ReadResult { pub contents: String, pub recovered: bool }
pub fn read_project(target: &Path, restore: bool) -> Result<Option<ReadResult>, String> {
    let backup = target.with_extension("json.bak");
    let primary = if target.exists() { Some(read_text(target)) } else { None };
    if matches!(&primary, Some(Err(_))) && future_on_disk(target)? { return Err("需要较新版本的 GalNavi，项目未被覆盖".into()); }
    if let Some(Ok(contents)) = &primary {
        if future(contents) { return Err("需要较新版本的 GalNavi，项目未被覆盖".into()); }
        if validate_for_path(contents, target).is_ok() { return Ok(Some(ReadResult { contents: contents.clone(), recovered: false })); }
    }
    if backup.exists() {
        let contents = read_text(&backup)?; validate_for_path(&contents, target).map_err(|e| format!("正式项目不可读，备份也无法使用：{e}"))?;
        if restore {
            restore_verified_backup(target, &contents)?;
        }
        return Ok(Some(ReadResult { contents, recovered: true }));
    }
    match primary { Some(Err(error)) => Err(error), Some(Ok(_)) => Err("项目损坏且没有有效备份".into()), None => Ok(None) }
}

fn validate_for_path(contents: &str, target: &Path) -> Result<(), String> {
    let value = validate(contents)?;
    if value["id"].as_str() != target.file_stem().and_then(|name| name.to_str()) { return Err("项目 ID 与文件不匹配".into()); } Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn oversized_primary_recovers_from_verified_backup() {
        let d = Directory::new(); let p = d.target(); let backup = project(2);
        let mut oversized = validate(&project(2)).unwrap(); oversized["source"]["rawText"] = serde_json::json!("x".repeat(MAX_IMPORT_SIZE as usize + 1));
        fs::write(&p, oversized.to_string()).unwrap(); fs::write(p.with_extension("json.bak"), &backup).unwrap();
        assert!(read_project(&p, false).unwrap().unwrap().recovered);
        let recovered = read_project(&p, true).unwrap().unwrap();
        assert!(recovered.recovered); assert_eq!(recovered.contents, backup);
        assert_eq!(read_text(&p).unwrap(), backup); assert_eq!(read_text(&p.with_extension("json.bak")).unwrap(), backup);
        assert!(fs::read_dir(&d.0).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().contains("corrupt-")));
    }
    #[test] fn oversized_future_primary_is_never_downgraded() {
        let d = Directory::new(); let p = d.target();
        let future = format!("{{\"payload\":\"{}\",\"schemaVersion\":99}}", "x".repeat(MAX_IMPORT_SIZE as usize));
        fs::write(&p, &future).unwrap(); fs::write(p.with_extension("json.bak"), project(2)).unwrap();
        assert!(read_project(&p, false).err().unwrap().contains("较新版本"));
        assert!(read_project(&p, true).err().unwrap().contains("较新版本"));
        assert_eq!(fs::read_to_string(&p).unwrap(), future);
    }
    #[test] fn unusable_primary_cannot_report_success_and_never_changes_backup() {
        let d = Directory::new(); let p = d.target(); fs::create_dir(&p).unwrap();
        let backup = project(2); fs::write(p.with_extension("json.bak"), &backup).unwrap();
        assert!(read_project(&p, true).is_err()); assert!(p.is_dir());
        assert_eq!(read_text(&p.with_extension("json.bak")).unwrap(), backup);
    }
    #[test] fn shared_legacy_fixture_and_new_source_association_validate() {
        let contents = include_str!("../../tests/fixtures/legacy-project.json");
        let mut value = validate(contents).unwrap();
        value["schemaVersion"] = serde_json::json!(2); value["source"]["parsedRawText"] = Value::Null;
        assert!(validate(&value.to_string()).is_ok());
        value["guide"]["nodes"][1]["id"] = value["guide"]["nodes"][0]["id"].clone(); assert!(validate(&value.to_string()).is_err());
    }
    #[test] fn historical_source_baseline_survives_storage_and_rejects_invalid_types() {
        let d = Directory::new(); let p = d.target();
        let mut value = validate(&project(2)).unwrap();
        value["source"]["historicalRawText"] = serde_json::json!("旧原文\n步骤");
        atomic_write(&p, &value.to_string()).unwrap();
        let saved = validate(&read_project(&p, true).unwrap().unwrap().contents).unwrap();
        assert_eq!(saved["source"]["historicalRawText"], "旧原文\n步骤");
        assert!(saved["source"]["parsedRawText"].is_null());
        value["source"]["historicalRawText"] = serde_json::json!(42);
        assert!(atomic_write(&p, &value.to_string()).is_err());
        assert_eq!(validate(&read_text(&p).unwrap()).unwrap(), saved);
    }
    #[test] fn source_content_snapshot_is_validated_and_persisted() {
        let mut value = validate(include_str!("../../tests/fixtures/legacy-project.json")).unwrap();
        value["schemaVersion"] = serde_json::json!(2); value["source"]["parsedRawText"] = Value::Null;
        value["guide"]["nodes"][1]["sourceContent"] = serde_json::json!({"rawText":"旧文字", "label":"人工标题", "detail":"备注"});
        let d = Directory::new(); let p = d.0.join(format!("{}.json", value["id"].as_str().unwrap())); atomic_write(&p, &value.to_string()).unwrap();
        assert_eq!(validate(&read_project(&p, true).unwrap().unwrap().contents).unwrap(), value);
        value["guide"]["nodes"][1]["sourceContent"]["rawText"] = serde_json::json!(42);
        assert!(atomic_write(&p, &value.to_string()).is_err());
        value["guide"]["nodes"][1]["sourceContent"] = serde_json::json!({"rawText":"文字", "label":""});
        assert!(validate(&value.to_string()).is_err());
    }
    #[test] fn shared_fixture_rejects_dangling_history_and_wrong_edge_endpoints() {
        let original: Value = serde_json::from_str(include_str!("../../tests/fixtures/legacy-project.json")).unwrap();
        let mut value = original.clone(); value["sessions"][0]["history"][2]["edgeId"] = serde_json::json!("missing"); assert!(validate(&value.to_string()).is_err());
        let mut value = original; value["sessions"][0]["history"][2]["toNodeId"] = serde_json::json!("ending"); assert!(validate(&value.to_string()).is_err());
    }
    fn project(version: u64) -> String { serde_json::json!({"schemaVersion":version,"id":"test","title":"测试","createdAt":1,"updatedAt":1,"source":{"rawText":"草稿","format":"plain_text","parsedRawText":null},"guide":{"nodes":[],"edges":[]},"sessions":[]}).to_string() }
    struct Directory(std::path::PathBuf);
    impl Directory { fn new() -> Self { let p = std::env::temp_dir().join(format!("galnavi-test-{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos())); fs::create_dir_all(&p).unwrap(); Self(p) } fn target(&self) -> std::path::PathBuf { self.0.join("test.json") } }
    impl Drop for Directory { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    #[test] fn backup_only_is_recovered_without_trusting_tmp() { let d = Directory::new(); let p = d.target(); fs::write(p.with_extension("json.bak"), project(1)).unwrap(); fs::write(p.with_extension("json.tmp"), project(2)).unwrap(); let r = read_project(&p, true).unwrap().unwrap(); assert!(r.recovered); assert_eq!(validate(&r.contents).unwrap()["schemaVersion"], 1); assert!(p.exists()); assert!(p.with_extension("json.bak").exists()); }
    #[test] fn valid_json_invalid_project_uses_backup_and_safe_rotation() { let d = Directory::new(); let p = d.target(); fs::write(&p, "{}").unwrap(); fs::write(p.with_extension("json.bak"), project(1)).unwrap(); assert!(read_project(&p, true).unwrap().unwrap().recovered); atomic_write(&p, &project(2)).unwrap(); assert!(validate(&read_text(&p.with_extension("json.bak")).unwrap()).is_ok()); }
    #[test] fn future_primary_is_never_replaced_by_older_backup() { let d = Directory::new(); let p = d.target(); fs::write(&p, project(99)).unwrap(); fs::write(p.with_extension("json.bak"), project(1)).unwrap(); assert!(read_project(&p, true).is_err()); assert!(atomic_write(&p, &project(2)).is_err()); assert_eq!(read_text(&p).unwrap(), project(99)); }
    #[test] fn tmp_only_is_not_a_committed_project() { let d = Directory::new(); let p = d.target(); fs::write(p.with_extension("json.tmp"), project(2)).unwrap(); assert!(read_project(&p, true).unwrap().is_none()); }
    #[test] fn invalid_writes_do_not_touch_valid_copies() { let d = Directory::new(); let p = d.target(); atomic_write(&p, &project(2)).unwrap(); assert!(atomic_write(&p, "{}").is_err()); assert_eq!(read_text(&p).unwrap(), project(2)); }
    #[test] fn migration_backup_survives_regular_rotation() { let d = Directory::new(); let p = d.target(); atomic_write(&p, &project(1)).unwrap(); independent_backup(&p, "migration").unwrap(); atomic_write(&p, &project(2)).unwrap(); atomic_write(&p, &project(2)).unwrap(); assert!(fs::read_dir(&d.0).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("migration-"))); }
    #[test] fn both_damaged_report_failure_without_modification() { let d = Directory::new(); let p = d.target(); fs::write(&p, "{}").unwrap(); fs::write(p.with_extension("json.bak"), "bad").unwrap(); assert!(read_project(&p, true).is_err()); assert_eq!(read_text(&p).unwrap(), "{}"); }
}
