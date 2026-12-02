// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// The posting rules (spec section 8): one row per topic the ledger posts. A rule says which read gives the amount, how to
// take the member, the amount and the day out of the answer, the kind and the sign of the posting. A new industry adds
// a rule here and a reads.use line in app.yaml; the receiver, the idempotence and the reversal stay as they are.

// Document is what a rule takes out of a read: the facts of one posting.
type Document struct {
	HouseholdID string
	AmountVND   int64     // always positive; the rule's Sign gives the posting its sign
	Day         time.Time // a calendar date
	SeasonCode  string    // "" when the document does not name its season
}

// Rule is the way one topic reaches the ledger.
type Rule struct {
	Receiver   string // the events.receive name of app.yaml that gets this topic
	Topic      string // as the outbox stores it: app.<id>.<topic>
	SourceApp  string // the plugin the document belongs to; with the subject it makes the posting idempotent
	Provider   string // the plugin read for the amounts: reads.use of app.yaml
	Read       string
	IDKey      string // the payload key and the query key of the document id
	SubjectFmt string // the subject of the event, with the id
	Kind       string
	Sign       int64
	VoidOf     string // set on a void: the subject format of the posting this one reverses
	Parse      func(read map[string]any, payload map[string]any) (Document, error)
}

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Subject is the subject the event of the document must carry; it is the source_ref of the posting.
func (r Rule) Subject(id string) string { return fmt.Sprintf(r.SubjectFmt, id) }

// Query is the read's query for the id.
func (r Rule) Query(id string) url.Values { return url.Values{r.IDKey: {id}} }

// DocumentID reads and checks the id of the document out of the event's payload.
func (r Rule) DocumentID(payload map[string]any) (string, error) {
	id, _ := payload[r.IDKey].(string)
	if !idPattern.MatchString(id) {
		return "", errors.New("the event does not name its document")
	}
	return id, nil
}

var errBadDocument = errors.New("the read answer does not describe a document of this kind")

// Rules are the topics the ledger posts. The sign of the debt kinds follows the table of spec section 8.
var Rules = []Rule{
	{Receiver: "dragon-fruit-intake", Topic: "app.dragon-fruit.intake.confirmed", SourceApp: "dragon-fruit", Provider: "dragon-fruit", Read: "ticket-amount",
		IDKey: "ticket_id", SubjectFmt: "ticket:%s:confirmed", Kind: "SALE", Sign: 1,
		Parse: func(read, _ map[string]any) (Document, error) {
			return parseDocument(read, "amount_vnd", "harvested_on", "")
		}},
	{Receiver: "dragon-fruit-intake", Topic: "app.dragon-fruit.intake.voided", SourceApp: "dragon-fruit", Provider: "dragon-fruit", Read: "ticket-amount",
		IDKey: "ticket_id", SubjectFmt: "ticket:%s:voided", Kind: "SALE", Sign: -1, VoidOf: "ticket:%s:confirmed",
		Parse: func(read, _ map[string]any) (Document, error) {
			if status, _ := read["status"].(string); status != "VOID" {
				return Document{}, errors.New("the ticket is not void") // a void event for a ticket that is not void is refused
			}
			return parseDocument(read, "amount_vnd", "harvested_on", "")
		}},
	{Receiver: "dragon-fruit-lighting", Topic: "app.dragon-fruit.lighting.advanced", SourceApp: "dragon-fruit", Provider: "dragon-fruit", Read: "lighting-cost",
		IDKey: "lighting_id", SubjectFmt: "lighting:%s:advanced", Kind: "ADVANCE", Sign: 1,
		Parse: func(read, _ map[string]any) (Document, error) {
			return parseDocument(read, "cost_vnd", "started_on", "")
		}},
	{Receiver: "finance-loans", Topic: "app.coop-finance.loan.disbursed", SourceApp: "coop-finance", Provider: "coop-finance", Read: "disbursement",
		IDKey: "delivery_id", SubjectFmt: "delivery:%s:confirmed", Kind: "LOAN_DISBURSEMENT", Sign: 1,
		Parse: func(read, payload map[string]any) (Document, error) {
			return parseDocument(read, "amount_vnd", "confirmed_at", seasonOf(payload, read))
		}},
	{Receiver: "finance-loans", Topic: "app.coop-finance.loan.repaid", SourceApp: "coop-finance", Provider: "coop-finance", Read: "repayment",
		IDKey: "repayment_id", SubjectFmt: "repayment:%s", Kind: "LOAN_REPAYMENT", Sign: 1,
		Parse: func(read, payload map[string]any) (Document, error) {
			return parseDocument(read, "amount_vnd", "paid_on", seasonOf(payload, read))
		}},
}

// RuleFor finds the rule of a topic among the topics a receiver takes.
func RuleFor(receiver, topic string) (Rule, bool) {
	for _, r := range Rules {
		if r.Receiver == receiver && r.Topic == topic {
			return r, true
		}
	}
	return Rule{}, false
}

// ReceiverKnown says whether a receiver name is declared by the rules.
func ReceiverKnown(receiver string) bool {
	for _, r := range Rules {
		if r.Receiver == receiver {
			return true
		}
	}
	return false
}

// seasonOf takes the season the plugin of the event names: the payload first, then the read.
func seasonOf(payload, read map[string]any) string {
	for _, m := range []map[string]any{payload, read} {
		if s, _ := m["season_code"].(string); s != "" {
			return s
		}
	}
	return ""
}

func parseDocument(read map[string]any, amountKey, dayKey, season string) (Document, error) {
	household, _ := read["household_id"].(string)
	amount, ok := int64Of(read[amountKey])
	day, okDay := dayOf(read[dayKey])
	if !ok || !okDay || amount < 0 || len(household) > maxHouseholdIDLen || (season != "" && !seasonPattern.MatchString(season)) {
		return Document{}, errBadDocument
	}
	return Document{HouseholdID: household, AmountVND: amount, Day: day, SeasonCode: season}, nil
}

// int64Of reads a whole number out of a decoded JSON value (the decoder keeps numbers as json.Number text).
func int64Of(v any) (int64, bool) {
	switch n := v.(type) {
	case interface{ Int64() (int64, error) }:
		i, err := n.Int64()
		return i, err == nil
	case float64:
		return int64(n), n == float64(int64(n))
	case int64:
		return n, true
	case int:
		return int64(n), true
	}
	return 0, false
}

// dayOf reads a calendar date, or a moment (shown as the Vietnamese day it falls on).
func dayOf(v any) (time.Time, bool) {
	text, _ := v.(string)
	if len(text) == len(dateLayout) {
		t, err := time.Parse(dateLayout, text)
		return t, err == nil
	}
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(text))
	if err != nil {
		return time.Time{}, false
	}
	return vietnamDay(t), true
}
