import { licenses } from '../data/licenses.generated'
import { diffInputsForWorkerResponse, rankLicenses } from './rank'
import { resetInputShingleCache } from './score'
import type { MatchResponse } from './types'

export interface RankWorkerRequest {
  id: number
  input: string
}

export type RankWorkerResponse =
  | {
      diffInputs: ReturnType<typeof diffInputsForWorkerResponse>
      id: number
      response: MatchResponse
    }
  | { error: string; id: number }

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<RankWorkerRequest>) => void) | null
  postMessage(message: RankWorkerResponse): void
}

workerScope.onmessage = ({ data }) => {
  try {
    const response = rankLicenses(data.input, licenses, {
      includeDiffs: false,
    })
    workerScope.postMessage({
      diffInputs: diffInputsForWorkerResponse(response.results, data.input),
      id: data.id,
      response,
    })
  } catch (error) {
    workerScope.postMessage({
      error: error instanceof Error ? error.message : 'Unable to rank input.',
      id: data.id,
    })
  } finally {
    resetInputShingleCache()
  }
}
