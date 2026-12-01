// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strconv"
)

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
	_, err = s.store.SaveProduct(r.Context(), c.Htx, Product{Name: trimmed(r.Form.Get("name")), ActiveIngredient: trimmed(r.Form.Get("active_ingredient")), PhiDays: phi})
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
	if err := s.store.SetApproval(r.Context(), c.Htx, r.PathValue("id"), approved == "true"); err != nil {
		if status, msg := failure(err); status != 0 {
			s.productsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "set approval", err)
		return
	}
	s.redirect(w, r, "/products")
}
