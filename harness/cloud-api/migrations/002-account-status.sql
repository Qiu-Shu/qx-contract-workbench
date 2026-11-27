ALTER TABLE "user" ADD CONSTRAINT personal_account_status
  CHECK ("accountStatus" IN ('active', 'disabled', 'deletion_requested'));

-- A sign-in can overlap the transaction that revokes every session. Lock the
-- same user row until insertion commits, including sessions created by plugins.
CREATE FUNCTION personal_active_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "user" WHERE id = NEW."userId" AND "accountStatus" = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER require_active_user BEFORE INSERT ON "session"
  FOR EACH ROW EXECUTE FUNCTION personal_active_session();
