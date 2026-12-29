use super::*;

// All timelines order newest first. Keep the legacy tie break on ascending
// UUID and bind ride-list/assessment cursors to their original filter.
struct Page {
    limit: u32,
    filter: Value,
    cursor: Value,
}
impl Page {
    fn new(c: &Request, query: &Value, filter: Value) -> Result<Self> {
        let limit = number(&get(query, "limit"))? as u32;
        let raw = get(query, "cursor");
        let cursor = if raw.is_truthy() {
            let (schema, message) = if filter.is_undefined() {
                (
                    "notificationCursor",
                    "Use the returned notification cursor.",
                )
            } else {
                (
                    "trackingCursor",
                    "Use the returned cursor with the same filters.",
                )
            };
            let invalid = || c.error(400, "INVALID_CURSOR", message);
            let decoded = call!(c.host, "decodeTrackingCursor", raw).map_err(|_| invalid())?;
            let cursor = c.validate(schema, &decoded).map_err(|_| invalid())?;
            if get(&cursor, "filter") != filter {
                return Err(invalid());
            }
            cursor
        } else {
            Value::NULL
        };
        Ok(Self {
            limit,
            filter,
            cursor,
        })
    }

    async fn read(
        &self,
        c: &Request,
        mut sql: String,
        mut args: Vec<Value>,
        prefix: &str,
    ) -> Result<(Array, Value)> {
        if self.cursor.is_truthy() {
            sql.push_str(&format!(
                " AND ({prefix}created_at < ? OR ({prefix}created_at = ? AND {prefix}id > ?))"
            ));
            let at = get(&self.cursor, "at");
            args.extend([at.clone(), at, get(&self.cursor, "id")]);
        }
        sql.push_str(&format!(
            " ORDER BY {prefix}created_at DESC,{prefix}id LIMIT ?"
        ));
        args.push((self.limit + 1).into());
        let rows = c.rows(&sql, &args).await?;
        let next = if rows.length() > self.limit {
            rows.pop();
            let last = rows.get(self.limit - 1);
            call!(
                c.host,
                "encodeTrackingCursor",
                obj! {"at"=>get(&last,"created_at"),"id"=>get(&last,"id"),"filter"=>&self.filter}
            )?
        } else {
            Value::NULL
        };
        Ok((rows, next))
    }
}

pub(super) async fn history(c: &Request, notifications: bool) -> Result {
    let id = c.id()?;
    if !exists(c, &id).await? {
        return Err(missing(c));
    }
    let query = c.query(if notifications {
        "notificationList"
    } else {
        "trackingHistory"
    })?;
    let page = Page::new(
        c,
        &query,
        if notifications {
            Value::UNDEFINED
        } else {
            id.clone()
        },
    )?;
    let sql = if notifications {
        "SELECT n.id,n.created_at,n.expires_at AS expiresAt,n.accepted_at AS acceptedAt,n.status,n.decision_json,
          (SELECT COUNT(*) FROM push_deliveries WHERE notification_id = n.id AND status = 'accepted') AS devicesAccepted,
          (SELECT COUNT(*) FROM push_deliveries WHERE notification_id = n.id AND status = 'pending') AS devicesPending
          FROM tracking_notifications n WHERE owner_id = ? AND plan_id = ?"
    } else {
        "SELECT id,created_at,assessment_json FROM tracking_assessments WHERE owner_id = ? AND plan_id = ?"
    };
    let (rows, next) = page
        .read(c, sql.into(), vec![c.owner.clone(), id], "")
        .await?;
    let result = Array::new();
    for row in rows.iter() {
        let entry = obj! {"id"=>get(&row,"id"),"createdAt"=>get(&row,"created_at")};
        if notifications {
            for key in [
                "expiresAt",
                "acceptedAt",
                "status",
                "devicesAccepted",
                "devicesPending",
            ] {
                set(&entry, key, get(&row, key));
            }
            set(&entry, "decision", parse(c, get(&row, "decision_json"))?);
        } else {
            set(
                &entry,
                "assessment",
                parse(c, get(&row, "assessment_json"))?,
            );
        }
        result.push(&entry);
    }
    let response = obj! {"nextCursor"=>next};
    set(
        &response,
        if notifications {
            "notifications"
        } else {
            "assessments"
        },
        result,
    );
    c.json(response)
}

pub(super) async fn rides(c: &Request) -> Result {
    let query = c.query("trackingList")?;
    let state = get(&query, "state");
    let route = get(&query, "routeId");
    let page = Page::new(
        c,
        &query,
        json(&Array::of2(&state, &null(route.clone())).into())?,
    )?;
    let now = c.iso()?;
    // Project the three scalar values needed for the summary in D1. Reading
    // both full snapshots could transfer up to 40 MB for a single page.
    let mut sql=String::from("SELECT p.id,p.route_id,p.departure_at,p.finish_at,p.time_zone,p.created_at,p.state,
        p.ended_at,p.ended_reason,p.version,p.alerts_json,p.refresh_result,p.refresh_reason,p.lease_until,p.last_attempt_at,p.last_success_at,
        json_extract(p.baseline_json,'$.pick.candidate.score') AS originalScore,
        json_extract(a.assessment_json,'$.context.weather.refreshAt') AS refreshAt,
        json_extract(a.assessment_json,'$.context.assessmentFreshUntil') AS assessmentFreshUntil
        FROM tracked_rides p LEFT JOIN tracking_assessments a ON a.owner_id = p.owner_id AND a.plan_id = p.id AND a.id = p.latest_id
        WHERE p.owner_id = ?");
    let mut args = vec![c.owner.clone()];
    if state != "all" {
        sql.push_str(if state == "active" {
            " AND (p.state = 'active' AND p.finish_at > ?)"
        } else {
            " AND (p.state = 'inactive' OR p.finish_at <= ?)"
        });
        args.push(now.clone());
    }
    if route.is_truthy() {
        sql.push_str(" AND p.route_id = ?");
        args.push(route);
    }
    let (rows, next) = page.read(c, sql, args, "p.").await?;
    let rides = Array::new();
    for row in rows.iter() {
        let summary = projection(
            c,
            &row,
            &now,
            get(&row, "refreshAt"),
            get(&row, "assessmentFreshUntil"),
        )?;
        set(&summary, "originalScore", get(&row, "originalScore"));
        rides.push(&summary);
    }
    let account = account(c, &now).await?;
    c.json(extend(
        &obj! {"rides"=>rides,"capabilities"=>devices::capabilities(c)?,"nextCursor"=>next},
        &account,
    ))
}
