export interface PaginationOptions<State, Page> {
  initial: State;
  fetchPage: (state: State) => Promise<Page>;
  next: (page: Page, state: State) => State | null | undefined;
  maxPages?: number;
}

/**
 * Iterate a bounded API one page at a time without inventing an undocumented
 * cursor. The caller owns the continuation state through `next`.
 */
export async function* paginate<State, Page>(
  options: PaginationOptions<State, Page>,
): AsyncGenerator<Page, void, undefined> {
  const maxPages = options.maxPages ?? 100;
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new RangeError("maxPages must be a positive safe integer");
  }

  let state = options.initial;
  for (let index = 0; index < maxPages; index += 1) {
    const page = await options.fetchPage(state);
    yield page;
    const nextState = options.next(page, state);
    if (nextState === null || nextState === undefined) {
      return;
    }
    state = nextState;
  }
}

export async function collectPages<State, Page, Item>(
  options: PaginationOptions<State, Page> & { items: (page: Page) => readonly Item[] },
): Promise<Item[]> {
  const result: Item[] = [];
  for await (const page of paginate(options)) {
    result.push(...options.items(page));
  }
  return result;
}
