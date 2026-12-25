package energycontract

import (
	"context"
	"crypto/sha1"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	tronergyName              = "tronergy"
	tronergyEnergyPerTransfer = 65_000
)

var (
	errTronergyReadOnly = errors.New("tronergy example is read-only: no order was sent")
	errTronergyNoLookup = errors.New("tronergy has no read-only lookup by client order number")
)

// TronergyReadOnly reads prices, the balance and orders. It cannot buy energy.
type TronergyReadOnly struct {
	baseURL string
	apiKey  string
	client  *http.Client
}

var _ TronEnergyProvider = (*TronergyReadOnly)(nil)

func NewTronergyReadOnly(baseURL, apiKey string) *TronergyReadOnly {
	return &TronergyReadOnly{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  strings.TrimSpace(apiKey),
		client:  &http.Client{Timeout: 10 * time.Second},
	}
}

func (p *TronergyReadOnly) IsConfigured() bool { return p.apiKey != "" }

func (p *TronergyReadOnly) get(ctx context.Context, path string, withKey bool, target any) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	if withKey {
		req.Header.Set("x-api-key", p.apiKey)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("provider returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return raw, json.Unmarshal(raw, target)
}

// GetPriceInfo needs no key. The only tier is 1 hour, because that is the only rental time on sale.
func (p *TronergyReadOnly) GetPriceInfo(ctx context.Context) (*TronEnergyPriceInfo, error) {
	var rate struct {
		OK           bool   `json:"ok"`
		Currency     string `json:"currency"`
		BilledEnergy int64  `json:"billedEnergy"`
		PriceSun     string `json:"priceSun"`
	}
	path := fmt.Sprintf("/relayer_tron/public/rate?energy=%d", tronergyEnergyPerTransfer)
	if _, err := p.get(ctx, path, false, &rate); err != nil {
		return nil, err
	}
	price, err := strconv.ParseInt(rate.PriceSun, 10, 64)
	if err != nil || price <= 0 || !rate.OK || rate.Currency != "TRX" || rate.BilledEnergy < tronergyEnergyPerTransfer {
		return nil, errors.New("tronergy price answer is not usable")
	}
	return &TronEnergyPriceInfo{
		ActivatedPriceSun: price,
		ActivatedEnergy:   rate.BilledEnergy,
		DurationTiers:     []TronEnergyPriceTier{{DurationHours: 1, Multiplier: 1}},
	}, nil
}

// GetAccountInfo leaves DepositAddress empty: the balance answer has none.
func (p *TronergyReadOnly) GetAccountInfo(ctx context.Context) (*TronEnergyAccountInfo, error) {
	var balance struct {
		OK        bool   `json:"ok"`
		Currency  string `json:"currency"`
		Available string `json:"available"`
	}
	if _, err := p.get(ctx, "/gas_tank/portal/balance?chain=tron", true, &balance); err != nil {
		return nil, err
	}
	if !balance.OK || balance.Currency != "TRX" {
		return nil, errors.New("tronergy balance answer is not usable")
	}
	sun, err := trxToSun(balance.Available)
	if err != nil {
		return nil, err
	}
	return &TronEnergyAccountInfo{AvailableBalanceSun: sun}, nil
}

func (p *TronergyReadOnly) GetOrder(ctx context.Context, providerOrderID string) (*TronEnergyOrder, error) {
	var answer struct {
		OK        bool `json:"ok"`
		Operation struct {
			ID     string `json:"id"`
			Mode   string `json:"mode"`
			Status string `json:"status"`
		} `json:"operation"`
	}
	raw, err := p.get(ctx, "/chain_relayers/portal/operations/"+url.PathEscape(providerOrderID), true, &answer)
	if err != nil {
		return nil, err
	}
	if !answer.OK || answer.Operation.ID != providerOrderID || answer.Operation.Mode != "delegate_energy" {
		return nil, errors.New("tronergy answer is not this energy order")
	}
	return &TronEnergyOrder{
		ProviderName:     tronergyName,
		ProviderOrderID:  answer.Operation.ID,
		ProviderStatus:   answer.Operation.Status,
		NormalizedStatus: tronergyStatus(answer.Operation.Status),
		MetadataJSON:     string(raw),
	}, nil
}

func (p *TronergyReadOnly) GetOrderByOrderNo(context.Context, string) (*TronEnergyOrder, error) {
	return nil, errTronergyNoLookup
}

func (p *TronergyReadOnly) CreateEnergyOrder(context.Context, TronEnergyOrderRequest) (*TronEnergyOrder, error) {
	return nil, errTronergyReadOnly
}

func tronergyStatus(status string) TronEnergyRentalStatus {
	switch status {
	case "pending", "reserved", "executing", "confirming":
		return TronEnergyRentalStatusPending
	case "completed":
		return TronEnergyRentalStatusActive
	case "failed", "voided", "expired":
		return TronEnergyRentalStatusFailed
	default:
		return TronEnergyRentalStatusUnknown
	}
}

type tronergyOrder struct {
	Chain          string `json:"chain"`
	Mode           string `json:"mode"`
	IdempotencyKey string `json:"idempotencyKey"`
	Payload        struct {
		TargetAddress   string `json:"target_address"`
		EnergyAmount    int    `json:"energy_amount"`
		DurationSeconds int    `json:"duration_seconds"`
	} `json:"payload"`
}

// tronergyOrderFrom shows the request a live adapter would send. It refuses what the API cannot do.
func tronergyOrderFrom(req TronEnergyOrderRequest) (*tronergyOrder, error) {
	if req.DurationHours != 1 {
		return nil, fmt.Errorf("tronergy rents for 1 hour, not %d", req.DurationHours)
	}
	if req.TransferCount < 1 {
		return nil, fmt.Errorf("transfer count %d is not usable", req.TransferCount)
	}
	if strings.TrimSpace(req.OrderNo) == "" || strings.TrimSpace(req.ReceiverAddress) == "" {
		return nil, errors.New("an order needs a receiver and an order number")
	}
	order := &tronergyOrder{Chain: "tron", Mode: "delegate_energy", IdempotencyKey: keyFromOrderNo(req.OrderNo)}
	order.Payload.TargetAddress = req.ReceiverAddress
	order.Payload.EnergyAmount = req.TransferCount * tronergyEnergyPerTransfer
	order.Payload.DurationSeconds = 3600
	return order, nil
}

// keyFromOrderNo turns an order number into a UUID (version 5). The same number always gives the same key.
func keyFromOrderNo(orderNo string) string {
	namespace := [16]byte{0x6b, 0xa7, 0xb8, 0x12, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8}
	sum := sha1.Sum(append(namespace[:], []byte(orderNo)...))
	id := sum[:16]
	id[6] = id[6]&0x0f | 0x50
	id[8] = id[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:16])
}

// trxToSun reads an amount without floating point. Digits after the sixth are cut, never rounded up.
func trxToSun(text string) (int64, error) {
	whole, fraction, _ := strings.Cut(strings.TrimSpace(text), ".")
	for _, digit := range whole + fraction {
		if digit < '0' || digit > '9' {
			return 0, fmt.Errorf("%q is not an amount of TRX", text)
		}
	}
	if whole == "" {
		return 0, fmt.Errorf("%q is not an amount of TRX", text)
	}
	return strconv.ParseInt(whole+(fraction + "000000")[:6], 10, 64)
}
