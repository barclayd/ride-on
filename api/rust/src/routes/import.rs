//! Provider identity, optimistic concurrency and source replay policy.
use super::*;

fn same_content(current: &Value, incoming: &Value) -> bool {
    current.is_truthy()
        && get(current, "sourceHash") == get(incoming, "sourceHash")
        && get(current, "name") == get(incoming, "name")
}

fn same_surface(services: &Value, a: &Value, b: &Value) -> Result<bool> {
    Ok(call!(
        services,
        "sameSurfaceEvidence",
        get(a, "surface"),
        get(b, "surface")
    )?
    .is_truthy())
}

#[wasm_bindgen(js_name=importSource)]
pub async fn import_source(input: Value, provider: Value, store: Value, services: Value) -> Result {
    let conflict = || call!(services, "conflict").unwrap_or_else(|err| err);
    let provider_id = get(&get(&provider, "descriptor"), "id");
    let external = call!(
        provider,
        "normalizeExternalId",
        get(&get(&input, "source"), "externalId")
    )?;
    let source = call!(
        get(&services, "routeSourceSchema"),
        "parse",
        obj! {"providerId"=>provider_id,"externalId"=>external}
    )?;
    let at = get(&input, "importedAt");
    let data = task!(
        provider,
        "importRoute",
        obj! {"externalId"=>get(&source,"externalId"),"gpx"=>get(&input,"gpx"),
        "name"=>get(&input,"name"),"importedAt"=>&at}
    )?;
    let route = call!(get(&services, "routeSchema"), "parse", data)?;
    let owner = get(&input, "ownerId");
    let current = task!(store, "findSource", &owner, &source)?;
    let existing = get(&current, "route");
    let expected = get(&input, "expectedVersion");
    let surface = get(&input, "surface");
    if surface.is_truthy() {
        let evidence = call!(
            services,
            "bindSurfaceEvidence",
            &surface,
            &route,
            get(&source, "providerId"),
            &at
        )?;
        set(&route, "surface", evidence);
    } else if get(&existing, "sourceHash") == get(&route, "sourceHash") {
        // Clients unaware of surface evidence may rename the same route.
        set(&route, "surface", get(&existing, "surface"));
    }
    if !current.is_truthy() {
        if !expected.is_undefined() {
            return Err(conflict());
        }
        let record = obj! {"route"=>&route,"source"=>&source,"version"=>1,"updatedAt"=>at};
        if task!(store, "createImported", &owner, &record)?.is_truthy() {
            return Ok(obj! {"outcome"=>"created","record"=>record});
        }
        // Another first import won the unique source constraint. Only replay
        // when that winner is equivalent to this request.
        let winner = task!(store, "findSource", owner, source)?;
        let saved = get(&winner, "route");
        if same_content(&saved, &route)
            && (surface.is_undefined() || same_surface(&services, &saved, &route)?)
        {
            return Ok(obj! {"outcome"=>"unchanged","record"=>winner});
        }
        return Err(conflict());
    }
    let version = get(&current, "version");
    if !expected.is_undefined() && expected != version {
        return Err(conflict());
    }
    let identical = same_content(&existing, &route) && same_surface(&services, &existing, &route)?;
    let old = "ASCENT_IS_UNSMOOTHED_ESTIMATE";
    let new = "ASCENT_IS_FILTERED_ESTIMATE";
    let repair = identical
        && array(&get(&existing, "warnings"))?.includes(&old.into(), 0)
        && array(&get(&route, "warnings"))?.includes(&new.into(), 0);
    if identical
        && !repair
        && (get(&existing, "geometry").is_truthy() || !get(&route, "geometry").is_truthy())
    {
        return Ok(obj! {"outcome"=>"unchanged","record"=>current});
    }
    // The only automatic repair allowed for identical bytes is replacing
    // legacy unfiltered ascent. Other enrichment needs an explicit version.
    let replacement = if repair {
        let warnings = Array::new();
        for warning in array(&get(&existing, "warnings"))?.iter() {
            if warning == old {
                warnings.push(&new.into());
            } else {
                warnings.push(&warning);
            }
        }
        extend(
            &existing,
            &obj! {"ascentM"=>get(&route,"ascentM"),"warnings"=>warnings},
        )
    } else {
        if expected.is_undefined() {
            return Err(conflict());
        }
        set(&route, "id", get(&existing, "id"));
        set(&route, "createdAt", get(&existing, "createdAt"));
        route
    };
    let record = obj! {"route"=>replacement,"source"=>source,"version"=>number(&version)?+1.,"updatedAt"=>at};
    if !task!(store, "replaceImported", owner, &record, version)?.is_truthy() {
        return Err(conflict());
    }
    Ok(obj! {"outcome"=>"updated","record"=>record})
}
