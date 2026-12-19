import type { MatchResponse, MatchResult } from './types'

const diffInputSymbol = Symbol('diffInput')

type MatchResultWithDiffInput = MatchResult & {
  [diffInputSymbol]?: string
}

export function diffInputForResult(result: MatchResult): string | undefined {
  return (result as MatchResultWithDiffInput)[diffInputSymbol]
}

export function attachDiffInputToResult(
  result: MatchResult,
  diffInput: string,
): MatchResult {
  const resultWithDiffInput = { ...result } as MatchResultWithDiffInput
  Object.defineProperty(resultWithDiffInput, diffInputSymbol, {
    value: diffInput,
    enumerable: true,
  })
  return resultWithDiffInput
}

export function attachDiffInput(
  results: MatchResult[],
  diffInput: string,
  overwriteExisting = true,
): MatchResult[] {
  return results.map((result) => {
    if (!overwriteExisting && diffInputSymbol in result) return result
    return attachDiffInputToResult(result, diffInput)
  })
}

export interface WorkerDiffInputs {
  indexes: Array<number | null>
  values: string[]
}

export function diffInputsForWorkerResponse(
  results: MatchResult[],
  fallbackInput: string,
): WorkerDiffInputs {
  const fallback = fallbackInput.trim()
  const values: string[] = []
  const valueIndexes = new Map<string, number>()
  const indexes = results.map((result) => {
    const diffInput = diffInputForResult(result)
    if (diffInput === undefined) return null
    const value = diffInput.trim()
    if (!value || value === fallback) return null
    const existingIndex = valueIndexes.get(value)
    if (existingIndex !== undefined) return existingIndex
    const index = values.length
    values.push(value)
    valueIndexes.set(value, index)
    return index
  })
  return { indexes, values }
}

export function restoreWorkerResponseDiffInputs(
  response: MatchResponse,
  diffInputs: WorkerDiffInputs,
): MatchResponse {
  return {
    ...response,
    results: response.results.map((result, index) => {
      const valueIndex = diffInputs.indexes[index]
      const diffInput =
        valueIndex === null || valueIndex === undefined
          ? undefined
          : diffInputs.values[valueIndex]
      return diffInput === undefined
        ? result
        : attachDiffInputToResult(result, diffInput)
    }),
  }
}
