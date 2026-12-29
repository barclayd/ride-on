use super::*;
use js_sys::Map;
use std::collections::BTreeSet;

pub(super) struct Comparison<'a> {
    pub c: &'a Request,
    pub raw: Value,
    pub at: Value,
    pub records: Array,
    pub routes: Array,
    pub settings: Value,
    pub tracked: Value,
}

struct Calendar {
    requested: Array,
    range: Value,
    expired: bool,
    preview: Array,
    inputs: Array,
    input: Value,
}

pub(super) fn range(dates: &Array) -> Value {
    if dates.length() == 0 {
        return Value::NULL;
    }
    obj! {"start"=>dates.get(0),"end"=>dates.get(dates.length()-1)}
}

impl Comparison<'_> {
    fn calendar(&self) -> Result<Calendar> {
        let host = &self.c.host;
        let zone = get(&self.settings, "timeZone");
        let today = call!(host, "date", &self.at, &zone)?;
        let days = get(&self.raw, "days");
        let date = get(&self.raw, "date");
        let (requested, selection, expired) = if days.is_truthy() {
            let value = call!(host, "resolvePlanningDays", &days, &zone, &self.at)?;
            (
                array(&get(&value, "dates"))?,
                get(&value, "range"),
                get(&value, "expired").is_truthy(),
            )
        } else if date.is_truthy() {
            let dates = Array::of1(&date);
            let selection = obj! {"start"=>&date,"end"=>&date,"dates"=>&dates,"preset"=>Value::NULL,"fallback"=>false};
            (dates, selection, false)
        } else {
            (Array::new(), Value::NULL, false)
        };
        let preview = if let Some(n) = get(&self.raw, "previewDays")
            .as_f64()
            .filter(|&n| n > 0. && !expired)
        {
            array(&call!(
                host,
                "datesBetween",
                &today,
                call!(host, "date", &self.at, &zone, n - 1.)?
            )?)?
        } else {
            Array::new()
        };
        let dates = requested
            .iter()
            .chain(preview.iter())
            .map(|d| string(&d))
            .collect::<Result<BTreeSet<_>>>()?;
        let riding = coalesce(get(&self.raw, "riding"), obj! {});
        let default = if days.is_truthy() {
            get(&get(&self.settings, "planning"), "window")
        } else {
            "daylight".into()
        };
        let window = coalesce(get(&riding, "window"), default);
        let make = |date: Value, window: Value| -> Result {
            let riding = extend(&riding, &obj! {"window"=>window});
            let patch = extend(&self.raw, &obj! {"date"=>date,"riding"=>riding});
            self.c.validate(
                "resolved",
                &call!(host, "recommendationWithSettings", patch, &self.settings)?,
            )
        };
        let inputs = Array::new();
        for date in dates {
            inputs.push(&make(date.into(), window.clone())?);
        }
        let input = if inputs.length() == 0 {
            make(today, "daylight".into())?
        } else {
            inputs.get(0)
        };
        Ok(Calendar {
            requested,
            range: selection,
            expired,
            preview,
            inputs,
            input,
        })
    }

    pub(super) async fn execute(self) -> Result {
        let c = self.c;
        let host = &c.host;
        let Calendar {
            requested,
            range: initial_range,
            expired,
            preview,
            inputs,
            input,
        } = self.calendar()?;
        let preferences = get(&input, "preferences");
        let route_id = get(&self.tracked, "route_id");
        let departure = get(&self.tracked, "departure_at");
        for id in array(&get(&self.raw, "routeIds"))?.iter() {
            if id != route_id && !self.routes.iter().any(|r| get(&r, "id") == id) {
                return Err(missing(c));
            }
        }
        let context = call!(host, "comparisonContext", &self.at)?;
        set(&context, "refreshDates", &requested);
        let pinned = if self.tracked.is_truthy() {
            let pin = call!(host, "exactDepartureInput", &input, &departure)?;
            if pin.is_truthy() {
                set(
                    &context,
                    "pinned",
                    obj! {"routeId"=>&route_id,"departureAt"=>&departure,"input"=>&pin},
                );
            }
            pin
        } else {
            Value::NULL
        };
        let comparison = task!(
            host,
            "evaluateComparisons",
            &self.routes,
            &inputs,
            &input,
            context
        )?;
        let daily = array(&get(&comparison, "comparisons"))?;
        let days = get(&self.raw, "days");
        let date = get(&self.raw, "date");
        let selected = Array::new();
        let results = Array::new();
        let mut specific = Value::NULL;
        for d in requested.iter() {
            if let Some(item) = daily
                .iter()
                .find(|row| get(&get(row, "input"), "date") == d)
            {
                if days.is_truthy()
                    && get(&get(&item, "summary"), "availabilityReason")
                        == "outside_forecast_horizon"
                {
                    continue;
                }
                let result = get(&item, "result");
                if d == date {
                    specific = result.clone();
                }
                results.push(&result);
            }
            selected.push(&d);
        }
        let resolved = if !days.is_truthy() {
            initial_range
        } else if selected.length() == 0 {
            Value::NULL
        } else {
            let r = extend(&initial_range, &range(&selected));
            set(&r, "dates", &selected);
            r
        };
        let standards = get(&preferences, "minimumStandards");
        let minimum = Object::keys(standards.unchecked_ref::<Object>()).length() > 0;
        let scoped = if specific.is_truthy() {
            specific
        } else {
            call!(host, "mergeDays", &results, minimum)?
        };
        let at = call!(self.at, "toISOString")?;
        let route = self
            .routes
            .iter()
            .find(|r| get(r, "id") == route_id)
            .unwrap_or(Value::UNDEFINED);
        let evaluation = call!(
            host,
            "pinDeparture",
            &scoped,
            get(&comparison, "pinned"),
            &self.tracked,
            route,
            &input,
            &at
        )?;
        let target = if self.tracked.is_truthy() {
            obj! {"routeId"=>&route_id,"trackedRideId"=>get(&self.tracked,"id"),"departureAt"=>&departure}
        } else {
            Value::UNDEFINED
        };
        let period = coalesce(
            days.clone(),
            obj! {"kind"=>"dates","dates"=>Array::of1(&get(&input,"date"))},
        );
        let changes = task!(
            host,
            "rememberScoreChanges",
            &evaluation,
            &self.routes,
            period,
            &input,
            call!(host, "scoreSources", &comparison)?,
            call!(host, "scoreHistory", &comparison)?,
            &c.owner,
            &self.at,
            call!(host, "scoreChangeStore")?,
            target
        )?;
        let rankings = array(&get(&evaluation, "rankings"))?;
        let unranked = array(&get(&evaluation, "unranked"))?;
        let day_refs = Map::new();
        let display = get(&self.raw, "displayOnly").is_truthy();
        // Display requests retain score history but never consume feedback or
        // tracking quotas, including references for individual preview dates.
        let (refs, recommendation_id) = if display {
            (Map::new().into(), Value::NULL)
        } else {
            let requested_inputs: Array = inputs
                .iter()
                .filter(|i| requested.includes(&get(i, "date"), 0))
                .collect();
            let context = call!(
                host,
                "contextFor",
                &comparison,
                requested_inputs,
                &self.records,
                &at,
                &scoped
            )?;
            let picks = Array::new();
            for r in rankings.iter().chain(unranked.iter()) {
                let push = |candidate: Value| {
                    if candidate.is_truthy() {
                        picks.push(&obj! {"routeId"=>get(&r,"routeId"),"candidate"=>candidate});
                    }
                };
                if !get(&r, "trackedDeparture").is_truthy() {
                    push(get(&r, "best"))
                }
                for a in array(&get(&r, "alternatives"))?.iter() {
                    push(a)
                }
                push(get(&r, "betterDeparture"));
            }
            let refs = task!(host, "issueReferences", &c.db, &c.owner, &context, picks)?;
            if pinned.is_truthy() {
                if let Some(best) = rankings
                    .iter()
                    .find(|r| get(r, "trackedDeparture").is_truthy())
                    .map(|r| get(&r, "best"))
                    .filter(Value::is_truthy)
                {
                    let extra = extend(
                        &context,
                        &obj! {"pinnedInput"=>&pinned,"assessmentFreshUntil"=>get(&comparison,"pinnedRefreshAt")},
                    );
                    let entries = task!(
                        host,
                        "issueReferences",
                        &c.db,
                        &c.owner,
                        extra,
                        Array::of1(&obj! {"routeId"=>&route_id,"candidate"=>best})
                    )?;
                    for entry in Array::from(&entries).iter() {
                        let pair = array(&entry)?;
                        call!(refs, "set", pair.get(0), pair.get(1))?;
                    }
                }
            }
            // Ordering is deliberate: references share per-owner storage quotas.
            for row in daily.iter() {
                let i = get(&row, "input");
                let result = get(&row, "result");
                let first = array(&get(&result, "rankings"))?.get(0);
                let picks = Array::new();
                if get(&first, "best").is_truthy() {
                    picks.push(
                        &obj! {"routeId"=>get(&first,"routeId"),"candidate"=>get(&first,"best")},
                    );
                }
                let ctx = call!(
                    host,
                    "contextFor",
                    &comparison,
                    Array::of1(&i),
                    &self.records,
                    &at,
                    result
                )?;
                day_refs.set(
                    &get(&i, "date"),
                    &task!(host, "issueReferences", &c.db, &c.owner, ctx, picks)?,
                );
            }
            let routes: Array = self
                .routes
                .iter()
                .map(|r| obj! {"id"=>get(&r,"id"),"sourceHash"=>get(&r,"sourceHash")})
                .collect();
            let ranked:Array=rankings.iter().map(|r|obj!{"routeId"=>get(&r,"routeId"),"rank"=>get(&r,"rank"),"best"=>get(&r,"best")}).collect();
            let other: Array = unranked
                .iter()
                .map(|r| obj! {"routeId"=>get(&r,"routeId"),"best"=>get(&r,"best")})
                .collect();
            let snapshot = obj! {"schemaVersion"=>1,"algorithmVersion"=>get(host,"algorithm"),"routes"=>routes,"dates"=>&selected,
            "preferences"=>&preferences,"timeZone"=>get(&input,"timeZone"),"riding"=>get(&input,"riding"),
            "history"=>get(&comparison,"history"),"weather"=>get(&comparison,"weather"),"rankings"=>ranked,"unranked"=>other};
            (
                refs,
                task!(host, "recordRecommendation", &c.db, &c.owner, &at, snapshot)?,
            )
        };
        let step = get(&get(&input, "riding"), "departureStepMinutes");
        let present = |items: &Array, ranked: bool| -> Result<Array> {
            let output = Array::new();
            for r in items.iter() {
                let id = get(&r, "routeId");
                let row = call!(host, "presentRoute", &r, &step)?;
                let best = get(&r, "best");
                let value = if best.is_truthy() {
                    let value = if ranked {
                        call!(host, "withReference", &best, &id, &refs)?
                    } else {
                        extend(&best, &obj! {})
                    };
                    set(&value, "scoreChange", null(call!(changes, "get", &id)?));
                    value
                } else {
                    Value::NULL
                };
                set(&row, "best", value);
                let alternatives = Array::new();
                for candidate in array(&get(&r, "alternatives"))?.iter() {
                    alternatives.push(&call!(host, "withReference", candidate, &id, &refs)?);
                }
                set(&row, "alternatives", alternatives);
                if get(&r, "trackedDeparture").is_truthy() {
                    let better = get(&r, "betterDeparture");
                    set(
                        &row,
                        "betterDeparture",
                        if better.is_truthy() {
                            call!(host, "withReference", better, &id, &refs)?
                        } else {
                            Value::NULL
                        },
                    );
                }
                if ranked {
                    set(&row, "rank", get(&r, "rank"));
                }
                output.push(&row);
            }
            Ok(output)
        };
        let summaries = Array::new();
        for item in daily.iter() {
            let summary = get(&item, "summary");
            let day = get(&summary, "date");
            let best = get(&summary, "best");
            let id = get(&summary, "recommendedRouteId");
            let best = if best.is_truthy() && id.is_truthy() {
                call!(
                    host,
                    "withReference",
                    best,
                    id,
                    coalesce(day_refs.get(&day), Map::new().into())
                )?
            } else {
                Value::NULL
            };
            summaries.push(&extend(
                &summary,
                &obj! {"selected"=>selected.includes(&day,0),"best"=>best},
            ));
        }
        let id = get(&evaluation, "recommendedRouteId");
        let status = get(&evaluation, "minimumStandardsStatus");
        let recommendation = if id.is_truthy() {
            obj! {"routeId"=>id,"kind"=>if status=="match_found"||status=="not_configured"{"best_pick"}else{"best_available"}}
        } else {
            Value::NULL
        };
        let temperatures = obj! {};
        for item in inputs.iter().chain(Some(pinned).filter(Value::is_truthy)) {
            js_sys::Reflect::set(
                &temperatures,
                &get(&item, "date"),
                &call!(host, "resolveMinimumTemperature", item)?,
            )?;
        }
        let response = extend(
            &evaluation,
            &obj! {
                "recommendationId"=>recommendation_id,"rankings"=>present(&rankings,true)?,"unranked"=>present(&unranked,false)?,
                "recommendation"=>recommendation,"range"=>resolved,"expired"=>expired,"previewRange"=>range(&preview),
                "days"=>summaries,"history"=>get(&comparison,"history"),"generatedAt"=>at,"date"=>null(date),"timeZone"=>get(&input,"timeZone"),
                "resolvedPreferences"=>&preferences,"preferenceLevels"=>call!(host,"preferenceLevels",&preferences)?,
                "resolvedMinimumTemperatures"=>temperatures,"resolvedMinimumTemperature"=>call!(host,"resolveMinimumTemperature",&input)?,
                "riding"=>get(&input,"riding"),"forecast"=>get(&comparison,"forecast"),
                "assumptions"=>call!(host,"assumptions",&input,&comparison)?,"weather"=>get(&comparison,"weather")
            },
        );
        if expired {
            set(
                &response,
                "message",
                "These dates have passed. Choose available dates.",
            );
        } else if days.is_truthy() && selected.length() == 0 {
            set(
                &response,
                "message",
                "Forecasts for the selected dates are not available yet.",
            );
        }
        Ok(response)
    }
}
