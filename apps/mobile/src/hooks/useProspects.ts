import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/prospects';
import type { ProspectInput, SuggestionState, VisitInput } from '../api/prospects';

const P = ['prospects'];
const S = ['prospect-suggestions'];

export function useProspects() {
  return useQuery({ queryKey: P, queryFn: api.listProspects });
}

export function useProspectSuggestions() {
  return useQuery({ queryKey: S, queryFn: api.listSuggestions });
}

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: P }), qc.invalidateQueries({ queryKey: S })]);
}

export function useSaveProspect() {
  const onSuccess = useRefresh();
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data: ProspectInput }) => (id ? api.updateProspect(id, data) : api.createProspect(data)),
    onSuccess,
  });
}

export function useDeleteProspect() {
  const onSuccess = useRefresh();
  return useMutation({ mutationFn: api.deleteProspect, onSuccess });
}

export function useAddVisit() {
  const onSuccess = useRefresh();
  return useMutation({ mutationFn: ({ id, data }: { id: string; data: VisitInput }) => api.addVisit(id, data), onSuccess });
}

export function useDeleteVisit() {
  const onSuccess = useRefresh();
  return useMutation({ mutationFn: api.deleteVisit, onSuccess });
}

export function useSetSuggestionState() {
  const onSuccess = useRefresh();
  return useMutation({ mutationFn: ({ id, state }: { id: string; state: SuggestionState }) => api.setSuggestionState(id, state), onSuccess });
}

export function useAddSuggestion() {
  const onSuccess = useRefresh();
  return useMutation({ mutationFn: api.addSuggestion, onSuccess });
}
