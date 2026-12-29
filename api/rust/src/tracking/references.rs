//! Persist trackable recommendation references in the same transaction as
//! their context. Quota or storage failures leave the ranking usable.
use super::*;
use js_sys::Map;
use wasm_bindgen::prelude::wasm_bindgen;

fn encode(c: &Request, value: &Value, limit: u32, size: &mut u32) -> Result {
    let json = json(value)?;
    let bytes = number(&call!(c.host, "byteLength", &json)?)? as u32;
    *size += bytes;
    if bytes > limit || *size > 2_000_000 {
        return Err("Tracking snapshot exceeds its storage bound.".into());
    }
    Ok(json)
}

async fn store(c: &Request, context: &Value, picks: &Array) -> Result<Map> {
    let owner = &c.owner;
    let now = get(context, "generatedAt");
    let mut expiry = now.clone();
    let unique = Map::new();
    for pick in picks.iter() {
        let candidate = get(&pick, "candidate");
        let departure = get(&candidate, "departureAt");
        if departure.le(&now) {
            continue;
        }
        if departure.gt(&expiry) {
            expiry = departure;
        }
        let key = call!(c.host, "pickKey", get(&pick, "routeId"), candidate)?;
        unique.set(&key, &pick);
        if unique.size() > 48 {
            return Ok(Map::new());
        }
    }
    let refs = Map::new();
    if unique.size() == 0 {
        return Ok(refs);
    }
    let id = uuid(c)?;
    let mut size = 0;
    let context_json = encode(c, context, 600_000, &mut size)?;
    let candidates = Array::from(&unique);
    let mut inserts = Vec::with_capacity(candidates.length() as usize);
    for entry in candidates.iter() {
        let pick = get(&entry, "1");
        let data = encode(c, &pick, 400_000, &mut size)?;
        let departure = get(&get(&pick, "candidate"), "departureAt");
        let reference = uuid(c)?;
        refs.set(&get(&entry, "0"), &reference);
        inserts.push(c.statement("INSERT INTO tracking_recommendations
            SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tracking_contexts WHERE owner_id = ? AND id = ?)",
            &params![owner,reference,&id,departure,data,owner,&id])?);
    }
    let hour = iso(js_sys::Date::new(&now).get_time() - 3_600_000.)?;
    // Only expired contexts are eligible for cleanup. Never evict a valid
    // reference to make room when an owner reaches their budget.
    let statements=Array::of2(
        &c.statement("DELETE FROM tracking_contexts WHERE (owner_id, id) IN
            (SELECT owner_id, id FROM tracking_contexts WHERE expires_at <= ? LIMIT 100)",&params![&now])?,
        &c.statement("INSERT INTO tracking_contexts SELECT ?, ?, ?, ?, ?, ?
            WHERE (SELECT count(*) FROM tracking_contexts WHERE owner_id = ?) < 1000
            AND (SELECT COALESCE(sum(size_bytes),0) FROM tracking_contexts WHERE owner_id = ?) + ? <= 50000000
            AND (SELECT count(*) FROM tracking_contexts WHERE owner_id = ? AND created_at > ?) < 400",
            &params![owner,id,now,expiry,context_json,size,owner,owner,size,owner,hour])?,
    );
    for insert in inserts {
        statements.push(&insert);
    }
    let result = task!(c.db, "batch", statements)?;
    if get(&get(&get(&result, "1"), "meta"), "changes") != 1 {
        refs.clear()
    }
    Ok(refs)
}

#[wasm_bindgen]
pub async fn issue_references(
    host: Value,
    owner: Value,
    context: Value,
    #[wasm_bindgen(unchecked_param_type = "readonly unknown[]")] picks: Array,
) -> Map {
    let mut c = Request::new(host);
    c.owner = owner;
    store(&c, &context, &picks)
        .await
        .unwrap_or_else(|_| Map::new())
}
