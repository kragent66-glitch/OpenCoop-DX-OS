// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeStore keeps everything in memory, keyed by cooperative like the real tables, and applies the same rules as
// PgStore (windows, the PHI gate, breach flags, batch rules, the hook that rolls a write back). The handler tests of
// tasks 4b and 4c use it. One mutex stands for the block row lock.
type fakeStore struct {
	mu       sync.Mutex
	blocks   map[string]map[string]Block
	products map[string][]Product
	sprays   map[string][]Spray
	lots     map[string][]HarvestLot
	batches  map[string][]ExportBatch
	nextID   int
	failOn   string // a method name that fails with a plain error
}

var _ Store = (*fakeStore)(nil)

func newFakeStore() *fakeStore {
	return &fakeStore{blocks: map[string]map[string]Block{}, products: map[string][]Product{}, sprays: map[string][]Spray{},
		lots: map[string][]HarvestLot{}, batches: map[string][]ExportBatch{}}
}

func (f *fakeStore) fail(method string) error {
	if f.failOn == method {
		return errors.New("store failure")
	}
	return nil
}

// fakeSnapshot is a copy of the data, restored when a hook fails (the rollback).
type fakeSnapshot struct {
	sprays  map[string][]Spray
	lots    map[string][]HarvestLot
	batches map[string][]ExportBatch
}

func (f *fakeStore) snapshot() fakeSnapshot {
	s := fakeSnapshot{map[string][]Spray{}, map[string][]HarvestLot{}, map[string][]ExportBatch{}}
	for k, v := range f.sprays {
		s.sprays[k] = append([]Spray(nil), v...)
	}
	for k, v := range f.lots {
		s.lots[k] = append([]HarvestLot(nil), v...)
	}
	for k, v := range f.batches {
		s.batches[k] = append([]ExportBatch(nil), v...)
	}
	return s
}

func (f *fakeStore) restore(s fakeSnapshot) {
	f.sprays, f.lots, f.batches = s.sprays, s.lots, s.batches
}

// hooked runs the hook after the writes of fn and undoes them when it fails, like the transaction does.
func (f *fakeStore) hooked(ctx context.Context, hook TxHook, fn func() (TxResult, error)) error {
	snap := f.snapshot()
	written, err := fn()
	if err == nil {
		err = runHook(ctx, hook, written)
	}
	if err != nil {
		f.restore(snap)
	}
	return err
}

func (f *fakeStore) Blocks(_ context.Context, htx string) ([]Block, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []Block
	for _, b := range f.blocks[htx] {
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, f.fail("Blocks")
}

func (f *fakeStore) Block(_ context.Context, htx, code string) (Block, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	b, ok := f.blocks[htx][code]
	return b, ok, f.fail("Block")
}

func (f *fakeStore) SaveBlock(_ context.Context, htx string, b Block) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := validateBlock(&b); err != nil {
		return err
	}
	if f.blocks[htx] == nil {
		f.blocks[htx] = map[string]Block{}
	}
	b.Active = true
	f.blocks[htx][b.Code] = b
	return f.fail("SaveBlock")
}

func (f *fakeStore) DeactivateBlock(_ context.Context, htx, code string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if b, ok := f.blocks[htx][code]; ok {
		b.Active = false
		f.blocks[htx][code] = b
	}
	return f.fail("DeactivateBlock")
}

func (f *fakeStore) Products(_ context.Context, htx string) ([]Product, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := append([]Product(nil), f.products[htx]...)
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, f.fail("Products")
}

// undoProducts restores the products when a hook fails (the other tables are covered by hooked's snapshot).
func (f *fakeStore) undoProducts(htx string, before []Product) { f.products[htx] = before }

func (f *fakeStore) SaveProduct(ctx context.Context, htx string, p Product, hook TxHook) (Product, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := validateProduct(p); err != nil {
		return Product{}, err
	}
	before := append([]Product(nil), f.products[htx]...)
	var saved Product
	var err error
	for i, old := range f.products[htx] {
		if old.Name == p.Name {
			previous := f.products[htx][i]
			f.products[htx][i].ActiveIngredient, f.products[htx][i].PhiDays = p.ActiveIngredient, p.PhiDays
			saved = f.products[htx][i]
			err = runHook(ctx, hook, TxResult{Product: &saved, Previous: &previous})
			break
		}
	}
	if saved.ID == "" {
		f.nextID++
		p.ID = fmt.Sprintf("00000000-0000-4000-8000-%012d", f.nextID)
		p.Approved = true
		f.products[htx] = append(f.products[htx], p)
		saved = p
		err = runHook(ctx, hook, TxResult{Product: &saved})
	}
	if err != nil {
		f.undoProducts(htx, before)
		return Product{}, err
	}
	return saved, f.fail("SaveProduct")
}

func (f *fakeStore) SetApproval(ctx context.Context, htx, id string, approved bool, hook TxHook) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.products[htx] {
		if f.products[htx][i].ID == id {
			previous := f.products[htx][i]
			f.products[htx][i].Approved = approved
			now := f.products[htx][i]
			if err := runHook(ctx, hook, TxResult{Product: &now, Previous: &previous}); err != nil {
				f.products[htx][i] = previous
				return err
			}
			return f.fail("SetApproval")
		}
	}
	return &RuleError{"Không tìm thấy thuốc."}
}

func (f *fakeStore) Sprays(_ context.Context, htx, blockCode string, limit int) ([]Spray, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []Spray
	for i := len(f.sprays[htx]) - 1; i >= 0; i-- { // newest first
		if s := f.sprays[htx][i]; blockCode == "" || s.BlockCode == blockCode {
			out = append(out, s)
		}
	}
	if len(out) > limit {
		out = out[:limit]
	}
	return out, f.fail("Sprays")
}

// lockedBlock is lockBlock of PgStore: the block must exist and be active.
func (f *fakeStore) lockedBlock(htx, code, ownerSub string) (Block, error) {
	b, ok := f.blocks[htx][code]
	if !ok {
		return Block{}, &RuleError{"Không có khối vườn " + code + "."}
	}
	if ownerSub != "" && b.HouseholdUserID != ownerSub {
		return Block{}, &NotYourBlockError{Block: code}
	}
	if !b.Active {
		return Block{}, &RuleError{"Khối " + code + " đã ngừng hoạt động."}
	}
	return b, nil
}

func (f *fakeStore) blockSprays(htx, block string) []Spray {
	var out []Spray
	for _, s := range f.sprays[htx] {
		if s.BlockCode == block && !s.Voided {
			out = append(out, s)
		}
	}
	return out
}

func (f *fakeStore) recompute(htx, block string) (newly, cleared []string, in map[string]LotBatch) {
	var blockLots []HarvestLot
	for _, l := range f.lots[htx] {
		if l.BlockCode == block {
			blockLots = append(blockLots, l)
		}
	}
	now := map[string]bool{}
	for _, code := range breachedLots(f.blockSprays(htx, block), blockLots) {
		now[code] = true
	}
	for i, l := range f.lots[htx] {
		if l.BlockCode != block {
			continue
		}
		switch {
		case now[l.Code] && !l.PhiBreach:
			newly = append(newly, l.Code)
			f.lots[htx][i].PhiBreach = true
			if l.ExportBatchCode != "" {
				if in == nil {
					in = map[string]LotBatch{}
				}
				in[l.Code] = LotBatch{Code: l.ExportBatchCode, Closed: f.batches[htx][f.batchIndex(htx, l.ExportBatchCode)].Status == "CLOSED"}
			}
		case !now[l.Code] && l.PhiBreach:
			cleared = append(cleared, l.Code)
			f.lots[htx][i].PhiBreach = false
		}
	}
	return newly, cleared, in
}

func (f *fakeStore) RecordSpray(ctx context.Context, htx string, in SprayInput, today string, hook TxHook) (SprayResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail("RecordSpray"); err != nil {
		return SprayResult{}, err
	}
	if !inWindow(in.SprayedOn, today, sprayBackDays) {
		return SprayResult{}, &WindowError{"sprayed_on", addDays(today, -sprayBackDays), today}
	}
	if !sprayDoseOK(in.DoseAmount) || (in.DoseUnit != "ML_PER_16L" && in.DoseUnit != "G_PER_16L") || in.Tanks < 1 || in.Tanks > 500 {
		return SprayResult{}, &RuleError{"Liều pha phải lớn hơn 0, đơn vị ml hoặc g trên bình 16 lít, số bình từ 1 đến 500."}
	}
	var result SprayResult
	err := f.hooked(ctx, hook, func() (TxResult, error) {
		if _, err := f.lockedBlock(htx, in.BlockCode, in.OwnerSub); err != nil {
			return TxResult{}, err
		}
		var product *Product
		for i := range f.products[htx] {
			if f.products[htx][i].ID == in.ProductID {
				product = &f.products[htx][i]
			}
		}
		if product == nil {
			return TxResult{}, &RuleError{"Không tìm thấy thuốc."}
		}
		if !product.Approved {
			return TxResult{}, &RuleError{"Thuốc " + product.Name + " chưa được duyệt, không chọn được."}
		}
		f.nextID++
		x := Spray{ID: fmt.Sprintf("00000000-0000-4000-9000-%012d", f.nextID), BlockCode: in.BlockCode, SprayedOn: in.SprayedOn, ProductID: product.ID,
			ProductName: product.Name, DoseAmount: in.DoseAmount, DoseUnit: in.DoseUnit, Tanks: in.Tanks, PhiDays: product.PhiDays,
			PhiUntil: addDays(in.SprayedOn, product.PhiDays), RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName}
		f.sprays[htx] = append(f.sprays[htx], x)
		newly, _, in := f.recompute(htx, x.BlockCode)
		result = SprayResult{Spray: x, Breached: newly}
		return TxResult{Spray: &x, SprayID: x.ID, Breached: newly, BreachedIn: in}, nil
	})
	if err != nil {
		return SprayResult{}, err
	}
	return result, nil
}

func (f *fakeStore) VoidSpray(ctx context.Context, htx, id, reason, bySub string, hook TxHook) (VoidResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail("VoidSpray"); err != nil {
		return VoidResult{}, err
	}
	if n := len([]rune(reason)); n < 1 || n > 200 {
		return VoidResult{}, &RuleError{"Lý do huỷ từ 1 đến 200 ký tự."}
	}
	var result VoidResult
	err := f.hooked(ctx, hook, func() (TxResult, error) {
		for i, s := range f.sprays[htx] {
			if s.ID != id {
				continue
			}
			if s.Voided {
				return TxResult{}, &RuleError{"Dòng phun này đã huỷ."}
			}
			f.sprays[htx][i].Voided = true
			newly, cleared, in := f.recompute(htx, s.BlockCode)
			result = VoidResult{Breached: newly, Cleared: cleared}
			return TxResult{SprayID: id, Breached: newly, Cleared: cleared, BreachedIn: in}, nil
		}
		return TxResult{}, &RuleError{"Không tìm thấy dòng phun."}
	})
	if err != nil {
		return VoidResult{}, err
	}
	return result, nil
}

func (f *fakeStore) Lots(_ context.Context, htx string, limit int) ([]HarvestLot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := append([]HarvestLot(nil), f.lots[htx]...)
	sort.Slice(out, func(i, j int) bool {
		if out[i].HarvestedOn != out[j].HarvestedOn {
			return out[i].HarvestedOn > out[j].HarvestedOn
		}
		return out[i].Code > out[j].Code
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, f.fail("Lots")
}

func (f *fakeStore) RecordLot(ctx context.Context, htx string, in LotInput, today string, hook TxHook) (HarvestLot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail("RecordLot"); err != nil {
		return HarvestLot{}, err
	}
	if !inWindow(in.HarvestedOn, today, harvestBackDays) {
		return HarvestLot{}, &WindowError{"harvested_on", addDays(today, -harvestBackDays), today}
	}
	if in.QuantityKg < 1 || in.QuantityKg > 100000 {
		return HarvestLot{}, &RuleError{"Số kg từ 1 đến 100000."}
	}
	if (in.Source != "form" && in.Source != "message") || (in.Source == "message") != (in.ApprovedBySub != "") {
		return HarvestLot{}, &RuleError{"Nguồn lô thu không hợp lệ: lô từ tin nhắn phải có người duyệt."}
	}
	var lot HarvestLot
	err := f.hooked(ctx, hook, func() (TxResult, error) {
		b, err := f.lockedBlock(htx, in.BlockCode, in.OwnerSub)
		if err != nil {
			return TxResult{}, err
		}
		ok, until, product := phiClearOn(f.blockSprays(htx, in.BlockCode), in.HarvestedOn)
		if !ok {
			return TxResult{}, &PhiBlockedError{Block: in.BlockCode, Until: until, Product: product}
		}
		max := 0
		for _, l := range f.lots[htx] {
			for n := 1; n < 1000; n++ {
				if l.Code == lotCode(in.BlockCode, in.HarvestedOn, n) && n > max {
					max = n
				}
			}
		}
		lot = HarvestLot{Code: lotCode(in.BlockCode, in.HarvestedOn, max+1), BlockCode: in.BlockCode, HarvestedOn: in.HarvestedOn, QuantityKg: in.QuantityKg,
			PUC: b.PUC, GlobalGAP: b.GlobalGAP, PhiClearFrom: until, Source: in.Source, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName,
			ApprovedBySub: in.ApprovedBySub}
		f.lots[htx] = append(f.lots[htx], lot)
		return TxResult{Lot: &lot}, nil
	})
	if err != nil {
		return HarvestLot{}, err
	}
	return lot, nil
}

func (f *fakeStore) PhiClear(_ context.Context, htx, blockCode, day string) (PhiVerdict, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	b, ok := f.blocks[htx][blockCode]
	if !ok {
		return PhiVerdict{}, f.fail("PhiClear")
	}
	clear, until, product := phiClearOn(f.blockSprays(htx, blockCode), day)
	return PhiVerdict{Known: true, Active: b.Active, OK: b.Active && clear, Until: until, Product: product}, f.fail("PhiClear")
}

func (f *fakeStore) batchIndex(htx, code string) int {
	for i, b := range f.batches[htx] {
		if b.Code == code {
			return i
		}
	}
	return -1
}

func (f *fakeStore) openBatch(htx, code string) (int, error) {
	i := f.batchIndex(htx, code)
	if i < 0 {
		return 0, &RuleError{"Không tìm thấy lô xuất khẩu."}
	}
	if f.batches[htx][i].Status != "OPEN" {
		return 0, &RuleError{"Lô xuất khẩu đã đóng, không đổi được."}
	}
	return i, nil
}

func (f *fakeStore) batchLots(htx, code string) []HarvestLot {
	var out []HarvestLot
	for _, l := range f.lots[htx] {
		if l.ExportBatchCode == code {
			out = append(out, l)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out
}

func (f *fakeStore) CreateBatch(_ context.Context, htx string, in BatchInput, today string) (ExportBatch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !exportMarkets[in.Market] {
		return ExportBatch{}, &RuleError{"Thị trường không hợp lệ."}
	}
	max := 0
	for n := 1; n < 1000; n++ {
		if f.batchIndex(htx, batchCode(htx, today, n)) >= 0 {
			max = n
		}
	}
	b := ExportBatch{Code: batchCode(htx, today, max+1), Market: in.Market, PackhouseCode: in.PackhouseCode, Status: "OPEN"}
	f.batches[htx] = append(f.batches[htx], b)
	return b, f.fail("CreateBatch")
}

func (f *fakeStore) Batch(_ context.Context, htx, code string) (ExportBatch, []HarvestLot, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	i := f.batchIndex(htx, code)
	if i < 0 {
		return ExportBatch{}, nil, false, f.fail("Batch")
	}
	return f.batches[htx][i], f.batchLots(htx, code), true, f.fail("Batch")
}

func (f *fakeStore) Batches(_ context.Context, htx string) ([]ExportBatch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := append([]ExportBatch(nil), f.batches[htx]...)
	sort.Slice(out, func(i, j int) bool { return out[i].Code > out[j].Code })
	return out, f.fail("Batches")
}

func (f *fakeStore) AddLot(_ context.Context, htx, batch, lot string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.openBatch(htx, batch); err != nil {
		return err
	}
	if len(f.batchLots(htx, batch)) >= maxLotsPerBatch {
		return &RuleError{fmt.Sprintf("Một lô xuất khẩu có tối đa %d lô thu hoạch.", maxLotsPerBatch)}
	}
	for i, l := range f.lots[htx] {
		if l.Code != lot {
			continue
		}
		if l.ExportBatchCode != "" {
			return &RuleError{"Lô thu hoạch " + lot + " đã nằm trong lô xuất khẩu " + l.ExportBatchCode + "."}
		}
		if l.PhiBreach {
			return &RuleError{"Lô thu hoạch " + lot + " vi phạm thời gian cách ly, không đưa vào lô xuất khẩu được."}
		}
		f.lots[htx][i].ExportBatchCode = batch
		return f.fail("AddLot")
	}
	return &RuleError{"Không tìm thấy lô thu hoạch " + lot + "."}
}

func (f *fakeStore) RemoveLot(_ context.Context, htx, batch, lot string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.openBatch(htx, batch); err != nil {
		return err
	}
	for i, l := range f.lots[htx] {
		if l.Code == lot && l.ExportBatchCode == batch {
			f.lots[htx][i].ExportBatchCode = ""
			return f.fail("RemoveLot")
		}
	}
	return &RuleError{"Lô thu hoạch " + lot + " không nằm trong lô xuất khẩu này."}
}

func (f *fakeStore) SaveIrradiation(ctx context.Context, htx, batch string, r Irradiation, hook TxHook) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !irradiationDayOK(r.On) || !irradiationDoseOK(r.DoseKgy) || strings.TrimSpace(r.Facility) == "" || strings.TrimSpace(r.CertNo) == "" {
		return &RuleError{"Hồ sơ chiếu xạ cần đủ bốn mục: cơ sở (tối đa 120 ký tự), ngày, liều kGy (lớn hơn 0), số giấy chứng nhận (tối đa 60 ký tự)."}
	}
	i, err := f.openBatch(htx, batch)
	if err != nil {
		return err
	}
	before := f.batches[htx][i].Irradiation
	f.batches[htx][i].Irradiation = &r
	if err := runHook(ctx, hook, TxResult{BatchCode: batch, Irradiation: &r}); err != nil {
		f.batches[htx][i].Irradiation = before
		return err
	}
	return f.fail("SaveIrradiation")
}

func (f *fakeStore) CloseBatch(ctx context.Context, htx, batch, bySub string, hook TxHook) (ExportBatch, []HarvestLot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail("CloseBatch"); err != nil {
		return ExportBatch{}, nil, err
	}
	var closed ExportBatch
	var lots []HarvestLot
	err := f.hooked(ctx, hook, func() (TxResult, error) {
		i, err := f.openBatch(htx, batch)
		if err != nil {
			return TxResult{}, err
		}
		lots = f.batchLots(htx, batch)
		if problem := closeProblem(f.batches[htx][i], lots); problem != "" {
			return TxResult{}, &RuleError{problem}
		}
		f.batches[htx][i].Status, f.batches[htx][i].ClosedBySub = "CLOSED", bySub
		closed = f.batches[htx][i]
		return TxResult{Batch: &closed, Lots: lots}, nil
	})
	if err != nil {
		return ExportBatch{}, nil, err
	}
	return closed, lots, nil
}

// The fake must give the answers the handler tests rely on: the same gate, flags, windows and rollback as the real store.
func TestFakeStoreAppliesTheSameRules(t *testing.T) {
	ctx, htx, today := context.Background(), "LN", "2026-12-01"
	f := newFakeStore()
	if err := f.SaveBlock(ctx, htx, Block{Code: "B1", Name: "Vườn 1", PUC: "VN-1", GlobalGAP: "GG-1"}); err != nil {
		t.Fatal(err)
	}
	product, _ := f.SaveProduct(ctx, htx, Product{Name: "Thuốc A", ActiveIngredient: "abc", PhiDays: 7}, nil)
	lotIn := LotInput{BlockCode: "B1", HarvestedOn: "2026-11-30", QuantityKg: 100, Source: "form", RecordedBySub: "u1", RecordedByName: "An"}

	lot, err := f.RecordLot(ctx, htx, lotIn, today, nil)
	if err != nil || lot.Code != "B1-261130-1" || lot.PUC != "VN-1" {
		t.Fatalf("first lot = %+v, %v", lot, err)
	}
	res, err := f.RecordSpray(ctx, htx, SprayInput{BlockCode: "B1", SprayedOn: today, ProductID: product.ID, DoseAmount: 5, DoseUnit: "ML_PER_16L", Tanks: 2}, today, nil)
	if err != nil || len(res.Breached) != 1 || res.Breached[0] != lot.Code {
		t.Fatalf("spray = %+v, %v", res, err)
	}
	var blocked *PhiBlockedError
	if _, err := f.RecordLot(ctx, htx, lotIn, today, nil); !errors.As(err, &blocked) || blocked.Until != "2026-12-08" || blocked.Product != "Thuốc A" {
		t.Fatalf("lot inside the period: %v", err)
	}
	var window *WindowError
	lotIn.HarvestedOn = "2026-11-27"
	if _, err := f.RecordLot(ctx, htx, lotIn, today, nil); !errors.As(err, &window) {
		t.Fatalf("lot outside the window: %v", err)
	}
	void, err := f.VoidSpray(ctx, htx, res.Spray.ID, "ghi nhầm", "m1", nil)
	if err != nil || len(void.Cleared) != 1 {
		t.Fatalf("void = %+v, %v", void, err)
	}
	// A hook that fails undoes the write: nothing is left.
	boom := errors.New("core down")
	lotIn.HarvestedOn = "2026-11-30"
	var notAccepted *CoreNotAccepted
	if _, err := f.RecordLot(ctx, htx, lotIn, today, func(context.Context, TxResult) error { return boom }); !errors.As(err, &notAccepted) || !errors.Is(err, boom) {
		t.Fatalf("failing hook: %v", err)
	}
	if lots, _ := f.Lots(ctx, htx, 10); len(lots) != 1 {
		t.Errorf("%d lots after a failed hook, want 1", len(lots))
	}
}

// The hook gets what the transaction wrote, so the audit entry can name it: ids, codes, the lots flagged or cleared.
func TestHooksReceiveWhatWasWritten(t *testing.T) {
	ctx, htx, today := context.Background(), "LN", "2026-12-01"
	f := newFakeStore()
	_ = f.SaveBlock(ctx, htx, Block{Code: "B1", Name: "Vườn 1"})
	product, _ := f.SaveProduct(ctx, htx, Product{Name: "Thuốc A", ActiveIngredient: "abc", PhiDays: 7}, nil)
	var got TxResult
	take := func(_ context.Context, w TxResult) error { got = w; return nil }
	lot, err := f.RecordLot(ctx, htx, LotInput{BlockCode: "B1", HarvestedOn: "2026-11-30", QuantityKg: 10, Source: "form"}, today, take)
	if err != nil || got.Lot == nil || got.Lot.Code != lot.Code {
		t.Fatalf("lot hook = %+v, %v", got, err)
	}
	res, err := f.RecordSpray(ctx, htx, SprayInput{BlockCode: "B1", SprayedOn: today, ProductID: product.ID, DoseAmount: 1, DoseUnit: "G_PER_16L", Tanks: 1}, today, take)
	if err != nil || got.Spray == nil || got.Spray.ID != res.Spray.ID || got.SprayID != res.Spray.ID || len(got.Breached) != 1 || got.Breached[0] != lot.Code {
		t.Fatalf("spray hook = %+v, %v", got, err)
	}
	if _, err := f.VoidSpray(ctx, htx, res.Spray.ID, "nhầm", "m1", take); err != nil || got.SprayID != res.Spray.ID || len(got.Cleared) != 1 || got.Cleared[0] != lot.Code {
		t.Fatalf("void hook = %+v, %v", got, err)
	}
	batch, _ := f.CreateBatch(ctx, htx, BatchInput{Market: "JP"}, today)
	_ = f.AddLot(ctx, htx, batch.Code, lot.Code)
	if _, _, err := f.CloseBatch(ctx, htx, batch.Code, "m1", take); err != nil || got.Batch == nil || got.Batch.Status != "CLOSED" || len(got.Lots) != 1 {
		t.Fatalf("close hook = %+v, %v", got, err)
	}
}

// The write scope is decided inside the transaction, under the block lock: OwnerSub must be the block's household account.
func TestOwnerSubIsCheckedUnderTheBlockLock(t *testing.T) {
	ctx, htx, today := context.Background(), "LN", "2026-12-01"
	f := newFakeStore()
	_ = f.SaveBlock(ctx, htx, Block{Code: "B1", Name: "Vườn 1", HouseholdID: "hh1", HouseholdUserID: "farmer-1"})
	_ = f.SaveBlock(ctx, htx, Block{Code: "B2", Name: "Vườn 2"}) // no household
	product, _ := f.SaveProduct(ctx, htx, Product{Name: "Thuốc A", ActiveIngredient: "abc", PhiDays: 3}, nil)
	spray := func(block, owner string) error {
		_, err := f.RecordSpray(ctx, htx, SprayInput{BlockCode: block, SprayedOn: today, ProductID: product.ID, DoseAmount: 1, DoseUnit: "G_PER_16L", Tanks: 1, OwnerSub: owner}, today, nil)
		return err
	}
	var notYours *NotYourBlockError
	for name, c := range map[string]struct {
		block, owner string
		ok           bool
	}{
		"office, any block": {"B2", "", true}, "the household's own account": {"B1", "farmer-1", true},
		"another farmer": {"B1", "farmer-2", false}, "a block without a household": {"B2", "farmer-1", false},
	} {
		err := spray(c.block, c.owner)
		if c.ok && err != nil || !c.ok && !errors.As(err, &notYours) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	// The household changes: the old owner is refused at once, because the check reads the block at write time.
	_ = f.SaveBlock(ctx, htx, Block{Code: "B1", Name: "Vườn 1", HouseholdID: "hh2", HouseholdUserID: "farmer-2"})
	if err := spray("B1", "farmer-1"); !errors.As(err, &notYours) {
		t.Errorf("after the household changed: %v", err)
	}
	if _, err := f.RecordLot(ctx, htx, LotInput{BlockCode: "B1", HarvestedOn: "2026-11-30", QuantityKg: 5, Source: "form", OwnerSub: "farmer-1"}, today, nil); !errors.As(err, &notYours) {
		t.Errorf("a lot for another household: %v", err)
	}
}

func (f *fakeStore) Overview(_ context.Context, htx, today string) (Overview, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var o Overview
	for code, b := range f.blocks[htx] {
		if !b.Active {
			continue
		}
		o.ActiveBlocks++
		if clear, _, _ := phiClearOn(f.blockSprays(htx, code), today); !clear {
			o.BlocksInPhi++
		}
	}
	for _, l := range f.lots[htx] {
		if l.HarvestedOn > addDays(today, -30) && l.HarvestedOn <= today {
			o.Kg30Days += l.QuantityKg
		}
	}
	for _, b := range f.batches[htx] {
		if b.Status == "OPEN" {
			o.OpenBatches++
		}
	}
	return o, f.fail("Overview")
}

func (f *fakeStore) DueTomorrow(_ context.Context, htx, tomorrow string, limit int) ([]PhiEnding, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []PhiEnding
	for code, b := range f.blocks[htx] {
		if !b.Active {
			continue
		}
		_, until, _ := phiClearOn(f.blockSprays(htx, code), "")
		if until != tomorrow {
			continue
		}
		hasLot := false
		for _, l := range f.lots[htx] {
			hasLot = hasLot || l.BlockCode == code && l.HarvestedOn == tomorrow
		}
		if !hasLot {
			out = append(out, PhiEnding{BlockCode: code, Until: until})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BlockCode < out[j].BlockCode })
	if len(out) > limit {
		out = out[:limit]
	}
	return out, f.fail("DueTomorrow")
}

func (f *fakeStore) Seed(_ context.Context, htx, today string) (SeedCounts, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.blocks[htx]) > 0 {
		return SeedCounts{}, nil
	}
	plan := demoPlan()
	ids := map[string]string{}
	for _, p := range plan.Products {
		f.nextID++
		p.ID, p.Approved = fmt.Sprintf("00000000-0000-4000-8000-%012d", f.nextID), true
		ids[p.Name] = p.ID
		f.products[htx] = append(f.products[htx], p)
	}
	f.blocks[htx] = map[string]Block{}
	var counts SeedCounts
	for _, b := range plan.Blocks {
		b.Active, b.Variety = true, defaultVariety
		f.blocks[htx][b.Code] = b
		counts.Blocks++
	}
	for _, x := range plan.sprays(today) {
		f.nextID++
		x.ID, x.ProductID = fmt.Sprintf("00000000-0000-4000-9000-%012d", f.nextID), ids[x.ProductName]
		f.sprays[htx] = append(f.sprays[htx], x)
		counts.Sprays++
	}
	code := batchCode(htx, today, 1)
	for _, l := range plan.lots(today) {
		l.ExportBatchCode = code
		f.lots[htx] = append(f.lots[htx], l)
		counts.Lots++
	}
	f.batches[htx] = append(f.batches[htx], ExportBatch{Code: code, Market: "US", PackhouseCode: "PH-LN01", Status: "OPEN"})
	counts.Batches++
	return counts, nil
}

func (f *fakeStore) HarvestWeight(_ context.Context, htx string, from, to time.Time) (*float64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var kg *float64
	for _, l := range f.lots[htx] {
		if l.HarvestedOn >= from.Format(dateFormat) && l.HarvestedOn < to.Format(dateFormat) {
			if kg == nil {
				kg = new(float64)
			}
			*kg += float64(l.QuantityKg)
		}
	}
	return kg, nil
}
