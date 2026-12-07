-- subscriptions-and-support-01 (track B): the seeded plans, the backfill, and RLS. Custom SQL
-- run as `migrator`. Idempotent where it can be (`ON CONFLICT DO NOTHING`, `NOT EXISTS`).

-- Plans (PRD §12; indicative prices are hypotheses). Enterprise is "contact us": not seeded.
INSERT INTO plans (code, name, max_beds, max_properties, indicative_price_paise, sort_order)
VALUES
  ('free', 'Free', 10, 1, 0, 1),
  ('starter', 'Starter', 50, 1, 39900, 2),
  ('professional', 'Professional', 200, 3, 99900, 3),
  ('business', 'Business', 750, 10, 249900, 4)
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint

-- Plans are global and read-only to the app: only a migration changes them.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON plans FROM app_rw;
--> statement-breakpoint

-- Backfill, before RLS is forced (the migrator would be filtered by it): every existing
-- organisation gets a trial on Professional (14 days = the default TRIAL_DAYS), except the
-- demo organisation: active on Business, no end date.
INSERT INTO subscriptions (org_id, plan_id, status, trial_ends_at, current_period_end)
SELECT o.id,
       (SELECT p.id FROM plans p WHERE p.code = CASE WHEN o.is_demo THEN 'business' ELSE 'professional' END),
       CASE WHEN o.is_demo THEN 'active' ELSE 'trialing' END,
       CASE WHEN o.is_demo THEN NULL ELSE now() + interval '14 days' END,
       NULL
  FROM organizations o
 WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.org_id = o.id);
--> statement-breakpoint

-- Tenant isolation, layer 2 (ADR-005): RLS enabled AND forced, one `tenant_isolation` policy.
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON subscriptions
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint

-- getCtx() reads the subscription of the organisation in its one membership query, through
-- withUser(), so a member may read their own organisation's subscription (read-only, only
-- while no organisation is set; same shape as memberships' own_memberships policy).
CREATE POLICY own_memberships ON subscriptions
  FOR SELECT
  USING (
    app_current_org() IS NULL
    AND EXISTS (
      SELECT 1 FROM memberships m
       WHERE m.org_id = subscriptions.org_id
         AND m.user_id = app_current_user()
    )
  );
