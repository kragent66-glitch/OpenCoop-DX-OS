// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/http"
	"strconv"
)

// productAudit records a new product or a change of its interval or approval: the interval decides who may harvest, so the
// entry keeps the old and the new value. A save that changes neither writes nothing.
func (s *Server) productAudit(ctx context.Context, who Caller, bySub string, w TxResult) error {
	now, before := w.Product, w.Previous
	if before != nil && before.PhiDays == now.PhiDays && before.Approved == now.Approved {
		return nil
	}
	details := map[string]any{"name": now.Name, "from_phi_days": nil, "from_approved": nil, "to_phi_days": now.PhiDays, "to_approved": now.Approved, "changed_by_sub": bySub}
	if before != nil {
		details["from_phi_days"], details["from_approved"] = before.PhiDays, before.Approved
	}
	return s.core.RecordAudit(ctx, who, auditProductChanged, "product:"+now.ID, details)
}

// ProductsPage is the data of the product catalogue.
type ProductsPage struct{ Products []Product }

func (s *Server) productsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	products, err := s.store.Products(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list products", err)
		return
	}
	s.render(w, r, status, "products", "Danh mục thuốc", errMsg, "", ProductsPage{Products: products})
}

func (s *Server) listProducts(w http.ResponseWriter, r *http.Request, c Claims) {
	s.productsPage(w, r, c, http.StatusOK, "")
}

// saveProduct adds a product or changes one by its name; a changed interval only affects the sprays written later.
func (s *Server) saveProduct(w http.ResponseWriter, r *http.Request, c Claims) {
	phi, err := strconv.Atoi(trimmed(r.Form.Get("phi_days")))
	if err != nil {
		s.productsPage(w, r, c, http.StatusUnprocessableEntity, "Số ngày cách ly là số nguyên từ 0 đến 90.")
		return
	}
	who := auditCaller(c)
	_, err = s.store.SaveProduct(r.Context(), c.Htx, Product{Name: trimmed(r.Form.Get("name")), ActiveIngredient: trimmed(r.Form.Get("active_ingredient")), PhiDays: phi},
		hook(func(ctx context.Context, w TxResult) error { return s.productAudit(ctx, who, c.Sub, w) }))
	if err != nil {
		if status, msg := failure(err); status != 0 {
			s.productsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "save product", err)
		return
	}
	s.redirect(w, r, "/products")
}

func (s *Server) setApproval(w http.ResponseWriter, r *http.Request, c Claims) {
	approved := r.Form.Get("approved")
	if approved != "true" && approved != "false" {
		s.productsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn duyệt hoặc tắt.")
		return
	}
	who := auditCaller(c)
	if err := s.store.SetApproval(r.Context(), c.Htx, r.PathValue("id"), approved == "true",
		hook(func(ctx context.Context, w TxResult) error { return s.productAudit(ctx, who, c.Sub, w) })); err != nil {
		if status, msg := failure(err); status != 0 {
			s.productsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "set approval", err)
		return
	}
	s.redirect(w, r, "/products")
}
