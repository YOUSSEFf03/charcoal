import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'

/** One driver on one day, still waiting for a Yes/No. */
export interface PendingDriverDay {
  workerId: string
  workerName: string
  date: string // YYYY-MM-DD
  amount: string // pre-filled daily amount, '' if none is set
}

/** GET /workers/driver-days — oldest day first. Checked again when the window gets focus, for a tab left open overnight. */
export function usePendingDriverDays(enabled: boolean) {
  return useQuery({
    queryKey: ['driver-days'],
    queryFn: async () => (await api.get<PendingDriverDay[]>('/workers/driver-days')).data,
    enabled,
    refetchOnWindowFocus: true,
  })
}

/** POST /workers/:id/driver-days */
export function useAnswerDriverDay() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ workerId, ...body }: { workerId: string; date: string; worked: boolean; amount?: string }) => {
      await api.post(`/workers/${workerId}/driver-days`, body)
    },
    // Also after an error: it may have been answered on another device.
    // Returned, so the buttons stay off until the next question is loaded.
    onSettled: (_d, _e, { worked }) => {
      if (worked) {
        for (const key of ['workers', 'expenses', 'reports']) qc.invalidateQueries({ queryKey: [key] })
      }
      return qc.invalidateQueries({ queryKey: ['driver-days'] })
    },
  })
}
