CREATE TABLE "page_limit_roles" (
	"limit_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	CONSTRAINT "page_limit_roles_limit_id_role_id_pk" PRIMARY KEY("limit_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "page_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"origin" text DEFAULT 'own' NOT NULL,
	"set_by" uuid,
	"set_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_role_members" (
	"role_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"given_by" uuid,
	"given_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_role_members_user_id_role_id_pk" PRIMARY KEY("user_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"sort_order" double precision DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_roles_id_ws_uq" UNIQUE("id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "error_shown" text;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "ran_as" uuid;--> statement-breakpoint
ALTER TABLE "page_limit_roles" ADD CONSTRAINT "page_limit_roles_limit_id_page_limits_id_fk" FOREIGN KEY ("limit_id") REFERENCES "public"."page_limits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_limit_roles" ADD CONSTRAINT "page_limit_roles_role_id_workspace_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."workspace_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_limits" ADD CONSTRAINT "page_limits_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_limits" ADD CONSTRAINT "page_limits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_limits" ADD CONSTRAINT "page_limits_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_role_members" ADD CONSTRAINT "workspace_role_members_given_by_users_id_fk" FOREIGN KEY ("given_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_role_members" ADD CONSTRAINT "workspace_role_members_role_fk" FOREIGN KEY ("role_id","workspace_id") REFERENCES "public"."workspace_roles"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_role_members" ADD CONSTRAINT "workspace_role_members_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_roles" ADD CONSTRAINT "workspace_roles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_roles" ADD CONSTRAINT "workspace_roles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_limit_roles_role_idx" ON "page_limit_roles" USING btree ("role_id");--> statement-breakpoint
CREATE UNIQUE INDEX "page_limits_own_uq" ON "page_limits" USING btree ("page_id") WHERE "page_limits"."origin" = 'own';--> statement-breakpoint
CREATE INDEX "page_limits_page_idx" ON "page_limits" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX "page_limits_ws_idx" ON "page_limits" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "workspace_role_members_role_idx" ON "workspace_role_members" USING btree ("role_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_roles_name_uq" ON "workspace_roles" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_ran_as_users_id_fk" FOREIGN KEY ("ran_as") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Who sees a limited page (docs/adr/3012-*, 3013-*). Hand-written from here on: drizzle-kit does not model functions
-- or triggers. `pages.scope` says 'limited' for a page in the shared section with a limit on it or above it. The
-- database keeps that right for every way a page is made, moved or deleted. A server that does not know the word
-- shows such a page to nobody.
--
-- Does the limit let the person pass? One of its roles, or an invitation to that very page. What a page was limited by at
-- an older place is not opened by an invitation from before the move: that person did not see the page there either.
CREATE OR REPLACE FUNCTION inkling_limit_lets(lim uuid, page uuid, origin text, since timestamptz, person uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT EXISTS (SELECT 1 FROM page_limit_roles lr JOIN workspace_role_members rm ON rm.role_id = lr.role_id AND rm.user_id = person WHERE lr.limit_id = lim)
      OR EXISTS (SELECT 1 FROM page_grants g WHERE g.page_id = page AND g.user_id = person AND (origin = 'own' OR g.updated_at > since))
$$;--> statement-breakpoint
-- Does a limit stand on the page or anywhere above it? A parent that is not there counts as one.
CREATE OR REPLACE FUNCTION inkling_limited(page uuid, parent uuid)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE cur uuid := page; up uuid := parent; steps int := 0;
BEGIN
  LOOP
    IF EXISTS (SELECT 1 FROM page_limits l WHERE l.page_id = cur) THEN RETURN true; END IF;
    IF up IS NULL THEN RETURN false; END IF;
    cur := up; steps := steps + 1;
    SELECT p.parent_id INTO up FROM pages p WHERE p.id = cur;
    IF NOT FOUND OR steps > 64 THEN RETURN true; END IF;
  END LOOP;
END $$;--> statement-breakpoint
-- May this person see this page, as far as its section and its limits go? For one page, or many people. Whether they are in the
-- workspace at all is asked elsewhere.
CREATE OR REPLACE FUNCTION inkling_sees(page uuid, person uuid)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE cur uuid; ws uuid; sc text; author uuid; steps int := 0;
BEGIN
  SELECT p.scope, p.created_by, p.workspace_id INTO sc, author, ws FROM pages p WHERE p.id = page;
  IF sc = 'shared' THEN RETURN true; END IF;
  IF person IS NULL OR sc IS NULL THEN RETURN false; END IF;
  IF sc = 'private' THEN RETURN coalesce(author = person, false); END IF;
  IF sc <> 'limited' THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ws AND m.user_id = person AND m.role IN ('owner', 'admin')) THEN RETURN true; END IF;
  cur := page;
  WHILE cur IS NOT NULL LOOP
    IF steps > 64 OR EXISTS (SELECT 1 FROM page_limits l WHERE l.page_id = cur AND NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, person)) THEN RETURN false; END IF;
    SELECT p.parent_id INTO cur FROM pages p WHERE p.id = cur;
    steps := steps + 1;
  END LOOP;
  RETURN true;
END $$;--> statement-breakpoint
-- The same for a list: the pages limits keep from this person, in the workspaces they are in. Asked once in a statement.
CREATE OR REPLACE FUNCTION inkling_limits_hide(person uuid)
RETURNS SETOF uuid LANGUAGE plpgsql STABLE PARALLEL SAFE ROWS 100 AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM page_limits) THEN RETURN; END IF;
  RETURN QUERY
  WITH RECURSIVE hid(id) AS (
    SELECT l.page_id FROM page_limits l
     WHERE l.workspace_id IN (
             SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = person AND m.role NOT IN ('owner', 'admin')
             UNION
             SELECT p.workspace_id FROM page_grants g JOIN pages p ON p.id = g.page_id
              WHERE g.user_id = person AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.user_id = person AND m.workspace_id = p.workspace_id))
       AND NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, person)
    UNION
    SELECT c.id FROM pages c JOIN hid h ON c.parent_id = h.id
  ) SELECT hid.id FROM hid;
END $$;--> statement-breakpoint
-- The workspaces this person is in, as a member or as a guest.
CREATE OR REPLACE FUNCTION inkling_places(person uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE PARALLEL SAFE ROWS 10 AS $$
  SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = person
  UNION SELECT p.workspace_id FROM page_grants g JOIN pages p ON p.id = g.page_id WHERE g.user_id = person
$$;--> statement-breakpoint
-- shared or limited is not for the writer to say. A limited page is on no public link, and does not get its link back.
CREATE OR REPLACE FUNCTION inkling_limits_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scope = 'private' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM page_limits l WHERE l.workspace_id = NEW.workspace_id) AND inkling_limited(NEW.id, NEW.parent_id) THEN
    NEW.scope := 'limited';
    NEW.share_token := NULL; NEW.share_token_enc := NULL; NEW.share_expires_at := NULL; NEW.share_starts_at := NULL;
    NEW.share_password_hash := NULL; NEW.share_allow_download := false; NEW.share_include_charts := false;
    NEW.share_charts_by := NULL; NEW.share_chart_sources := NULL;
    IF TG_OP = 'UPDATE' AND NEW.kind = 'collection' THEN
      DELETE FROM collection_form_links f USING collection_views v WHERE v.id = f.view_id AND v.page_id = NEW.id;
    END IF;
  ELSE
    NEW.scope := 'shared';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_limits_scope BEFORE INSERT OR UPDATE OF parent_id, scope, share_token ON pages FOR EACH ROW EXECUTE FUNCTION inkling_limits_scope();--> statement-breakpoint
-- Brings everything from `root` down in line with the limits: the pages, and what the change log says about them.
CREATE OR REPLACE FUNCTION inkling_limits_settle(root uuid)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE ids uuid[]; n int;
BEGIN
  WITH RECURSIVE sub(id, lim) AS (
    SELECT p.id, inkling_limited(p.id, p.parent_id) FROM pages p WHERE p.id = root
    UNION ALL
    SELECT c.id, s.lim OR EXISTS (SELECT 1 FROM page_limits l WHERE l.page_id = c.id) FROM pages c JOIN sub s ON c.parent_id = s.id
  ), changed AS (
    UPDATE pages p SET scope = CASE WHEN s.lim THEN 'limited' ELSE 'shared' END FROM sub s
     WHERE p.id = s.id AND p.scope <> 'private' AND (p.scope = 'limited') <> s.lim RETURNING p.id
  ) SELECT array_agg(s.id), (SELECT count(*) FROM changed) INTO ids, n FROM sub s;
  UPDATE page_changes c SET scope = p.scope FROM pages p
   WHERE p.id = ANY(ids) AND c.page_id = p.id AND p.scope <> 'private' AND c.scope IN ('shared', 'limited') AND c.scope <> p.scope;
  RETURN n;
END $$;--> statement-breakpoint
-- The limits on a page and above it.
CREATE OR REPLACE FUNCTION inkling_limits_from(place uuid)
RETURNS SETOF page_limits LANGUAGE sql STABLE PARALLEL SAFE AS $$
  WITH RECURSIVE up(id, parent_id, depth) AS (
    SELECT p.id, p.parent_id, 0 FROM pages p WHERE p.id = place
    UNION ALL
    SELECT p.id, p.parent_id, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.depth < 64
  ) SELECT l.* FROM up JOIN page_limits l ON l.page_id = up.id
$$;--> statement-breakpoint
-- Page `target` keeps what limits `place`, except what limits `here` too (docs/adr/3014-*). Kept again, a limit starts anew.
CREATE OR REPLACE FUNCTION inkling_limits_keep(target uuid, ws uuid, place uuid, here uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE o page_limits; roles uuid[]; k uuid;
BEGIN
  FOR o IN SELECT l.* FROM inkling_limits_from(place) l WHERE l.id NOT IN (SELECT n.id FROM inkling_limits_from(here) n) LOOP
    roles := ARRAY(SELECT lr.role_id FROM page_limit_roles lr WHERE lr.limit_id = o.id ORDER BY 1);
    SELECT l.id INTO k FROM page_limits l WHERE l.page_id = target AND l.origin = 'kept'
       AND ARRAY(SELECT lr.role_id FROM page_limit_roles lr WHERE lr.limit_id = l.id ORDER BY 1) = roles ORDER BY l.set_at, l.id LIMIT 1;
    IF FOUND THEN
      UPDATE page_limits SET set_at = clock_timestamp() WHERE id = k;
    ELSE
      INSERT INTO page_limits (page_id, workspace_id, origin, set_by) VALUES (target, ws, 'kept', o.set_by) RETURNING id INTO k;
      INSERT INTO page_limit_roles (limit_id, role_id) SELECT k, r FROM unnest(roles) r;
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
-- Another parent: a page takes the limits it leaves along, so moving never opens it. Runs before pages_limits_scope
-- (triggers run in the order of their names), which then sees them.
CREATE OR REPLACE FUNCTION inkling_limits_leaving() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM page_limits l WHERE l.workspace_id = OLD.workspace_id) THEN
    PERFORM inkling_limits_keep(OLD.id, OLD.workspace_id, OLD.parent_id, NEW.parent_id);
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_limits_leaving BEFORE UPDATE OF parent_id ON pages FOR EACH ROW WHEN (NEW.parent_id IS DISTINCT FROM OLD.parent_id) EXECUTE FUNCTION inkling_limits_leaving();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inkling_limits_moved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM page_limits l WHERE l.workspace_id = NEW.workspace_id) THEN PERFORM inkling_limits_settle(NEW.id); END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_limits_moved AFTER UPDATE OF parent_id ON pages FOR EACH ROW WHEN (NEW.parent_id IS DISTINCT FROM OLD.parent_id) EXECUTE FUNCTION inkling_limits_moved();--> statement-breakpoint
-- Deleted for good: who could see the page cannot be asked any more, so what the change log says of it is shown to nobody, and
-- the automation runs on a row, which are listed for the whole database, go with it. Whatever it is now: its author may have taken
-- it to Private first, and the lines from before still say 'limited'. Runs of rules that wrote to a database keep only the text without its name.
CREATE OR REPLACE FUNCTION inkling_limits_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE page_changes c SET scope = 'closed' WHERE c.page_id = OLD.id AND (c.scope = 'limited' OR (OLD.scope = 'limited' AND c.scope = 'shared'));
  DELETE FROM automation_runs r USING collection_automations a WHERE a.workspace_id = OLD.workspace_id AND r.automation_id = a.id AND r.row_id = OLD.id;
  IF OLD.kind = 'collection' THEN
    UPDATE automation_runs r SET error = coalesce(r.error_shown, 'this action was refused') FROM collection_automations a
     WHERE a.workspace_id = OLD.workspace_id AND r.automation_id = a.id AND r.error IS DISTINCT FROM r.error_shown AND position(OLD.id::text IN a.actions::text) > 0;
  END IF;
  RETURN OLD;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_limits_gone BEFORE DELETE ON pages FOR EACH ROW EXECUTE FUNCTION inkling_limits_gone();--> statement-breakpoint
-- The Shared section holds shared and limited pages: a divider (0068) stands above both.
CREATE OR REPLACE FUNCTION inkling_section_head(self uuid, ws uuid, parent uuid, in_scope text, author uuid, is_pinned boolean, sort double precision, made timestamptz, OUT head uuid, OUT exact boolean)
LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE by_title boolean;
BEGIN
  exact := true;
  IF NOT EXISTS (SELECT 1 FROM pages d JOIN page_role_access a ON a.page_id = d.id AND a.slot = 'section'
                  WHERE d.workspace_id = ws AND d.divider_before AND d.parent_id IS NOT DISTINCT FROM parent) THEN
    RETURN;
  END IF;
  IF parent IS NOT NULL THEN SELECT p.child_sort = 'title' INTO by_title FROM pages p WHERE p.id = parent;
  ELSIF in_scope = 'private' THEN SELECT m.private_child_sort = 'title' INTO by_title FROM workspace_members m WHERE m.workspace_id = ws AND m.user_id = author;
  ELSE SELECT w.root_child_sort = 'title' INTO by_title FROM workspaces w WHERE w.id = ws;
  END IF;
  IF coalesce(by_title, false) THEN
    exact := false;
    SELECT d.id INTO head FROM pages d JOIN page_role_access a ON a.page_id = d.id AND a.slot = 'section'
     WHERE d.workspace_id = ws AND d.divider_before AND d.parent_id IS NOT DISTINCT FROM parent AND (d.scope = 'private') = (in_scope = 'private') AND d.deleted_at IS NULL
       AND (in_scope <> 'private' OR d.created_by IS NOT DISTINCT FROM author)
     ORDER BY array_position(ARRAY['none', 'read', 'append', 'suggest', 'edit'], a.level), d.id LIMIT 1;
    RETURN;
  END IF;
  SELECT d.id INTO head FROM pages d
   WHERE d.workspace_id = ws AND d.divider_before AND d.parent_id IS NOT DISTINCT FROM parent AND (d.scope = 'private') = (in_scope = 'private') AND d.deleted_at IS NULL
     AND (in_scope <> 'private' OR d.created_by IS NOT DISTINCT FROM author)
     AND (NOT d.pinned, d.sort_order, d.created_at, d.id) <= (NOT is_pinned, sort, made, self)
   ORDER BY (NOT d.pinned) DESC, d.sort_order DESC, d.created_at DESC, d.id DESC LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = head AND a.slot = 'section') THEN head := NULL; END IF;
END $$;