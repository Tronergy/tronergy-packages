import { ApiPromise, type WithResponse } from './api-promise.js'

export interface PageParams {
  /** Starts at 1. */
  page?: number | undefined
  /** 100 at most. */
  pageSize?: number | undefined
}

interface ListAnswer {
  total: number
  page?: number | undefined
  pageSize?: number | undefined
}

type ReadPage<Item, Answer> = (page: number | undefined) => ApiPromise<Page<Item, Answer>>

/** One page of a list. `for await (const item of page)` goes on through the pages after it. */
export class Page<Item, Answer = unknown> implements AsyncIterable<Item> {
  readonly total: number
  readonly page: number
  readonly pageSize: number
  readonly #read: ReadPage<Item, Answer>

  constructor(
    readonly items: Item[],
    /** The answer as sent by the API. */
    readonly body: Answer & ListAnswer,
    read: ReadPage<Item, Answer>,
  ) {
    this.total = body.total
    this.page = body.page ?? 1
    this.pageSize = body.pageSize ?? items.length
    this.#read = read
  }

  hasNextPage(): boolean {
    return this.items.length > 0 && this.page * this.pageSize < this.total
  }

  /** `undefined` after the last page. */
  async nextPage(): Promise<Page<Item, Answer> | undefined> {
    return this.hasNextPage() ? this.#read(this.page + 1) : undefined
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Item, void, undefined> {
    yield* itemsFrom(this)
  }
}

/** Await it for one page, or use `for await` on it to read every item of every page. */
export class PagePromise<Item, Answer = unknown> extends ApiPromise<Page<Item, Answer>> implements AsyncIterable<Item> {
  async *[Symbol.asyncIterator](): AsyncGenerator<Item, void, undefined> {
    yield* itemsFrom(await this)
  }
}

/** Lists are newest first. A new entry moves older ones to the next page, so an item can come twice: it is skipped. */
async function* itemsFrom<Item, Answer>(first: Page<Item, Answer>): AsyncGenerator<Item, void, undefined> {
  const seen = new Set<unknown>()
  for (let page: Page<Item, Answer> | undefined = first; page; page = await page.nextPage()) {
    for (const item of page.items) {
      const { id } = item as { id?: unknown }
      if (id !== undefined && seen.has(id)) continue
      seen.add(id)
      yield item
    }
  }
}

export function readPages<Item, Answer extends ListAnswer>(
  params: PageParams,
  request: (page: number | undefined) => ApiPromise<Answer>,
  itemsOf: (answer: Answer) => Item[],
): PagePromise<Item, Answer> {
  const read = (page: number | undefined): PagePromise<Item, Answer> =>
    new PagePromise(
      request(page)
        .withResponse()
        .then(
          ({ data, ...rest }): WithResponse<Page<Item, Answer>> => ({
            ...rest,
            data: new Page(itemsOf(data), data, read),
          }),
        ),
    )
  return read(params.page)
}
