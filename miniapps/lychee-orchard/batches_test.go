// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"testing"
)

// batchWithLot gives an OPEN batch of the market with one clear lot of 100 kg in it.
func batchWithLot(t *testing.T, server *Server, store *fakeStore, market string) (ExportBatch, HarvestLot) {
	t.Helper()
	ctx := context.Background()
	lot, err := store.RecordLot(ctx, "LN", LotInput{BlockCode: "B1", HarvestedOn: "2026-11-30", QuantityKg: 100, Source: "form"}, "2026-12-01", nil)
	if err != nil {
		t.Fatal(err)
	}
	batch, err := store.CreateBatch(ctx, "LN", BatchInput{Market: market}, "2026-12-01")
	if err != nil {
		t.Fatal(err)
	}
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/lots", officer, url.Values{"lot_code": {lot.Code}}), 303)
	return batch, lot
}

func irradiationForm() url.Values {
	return url.Values{"facility": {"Trung tâm chiếu xạ"}, "irradiated_on": {"2026-11-30"}, "dose_kgy": {"0.4"}, "cert_no": {"CX-1"}}
}

func TestCreateBatchAndAddRemoveLots(t *testing.T) {
	server, store, _, _ := seeded(t)
	rec := do(server, "POST", "/batches", officer, url.Values{"market": {"JP"}, "packhouse_code": {"PH1"}})
	mustStatus(t, rec, 303)
	if loc := rec.Header().Get("Location"); loc != "/apps/lychee-orchard/batches/LN-XK-20261201-1" {
		t.Errorf("Location = %q", loc)
	}
	mustStatus(t, do(server, "POST", "/batches", officer, url.Values{"market": {"ZZ"}}), 422)
	batch, lot := batchWithLot(t, server, store, "JP")
	contains(t, do(server, "GET", "/batches/"+batch.Code, officer, nil), lot.Code, "Tổng: 100 kg")
	remove := "/batches/" + batch.Code + "/lots/" + lot.Code + "/remove"
	mustStatus(t, do(server, "POST", remove, officer, nil), 303)
	mustStatus(t, do(server, "POST", remove, officer, nil), 422) // no longer in the batch
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/lots", officer, url.Values{"lot_code": {"NOPE-1"}}), 422)
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/lots", officer, url.Values{"lot_code": {"bad code!"}}), 422)
}

func TestCloseRefusals(t *testing.T) {
	server, store, core, product := seeded(t)
	empty, _ := store.CreateBatch(context.Background(), "LN", BatchInput{Market: "JP"}, "2026-12-01")
	rec := do(server, "POST", "/batches/"+empty.Code+"/close", manager, nil)
	mustStatus(t, rec, 422)
	contains(t, rec, "chưa có lô thu hoạch nào")
	us, _ := batchWithLot(t, server, store, "US")
	rec = do(server, "POST", "/batches/"+us.Code+"/close", manager, nil)
	mustStatus(t, rec, 422)
	contains(t, rec, "cần đủ hồ sơ chiếu xạ")
	mustStatus(t, do(server, "POST", "/batches/"+us.Code+"/irradiation", officer, url.Values{"facility": {"TT"}}), 422)
	mustStatus(t, do(server, "POST", "/batches/"+us.Code+"/irradiation", officer, irradiationForm()), 303)
	// a spray that flags the lot afterwards blocks the close
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 303)
	rec = do(server, "POST", "/batches/"+us.Code+"/close", manager, nil)
	mustStatus(t, rec, 422)
	contains(t, rec, "vi phạm thời gian cách ly")
	mustStatus(t, do(server, "POST", "/batches/"+us.Code+"/close", officer, nil), 403) // the manager closes
	if len(core.events) != 0 {
		t.Errorf("events = %v", core.events)
	}
}

func TestCloseAuditsAndEmitsTheEventOnce(t *testing.T) {
	server, store, core, _ := seeded(t)
	ctx := context.Background()
	batch, lot := batchWithLot(t, server, store, "US")
	other, _ := store.RecordLot(ctx, "LN", LotInput{BlockCode: "B2", HarvestedOn: "2026-11-30", QuantityKg: 50, Source: "form"}, "2026-12-01", nil)
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/lots", officer, url.Values{"lot_code": {other.Code}}), 303)
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/irradiation", officer, irradiationForm()), 303)
	core.audits = nil
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/close", manager, nil), 303)
	if got := core.ops(); len(got) != 1 || got[0] != "EXPORT_BATCH_CLOSED batch:"+batch.Code {
		t.Fatalf("audits = %v", got)
	}
	if d := core.audits[0].Details; d["market"] != "US" || d["total_kg"] != 150 {
		t.Errorf("details = %v", d)
	}
	if len(core.events) != 1 {
		t.Fatalf("events = %v", core.events)
	}
	e := core.events[0]
	if e.Topic != "export_batch.closed" || e.Subject != "export_batch:"+batch.Code || e.Payload["total_kg"] != 150 || e.Payload["market"] != "US" || e.Payload["batch_code"] != batch.Code {
		t.Errorf("event = %+v", e)
	}
	lines := e.Payload["lines"].([]map[string]any)
	if len(lines) != 2 || lines[0]["household_id"] != "hh1" || lines[0]["quantity_kg"] != 100 || lines[1]["household_id"] != nil || lines[1]["quantity_kg"] != 50 {
		t.Errorf("lines = %v (lot %s)", lines, lot.Code)
	}
	// closed twice, and a closed batch changes nothing
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/close", manager, nil), 422)
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/lots/"+lot.Code+"/remove", officer, nil), 422)
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/irradiation", officer, irradiationForm()), 422)
	if len(core.events) != 1 || len(core.audits) != 1 {
		t.Errorf("a second close wrote again: %v %v", core.ops(), core.events)
	}
}

func TestCoreFailureOnCloseIs502AndTheBatchStaysOpen(t *testing.T) {
	for _, failing := range []string{"audit", "event"} {
		server, store, core, _ := seeded(t)
		batch, _ := batchWithLot(t, server, store, "JP")
		if failing == "audit" {
			core.failAudit = errNoCore
		} else {
			core.failEvents = errNoCore
		}
		rec := do(server, "POST", "/batches/"+batch.Code+"/close", manager, nil)
		mustStatus(t, rec, 502)
		contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
		got, _, _, _ := store.Batch(context.Background(), "LN", batch.Code)
		if got.Status != "OPEN" {
			t.Errorf("%s failed: the batch is %s", failing, got.Status)
		}
	}
}

func TestBadIrradiationValuesAreRefusedAndTheBatchStaysOpen(t *testing.T) {
	server, store, _, _ := seeded(t)
	us, _ := batchWithLot(t, server, store, "US")
	for name, change := range map[string]func(url.Values){
		"NaN": func(f url.Values) { f.Set("dose_kgy", "NaN") }, "Inf": func(f url.Values) { f.Set("dose_kgy", "Inf") },
		"-Inf": func(f url.Values) { f.Set("dose_kgy", "-Inf") }, "rounds to zero": func(f url.Values) { f.Set("dose_kgy", "0.0004") },
		"year 1999": func(f url.Values) { f.Set("irradiated_on", "1999-12-31") }, "year 0": func(f url.Values) { f.Set("irradiated_on", "0000-01-01") },
	} {
		form := irradiationForm()
		change(form)
		mustStatus(t, do(server, "POST", "/batches/"+us.Code+"/irradiation", officer, form), 422)
		if b, _, _, _ := store.Batch(context.Background(), "LN", us.Code); b.Irradiation != nil || b.Status != "OPEN" {
			t.Fatalf("%s: stored %+v", name, b)
		}
	}
	rec := do(server, "POST", "/batches/"+us.Code+"/close", manager, nil)
	mustStatus(t, rec, 422)
	contains(t, rec, "cần đủ hồ sơ chiếu xạ")
}
