// Package energycontract checks how the Tronergy API fits a Go gateway that already has an energy provider interface.
//
// The types in this file are copied from internal/service/tron_energy_provider.go of
// github.com/vrlda/crypto-payment-gateway at commit 18c1fcfb7ec27978a6fd232f5572beff69429c3b.
// MIT License, Copyright (c) 2026 dan. The full notice is in LICENSE-crypto-payment-gateway.
package energycontract

import "context"

type TronEnergyRentalStatus string

const (
	TronEnergyRentalStatusPending TronEnergyRentalStatus = "pending"
	TronEnergyRentalStatusActive  TronEnergyRentalStatus = "active"
	TronEnergyRentalStatusFailed  TronEnergyRentalStatus = "failed"
	TronEnergyRentalStatusUnknown TronEnergyRentalStatus = "unknown"
)

type TronEnergyOrderRequest struct {
	ReceiverAddress string
	OrderNo         string
	TransferCount   int
	DurationHours   int
}

type TronEnergyOrder struct {
	ProviderName     string
	ProviderOrderID  string
	ProviderOrderNo  string
	ProviderStatus   string
	NormalizedStatus TronEnergyRentalStatus
	MetadataJSON     string
}

type TronEnergyAccountInfo struct {
	AvailableBalanceSun int64
	DepositAddress      string
}

type TronEnergyPriceTier struct {
	DurationHours int
	Multiplier    float64
}

type TronEnergyPriceInfo struct {
	ActivatedPriceSun int64
	ActivatedEnergy   int64
	DurationTiers     []TronEnergyPriceTier
}

type TronEnergyProvider interface {
	IsConfigured() bool
	CreateEnergyOrder(ctx context.Context, req TronEnergyOrderRequest) (*TronEnergyOrder, error)
	GetOrder(ctx context.Context, providerOrderID string) (*TronEnergyOrder, error)
	GetOrderByOrderNo(ctx context.Context, orderNo string) (*TronEnergyOrder, error)
	GetAccountInfo(ctx context.Context) (*TronEnergyAccountInfo, error)
	GetPriceInfo(ctx context.Context) (*TronEnergyPriceInfo, error)
}
