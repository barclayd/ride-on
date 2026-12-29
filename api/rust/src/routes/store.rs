use super::*;

const COLUMNS: &str = "route_json,version,updated_at,source_provider,source_external_id";

#[wasm_bindgen(js_name=saveRoute)]
pub async fn save(db: Value, owner: Value, route: Value) -> Result<()> {
    let stmt = statement(
        &db,
        "INSERT INTO routes(owner_id,id,name,created_at,route_json) VALUES(?,?,?,?,?)",
        &[
            owner,
            get(&route, "id"),
            get(&route, "name"),
            get(&route, "createdAt"),
            JSON::stringify(&route)?.into(),
        ],
    )?;
    task!(stmt, "run")?;
    Ok(())
}

#[wasm_bindgen(js_name=deleteRoute)]
pub async fn delete(db: Value, owner: Value, id: Value, now: Value) -> Result<bool> {
    // Selections and tracked rides have no route FK. The ownership guards
    // make the entire batch a no-op for a stale or cross-account delete.
    let args = [owner, id, now];
    let tracking = statement(
        &db,
        "UPDATE tracked_rides
        SET state='inactive',ended_at=?3,ended_reason='stopped',
            version=version+1,lease_token=NULL,lease_until=NULL
        WHERE owner_id=?1 AND route_id=?2 AND state='active'
          AND EXISTS(SELECT 1 FROM routes WHERE owner_id=?1 AND id=?2)",
        &args,
    )?;
    let selection=statement(&db,"UPDATE route_selections SET version=version+1,
        selection_json=json_set(selection_json,'$.version',version+1,'$.updatedAt',?3,
          '$.routeIds',json((SELECT json_group_array(value) FROM
            (SELECT value FROM json_each(selection_json,'$.routeIds') WHERE value<>?2 ORDER BY key))))
        WHERE owner_id=?1 AND EXISTS(SELECT 1 FROM routes WHERE owner_id=?1 AND id=?2)
          AND EXISTS(SELECT 1 FROM json_each(selection_json,'$.routeIds') WHERE value=?2)",&args)?;
    let geometry = statement(
        &db,
        "DELETE FROM ride_geometries WHERE owner_id=?1
        AND source_hash=(SELECT json_extract(route_json,'$.sourceHash') FROM routes
          WHERE owner_id=?1 AND id=?2)
        AND NOT EXISTS(SELECT 1 FROM rides r
          WHERE r.owner_id=?1 AND r.source_hash=ride_geometries.source_hash)
        AND NOT EXISTS(SELECT 1 FROM routes o WHERE o.owner_id=?1 AND o.id<>?2
          AND json_extract(o.route_json,'$.sourceHash')=ride_geometries.source_hash)",
        &args[..2],
    )?;
    let remove = statement(
        &db,
        "DELETE FROM routes WHERE owner_id=? AND id=? RETURNING id",
        &args[..2],
    )?;
    let batch = task!(
        db,
        "batch",
        Array::of4(&tracking, &selection, &geometry, &remove)
    )?;
    Ok(array(&get(&get(&batch, "3"), "results"))?.length() == 1)
}

#[wasm_bindgen(js_name=loadRoute)]
pub async fn load(db: Value, owner: Value, id: Value) -> Result {
    let read = statement(
        &db,
        &format!("SELECT {COLUMNS} FROM routes WHERE owner_id=? AND id=?"),
        &[owner, id],
    )?;
    task!(read, "first")
}

#[wasm_bindgen(js_name=findRouteSource)]
pub async fn source(db: Value, owner: Value, source: Value) -> Result {
    let read=statement(&db,&format!("SELECT {COLUMNS} FROM routes WHERE owner_id=? AND source_provider=? AND source_external_id=?"),
        &[owner,get(&source,"providerId"),get(&source,"externalId")])?;
    task!(read, "first")
}

#[wasm_bindgen(js_name=loadRoutes)]
pub async fn get_many(db: Value, owner: Value, ids: Array) -> Result {
    if ids.length() == 0 {
        return Ok(Array::new().into());
    }
    // The JSON array keeps parameter count and query text independent of
    // library size, including a full 100-route selection.
    let read = statement(
        &db,
        "SELECT route_json FROM routes WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))",
        &[owner, JSON::stringify(&ids)?.into()],
    )?;
    Ok(get(&task!(read, "all")?, "results"))
}

#[wasm_bindgen(js_name=listRoutes)]
pub async fn list(db: Value, owner: Value, query: Value) -> Result {
    let mut sql = format!("SELECT id,{COLUMNS} FROM routes WHERE owner_id=?1");
    let mut args = vec![owner];
    for (key, filter) in [
        ("sourceProviderId", " AND source_provider=?"),
        ("sourceExternalId", " AND source_external_id=?"),
    ] {
        let value = get(&query, key);
        if !value.is_undefined() {
            sql.push_str(filter);
            args.push(value);
        }
    }
    let cursor = get(&query, "cursor");
    if !cursor.is_undefined() {
        // A refresh preserves creation time and ID, so pagination is stable.
        sql.push_str(
            " AND (created_at<(SELECT created_at FROM routes WHERE owner_id=?1 AND id=?)
          OR (created_at=(SELECT created_at FROM routes WHERE owner_id=?1 AND id=?) AND id>?))",
        );
        args.extend([cursor.clone(), cursor.clone(), cursor]);
    }
    let limit = number(&get(&query, "limit"))? as u32;
    sql.push_str(" ORDER BY created_at DESC,id LIMIT ?");
    args.push((limit + 1).into());
    let read = statement(&db, &sql, &args)?;
    let rows = array(&get(&task!(read, "all")?, "results"))?;
    let next = if rows.length() > limit {
        rows.pop();
        null(get(&rows.get(limit.saturating_sub(1)), "id"))
    } else {
        Value::NULL
    };
    Ok(obj! {"rows"=>rows,"nextCursor"=>next})
}

#[wasm_bindgen(js_name=createImportedRoute)]
pub async fn create_imported(db: Value, owner: Value, record: Value) -> Result<bool> {
    let route = get(&record, "route");
    let source = get(&record, "source");
    if !source.is_truthy() {
        return Err(js_sys::Error::new("Imported routes require a source.").into());
    }
    let create=statement(&db,"INSERT INTO routes(owner_id,id,name,created_at,route_json,version,updated_at,source_provider,source_external_id)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,source_provider,source_external_id) DO NOTHING RETURNING id",
        &[owner,get(&route,"id"),get(&route,"name"),get(&route,"createdAt"),JSON::stringify(&route)?.into(),
            get(&record,"version"),get(&record,"updatedAt"),get(&source,"providerId"),get(&source,"externalId")])?;
    Ok(task!(create, "first")?.is_truthy())
}

#[wasm_bindgen(js_name=replaceImportedRoute)]
pub async fn replace_imported(
    db: Value,
    owner: Value,
    record: Value,
    expected: Value,
) -> Result<bool> {
    let route = get(&record, "route");
    let update=statement(&db,"UPDATE routes SET name=?,route_json=?,version=?,updated_at=? WHERE owner_id=? AND id=? AND version=? RETURNING id",
        &[get(&route,"name"),JSON::stringify(&route)?.into(),get(&record,"version"),get(&record,"updatedAt"),
            owner,get(&route,"id"),expected])?;
    Ok(task!(update, "first")?.is_truthy())
}

#[wasm_bindgen(js_name=loadSelection)]
pub async fn load_selection(db: Value, owner: Value) -> Result {
    let read = statement(
        &db,
        "SELECT selection_json FROM route_selections WHERE owner_id=?",
        &[owner],
    )?;
    let row = task!(read, "first")?;
    if row.is_truthy() {
        JSON::parse(&string(&get(&row, "selection_json"))?)
    } else {
        Ok(obj! {"version"=>0,"routeIds"=>Array::new(),"updatedAt"=>Value::NULL})
    }
}

#[wasm_bindgen(js_name=updateSelection)]
pub async fn update_selection(
    db: Value,
    owner: Value,
    selection: Value,
    expected: Value,
) -> Result<bool> {
    // Ownership and version must both be checked by the conditional write,
    // including first selection when a concurrent route delete can race.
    let owned = "NOT EXISTS (
      SELECT 1 FROM json_each(?3,'$.routeIds') r
      WHERE NOT EXISTS(SELECT 1 FROM routes WHERE owner_id=?1 AND id=r.value)
    )";
    let insert = expected == 0;
    let args = [
        owner,
        get(&selection, "version"),
        JSON::stringify(&selection)?.into(),
        expected,
    ];
    let write = if insert {
        statement(
            &db,
            &format!(
                "INSERT INTO route_selections(owner_id,version,selection_json)
            SELECT ?1,?2,?3 WHERE {owned}
            ON CONFLICT(owner_id) DO NOTHING RETURNING owner_id"
            ),
            &args[..3],
        )?
    } else {
        statement(
            &db,
            &format!(
                "UPDATE route_selections SET version=?2,selection_json=?3
            WHERE owner_id=?1 AND version=?4 AND {owned} RETURNING owner_id"
            ),
            &args,
        )?
    };
    Ok(task!(write, "first")?.is_truthy())
}

// A comparison needs versions and sources as well as the route. Preserve
// request order and omit missing records, just like parallel single reads.
#[wasm_bindgen(js_name=loadRouteRecords)]
pub async fn records(db: Value, owner: Value, ids: Array) -> Result {
    let stmt = statement(
        &db,
        &format!(
            "SELECT {COLUMNS}
        FROM json_each(?2) AS requested JOIN routes r
          ON r.owner_id=?1 AND r.id=requested.value ORDER BY requested.key"
        ),
        &[owner, JSON::stringify(&ids)?.into()],
    )?;
    Ok(get(&task!(stmt, "all")?, "results"))
}
