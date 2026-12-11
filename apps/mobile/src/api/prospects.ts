import { api } from './client';

/** Prospects: places to visit and sell to (same data as the web page Sales -> Prospects). */
export type ProspectStatus = 'to_visit' | 'visited' | 'interested' | 'not_interested' | 'became_client';
export type SuggestionState = 'new' | 'added' | 'client' | 'dismissed';

export interface ProspectVisit {
  id: string;
  prospectId: string;
  /** ISO date at midnight UTC */
  date: string;
  by: string | null;
  status: ProspectStatus;
  notes: string | null;
  createdAt: string;
}

export interface Prospect {
  id: string;
  name: string;
  type: string | null;
  area: string | null;
  contact: string | null;
  phone: string | null;
  assignedTo: string | null;
  status: ProspectStatus;
  nextVisit: string | null;
  notes: string | null;
  suggestionId: string | null;
  createdAt: string;
  updatedAt: string;
  visits: ProspectVisit[];
}

export interface ProspectSuggestion {
  id: string;
  name: string;
  type: string | null;
  area: string | null;
  address: string | null;
  phone: string | null;
  mapsUrl: string | null;
  source: string | null;
  why: string | null;
  day: string;
  state: SuggestionState;
  prospect: { id: string } | null;
}

export interface ProspectInput {
  name?: string;
  type?: string;
  area?: string;
  contact?: string;
  phone?: string;
  assignedTo?: string;
  status?: ProspectStatus;
  /** YYYY-MM-DD, '' = none */
  nextVisit?: string;
  notes?: string;
}

export interface VisitInput {
  date: string;
  by?: string;
  status: ProspectStatus;
  notes?: string;
  nextVisit?: string;
}

export const listProspects = async () => (await api.get<Prospect[]>('/mobile/prospects')).data;
export const createProspect = async (data: ProspectInput) => (await api.post<Prospect>('/mobile/prospects', data)).data;
export const updateProspect = async (id: string, data: ProspectInput) =>
  (await api.patch<Prospect>(`/mobile/prospects/${id}`, data)).data;
export const deleteProspect = async (id: string) => (await api.delete(`/mobile/prospects/${id}`)).data;
export const addVisit = async (id: string, data: VisitInput) =>
  (await api.post<Prospect>(`/mobile/prospects/${id}/visits`, data)).data;
export const deleteVisit = async (visitId: string) => (await api.delete<Prospect>(`/mobile/prospects/visits/${visitId}`)).data;
export const listSuggestions = async () => (await api.get<ProspectSuggestion[]>('/mobile/prospects/suggestions')).data;
export const setSuggestionState = async (id: string, state: SuggestionState) =>
  (await api.patch<ProspectSuggestion>(`/mobile/prospects/suggestions/${id}`, { state })).data;
export const addSuggestion = async (id: string) => (await api.post<Prospect>(`/mobile/prospects/suggestions/${id}/add`)).data;
