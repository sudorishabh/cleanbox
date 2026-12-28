-- Runs once, when the volume is first created.
CREATE EXTENSION IF NOT EXISTS citext;
-- A separate database for integration tests, so they never touch dev data.
CREATE DATABASE clearbox_test;
\connect clearbox_test
CREATE EXTENSION IF NOT EXISTS citext;
