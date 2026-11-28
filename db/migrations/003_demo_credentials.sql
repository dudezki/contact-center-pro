BEGIN;
CREATE TABLE dashboard.demo_credentials (
    user_id uuid PRIMARY KEY REFERENCES dashboard.users,
    salt text NOT NULL,
    password_hash text NOT NULL
);
GRANT SELECT ON dashboard.demo_credentials TO dashboard_control;
COMMIT;
