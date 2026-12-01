// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store is the plugin's own database. Every method takes the cooperative as its first argument after the context;
// it always comes from the verified token or the agent claim, never from a form or a URL. The parts are separate
// interfaces so each page depends only on what it reads.
type Store interface {
	CatalogStore
	OrchardStore
	IntakeStore
	PackingStore
	ColdStore
	EventStore
}

// The SQL of the plugin lives in the store_*.go files. Every statement is a constant, parameterised, and $1 is always
// the cooperative (store_test.go checks it). allSQL lists them all for that test; each file adds its own.
var allSQL []string

func register(statements ...string) []string {
	allSQL = append(allSQL, statements...)
	return statements
}

// errDuplicate: a code that the cooperative already uses (a unique key of the table).
var errDuplicate = errors.New("the code is already used")

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// PgStore is the Store on PostgreSQL, through pgx.
type PgStore struct {
	pool *pgxpool.Pool
}

// NewPgStore connects lazily (the first query opens the first connection) and pins the search path to the app's schema.
func NewPgStore(ctx context.Context, url, schema string) (*PgStore, error) {
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("DXOS_APP_DB_URL is not a valid PostgreSQL URL") // the parse error would echo the password
	}
	config.MaxConns = 8 // the app's role is limited to 10 connections
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, errors.New("could not set up the database pool")
	}
	return &PgStore{pool: pool}, nil
}

// Close releases the pool.
func (s *PgStore) Close() { s.pool.Close() }
