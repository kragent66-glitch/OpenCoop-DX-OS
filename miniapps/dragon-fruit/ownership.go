// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"net/http"
)

// A farmer writes only for the orchards of their own household: the cultivation log and the night lighting of another
// household's orchard are not theirs to fill, and a spray line written by someone else is not theirs to correct (a
// correction replaces the line for the PHI gate, so it could lift a waiting period). Managers and officers write for
// every orchard of the cooperative.

var errHouseholdsUnknown = errors.New("the core did not say which household the farmer belongs to")

// farmerHouseholds is the set of household ids of the signed-in farmer. Hasura answers the farmer role with their own
// household only, so the set is what the farmer is allowed to write for.
func (s *Server) farmerHouseholds(r *http.Request) (map[string]bool, error) {
	households, err := s.core.Households(r.Context(), userCaller(r), "farmer")
	if err != nil {
		s.logf("households of a farmer: %v", err)
		return nil, errHouseholdsUnknown
	}
	own := make(map[string]bool, len(households))
	for _, h := range households {
		own[h.ID] = true
	}
	return own, nil
}

// mayWriteFor reports whether the caller may write for the orchard. For a farmer it asks the core, and fails closed:
// when the core does not answer, nothing is written.
func (s *Server) mayWriteFor(r *http.Request, c Claims, orchard Orchard) (bool, error) {
	if c.Office() {
		return true, nil
	}
	own, err := s.farmerHouseholds(r)
	if err != nil {
		return false, err
	}
	return orchard.HouseholdID != "" && own[orchard.HouseholdID], nil
}

// refuseWrite answers a write the ownership check did not allow: 502 when the core could not say, 403 otherwise.
func (s *Server) refuseWrite(w http.ResponseWriter, err error) {
	if err != nil {
		http.Error(w, "Chưa kiểm được hộ của bạn từ lõi, nên chưa ghi gì. Hãy thử lại sau.", http.StatusBadGateway)
		return
	}
	http.Error(w, "Vườn này không thuộc hộ của bạn.", http.StatusForbidden)
}

// errNotOwner: the orchard is not of the farmer's household.
var errNotOwner = errors.New("the orchard is not of the caller's household")
