// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "net/http"

// pageNames are the page templates; each is parsed together with layout.html.
var pageNames = []string{"message", "markets", "codes", "orchards", "orchard"}

// routes registers every route of the app. The prefixes follow the roles of app.yaml: /manage for the manager and
// the officer, /field for them and the farmer, /dashboards for the overview cards.
func (s *Server) routes(mux *http.ServeMux) {
	office := []string{"manager", "officer"}
	farm := []string{"manager", "officer", "farmer"}

	mux.HandleFunc("GET /manage/markets", s.protected(userRoute, office, s.listMarkets))
	mux.HandleFunc("POST /manage/markets", s.protected(userRoute, office, s.saveMarket))
	mux.HandleFunc("POST /manage/markets/defaults", s.protected(userRoute, office, s.addDefaultMarkets))

	mux.HandleFunc("GET /manage/codes", s.protected(userRoute, office, s.listCodes))
	mux.HandleFunc("POST /manage/codes/puc", s.protected(userRoute, office, s.saveGrowingArea))
	mux.HandleFunc("POST /manage/codes/phc", s.protected(userRoute, office, s.saveFacility))
	mux.HandleFunc("POST /manage/codes/puc/{code}/certificate", s.protected(userRoute, office, s.uploadCertificate("puc")))
	mux.HandleFunc("GET /manage/codes/puc/{code}/certificate", s.protected(userRoute, office, s.downloadCertificate("puc")))
	mux.HandleFunc("POST /manage/codes/phc/{code}/certificate", s.protected(userRoute, office, s.uploadCertificate("phc")))
	mux.HandleFunc("GET /manage/codes/phc/{code}/certificate", s.protected(userRoute, office, s.downloadCertificate("phc")))

	mux.HandleFunc("GET /field/orchards", s.protected(userRoute, farm, s.listOrchards))
	mux.HandleFunc("GET /field/orchards/{code}", s.protected(userRoute, farm, s.showOrchard))
	mux.HandleFunc("POST /field/orchards/{code}/lighting", s.protected(userRoute, farm, s.addLighting))
	mux.HandleFunc("POST /manage/orchards", s.protected(userRoute, office, s.saveOrchard))
	mux.HandleFunc("POST /manage/orchards/{code}/deactivate", s.protected(userRoute, office, s.deactivateOrchard))
	mux.HandleFunc("POST /manage/orchards/{code}/cycles", s.protected(userRoute, office, s.addCycle))
	mux.HandleFunc("POST /manage/orchards/{code}/cycles/{cycle}/advance", s.protected(userRoute, office, s.advanceCycle))
	mux.HandleFunc("POST /manage/orchards/{code}/certificate", s.protected(userRoute, office, s.uploadCertificate("vietgap")))
	mux.HandleFunc("GET /manage/orchards/{code}/certificate", s.protected(userRoute, office, s.downloadCertificate("vietgap")))

	mux.HandleFunc("GET /dashboards/overview", s.protected(userRoute, office, s.dashboard))
}
