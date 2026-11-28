import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'

export interface WeeklyBalanceClient {
  id: string
  name: string
  nameAr: string | null
  type: string
  currency: 'USD' | 'LBP' | string
  isActive: boolean
  /** Balance the week before the first shown week (null if none stored). */
  before: string | null
  /** One per week in `weeks`; null = client didn't exist yet that week. */
  balances: (string | null)[]
  /** Live balance right now (same as the Balances page). */
  now: string
}

export interface WeeklyBalancesResponse {
  /** Week-ending Sundays (YYYY-MM-DD), oldest first. */
  weeks: string[]
  lastRunAt: string | null
  /** When `now` was computed (ISO). */
  nowAt: string
  clients: WeeklyBalanceClient[]
}

/**
 * Stored end-of-week balances for every client.
 * GET /weekly-balances?weeks=N
 */
export function useWeeklyBalances(weeks: number) {
  return useQuery({
    queryKey: ['weekly-balances', weeks],
    queryFn: async () => {
      const res = await api.get<WeeklyBalancesResponse>('/weekly-balances', { params: { weeks } })
      return res.data
    },
  })
}

/**
 * Store any missing weeks now (owner only).
 * POST /weekly-balances/run
 */
export function useRunWeeklyBalances() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const res = await api.post<{ weeksWritten: string[] }>('/weekly-balances/run')
      return res.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['weekly-balances'] }),
  })
}
