//! Schema 3 only: immutable, project-local flat text table. No business parsing.
use serde_json::Value;

pub const DISK_VERSION: f64 = 3.0;
const MAX_TEXT_ENTRIES: usize = 100_000;
const MAX_LOGICAL_SIZE: usize = 32 * 1024 * 1024;
const SOURCE_FIELDS: &[&str] = &["rawText", "parsedRawText", "historicalRawText"];
const NODE_FIELDS: &[&str] = &["label", "detail"];
const SNAPSHOT_FIELDS: &[&str] = &["rawText", "label", "detail", "manualDetail", "derivedDetail"];
fn invalid() -> String { "项目文本表或文本引用无效".into() }

fn reference(value: &Value, texts: &[Value]) -> Result<Option<usize>, String> {
    if value.is_string() { return Ok(None); }
    let object = value.as_object().ok_or_else(invalid)?;
    if object.len() != 1 { return Err(invalid()); }
    let index = object.get("$text").and_then(Value::as_f64).ok_or_else(invalid)?;
    if index < 0.0 || index.fract() != 0.0 || index >= texts.len() as f64 { return Err(invalid()); }
    Ok(Some(index as usize))
}

fn visit_fields(value: &Value, keys: &[&str], depth: usize, texts: &[Value], sizes: &[usize], delta: &mut i128) -> Result<(), String> {
    let object = value.as_object().ok_or_else(invalid)?;
    for key in keys {
        if let Some(field) = object.get(*key) {
            if *key == "parsedRawText" && field.is_null() { continue; }
            if let Some(index) = reference(field, texts)? {
                // A one-key pretty object has two newlines, each indented by
                // another depth*2 spaces in the enclosing document.
                let reference_size = serde_json::to_string_pretty(field).map_err(|_| invalid())?.len() + depth * 4;
                *delta += sizes[index] as i128 - reference_size as i128;
            }
        }
    }
    Ok(())
}

fn expand_fields(value: &mut Value, keys: &[&str], texts: &[Value]) -> Result<(), String> {
    let object = value.as_object_mut().ok_or_else(invalid)?;
    for key in keys {
        if let Some(field) = object.get_mut(*key) {
            if *key == "parsedRawText" && field.is_null() { continue; }
            if let Some(index) = reference(field, texts)? { *field = texts[index].clone(); }
        }
    }
    Ok(())
}

pub fn decode(mut value: Value) -> Result<Value, String> {
    let table = value.as_object_mut().ok_or_else(invalid)?.remove("texts").ok_or_else(invalid)?;
    let texts = table.as_array().filter(|v| v.len() <= MAX_TEXT_ENTRIES && v.iter().all(Value::is_string)).ok_or_else(invalid)?;
    let sizes: Vec<_> = texts.iter().map(|v| serde_json::to_string(v).map(|s| s.len()).map_err(|_| invalid())).collect::<Result<_, _>>()?;
    value["schemaVersion"] = serde_json::json!(2);
    let base = serde_json::to_string_pretty(&value).map_err(|_| invalid())?.len();
    let mut delta = 0_i128;
    visit_fields(&value["source"], SOURCE_FIELDS, 2, texts, &sizes, &mut delta)?;
    let nodes = value["guide"]["nodes"].as_array().ok_or_else(invalid)?;
    for node in nodes {
        visit_fields(node, NODE_FIELDS, 4, texts, &sizes, &mut delta)?;
        if let Some(snapshot) = node.get("sourceContent") { visit_fields(snapshot, SNAPSHOT_FIELDS, 5, texts, &sizes, &mut delta)?; }
    }
    if base as i128 + delta > MAX_LOGICAL_SIZE as i128 { return Err("项目展开后超过 32 MiB 逻辑大小限制".into()); }
    // Every index and the combined expansion budget have now been checked.
    expand_fields(&mut value["source"], SOURCE_FIELDS, texts)?;
    for node in value["guide"]["nodes"].as_array_mut().ok_or_else(invalid)? {
        expand_fields(node, NODE_FIELDS, texts)?;
        if let Some(snapshot) = node.get_mut("sourceContent") { expand_fields(snapshot, SNAPSHOT_FIELDS, texts)?; }
    }
    Ok(value)
}
