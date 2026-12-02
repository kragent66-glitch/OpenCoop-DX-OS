// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "net/http"

// pageNames are the page templates; each is parsed together with layout.html.
var pageNames = []string{"message", "markets", "codes", "orchards", "orchard", "pesticides", "logs", "prices", "intake", "lots", "label",
	"trace", "settings", "coldrooms"}

// routes registers every route of the app. The prefixes follow the roles of app.yaml: /manage for the manager and
// the officer, /field for them and the farmer, /intake for the weighing desk (manager and officer), /dashboards for
// the overview cards, /agent for the worker (the agent's token) and the approved actions (the actor's token), /public for
// visitors, /internal/reads for the reads other plugins make through the core (the actor token).
func (s *Server) routes(mux *http.ServeMux) {
	office := []string{"manager", "officer"}
	farm := []string{"manager", "officer", "farmer"}
	system := []string{"system"} // the web relaying a read of another plugin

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

	mux.HandleFunc("GET /manage/pesticides", s.protected(userRoute, office, s.listPesticides))
	mux.HandleFunc("POST /manage/pesticides", s.protected(userRoute, office, s.savePesticide))
	mux.HandleFunc("POST /manage/pesticides/{id}/phis", s.protected(userRoute, office, s.setPHI))
	mux.HandleFunc("GET /field/logs", s.protected(userRoute, farm, s.listLogs))
	mux.HandleFunc("POST /field/logs", s.protected(userRoute, farm, s.addLog))
	mux.HandleFunc("GET /field/logs/{id}/correct", s.protected(userRoute, farm, s.showCorrection))
	mux.HandleFunc("GET /manage/prices", s.protected(userRoute, office, s.listPrices))
	mux.HandleFunc("POST /manage/prices", s.protected(userRoute, office, s.savePrice))
	mux.HandleFunc("POST /manage/grades/defaults", s.protected(userRoute, office, s.addDefaultGrades))
	mux.HandleFunc("GET /intake/tickets", s.protected(userRoute, office, s.listTickets))
	mux.HandleFunc("POST /intake/tickets", s.protected(userRoute, office, s.createTicket))
	mux.HandleFunc("POST /intake/tickets/{id}/void", s.protected(userRoute, office, s.voidTicket))

	mux.HandleFunc("GET /intake/lots", s.protected(userRoute, office, s.listLots))
	mux.HandleFunc("POST /intake/batches", s.protected(userRoute, office, s.createBatch))
	mux.HandleFunc("POST /intake/lots", s.protected(userRoute, office, s.createLot))
	mux.HandleFunc("GET /intake/lots/{code}/label", s.protected(userRoute, office, s.label))
	mux.HandleFunc("GET /manage/settings", s.protected(userRoute, office, s.showSettings))
	mux.HandleFunc("POST /manage/settings", s.protected(userRoute, []string{"manager"}, s.saveSettings))
	mux.HandleFunc("GET /public/{htx}/lot/{token}", s.traceLot) // a visitor: no token, no cooperative but the path's
	mux.HandleFunc("GET /public/{htx}/"+styleFile, s.publicStyle)
	mux.HandleFunc("GET "+fieldStylePath, s.protected(userRoute, farm, s.fieldStyle))

	mux.HandleFunc("GET /manage/cold-rooms", s.protected(userRoute, office, s.listColdRooms))
	mux.HandleFunc("POST /manage/cold-rooms", s.protected(userRoute, office, s.saveColdRoom))
	mux.HandleFunc("POST /manage/cold-rooms/{code}/deactivate", s.protected(userRoute, office, s.deactivateColdRoom))
	mux.HandleFunc("GET /agent/orchard-and-cold-watch", s.protected(agentRoute, []string{"agent"}, s.watch))
	mux.HandleFunc("POST /agent/actions/notify-cold-room", s.protected(actorRoute, office, s.notifyColdRoom))
	mux.HandleFunc("POST /agent/actions/notify-harvest-ready", s.protected(actorRoute, office, s.notifyHarvestReady))
	mux.HandleFunc("POST /agent/actions/notify-code-expiry", s.protected(actorRoute, office, s.notifyCodeExpiry))

	mux.HandleFunc("GET /internal/reads/ticket-amount", s.protected(readRoute, system, s.readTicketAmount))
	mux.HandleFunc("GET /internal/reads/lighting-cost", s.protected(readRoute, system, s.readLightingCost))
	mux.HandleFunc("GET /internal/reads/quarter-figures", s.protected(readRoute, system, s.readQuarterFigures))

	mux.HandleFunc("GET /dashboards/overview", s.protected(userRoute, office, s.dashboard))
}
