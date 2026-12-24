import { createHash } from 'node:crypto';
import type { IExecuteSingleFunctions, IHttpRequestOptions } from 'n8n-workflow';

/**
 * Fills in a missing idempotency key. The key is the same each time n8n retries this step for the same item,
 * so "Retry On Fail" can not rent twice. The address and energy are part of it, so two different rentals never share one.
 */
export async function addIdempotencyKey(
	this: IExecuteSingleFunctions,
	request: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const chosenKey = String(this.getNodeParameter('idempotencyKey', '')).trim();
	const step = [
		this.getInstanceBaseUrl(),
		this.getWorkflow().id,
		this.getExecutionId(),
		this.getNode().id,
		this.evaluateExpression('{{ $runIndex }}', this.getItemIndex()),
		this.getItemIndex(),
		this.getNodeParameter('address'),
		this.getNodeParameter('energy'),
	];
	const body = request.body as Record<string, unknown>;
	return { ...request, body: { ...body, idempotencyKey: chosenKey || toUuid(JSON.stringify(step)) } };
}

export function toUuid(text: string): string {
	const hash = createHash('sha256').update(text).digest('hex');
	return [
		hash.slice(0, 8),
		hash.slice(8, 12),
		`4${hash.slice(13, 16)}`,
		`8${hash.slice(17, 20)}`,
		hash.slice(20, 32),
	].join('-');
}
