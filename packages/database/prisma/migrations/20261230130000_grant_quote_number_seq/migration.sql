-- `enable_rls` grants the API role access to every sequence that exists at
-- that point, but quote_number_seq is created by a LATER migration. On a
-- database built from scratch the role therefore could not call nextval() and
-- creating a quote failed with "permission denied for sequence".
--
-- GRANT is idempotent: no-op on databases that already have it.
GRANT USAGE, SELECT ON SEQUENCE quote_number_seq TO nexa_app;
GRANT ALL PRIVILEGES ON SEQUENCE quote_number_seq TO nexa_admin;
