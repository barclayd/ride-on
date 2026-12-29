//! Persistent daily score baselines and change badges. Writes include owner
//! and selection revision so a late request cannot revive removed routes.
use super::*;
use js_sys::{Map, JSON};
use wasm_bindgen::prelude::*;

fn rows(batch: &Array, i: u32) -> Result<Array> {
    array(&get(&batch.get(i), "results"))
}
fn state(rows: Array) -> Map {
    let index = Map::new();
    for row in rows.iter() {
        index.set(&get(&row, "route_id"), &row);
    }
    index
}

#[wasm_bindgen(js_name=saveBaselines)]
pub async fn baselines(db: Value, owner: Value, entries: Array, at: f64) -> Result<Map> {
    let scores = Map::new();
    if entries.length() == 0 {
        return Ok(scores);
    }
    let batch = Array::of1(&statement(
        &db,
        "DELETE FROM recommendation_score_baselines WHERE owner_id = ? AND expires_at <= ?",
        &[owner.clone(), at.into()],
    )?);
    let mut keys = vec![owner.clone()];
    for entry in entries.iter() {
        let key = get(&entry, "key");
        batch.push(&statement(&db,"INSERT INTO recommendation_score_baselines
            (owner_id, comparison_key, route_id, score, generated_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_id, comparison_key) DO UPDATE SET
            score = excluded.score, generated_at = excluded.generated_at, expires_at = excluded.expires_at
            WHERE excluded.generated_at < recommendation_score_baselines.generated_at",
            &[owner.clone(),key.clone(),get(&entry,"routeId"),get(&entry,"score"),get(&entry,"generatedAt"),(at+48.*3_600_000.).into()])?);
        keys.push(key);
    }
    batch.push(&statement(
        &db,
        "DELETE FROM recommendation_score_baselines WHERE owner_id = ? AND comparison_key IN (
        SELECT comparison_key FROM recommendation_score_baselines WHERE owner_id = ?
        ORDER BY generated_at DESC, comparison_key LIMIT -1 OFFSET 1000)",
        &[owner.clone(), owner],
    )?);
    let placeholders = vec!["?"; keys.len() - 1].join(",");
    batch.push(&statement(
        &db,
        &format!(
            "SELECT comparison_key, score, generated_at FROM recommendation_score_baselines
        WHERE owner_id = ? AND comparison_key IN ({placeholders})"
        ),
        &keys,
    )?);
    let result = array(&task!(db, "batch", batch)?)?;
    for row in rows(&result, result.length() - 1)?.iter() {
        scores.set(
            &get(&row, "comparison_key"),
            &obj! {"score"=>get(&row,"score"),"generatedAt"=>get(&row,"generated_at")},
        );
    }
    Ok(scores)
}

fn basis(key: &str) -> &str {
    key.split_once(':').map_or("off", |(prefix, _)| prefix)
}
fn same_basis(left: Value, right: Value) -> Result<bool> {
    Ok(basis(&string(&left)?) == basis(&string(&right)?))
}

#[wasm_bindgen(js_name=nextScore)]
pub fn next(previous: Value, entry: Value, now: Value) -> Result {
    let score = js_sys::Math::round(number(&get(&entry, "score"))?);
    let key = get(&entry, "contextKey");
    let old = get(&previous, "contextKey");
    let change = get(&previous, "change");
    if !previous.is_truthy() || old != key {
        let keep = previous.is_truthy() && same_basis(old, key)?;
        return Ok(obj! {"reference"=>score,"change"=>if keep{change}else{Value::NULL}});
    }
    let reference = number(&get(&previous, "reference"))?;
    let delta = score - reference;
    if delta.abs() < 1. {
        return Ok(obj! {"reference"=>reference,"change"=>change});
    }
    Ok(
        obj! {"reference"=>score,"change"=>obj!{"by"=>delta,"from"=>reference,"to"=>score,"changedAt"=>call!(now,"toISOString")?}},
    )
}

#[wasm_bindgen(js_name=saveChanges)]
pub async fn changes(host: Value, owner: Value, entries: Array, now: Value) -> Result<Map> {
    let changes = Map::new();
    if entries.length() == 0 {
        return Ok(changes);
    }
    let db = get(&host, "db");
    let at = number(&call!(now, "getTime")?)?;
    let conditions =
        vec!["(route_id = ? AND plan_key = ?)"; entries.length() as usize].join(" OR ");
    let mut keys = vec![owner.clone()];
    for entry in entries.iter() {
        keys.extend([get(&entry, "routeId"), get(&entry, "planKey")]);
    }
    let read = statement(
        &db,
        &format!(
            "SELECT * FROM recommendation_score_changes WHERE owner_id = ? AND ({conditions})"
        ),
        &keys,
    )?;
    let initial = Array::of3(
        &statement(
            &db,
            "DELETE FROM recommendation_score_changes WHERE owner_id = ? AND evaluated_at <= ?",
            &[
                owner.clone(),
                (at - number(&get(&host, "retention"))?).into(),
            ],
        )?,
        &statement(
            &db,
            "SELECT selection_json FROM route_selections WHERE owner_id = ?",
            std::slice::from_ref(&owner),
        )?,
        &read,
    );
    let batch = array(&task!(db, "batch", initial)?)?;
    let json = get(&rows(&batch, 1)?.get(0), "selection_json");
    if !json.is_truthy() {
        return Ok(changes);
    }
    let selection = call!(host, "readSelection", json)?;
    let version = get(&selection, "version");
    let selected = array(&get(&selection, "routeIds"))?;
    let mut current = state(rows(&batch, 2)?);
    let mut pending: Vec<_> = entries
        .iter()
        .filter(|entry| selected.includes(&get(entry, "routeId"), 0))
        .collect();
    let stored = |row: &Value| -> Result {
        if row.is_truthy() {
            call!(host, "storedChange", row)
        } else {
            Ok(Value::NULL)
        }
    };
    for _ in 0..5 {
        let writes = Array::new();
        let mut attempted = Vec::new();
        for entry in pending.drain(..) {
            let id = get(&entry, "routeId");
            let row = current.get(&id);
            let key = get(&entry, "contextKey");
            if row.is_truthy() && number(&get(&row, "evaluated_at"))? > at {
                let change = if same_basis(get(&row, "context_key"), key)? {
                    stored(&row)?
                } else {
                    Value::NULL
                };
                changes.set(&id, &change);
                continue;
            }
            let previous = if row.is_truthy() {
                obj! {"contextKey"=>get(&row,"context_key"),"reference"=>get(&row,"reference_score"),"change"=>stored(&row)?}
            } else {
                Value::NULL
            };
            let value = next(previous, entry.clone(), now.clone())?;
            let change = get(&value, "change");
            let mut args = vec![
                key,
                get(&value, "reference"),
                if change.is_truthy() {
                    JSON::stringify(&change)?.into()
                } else {
                    Value::NULL
                },
                call!(host, "uuid")?,
                at.into(),
                owner.clone(),
                id,
                get(&entry, "planKey"),
            ];
            let sql = if row.is_truthy() {
                args.extend([get(&row, "revision"), get(&row, "reference_score")]);
                "UPDATE recommendation_score_changes SET context_key = ?, reference_score = ?,
                change_json = ?, revision = ?, evaluated_at = ?
                WHERE owner_id = ? AND route_id = ? AND plan_key = ? AND revision = ? AND reference_score = ?
                AND EXISTS (SELECT 1 FROM route_selections WHERE owner_id = ? AND version = ?)"
            } else {
                "INSERT INTO recommendation_score_changes
                (context_key,reference_score,change_json,revision,evaluated_at,owner_id,route_id,plan_key)
                SELECT ?,?,?,?,?,?,?,? WHERE EXISTS
                (SELECT 1 FROM route_selections WHERE owner_id = ? AND version = ?)
                ON CONFLICT(owner_id,route_id,plan_key) DO NOTHING"
            };
            args.extend([owner.clone(), version.clone()]);
            writes.push(&statement(&db, sql, &args)?);
            attempted.push(entry);
        }
        if attempted.is_empty() {
            return Ok(changes);
        }
        writes.push(&statement(&db,"DELETE FROM recommendation_score_changes WHERE owner_id = ? AND (route_id,plan_key) IN (
            SELECT route_id,plan_key FROM recommendation_score_changes WHERE owner_id = ?
            ORDER BY evaluated_at DESC,route_id,plan_key LIMIT -1 OFFSET ?)",&[owner.clone(),owner.clone(),get(&host,"limit")])?);
        writes.push(&read);
        let result = array(&task!(db, "batch", writes)?)?;
        current = state(rows(&result, result.length() - 1)?);
        for (i, entry) in attempted.into_iter().enumerate() {
            if get(&get(&result.get(i as u32), "meta"), "changes") != 1 {
                pending.push(entry);
            } else {
                let id = get(&entry, "routeId");
                changes.set(&id, &stored(&current.get(&id))?);
            }
        }
        if pending.is_empty() {
            return Ok(changes);
        }
    }
    Err("Score change compare-and-set exhausted.".into())
}
