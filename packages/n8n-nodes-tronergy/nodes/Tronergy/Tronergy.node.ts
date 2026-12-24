import {
	NodeConnectionTypes,
	type INodeProperties,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import { addIdempotencyKey } from './idempotencyKey';

const RENTAL_SECONDS = 3600;

const rentalRequest = {
	chain: 'tron',
	mode: 'delegate_energy',
	payload: {
		target_address: '={{ $parameter.address }}',
		energy_amount: '={{ $parameter.energy }}',
		duration_seconds: RENTAL_SECONDS,
	},
};

const operation: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	default: 'getPrice',
	options: [
		{
			name: 'Estimate Rental',
			value: 'estimateRental',
			action: 'Estimate a rental',
			description: 'Get the price of a rental without paying anything',
			routing: {
				request: {
					method: 'POST',
					url: '/chain_relayers/portal/estimate',
					body: rentalRequest,
				},
			},
		},
		{
			name: 'Get Balance',
			value: 'getBalance',
			action: 'Get your balance',
			description: 'Get your prepaid balance in TRX',
			routing: { request: { method: 'GET', url: '/gas_tank/portal/balance' } },
		},
		{
			name: 'Get Energy Price',
			value: 'getPrice',
			action: 'Get the energy price',
			description: 'Get the live price of TRON energy. Works without an API key.',
			routing: {
				request: {
					method: 'GET',
					url: '/relayer_tron/public/rate',
					qs: { energy: '={{ $parameter.energy }}' },
				},
			},
		},
		{
			name: 'Get Operation',
			value: 'getOperation',
			action: 'Get an operation',
			description: 'Get the status of a rental. It is done when the status is completed.',
			routing: {
				request: {
					method: 'GET',
					url: '=/chain_relayers/portal/operations/{{ encodeURIComponent($parameter.operationId) }}',
				},
				output: {
					postReceive: [{ type: 'rootProperty', properties: { property: 'operation' } }],
				},
			},
		},
		{
			name: 'Rent Energy',
			value: 'rentEnergy',
			action: 'Rent energy',
			description: 'Rent energy for an address for 1 hour. Spends TRX from your balance.',
			routing: {
				request: {
					method: 'POST',
					url: '/chain_relayers/portal/execute',
					body: rentalRequest,
				},
				send: { preSend: [addIdempotencyKey] },
			},
		},
	],
};

const fields: INodeProperties[] = [
	{
		displayName:
			'This spends TRX from your prepaid Tronergy balance on TRON mainnet. The energy stays on the address for 1 hour and covers energy only, not bandwidth.',
		name: 'spendNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { operation: ['rentEnergy'] } },
	},
	{
		displayName: 'Address',
		name: 'address',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
		description: 'The TRON address that receives the energy: the wallet you send USDT from',
		displayOptions: { show: { operation: ['estimateRental', 'rentEnergy'] } },
	},
	{
		displayName: 'Energy',
		name: 'energy',
		type: 'number',
		required: true,
		typeOptions: { minValue: 1, numberPrecision: 0 },
		default: 65000,
		description:
			'65,000 covers one USDT transfer to an address that already holds USDT, 131,000 one to an address that does not',
		displayOptions: { show: { operation: ['estimateRental', 'getPrice', 'rentEnergy'] } },
	},
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		type: 'string',
		default: '',
		placeholder: 'e.g. 00000000-0000-4000-8000-000000000001',
		description:
			'A UUID you store with the payout. Running again with the same key returns the first rental instead of paying twice. Leave empty to create one per execution and item.',
		displayOptions: { show: { operation: ['rentEnergy'] } },
	},
	{
		displayName: 'Operation ID',
		name: 'operationId',
		type: 'string',
		required: true,
		default: '',
		description: 'The operationId returned by Rent Energy',
		displayOptions: { show: { operation: ['getOperation'] } },
	},
];

export class Tronergy implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Tronergy',
		name: 'tronergy',
		icon: { light: 'file:tronergy.svg', dark: 'file:tronergy.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["operation"] }}',
		description: 'Rent TRON energy, so USDT (TRC-20) payouts burn less TRX',
		defaults: { name: 'Tronergy' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'tronergyApi',
				required: false,
				displayOptions: {
					show: { operation: ['estimateRental', 'getBalance', 'getOperation', 'rentEnergy'] },
				},
			},
		],
		requestDefaults: {
			baseURL: 'https://apiv2.tronergy.io/api',
			headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
		},
		properties: [operation, ...fields],
	};
}
