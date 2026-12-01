// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"strings"

	"github.com/jackc/pgx/v5"
)

// localDSN reports whether every host the DSN can reach (the main one and the fallbacks) is 127.0.0.1 or localhost.
// It reads the DSN the way pgx does, so ?host=, ?hostaddr= and a list of hosts are all seen.
func localDSN(raw string) bool {
	if strings.Contains(strings.ToLower(raw), "hostaddr") { // libpq reads it, pgx does not: refuse it outright
		return false
	}
	config, err := pgx.ParseConfig(raw)
	if err != nil {
		return false
	}
	local := func(host string) bool { return host == "127.0.0.1" || host == "localhost" }
	if !local(config.Host) {
		return false
	}
	for _, fallback := range config.Fallbacks {
		if !local(fallback.Host) {
			return false
		}
	}
	return true
}
