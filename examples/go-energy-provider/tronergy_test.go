package energycontract

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const testKey = "omk_test0000.local"

type recordedAnswer struct {
	Request struct {
		Body json.RawMessage `json:"body"`
	} `json:"request"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

func fixture(t *testing.T, name string) recordedAnswer {
	t.Helper()
	folder := os.Getenv("FIXTURES")
	if folder == "" {
		folder = "../../fixtures"
	}
	raw, err := os.ReadFile(filepath.Join(folder, name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var answer recordedAnswer
	if err := json.Unmarshal(raw, &answer); err != nil {
		t.Fatal(err)
	}
	return answer
}

func serve(t *testing.T, answer recordedAnswer) (*TronergyReadOnly, *[]*http.Request) {
	t.Helper()
	var seen []*http.Request
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r)
		w.WriteHeader(answer.Status)
		_, _ = w.Write(answer.Body)
	}))
	t.Cleanup(server.Close)
	return NewTronergyReadOnly(server.URL, testKey), &seen
}

func TestTronergyPriceNeedsNoKey(t *testing.T) {
	provider, seen := serve(t, fixture(t, "getRate"))
	price, err := provider.GetPriceInfo(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if price.ActivatedPriceSun != 1_283_500 || price.ActivatedEnergy != 65_000 {
		t.Fatalf("got %+v", price)
	}
	if len(price.DurationTiers) != 1 || price.DurationTiers[0].DurationHours != 1 {
		t.Fatalf("only a 1 hour tier exists, got %+v", price.DurationTiers)
	}
	request := (*seen)[0]
	if request.Header.Get("x-api-key") != "" || request.URL.RawQuery != "energy=65000" {
		t.Fatalf("the price request must carry only the energy, got %s and key %q", request.URL, request.Header.Get("x-api-key"))
	}
}

func TestTronergyPriceRefusesBadAnswers(t *testing.T) {
	bad := []recordedAnswer{
		fixture(t, "getRateInvalid"),
		{Status: 200, Body: json.RawMessage(`{"ok":true,"currency":"USD","billedEnergy":65000,"priceSun":"1"}`)},
		{Status: 200, Body: json.RawMessage(`{"ok":true,"currency":"TRX","billedEnergy":32000,"priceSun":"1"}`)},
		{Status: 200, Body: json.RawMessage(`{"ok":true,"currency":"TRX","billedEnergy":65000,"priceSun":"0"}`)},
		{Status: 503, Body: json.RawMessage(`{"ok":false}`)},
	}
	for _, answer := range bad {
		provider, _ := serve(t, answer)
		if price, err := provider.GetPriceInfo(context.Background()); err == nil {
			t.Errorf("%s was accepted as %+v", answer.Body, price)
		}
	}
}

func TestTronergyBalanceBecomesSun(t *testing.T) {
	provider, seen := serve(t, fixture(t, "getBalance"))
	info, err := provider.GetAccountInfo(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if info.AvailableBalanceSun != 50_000_000 || info.DepositAddress != "" {
		t.Fatalf("got %+v", info)
	}
	if (*seen)[0].Header.Get("x-api-key") != testKey {
		t.Fatal("the balance needs the key")
	}
	for text, want := range map[string]int64{"1.283500000000000000": 1_283_500, "0.0000019": 1, "0": 0} {
		if got, err := trxToSun(text); err != nil || got != want {
			t.Errorf("%s: got %d, %v", text, got, err)
		}
	}
	for _, text := range []string{"", "-1", "1e3", ".5", "1.2.3"} {
		if got, err := trxToSun(text); err == nil {
			t.Errorf("%q was accepted as %d", text, got)
		}
	}
}

func TestTronergyOrderStates(t *testing.T) {
	for name, want := range map[string]TronEnergyRentalStatus{
		"getOperationPending":   TronEnergyRentalStatusPending,
		"getOperationCompleted": TronEnergyRentalStatusActive,
		"getOperationFailed":    TronEnergyRentalStatusFailed,
	} {
		answer := fixture(t, name)
		var body struct {
			Operation struct {
				ID string `json:"id"`
			} `json:"operation"`
		}
		if err := json.Unmarshal(answer.Body, &body); err != nil {
			t.Fatal(err)
		}
		provider, _ := serve(t, answer)
		order, err := provider.GetOrder(context.Background(), body.Operation.ID)
		if err != nil || order.NormalizedStatus != want {
			t.Errorf("%s: got %+v, %v", name, order, err)
		}
		if _, err := provider.GetOrder(context.Background(), "another-order"); err == nil {
			t.Errorf("%s: an answer for another order was accepted", name)
		}
	}
	if got := tronergyStatus("a new status"); got != TronEnergyRentalStatusUnknown {
		t.Errorf("an unknown status became %s", got)
	}
}

func TestTronergyExampleCannotBuy(t *testing.T) {
	provider, seen := serve(t, fixture(t, "getRate"))
	request := TronEnergyOrderRequest{ReceiverAddress: "TAddr", OrderNo: "sweep-1-a1", TransferCount: 1, DurationHours: 1}
	if order, err := provider.CreateEnergyOrder(context.Background(), request); err != errTronergyReadOnly || order != nil {
		t.Fatalf("got %+v, %v", order, err)
	}
	if order, err := provider.GetOrderByOrderNo(context.Background(), "sweep-1-a1"); err != errTronergyNoLookup || order != nil {
		t.Fatalf("got %+v, %v", order, err)
	}
	if len(*seen) != 0 {
		t.Fatalf("%d requests were sent", len(*seen))
	}
}

func TestTronergyOrderShape(t *testing.T) {
	var want tronergyOrder
	decoder := json.NewDecoder(strings.NewReader(string(fixture(t, "executeRelay").Request.Body)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&want); err != nil {
		t.Fatal(err)
	}
	request := TronEnergyOrderRequest{ReceiverAddress: want.Payload.TargetAddress, OrderNo: "sweep-1-a1", TransferCount: 1, DurationHours: 1}
	got, err := tronergyOrderFrom(request)
	if err != nil {
		t.Fatal(err)
	}
	key := got.IdempotencyKey
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(key) {
		t.Fatalf("%s is not a UUID", key)
	}
	if key != keyFromOrderNo("sweep-1-a1") || key == keyFromOrderNo("sweep-1-a2") {
		t.Fatal("one order number must give one key")
	}
	want.IdempotencyKey = key
	if *got != want {
		t.Fatalf("got %+v, want %+v", *got, want)
	}
	for name, change := range map[string]func(*TronEnergyOrderRequest){
		"4 hours":      func(r *TronEnergyOrderRequest) { r.DurationHours = 4 },
		"no transfers": func(r *TronEnergyOrderRequest) { r.TransferCount = 0 },
		"no number":    func(r *TronEnergyOrderRequest) { r.OrderNo = " " },
		"no receiver":  func(r *TronEnergyOrderRequest) { r.ReceiverAddress = "" },
	} {
		changed := request
		change(&changed)
		if order, err := tronergyOrderFrom(changed); err == nil {
			t.Errorf("%s was accepted as %+v", name, order)
		}
	}
}
