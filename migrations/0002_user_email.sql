-- Store the verified email from the HCA `email` scope so administrators can
-- promote a person by email after that person has signed in at least once.
ALTER TABLE users ADD COLUMN email TEXT;

CREATE INDEX idx_users_email ON users(email);
