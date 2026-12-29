-- One chosen day per shortlisted route, independent of tracking and alerts.
CREATE TABLE route_plans (
  owner_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  date TEXT NOT NULL,
  window_json TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, route_id),
  FOREIGN KEY (owner_id, route_id) REFERENCES routes(owner_id, id) ON DELETE CASCADE
);

-- Keep removals atomic with shortlist writes from every client.
CREATE TRIGGER clear_removed_route_plans
AFTER UPDATE OF selection_json ON route_selections
BEGIN
  DELETE FROM route_plans WHERE owner_id = NEW.owner_id AND route_id NOT IN (
    SELECT value FROM json_each(NEW.selection_json, '$.routeIds')
  );
END;
CREATE TRIGGER clear_deleted_selection_plans
AFTER DELETE ON route_selections
BEGIN
  DELETE FROM route_plans WHERE owner_id = OLD.owner_id;
END;
