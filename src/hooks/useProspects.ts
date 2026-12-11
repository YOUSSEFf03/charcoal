import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'

export type ProspectStatus = 'to_visit' | 'visited' | 'interested' | 'not_interested' | 'became_client'
export type SuggestionState = 'new' | 'added' | 'client' | 'dismissed'

export interface ProspectVisit {
  id: string
  prospectId: string
  /** ISO date (midnight UTC) */
  date: string
  by: string | null
  status: ProspectStatus
  notes: string | null
  createdAt: string
}

export interface Prospect {
  id: string
  name: string
  type: string | null
  area: string | null
  contact: string | null
  phone: string | null
  assignedTo: string | null
  status: ProspectStatus
  nextVisit: string | null
  notes: string | null
  suggestionId: string | null
  createdAt: string
  updatedAt: string
  visits: ProspectVisit[]
}

export interface ProspectSuggestion {
  id: string
  name: string
  type: string | null
  area: string | null
  address: string | null
  phone: string | null
  mapsUrl: string | null
  source: string | null
  why: string | null
  day: string
  state: SuggestionState
  decidedAt: string | null
  createdAt: string
  prospect: { id: string } | null
}

export interface ResearchConfig {
  areas: string[]
  kinds: string
  perDay: number
}

export interface ProspectInput {
  name?: string
  type?: string
  area?: string
  contact?: string
  phone?: string
  assignedTo?: string
  status?: ProspectStatus
  /** YYYY-MM-DD or '' for none */
  nextVisit?: string
  notes?: string
}

export interface VisitInput {
  date: string
  by?: string
  status: ProspectStatus
  notes?: string
  nextVisit?: string
}

const P = ['prospects']
const S = ['prospect-suggestions']

export function useProspects() {
  return useQuery({ queryKey: P, queryFn: async () => (await api.get<Prospect[]>('/prospects')).data })
}

export function useProspectSuggestions() {
  return useQuery({ queryKey: S, queryFn: async () => (await api.get<ProspectSuggestion[]>('/prospects/suggestions')).data })
}

export function useResearchConfig() {
  return useQuery({
    queryKey: ['prospect-research-config'],
    queryFn: async () => (await api.get<ResearchConfig>('/prospects/research/config')).data,
  })
}

function useInvalidate() {
  const qc = useQueryClient()
  return () => Promise.all([qc.invalidateQueries({ queryKey: P }), qc.invalidateQueries({ queryKey: S })])
}

export function useSaveProspect() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, data }: { id?: string; data: ProspectInput }) =>
      (id ? await api.patch<Prospect>(`/prospects/${id}`, data) : await api.post<Prospect>('/prospects', data)).data,
    onSuccess: done,
  })
}

export function useDeleteProspect() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async (id: string) => (await api.delete(`/prospects/${id}`)).data,
    onSuccess: done,
  })
}

export function useAddVisit() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: VisitInput }) => (await api.post<Prospect>(`/prospects/${id}/visits`, data)).data,
    onSuccess: done,
  })
}

export function useDeleteVisit() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async (visitId: string) => (await api.delete<Prospect>(`/prospects/visits/${visitId}`)).data,
    onSuccess: done,
  })
}

export function useSetSuggestionState() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, state }: { id: string; state: SuggestionState }) =>
      (await api.patch<ProspectSuggestion>(`/prospects/suggestions/${id}`, { state })).data,
    onSuccess: done,
  })
}

export function useAddSuggestion() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async (id: string) => (await api.post<Prospect>(`/prospects/suggestions/${id}/add`)).data,
    onSuccess: done,
  })
}

export function useSaveResearchConfig() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: ResearchConfig) => (await api.put<ResearchConfig>('/prospects/research/config', data)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['prospect-research-config'] }),
  })
}
