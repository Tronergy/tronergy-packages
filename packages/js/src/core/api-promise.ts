export interface WithResponse<Data> {
  data: Data
  /** Status and headers. The body is already read: use `data`. */
  response: Response
  /** Give this to support. Browsers hide it from scripts. */
  requestId: string | undefined
}

/** A normal promise of the result. Call `withResponse()` instead of awaiting it to get the status and headers too. */
export class ApiPromise<Data> extends Promise<Data> {
  readonly #answer: Promise<WithResponse<Data>>

  constructor(answer: Promise<WithResponse<Data>>) {
    super((resolve) => resolve(undefined as Data))
    this.#answer = answer
  }

  /** `then`, `catch` and `finally` return ordinary promises. */
  static override get [Symbol.species](): PromiseConstructor {
    return Promise
  }

  withResponse(): Promise<WithResponse<Data>> {
    return this.#answer
  }

  // biome-ignore lint/suspicious/noThenProperty: a promise that also carries the response needs its own `then`
  override then<Result = Data, Failure = never>(
    onFulfilled?: ((data: Data) => Result | PromiseLike<Result>) | null,
    onRejected?: ((reason: unknown) => Failure | PromiseLike<Failure>) | null,
  ): Promise<Result | Failure> {
    return this.#answer.then(({ data }) => data).then(onFulfilled, onRejected)
  }
}
