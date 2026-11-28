-- The closed-by-default gateway allocates a wallet only when an operator grants a trial.
CREATE TABLE platform_wallet (
    id uuid PRIMARY KEY,
    user_id text UNIQUE REFERENCES "user"(id) ON DELETE SET NULL,
    balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
    held bigint NOT NULL DEFAULT 0 CHECK (held >= 0 AND held <= balance)
);

CREATE TABLE platform_request (
    wallet_id uuid NOT NULL REFERENCES platform_wallet(id),
    request_id uuid NOT NULL,
    digest text NOT NULL CHECK (length(digest)=64),
    model text NOT NULL,
    rate_version text NOT NULL,
    tariff jsonb NOT NULL,
    reserved bigint NOT NULL CHECK (reserved > 0),
    status text NOT NULL CHECK (status IN ('dispatching','settled','released','reconciliation_required')),
    charged bigint CHECK (charged >= 0 AND charged <= reserved),
    usage jsonb,
    provider_id text,
    reason text,
    deadline timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(wallet_id,request_id),
    CHECK ((status IN ('settled','released')) = (charged IS NOT NULL)),
    CHECK (status <> 'released' OR charged = 0)
);

CREATE INDEX platform_unfinished_deadlines ON platform_request(deadline) WHERE status='dispatching';
CREATE INDEX platform_review_queue ON platform_request(updated_at,wallet_id,request_id) WHERE status='reconciliation_required';

CREATE TABLE platform_ledger (
    wallet_id uuid NOT NULL REFERENCES platform_wallet(id),
    operation uuid NOT NULL,
    kind text NOT NULL CHECK(kind IN ('grant','adjust','hold','settle','release','reconcile')),
    request_id uuid,
    balance_delta bigint NOT NULL,
    held_delta bigint NOT NULL,
    actor text NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(wallet_id,operation,kind),
    FOREIGN KEY(wallet_id,request_id) REFERENCES platform_request(wallet_id,request_id)
);
CREATE UNIQUE INDEX platform_one_finalization ON platform_ledger(wallet_id,request_id)
    WHERE kind IN ('settle','release','reconcile');
CREATE UNIQUE INDEX platform_one_administrative_operation ON platform_ledger(operation) WHERE kind IN ('grant','adjust','reconcile');

CREATE TABLE platform_account_event (
    operation uuid PRIMARY KEY,
    subject text NOT NULL,
    action text NOT NULL CHECK(action IN ('disable','purge-request')),
    actor text NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent requested account deletion from orphaning an unresolved provider charge.
CREATE FUNCTION platform_before_user_purge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM platform_wallet WHERE user_id=OLD.id AND held<>0) THEN
    RAISE EXCEPTION 'Account has pending platform settlement';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER platform_purge_check BEFORE DELETE ON "user" FOR EACH ROW EXECUTE FUNCTION platform_before_user_purge();

