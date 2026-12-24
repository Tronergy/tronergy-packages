import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class TronergyApi implements ICredentialType {
	name = 'tronergyApi';

	displayName = 'Tronergy API';

	icon: Icon = {
		light: 'file:../nodes/Tronergy/tronergy.svg',
		dark: 'file:../nodes/Tronergy/tronergy.dark.svg',
	};

	documentationUrl = 'https://docs.tronergy.io/docs/quickstart';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'Create one at <a href="https://dash.tronergy.io" target="_blank">dash.tronergy.io</a>. Never enter a wallet private key here.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { 'x-api-key': '={{$credentials.apiKey}}' } },
	};

	test: ICredentialTestRequest = {
		request: { baseURL: 'https://apiv2.tronergy.io/api', url: '/gas_tank/portal/balance' },
	};
}
