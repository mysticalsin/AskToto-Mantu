let ticket = 0
let text = ''

/** The company-knowledge line for the search currently on screen. Empty when the list is not a search. */
export function companyRecallNotice(): string {
  return text
}

/** Starts one History fetch. A later fetch wins if this one answers late. */
export function openCompanyRecall(): number {
  ticket += 1
  return ticket
}

export function publishCompanyRecall(id: number, line: string): void {
  if (id === ticket) text = line
}
