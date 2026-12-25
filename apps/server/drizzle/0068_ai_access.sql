CREATE TABLE "ai_access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"slot" text DEFAULT 'page' NOT NULL,
	"level" text,
	"format" text DEFAULT 'free' NOT NULL,
	"headings" jsonb,
	"status" text DEFAULT 'open' NOT NULL,
	"requested_by" uuid,
	"via" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "page_role_access" (
	"page_id" uuid NOT NULL,
	"role" text NOT NULL,
	"slot" text DEFAULT 'page' NOT NULL,
	"layer" text DEFAULT 'person' NOT NULL,
	"set_by" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"level" text NOT NULL,
	"format" text DEFAULT 'free' NOT NULL,
	"headings" jsonb,
	"opens" boolean DEFAULT false NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_role_access_page_id_role_slot_layer_set_by_pk" PRIMARY KEY("page_id","role","slot","layer","set_by"),
	CONSTRAINT "page_role_access_level_ck" CHECK ("page_role_access"."level" IN ('none','read','append','suggest','edit')),
	CONSTRAINT "page_role_access_format_ck" CHECK ("page_role_access"."format" IN ('free','dated','list','template') AND ("page_role_access"."format" = 'free' OR "page_role_access"."level" = 'append')),
	CONSTRAINT "page_role_access_opens_ck" CHECK (NOT "page_role_access"."opens" OR ("page_role_access"."layer" = 'person' AND "page_role_access"."level" <> 'none'))
);
--> statement-breakpoint
CREATE TABLE "page_role_hidden_gone" (
	"page_id" uuid NOT NULL,
	"role" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"gone_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_role_hidden_gone_page_id_role_pk" PRIMARY KEY("page_id","role")
);
--> statement-breakpoint
CREATE TABLE "page_sections" (
	"page_id" uuid PRIMARY KEY NOT NULL,
	"head_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "collection_row_templates" ADD COLUMN "ai_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "templates" ADD COLUMN "ai_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_access_requests" ADD CONSTRAINT "ai_access_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_access_requests" ADD CONSTRAINT "ai_access_requests_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_access_requests" ADD CONSTRAINT "ai_access_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_access_requests" ADD CONSTRAINT "ai_access_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_role_access" ADD CONSTRAINT "page_role_access_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_role_access" ADD CONSTRAINT "page_role_access_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_role_hidden_gone" ADD CONSTRAINT "page_role_hidden_gone_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_sections" ADD CONSTRAINT "page_sections_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_sections" ADD CONSTRAINT "page_sections_head_id_pages_id_fk" FOREIGN KEY ("head_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_access_requests_open_uq" ON "ai_access_requests" USING btree ("page_id","slot") WHERE "ai_access_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "ai_access_requests_ws_idx" ON "ai_access_requests" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "page_role_access_ws_idx" ON "page_role_access" USING btree ("workspace_id","role","slot");--> statement-breakpoint
CREATE INDEX "page_role_access_hidden_idx" ON "page_role_access" USING btree ("workspace_id","role") WHERE "page_role_access"."level" = 'none';--> statement-breakpoint
CREATE INDEX "page_role_hidden_gone_ws_idx" ON "page_role_hidden_gone" USING btree ("workspace_id","role");--> statement-breakpoint
CREATE INDEX "page_sections_head_idx" ON "page_sections" USING btree ("head_id");--> statement-breakpoint
CREATE INDEX "pages_dividers_idx" ON "pages" USING btree ("workspace_id","parent_id") WHERE "pages"."divider_before";--> statement-breakpoint
-- Limits of a role on pages (docs/adr/2760-*, 2762-*, 2768-*). Hand-written from here on: drizzle-kit does not
-- model functions or triggers. What applies on a page is worked out in one place, by the server (aiRules.ts).
-- Here is what must hold for every way a page is made, moved or deleted (routes, imports, sync, restore,
-- code written later): a page keeps the limits of the place it leaves, and a new one stands under its divider.
--
-- What two limits allow together (twin of aiRuleMeet, packages/shared). Two that do not contain one another
-- (append and suggest, two different forms) have only reading in common.
CREATE OR REPLACE FUNCTION inkling_access_meet(la text, fa text, ha jsonb, lb text, fb text, hb jsonb, OUT level text, OUT format text, OUT headings jsonb)
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  level := 'read'; format := 'free'; headings := NULL;
  IF la = 'none' OR lb = 'none' THEN level := 'none';
  ELSIF la = 'edit' THEN level := lb; format := fb; headings := hb;
  ELSIF lb = 'edit' THEN level := la; format := fa; headings := ha;
  ELSIF la = 'suggest' AND lb = 'suggest' THEN level := 'suggest';
  ELSIF la = 'append' AND lb = 'append' THEN
    IF fa = 'free' THEN level := 'append'; format := fb; headings := hb;
    ELSIF fb = 'free' OR (fa = fb AND ha IS NOT DISTINCT FROM hb) THEN level := 'append'; format := fa; headings := ha;
    END IF;
  END IF;
END $$;--> statement-breakpoint
-- Does limit a allow nothing that b does not?
CREATE OR REPLACE FUNCTION inkling_access_within(la text, fa text, ha jsonb, lb text, fb text, hb jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT m.level = la AND m.format = fa AND m.headings IS NOT DISTINCT FROM ha FROM inkling_access_meet(la, fa, ha, lb, fb, hb) m
$$;--> statement-breakpoint
-- Is a page hidden from `for_role` in some workspace of this person, or was one that is gone now? Asked with every
-- token lookup, so a function: its plan is kept per connection.
CREATE OR REPLACE FUNCTION inkling_access_hides(for_role text, person uuid)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM page_role_access a JOIN workspace_members m ON m.workspace_id = a.workspace_id AND m.user_id = person
                  WHERE a.role = for_role AND a.level = 'none')
      OR EXISTS (SELECT 1 FROM page_role_hidden_gone g JOIN workspace_members m ON m.workspace_id = g.workspace_id AND m.user_id = person
                  WHERE g.role = for_role);
END $$;--> statement-breakpoint
-- The limits a page gets from the page `place` it is under: those of `place`, of the section it stands in, and of everything
-- above, up to a page a person opened further than its place (past it only 'none' counts). `leaving`: for a page that goes away from
-- there. An exception belongs to its place, so what it was made to comes along with its level; only one that opened everything
-- (edit) leaves nothing to keep.
CREATE OR REPLACE FUNCTION inkling_access_above(place uuid, for_role text, leaving boolean DEFAULT false)
RETURNS TABLE (level text, format text, headings jsonb, set_by uuid) LANGUAGE plpgsql STABLE AS $$
DECLARE cur uuid := place; up uuid; head uuid; r record; alone boolean; stops boolean; counting boolean := true; steps int := 0;
BEGIN
  WHILE cur IS NOT NULL AND steps <= 64 LOOP
    SELECT p.parent_id, s.head_id INTO up, head FROM pages p LEFT JOIN page_sections s ON s.page_id = p.id WHERE p.id = cur;
    alone := false; stops := false;
    FOR r IN SELECT a.* FROM page_role_access a WHERE a.page_id = cur AND a.role = for_role AND a.slot = 'page' LOOP
      IF r.opens AND (NOT leaving OR r.level = 'edit') THEN alone := true; END IF;
      IF r.level = 'none' OR (counting AND r.level <> 'edit') THEN
        level := r.level; format := r.format; headings := r.headings; set_by := r.set_by; RETURN NEXT;
      END IF;
    END LOOP;
    IF head IS NOT NULL AND NOT alone THEN
      FOR r IN SELECT a.* FROM page_role_access a WHERE a.page_id = head AND a.role = for_role AND a.slot = 'section' LOOP
        IF r.opens AND (NOT leaving OR r.level = 'edit') THEN stops := true; END IF;
        IF r.level = 'none' OR (counting AND r.level <> 'edit') THEN
          level := r.level; format := r.format; headings := r.headings; set_by := r.set_by; RETURN NEXT;
        END IF;
      END LOOP;
    END IF;
    IF alone OR stops THEN counting := false; END IF;
    cur := up; steps := steps + 1;
  END LOOP;
END $$;--> statement-breakpoint
-- Adds a limit a page keeps from a place it left; two by the same author become what both allow.
CREATE OR REPLACE FUNCTION inkling_access_keep(target uuid, ws uuid, for_role text, l text, f text, h jsonb, by_user uuid)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO page_role_access AS a (page_id, role, slot, layer, set_by, workspace_id, level, format, headings)
  VALUES (target, for_role, 'page', 'kept', by_user, ws, l, f, h)
  ON CONFLICT (page_id, role, slot, layer, set_by) DO UPDATE
     SET (level, format, headings) = (SELECT m.level, m.format, m.headings FROM inkling_access_meet(a.level, a.format, a.headings, EXCLUDED.level, EXCLUDED.format, EXCLUDED.headings) m),
         set_at = now()
$$;--> statement-breakpoint
-- Under a divider an admin opened further than its place, the limits above do not count. A page that gets there because
-- it or the divider was moved keeps them as its own.
CREATE OR REPLACE FUNCTION inkling_access_hold(target uuid, ws uuid, place uuid, head uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE o record;
BEGIN
  FOR o IN SELECT DISTINCT a.role FROM page_role_access a WHERE a.page_id = head AND a.slot = 'section' AND a.opens LOOP
    IF NOT EXISTS (SELECT 1 FROM page_role_access e WHERE e.page_id = target AND e.role = o.role AND e.slot = 'page' AND e.opens AND e.level = 'edit') THEN
      PERFORM inkling_access_keep(target, ws, o.role, n.level, n.format, n.headings, n.set_by) FROM inkling_access_above(place, o.role) n WHERE n.level <> 'none';
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
-- Puts pages under the dividers `heads` (null = under none that has a limit), a whole list in one call. A page keeps the
-- limits of the section it leaves, unless the new one has the same author's limit that is at least as strict; it
-- drops what it kept once it is back under the same limit of the same author. An exception ends where another section begins.
-- `meant`: the pages are new, or the level of the section is being set: they take it as it is.
CREATE OR REPLACE FUNCTION inkling_sections_point(ids uuid[], heads uuid[], meant boolean DEFAULT false)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE moved uuid[]; olds uuid[]; news uuid[]; which text;
BEGIN
  SELECT array_agg(w.id), array_agg(s.head_id), array_agg(w.head) INTO moved, olds, news
    FROM unnest(ids, heads) AS w(id, head) LEFT JOIN page_sections s ON s.page_id = w.id
   WHERE s.head_id IS DISTINCT FROM w.head;
  IF moved IS NULL THEN RETURN 0; END IF;
  -- one layer at a time: a statement may write each kept row only once
  FOREACH which IN ARRAY ARRAY['person', 'ai'] LOOP
    INSERT INTO page_role_access AS a (page_id, role, slot, layer, set_by, workspace_id, level, format, headings)
    SELECT c.id, o.role, 'page', 'kept', o.set_by, o.workspace_id, o.level, o.format, o.headings
      FROM unnest(moved, olds, news) AS c(id, old, new)
      JOIN page_role_access o ON o.page_id = c.old AND o.slot = 'section' AND o.layer = which AND o.level <> 'edit'
     WHERE NOT EXISTS (SELECT 1 FROM page_role_access e WHERE e.page_id = c.id AND e.role = o.role AND e.slot = 'page' AND e.opens AND e.level = 'edit')
       AND NOT EXISTS (SELECT 1 FROM page_role_access n WHERE n.page_id = c.new AND n.role = o.role AND n.slot = 'section' AND n.set_by = o.set_by
                          AND inkling_access_within(n.level, n.format, n.headings, o.level, o.format, o.headings))
    ON CONFLICT (page_id, role, slot, layer, set_by) DO UPDATE
       SET (level, format, headings) = (SELECT m.level, m.format, m.headings FROM inkling_access_meet(a.level, a.format, a.headings, EXCLUDED.level, EXCLUDED.format, EXCLUDED.headings) m),
           set_at = now();
  END LOOP;
  IF NOT meant THEN
    PERFORM inkling_access_hold(p.id, p.workspace_id, p.parent_id, c.new) FROM unnest(moved, olds, news) AS c(id, old, new) JOIN pages p ON p.id = c.id
      WHERE EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = c.new AND a.slot = 'section' AND a.opens)
        AND NOT EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = c.old AND a.slot = 'section' AND a.opens AND a.level = 'edit');
  END IF;
  DELETE FROM page_role_access e USING unnest(moved, news) AS c(id, new)
   WHERE e.page_id = c.id AND c.new IS NOT NULL AND e.slot = 'page' AND e.opens AND e.level = 'edit';
  UPDATE page_role_access e SET opens = false FROM unnest(moved, news) AS c(id, new)
   WHERE e.page_id = c.id AND c.new IS NOT NULL AND e.slot = 'page' AND e.opens;
  DELETE FROM page_sections s USING unnest(moved, news) AS c(id, new) WHERE s.page_id = c.id AND c.new IS NULL;
  INSERT INTO page_sections (page_id, head_id) SELECT c.id, c.new FROM unnest(moved, news) AS c(id, new) WHERE c.new IS NOT NULL
  ON CONFLICT (page_id) DO UPDATE SET head_id = EXCLUDED.head_id;
  DELETE FROM page_role_access k USING unnest(moved, news) AS c(id, new), page_role_access n
   WHERE k.page_id = c.id AND k.slot = 'page' AND k.layer = 'kept' AND n.page_id = c.new AND n.slot = 'section'
     AND n.role = k.role AND n.set_by = k.set_by AND n.level = k.level AND n.format = k.format AND n.headings IS NOT DISTINCT FROM k.headings;
  RETURN cardinality(moved);
END $$;--> statement-breakpoint
-- The divider with a limit that a page with this place stands under, from what the database knows of the order. A list
-- sorted by title is ordered by the app (docs/adr/2591-*): there the strictest section counts until the app has placed it.
CREATE OR REPLACE FUNCTION inkling_section_head(self uuid, ws uuid, parent uuid, in_scope text, author uuid, is_pinned boolean, sort double precision, made timestamptz, OUT head uuid, OUT exact boolean)
LANGUAGE plpgsql STABLE AS $$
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
     WHERE d.workspace_id = ws AND d.divider_before AND d.parent_id IS NOT DISTINCT FROM parent AND d.scope = in_scope AND d.deleted_at IS NULL
       AND (in_scope = 'shared' OR d.created_by IS NOT DISTINCT FROM author)
     ORDER BY array_position(ARRAY['none', 'read', 'append', 'suggest', 'edit'], a.level), d.id LIMIT 1;
    RETURN;
  END IF;
  SELECT d.id INTO head FROM pages d
   WHERE d.workspace_id = ws AND d.divider_before AND d.parent_id IS NOT DISTINCT FROM parent AND d.scope = in_scope AND d.deleted_at IS NULL
     AND (in_scope = 'shared' OR d.created_by IS NOT DISTINCT FROM author)
     AND (NOT d.pinned, d.sort_order, d.created_at, d.id) <= (NOT is_pinned, sort, made, self)
   ORDER BY (NOT d.pinned) DESC, d.sort_order DESC, d.created_at DESC, d.id DESC LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = head AND a.slot = 'section') THEN head := NULL; END IF;
END $$;--> statement-breakpoint
-- Another parent: the page keeps every limit it leaves, unless the same author has one at least as strict at the new place.
-- The pages that stood under its divider stay behind and keep what it gave them.
CREATE OR REPLACE FUNCTION inkling_access_moved() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE x text; o record; alone boolean; at record; old_head uuid; left_ids uuid[]; here jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM page_role_access a WHERE a.workspace_id = OLD.workspace_id) THEN RETURN NEW; END IF;
  FOREACH x IN ARRAY ARRAY['ai'] LOOP
    alone := EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = OLD.id AND a.role = x AND a.slot = 'page' AND a.opens AND a.level = 'edit');
    here := NULL;
    FOR o IN SELECT * FROM inkling_access_above(OLD.parent_id, x, true) LOOP
      IF alone AND o.level <> 'none' THEN CONTINUE; END IF;
      IF here IS NULL THEN SELECT coalesce(jsonb_agg(to_jsonb(n)), '[]') INTO here FROM inkling_access_above(NEW.parent_id, x) n; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_to_recordset(here) AS n(level text, format text, headings jsonb, set_by uuid)
                  WHERE n.set_by = o.set_by AND inkling_access_within(n.level, n.format, n.headings, o.level, o.format, o.headings)) THEN
        CONTINUE;
      END IF;
      PERFORM inkling_access_keep(OLD.id, OLD.workspace_id, x, o.level, o.format, o.headings, o.set_by);
    END LOOP;
  END LOOP;
  SELECT s.head_id INTO old_head FROM page_sections s WHERE s.page_id = OLD.id;
  IF old_head = OLD.id THEN -- its own divider comes along
    SELECT array_agg(s.page_id) INTO left_ids FROM page_sections s WHERE s.head_id = OLD.id AND s.page_id <> OLD.id;
    IF left_ids IS NOT NULL THEN PERFORM inkling_sections_point(left_ids, array_fill(NULL::uuid, ARRAY[cardinality(left_ids)])); END IF;
  ELSIF NEW.divider_before THEN -- a plain one: it starts a section without a limit
    IF old_head IS NOT NULL THEN PERFORM inkling_sections_point(ARRAY[OLD.id], ARRAY[NULL::uuid]); END IF;
  ELSE
    SELECT * INTO at FROM inkling_section_head(NEW.id, NEW.workspace_id, NEW.parent_id, NEW.scope, NEW.created_by, NEW.pinned, NEW.sort_order, NEW.created_at);
    IF at.exact THEN
      IF at.head IS NOT NULL THEN PERFORM inkling_access_hold(OLD.id, OLD.workspace_id, NEW.parent_id, at.head); END IF;
      IF at.head IS DISTINCT FROM old_head THEN PERFORM inkling_sections_point(ARRAY[OLD.id], ARRAY[at.head]); END IF;
    ELSE
      -- a guess: everything the old section gave is kept, and nothing is dropped for being the same here
      IF old_head IS NOT NULL THEN PERFORM inkling_sections_point(ARRAY[OLD.id], ARRAY[NULL::uuid]); END IF;
      IF at.head IS NOT NULL THEN INSERT INTO page_sections (page_id, head_id) VALUES (OLD.id, at.head); END IF;
    END IF;
  END IF;
  -- an exception was made against the place the page has left: its own, and the one of the section it starts
  DELETE FROM page_role_access a WHERE a.page_id = OLD.id AND a.opens AND a.level = 'edit';
  UPDATE page_role_access a SET opens = false WHERE a.page_id = OLD.id AND a.opens;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_access_moved BEFORE UPDATE OF parent_id ON pages FOR EACH ROW WHEN (NEW.parent_id IS DISTINCT FROM OLD.parent_id) EXECUTE FUNCTION inkling_access_moved();--> statement-breakpoint
-- A new page stands under a divider like every other. Only lists with a divider that has a limit cost anything.
CREATE OR REPLACE FUNCTION inkling_access_new() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM page_role_access a WHERE a.slot = 'section' AND a.workspace_id IN (SELECT DISTINCT i.workspace_id FROM ins i)) THEN
    RETURN NULL;
  END IF;
  INSERT INTO page_sections (page_id, head_id)
  SELECT n.id, n.head FROM (
    SELECT i.id, h.head
      FROM ins i, LATERAL inkling_section_head(i.id, i.workspace_id, i.parent_id, i.scope, i.created_by, i.pinned, i.sort_order, i.created_at) h
     WHERE EXISTS (SELECT 1 FROM pages d JOIN page_role_access a ON a.page_id = d.id AND a.slot = 'section'
                    WHERE d.workspace_id = i.workspace_id AND d.divider_before AND d.parent_id IS NOT DISTINCT FROM i.parent_id)
  ) n WHERE n.head IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_access_new AFTER INSERT ON pages REFERENCING NEW TABLE AS ins FOR EACH STATEMENT EXECUTE FUNCTION inkling_access_new();--> statement-breakpoint
-- A page with a divider deleted for good: the pages under it keep what it gave them.
CREATE OR REPLACE FUNCTION inkling_access_gone() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE left_ids uuid[];
BEGIN
  -- a workspace that goes away takes its limits along
  IF NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id) THEN RETURN OLD; END IF;
  -- (not the pages this very statement has deleted already)
  SELECT array_agg(s.page_id) INTO left_ids FROM page_sections s JOIN pages p ON p.id = s.page_id WHERE s.head_id = OLD.id AND s.page_id <> OLD.id;
  IF left_ids IS NOT NULL THEN PERFORM inkling_sections_point(left_ids, array_fill(NULL::uuid, ARRAY[cardinality(left_ids)])); END IF;
  RETURN OLD;
END $$;--> statement-breakpoint
CREATE TRIGGER pages_access_gone BEFORE DELETE ON pages FOR EACH ROW WHEN (OLD.divider_before) EXECUTE FUNCTION inkling_access_gone();
